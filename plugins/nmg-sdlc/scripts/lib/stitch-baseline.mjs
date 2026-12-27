import { tmpdir as osTmpdir } from 'node:os';
import path from 'node:path';
import { applyDependencies, createDependencyClient } from '../gh-issue-deps.mjs';
import { defaultRun, fetchOpenIssues, resolveRepository } from './github-rest.mjs';
import { defaultHasBinary } from './hooks-core.mjs';
import {
  BASELINE_DIR,
  CLEARED_MARKER,
  DEFAULT_MAX_SLOTS,
  MANIFEST_PATH,
  StitchBaselineError,
  allocateBaselineSlot,
  buildSlotPath,
  readManifest,
  readStitchFile,
  requireProbe,
  requireValidBaselineSlotPath,
  requireValidNodeId,
  requireValidStitchProject,
  saveManifestWithRetry,
  saveSlotContentWithRetry,
  throwIfAuth,
  upsertManifestEntry,
  validateBaselineSourceUri,
} from './stitch-baseline-store.mjs';
import { DEFAULT_TIMEOUT_SEC, probeStitchCli, runStitchJson } from './stitch-fetch.mjs';
import { collectIssueStitchNodeIds, etagsMatch, normalizeEtag, normalizeRelativePosix } from './stitch-parser.mjs';

export {
  BASELINE_DIR,
  CLEARED_MARKER,
  DEFAULT_MAX_SLOTS,
  MANIFEST_PATH,
  StitchBaselineError,
  allocateBaselineSlot,
  buildSlotPath,
  requireValidBaselineSlotPath,
  validateBaselineSourceUri,
};

function loadOpenIssues({ projectRoot, openIssues, run, env, timeoutMs }) {
  if (Array.isArray(openIssues)) return openIssues;
  const repo = resolveRepository(projectRoot, run, { timeoutMs, env });
  if (!repo) {
    throw new StitchBaselineError('open_issues_unavailable', `Could not resolve GitHub origin repository from ${projectRoot}.`);
  }
  try {
    return fetchOpenIssues({ cwd: projectRoot, repository: repo.fullName, run, timeoutMs, env });
  } catch (error) {
    throw new StitchBaselineError('open_issues_unavailable', `Failed to fetch open GitHub issues: ${error.message}`);
  }
}

function selectOwnerIssue(explicitOwner, blockingIssues, entries, targetNodeId, normUri) {
  if (explicitOwner) return explicitOwner;
  // Preserve earlier owners' active baseline slots by picking the newest blocking issue
  // without an active slot for this `(nodeId, sourceUri)`.
  const hasActiveSlot = (issueNum) =>
    entries.some(
      (entry) =>
        entry &&
        entry.status !== 'cleared' &&
        Number(entry.issueNumber) === Number(issueNum) &&
        String(entry.nodeId ?? '') === targetNodeId &&
        normalizeRelativePosix(entry.sourceUri) === normUri,
    );
  const unslotted = [...blockingIssues].reverse().find((ref) => !hasActiveSlot(ref.number));
  return unslotted ? unslotted.number : blockingIssues[blockingIssues.length - 1].number;
}

function assertSlotUnclaimed(entries, slotPath, { ownerIssue, nodeId, sourceUri }) {
  const occupant = entries.find(
    (e) => e && normalizeRelativePosix(e.slotPath) === slotPath && e.status !== 'cleared',
  );
  if (
    occupant &&
    (Number(occupant.issueNumber) !== Number(ownerIssue) ||
      String(occupant.nodeId ?? '') !== nodeId ||
      normalizeRelativePosix(occupant.sourceUri) !== sourceUri)
  ) {
    throw new StitchBaselineError(
      'baseline_slot_conflict',
      `Baseline slot "${slotPath}" was claimed concurrently by issue #${occupant.issueNumber}. Re-run snapshot to allocate a fresh slot.`,
      { slotPath, occupiedBy: occupant.issueNumber },
    );
  }
}

/**
 * Copy-on-write snapshot of a Stitch screen into a bounded off-canvas `.baselines/` slot
 * only when another open GitHub issue already references `nodeId`.
 */
export function snapshotBaseline({
  projectRoot = '.',
  stitchProject,
  issueNumber = null,
  nodeId,
  sourceUri,
  ownerIssue = null,
  openIssues = null,
  wireDeps = false,
  maxSlots = DEFAULT_MAX_SLOTS,
  dryRun = false,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
  tmpdir = osTmpdir,
  now = () => new Date().toISOString(),
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const timeoutMs = Math.max(1, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC) * 1000;
  try {
    const projectId = requireValidStitchProject(stitchProject);
    const targetNodeId = requireValidNodeId(nodeId);
    const normUri = validateBaselineSourceUri(sourceUri);
    const issues = loadOpenIssues({ projectRoot: resolvedRoot, openIssues, run, env, timeoutMs });
    const exclude = Number.isSafeInteger(issueNumber) && issueNumber > 0 ? [issueNumber] : [];
    const blockingIssues =
      collectIssueStitchNodeIds(issues, { projectId, excludeNumbers: exclude }).byNodeId.get(targetNodeId) ?? [];

    const explicitOwner = Number.isSafeInteger(ownerIssue) && ownerIssue > 0 ? ownerIssue : null;
    if (!explicitOwner && blockingIssues.length === 0) {
      return {
        ok: true,
        exitCode: 0,
        action: 'snapshot',
        status: 'no_collision',
        copied: false,
        reused: false,
        slotPath: null,
        ownerIssue: null,
        sourceEtag: null,
        blockingIssues: [],
        dependencyPlan: [],
      };
    }

    const dependencyPlan =
      Number.isSafeInteger(issueNumber) && issueNumber > 0
        ? blockingIssues.map((ref) => ({ issue: issueNumber, blockedBy: ref.number }))
        : [];

    requireProbe(resolvedRoot, { run, env, platform, hasBinary, timeoutMs });
    const ctx = { run, env, cwd: resolvedRoot, timeoutMs, tmpdir };
    const sourceFile = readStitchFile(projectId, normUri, { allowMissing: false }, ctx);
    const { manifest } = readManifest(projectId, ctx);
    const effectiveOwnerIssue = selectOwnerIssue(explicitOwner, blockingIssues, manifest.entries, targetNodeId, normUri);
    const allocation = allocateBaselineSlot(manifest.entries, {
      ownerIssue: effectiveOwnerIssue,
      nodeId: targetNodeId,
      sourceUri: normUri,
      maxSlots,
    });

    if (allocation.reused) {
      if (etagsMatch(allocation.existingEntry?.etag, sourceFile.etag)) {
        let wiredDeps = null;
        if (wireDeps && !dryRun && dependencyPlan.length > 0) {
          wiredDeps = applyDependencies(createDependencyClient({ cwd: resolvedRoot, run, env, timeoutMs }), dependencyPlan);
        }
        return {
          ok: true,
          exitCode: 0,
          action: 'snapshot',
          status: 'reused',
          copied: false,
          reused: true,
          slotPath: allocation.slotPath,
          ownerIssue: effectiveOwnerIssue,
          sourceEtag: sourceFile.etag,
          blockingIssues,
          dependencyPlan,
          ...(wiredDeps ? { wiredDeps } : {}),
        };
      }
      // Never overwrite an active owner's previously pinned baseline when live ETag has moved ahead.
      let wiredDeps = null;
      if (wireDeps && !dryRun && dependencyPlan.length > 0) {
        wiredDeps = applyDependencies(createDependencyClient({ cwd: resolvedRoot, run, env, timeoutMs }), dependencyPlan);
      }
      return {
        ok: true,
        exitCode: 0,
        action: 'snapshot',
        status: 'preserved',
        copied: false,
        reused: true,
        slotPath: allocation.slotPath,
        ownerIssue: effectiveOwnerIssue,
        pinnedEtag: allocation.existingEntry?.etag ?? null,
        sourceEtag: sourceFile.etag,
        blockingIssues,
        dependencyPlan,
        ...(wiredDeps ? { wiredDeps } : {}),
      };
    }

    if (dryRun) {
      return {
        ok: true,
        exitCode: 0,
        action: 'snapshot',
        status: 'dry_run',
        copied: false,
        reused: allocation.reused,
        slotPath: allocation.slotPath,
        ownerIssue: effectiveOwnerIssue,
        sourceEtag: sourceFile.etag,
        blockingIssues,
        dependencyPlan,
      };
    }

    if (allocation.slotExists) {
      if (typeof sourceFile.content !== 'string') {
        throw new StitchBaselineError('source_file_unreadable', `Stitch source file "${normUri}" returned no readable content.`);
      }
      saveSlotContentWithRetry(projectId, allocation.slotPath, sourceFile.content, ctx);
    } else {
      const copyRes = runStitchJson(
        ['copy', 'file', normUri, allocation.slotPath, '--project', projectId, '--json'],
        ctx,
      );
      throwIfAuth(copyRes);
      if (!copyRes.ok) {
        if (copyRes.code === 'ALREADY_EXISTS' && typeof sourceFile.content === 'string') {
          const latest = readManifest(projectId, ctx);
          assertSlotUnclaimed(latest.manifest.entries, allocation.slotPath, {
            ownerIssue: effectiveOwnerIssue,
            nodeId: targetNodeId,
            sourceUri: normUri,
          });
          saveSlotContentWithRetry(projectId, allocation.slotPath, sourceFile.content, ctx);
        } else {
          throw new StitchBaselineError(
            'stitch_copy_failed',
            `Failed to copy "${normUri}" to "${allocation.slotPath}" in project ${projectId}: ${copyRes.message}`,
            { code: copyRes.code, slotPath: allocation.slotPath },
          );
        }
      }
    }

    const entry = {
      issueNumber: effectiveOwnerIssue,
      nodeId: targetNodeId,
      sourceUri: normUri,
      etag: sourceFile.etag,
      slotPath: allocation.slotPath,
      status: 'active',
      updatedAt: now(),
    };
    const nextManifest = saveManifestWithRetry(
      projectId,
      (prev) => {
        assertSlotUnclaimed(prev.entries, allocation.slotPath, {
          ownerIssue: effectiveOwnerIssue,
          nodeId: targetNodeId,
          sourceUri: normUri,
        });
        return upsertManifestEntry(prev, entry);
      },
      ctx,
    );

    let wiredDeps = null;
    if (wireDeps && dependencyPlan.length > 0) {
      wiredDeps = applyDependencies(createDependencyClient({ cwd: resolvedRoot, run, env, timeoutMs }), dependencyPlan);
    }

    return {
      ok: true,
      exitCode: 0,
      action: 'snapshot',
      status: 'snapshotted',
      copied: true,
      reused: allocation.reused,
      slotPath: allocation.slotPath,
      ownerIssue: effectiveOwnerIssue,
      sourceEtag: sourceFile.etag,
      blockingIssues,
      dependencyPlan,
      manifestEntries: nextManifest.entries.length,
      ...(wiredDeps ? { wiredDeps } : {}),
    };
  } catch (error) {
    const reasonCode = error instanceof StitchBaselineError ? error.reasonCode : error?.reasonCode ?? 'baseline_error';
    const isArg =
      reasonCode === 'invalid_argument' ||
      reasonCode === 'invalid_source_uri' ||
      reasonCode === 'invalid_slot_path';
    return {
      ok: false,
      exitCode: isArg ? 2 : 1,
      action: 'snapshot',
      status: 'error',
      reasonCode,
      message: String(error?.message ?? error),
    };
  }
}

/**
 * Mark an issue's active `.baselines/` slots `cleared` and overwrite each slot file with `<!-- cleared -->`.
 */
export function clearBaseline({
  projectRoot = '.',
  stitchProject,
  issueNumber,
  dryRun = false,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
  tmpdir = osTmpdir,
  now = () => new Date().toISOString(),
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const timeoutMs = Math.max(1, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC) * 1000;
  try {
    const projectId = requireValidStitchProject(stitchProject);
    if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
      throw new StitchBaselineError('invalid_argument', '--issue must be a positive integer.');
    }
    requireProbe(resolvedRoot, { run, env, platform, hasBinary, timeoutMs });
    const ctx = { run, env, cwd: resolvedRoot, timeoutMs, tmpdir };
    const { manifest } = readManifest(projectId, ctx);
    const activeEntries = manifest.entries.filter(
      (entry) => Number(entry?.issueNumber) === Number(issueNumber) && entry?.status !== 'cleared',
    );
    if (activeEntries.length === 0) {
      return { ok: true, exitCode: 0, action: 'clear', status: 'no_entries', issueNumber, cleared: [] };
    }

    const clearedPaths = activeEntries.map((entry) => requireValidBaselineSlotPath(entry.slotPath));
    if (dryRun) {
      return { ok: true, exitCode: 0, action: 'clear', status: 'dry_run', issueNumber, cleared: clearedPaths };
    }

    const clearedSet = new Set(clearedPaths);
    const actuallyCleared = [];
    const timestamp = now();
    // Transition manifest entries to cleared first under optimistic ETag so concurrent
    // reallocations never get overwritten with CLEARED_MARKER.
    saveManifestWithRetry(
      projectId,
      (prev) => {
        actuallyCleared.length = 0;
        const nextEntries = prev.entries.map((entry) => {
          const normSlot = normalizeRelativePosix(entry?.slotPath);
          if (
            clearedSet.has(normSlot) &&
            Number(entry?.issueNumber) === Number(issueNumber) &&
            entry?.status !== 'cleared'
          ) {
            actuallyCleared.push(normSlot);
            return { ...entry, status: 'cleared', etag: null, clearedAt: timestamp };
          }
          return entry;
        });
        return { ...prev, entries: nextEntries };
      },
      ctx,
    );

    for (const slotPath of actuallyCleared) {
      saveSlotContentWithRetry(projectId, slotPath, CLEARED_MARKER, ctx);
    }

    if (actuallyCleared.length === 0) {
      return { ok: true, exitCode: 0, action: 'clear', status: 'no_entries', issueNumber, cleared: [] };
    }
    return { ok: true, exitCode: 0, action: 'clear', status: 'cleared', issueNumber, cleared: actuallyCleared };
  } catch (error) {
    const reasonCode = error instanceof StitchBaselineError ? error.reasonCode : 'baseline_error';
    const isArg = reasonCode === 'invalid_argument' || reasonCode === 'invalid_slot_path';
    return {
      ok: false,
      exitCode: isArg ? 2 : 1,
      action: 'clear',
      status: 'error',
      reasonCode,
      message: String(error?.message ?? error),
    };
  }
}

/**
 * Guard autonomous stale-mock writebacks: block live `stitch save file` overwrite when
 * another open GitHub issue owns `nodeId`, `diverged` is true, or live ETag drifted from `pinnedEtag`.
 */
export function checkWritebackGuard({
  projectRoot = '.',
  stitchProject = null,
  issueNumber = null,
  nodeId,
  sourceUri = null,
  pinnedEtag = null,
  diverged = false,
  openIssues = null,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
} = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const timeoutMs = Math.max(1, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC) * 1000;
  try {
    const targetNodeId = requireValidNodeId(nodeId);
    const projectId =
      stitchProject !== null && stitchProject !== undefined ? requireValidStitchProject(stitchProject) : null;
    const normUri =
      sourceUri !== null && sourceUri !== undefined ? validateBaselineSourceUri(sourceUri) : null;
    const normPinnedEtag = normalizeEtag(pinnedEtag);
    const issues = loadOpenIssues({ projectRoot: resolvedRoot, openIssues, run, env, timeoutMs });
    const exclude = Number.isSafeInteger(issueNumber) && issueNumber > 0 ? [issueNumber] : [];
    const blockingIssues =
      collectIssueStitchNodeIds(issues, { projectId, excludeNumbers: exclude }).byNodeId.get(targetNodeId) ?? [];

    let liveEtag = null;
    if (projectId && normUri && normPinnedEtag) {
      const cliStatus = probeStitchCli({ run, env, platform, cwd: resolvedRoot, hasBinary, timeoutMs });
      if (!cliStatus.available) {
        return {
          ok: false,
          exitCode: 1,
          action: 'check-writeback',
          allowed: false,
          target: 'baseline_only',
          reasonCode: 'live_etag_unverifiable',
          nodeId: targetNodeId,
          blockingIssues,
          liveEtag: null,
          pinnedEtag: normPinnedEtag,
          message: `Cannot verify live ETag for "${normUri}" because Stitch CLI is ${cliStatus.status} (${cliStatus.reason}). Do not overwrite live Canvas; update only the baseline slot or local .stitch/contracts/.`,
        };
      }
      const live = readStitchFile(projectId, normUri, { allowMissing: true }, { run, env, cwd: resolvedRoot, timeoutMs });
      liveEtag = live.etag;
      if (!liveEtag) {
        return {
          ok: false,
          exitCode: 1,
          action: 'check-writeback',
          allowed: false,
          target: 'baseline_only',
          reasonCode: 'live_etag_unverifiable',
          nodeId: targetNodeId,
          blockingIssues,
          liveEtag: null,
          pinnedEtag: normPinnedEtag,
          message: `Live file "${normUri}" returned no ETag for comparison against pinned ETag ${normPinnedEtag}. Do not overwrite live Canvas; update only the baseline slot or local .stitch/contracts/.`,
        };
      }
    }

    const etagDiverged = Boolean(normPinnedEtag && liveEtag && !etagsMatch(liveEtag, normPinnedEtag));
    if (blockingIssues.length > 0 || diverged || etagDiverged) {
      const reasonCode = blockingIssues.length > 0 ? 'future_issue_owns_node' : 'live_etag_diverged';
      const detail =
        blockingIssues.length > 0
          ? `Open issue(s) ${blockingIssues.map((i) => `#${i.number}`).join(', ')} also reference node "${targetNodeId}".`
          : `Live Canvas ETag (${liveEtag ?? 'diverged'}) no longer matches pinned ETag (${normPinnedEtag ?? 'unknown'}).`;
      return {
        ok: true,
        exitCode: 1,
        action: 'check-writeback',
        allowed: false,
        target: 'baseline_only',
        reasonCode,
        nodeId: targetNodeId,
        blockingIssues,
        liveEtag,
        pinnedEtag: normPinnedEtag,
        message: `${detail} Do not overwrite live "${normUri ?? targetNodeId}"; update only the issue baseline slot or local .stitch/contracts/.`,
      };
    }

    return {
      ok: true,
      exitCode: 0,
      action: 'check-writeback',
      allowed: true,
      target: 'live',
      reasonCode: 'clear',
      nodeId: targetNodeId,
      blockingIssues: [],
      liveEtag,
      pinnedEtag: normPinnedEtag,
      message: `No other open issue owns node "${targetNodeId}" and live ETag is compatible; live writeback is allowed.`,
    };
  } catch (error) {
    const reasonCode = error instanceof StitchBaselineError ? error.reasonCode : 'baseline_error';
    const isArg = reasonCode === 'invalid_argument' || reasonCode === 'invalid_source_uri';
    return {
      ok: false,
      exitCode: isArg ? 2 : 1,
      action: 'check-writeback',
      allowed: false,
      target: 'baseline_only',
      reasonCode,
      message: String(error?.message ?? error),
    };
  }
}
