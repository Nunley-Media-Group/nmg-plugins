import { realpathSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_GH_TIMEOUT_MS, defaultRun, ghRestJson, resolveRepository } from './github-rest.mjs';

export class WorktreeCleanupError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = 'WorktreeCleanupError';
    this.reasonCode = reasonCode;
  }
}

const isTimedOut = (result) => Boolean(result?.error?.code === 'ETIMEDOUT' || result?.signal === 'SIGTERM');

function formatRunDetail(result) {
  if (isTimedOut(result)) return 'command timed out';
  return String(result?.stderr ?? '').trim() || String(result?.error?.message ?? '').trim() || String(result?.stdout ?? '').trim();
}

function stripRemotePrefix(refName) {
  const raw = String(refName ?? '').trim();
  if (raw.startsWith('refs/remotes/origin/')) return raw.slice('refs/remotes/origin/'.length);
  return raw.startsWith('origin/') ? raw.slice('origin/'.length) : raw;
}

function parseDirtyFiles(porcelainOutput) {
  return String(porcelainOutput ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length >= 4)
    .map((line) => {
      const part = line.slice(3).trim();
      const target = part.includes(' -> ') ? part.split(' -> ').pop().trim() : part;
      return target.replace(/^"|"$/g, '');
    })
    .filter(Boolean);
}

function buildManualCommand(primaryRepoRoot, worktreePath, branch, baseBranch) {
  const removeCmd = `git -C "${primaryRepoRoot}" worktree remove "${worktreePath}"`;
  const isProtected = branch === baseBranch || (!baseBranch && (branch === 'main' || branch === 'master'));
  return branch && !isProtected ? `${removeCmd} && git -C "${primaryRepoRoot}" branch -d "${branch}"` : removeCmd;
}

function skipResult(reasonCode, fields, message) {
  return { ok: true, status: 'skipped', reasonCode, ...fields, message };
}

/**
 * Normalize a filesystem path via `realpath` when available, falling back to `path.resolve`.
 */
export function normalizePathSafe(targetPath, realpath = realpathSync) {
  const resolved = path.resolve(String(targetPath ?? '.'));
  try {
    return realpath(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Parse `git worktree list --porcelain` output into structured worktree entries.
 */
export function parseWorktreePorcelain(output) {
  const raw = String(output ?? '').trim();
  if (!raw) return [];
  const entries = [];
  for (const block of raw.split(/\r?\n\r?\n+/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) continue;
    const entry = {
      path: null,
      head: null,
      branchRef: null,
      branch: null,
      detached: false,
      bare: false,
      locked: false,
      lockReason: null,
      prunable: false,
    };
    for (const line of lines) {
      if (line.startsWith('worktree ')) entry.path = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) entry.head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch ')) {
        entry.branchRef = line.slice('branch '.length).trim();
        entry.branch = entry.branchRef.startsWith('refs/heads/') ? entry.branchRef.slice('refs/heads/'.length) : entry.branchRef;
      } else if (line === 'detached') entry.detached = true;
      else if (line === 'bare') entry.bare = true;
      else if (line === 'locked') entry.locked = true;
      else if (line.startsWith('locked ')) {
        entry.locked = true;
        entry.lockReason = line.slice('locked '.length).trim() || null;
      } else if (line === 'prunable' || line.startsWith('prunable ')) entry.prunable = true;
    }
    if (entry.path) entries.push(entry);
  }
  return entries;
}

/**
 * Resolve the remote default branch (`origin/HEAD` -> `main` -> `master`, or explicit override).
 */
export function resolveDefaultBranch(
  primaryRoot,
  { run = defaultRun, preferredBase = null, timeoutMs = DEFAULT_GH_TIMEOUT_MS } = {},
) {
  if (preferredBase) {
    const baseBranch = stripRemotePrefix(preferredBase);
    return baseBranch ? { baseBranch, remoteRef: `refs/remotes/origin/${baseBranch}` } : null;
  }
  const headRef = run('git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: primaryRoot, timeout: timeoutMs });
  if (!isTimedOut(headRef) && headRef?.status === 0) {
    const baseBranch = stripRemotePrefix(headRef.stdout);
    if (baseBranch) return { baseBranch, remoteRef: `refs/remotes/origin/${baseBranch}` };
  }
  for (const candidate of ['main', 'master']) {
    const check = run('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${candidate}`], { cwd: primaryRoot, timeout: timeoutMs });
    if (!isTimedOut(check) && check?.status === 0) return { baseBranch: candidate, remoteRef: `refs/remotes/origin/${candidate}` };
  }
  return null;
}

/**
 * Fetch the remote default branch with pruning and a bounded wall-clock timeout.
 */
export function fetchRemoteBase(primaryRoot, baseBranch, { run = defaultRun, timeoutMs = DEFAULT_GH_TIMEOUT_MS } = {}) {
  const result = run('git', ['fetch', '--prune', 'origin', baseBranch], { cwd: primaryRoot, timeout: timeoutMs });
  const timedOut = isTimedOut(result);
  if (!timedOut && result?.status === 0) return { ok: true, timedOut: false, detail: '' };
  return { ok: false, timedOut, detail: formatRunDetail(result) || `git fetch origin ${baseBranch} failed` };
}

/**
 * Verify via read-only GitHub REST API that a PR targeting `baseBranch` is merged at `worktreeHead`.
 */
export function verifyGitHubPrMerged(
  primaryRoot,
  { branch, worktreeHead, baseBranch, prNumber = null, run = defaultRun, env = process.env, timeoutMs = DEFAULT_GH_TIMEOUT_MS } = {},
) {
  const repo = resolveRepository(primaryRoot, run, { timeoutMs, env });
  if (!repo) return { status: 'unavailable', detail: 'Remote origin is not a GitHub repository.' };
  try {
    if (prNumber != null) {
      const pr = ghRestJson(primaryRoot, ['--method', 'GET', `repos/${repo.fullName}/pulls/${prNumber}`], {
        run,
        description: `Pull request #${prNumber}`,
        timeoutMs,
      });
      if (!pr?.merged_at) return { status: 'not_merged', detail: `PR #${prNumber} is not merged.` };
      if (pr?.base?.ref !== baseBranch) {
        return { status: 'not_merged', detail: `PR #${prNumber} merged into "${pr?.base?.ref ?? 'unknown'}", not "${baseBranch}".` };
      }
      if (pr?.head?.sha !== worktreeHead) {
        return {
          status: 'not_merged',
          detail: `Worktree HEAD (${worktreeHead}) does not match merged PR #${prNumber} head (${pr?.head?.sha ?? 'unknown'}).`,
        };
      }
      return { status: 'merged', prNumber: Number.isSafeInteger(pr?.number) ? pr.number : prNumber, prUrl: typeof pr?.html_url === 'string' ? pr.html_url : null };
    }
    if (!branch) {
      return { status: 'not_merged', detail: 'Detached HEAD worktree without --pr cannot be verified via GitHub PR lookup.' };
    }
    const pulls = ghRestJson(
      primaryRoot,
      ['--method', 'GET', `repos/${repo.fullName}/pulls`, '-f', 'state=closed', '-f', `head=${repo.owner}:${branch}`, '-f', `base=${baseBranch}`, '-f', 'per_page=100'],
      { run, description: `Closed pull requests for ${branch}`, timeoutMs },
    );
    if (!Array.isArray(pulls)) return { status: 'unavailable', detail: 'GitHub pulls lookup returned a non-array response.' };
    const exactMatch = pulls.find((row) => Boolean(row?.merged_at) && row?.base?.ref === baseBranch && row?.head?.sha === worktreeHead);
    if (exactMatch) {
      return { status: 'merged', prNumber: Number.isSafeInteger(exactMatch.number) ? exactMatch.number : null, prUrl: typeof exactMatch.html_url === 'string' ? exactMatch.html_url : null };
    }
    const mismatchedMerged = pulls.find((row) => Boolean(row?.merged_at) && row?.base?.ref === baseBranch);
    if (mismatchedMerged) {
      return {
        status: 'not_merged',
        detail: `Worktree HEAD (${worktreeHead}) does not match merged PR #${mismatchedMerged.number} head (${mismatchedMerged.head?.sha ?? 'unknown'}).`,
      };
    }
    return { status: 'not_merged', detail: `No merged PR targeting ${baseBranch} matches branch ${branch} at ${worktreeHead}.` };
  } catch (error) {
    return { status: 'unavailable', detail: String(error?.message ?? error) };
  }
}

/**
 * Safely verify and remove a delivered issue's linked git worktree and merged local branch.
 */
export function cleanupWorktree({
  worktreePath = '.',
  projectRoot = null,
  prNumber = null,
  baseBranch: preferredBase = null,
  dryRun = false,
  run = defaultRun,
  env = process.env,
  realpath = realpathSync,
  timeoutMs = DEFAULT_GH_TIMEOUT_MS,
} = {}) {
  if (prNumber != null && (!Number.isSafeInteger(prNumber) || prNumber <= 0)) {
    throw new WorktreeCleanupError('invalid_pr_number', `PR number must be a positive integer (got "${prNumber}").`);
  }

  const targetWorktree = normalizePathSafe(worktreePath, realpath);
  let resolvedWorktreeRoot = targetWorktree;
  const toplevelRes = run('git', ['rev-parse', '--show-toplevel'], { cwd: targetWorktree, timeout: timeoutMs });
  if (!isTimedOut(toplevelRes) && toplevelRes?.status === 0 && String(toplevelRes.stdout ?? '').trim()) {
    resolvedWorktreeRoot = normalizePathSafe(String(toplevelRes.stdout).trim(), realpath);
  }

  const listCwd = projectRoot ? path.resolve(projectRoot) : resolvedWorktreeRoot;
  const listRes = run('git', ['worktree', 'list', '--porcelain'], { cwd: listCwd, timeout: timeoutMs });
  if (isTimedOut(listRes) || listRes?.status !== 0) {
    throw new WorktreeCleanupError(
      'git_worktree_list_failed',
      `Failed to list git worktrees in ${listCwd}: ${formatRunDetail(listRes) || 'unknown error'}`,
    );
  }

  const entries = parseWorktreePorcelain(listRes.stdout).map((entry) => ({
    ...entry,
    normalizedPath: normalizePathSafe(entry.path, realpath),
  }));
  if (entries.length === 0) {
    throw new WorktreeCleanupError('git_worktree_list_failed', `No worktrees found in ${listCwd}.`);
  }

  const primaryEntry = entries[0];
  const primaryRepoRoot = primaryEntry.path;
  const matched = entries.find((entry) => entry.normalizedPath === resolvedWorktreeRoot);
  if (!matched) {
    return skipResult('worktree_not_found', { worktreePath: resolvedWorktreeRoot, primaryRepoRoot }, `Worktree "${resolvedWorktreeRoot}" is not registered in ${primaryRepoRoot}.`);
  }
  const baseFields = { worktreePath: matched.path, primaryRepoRoot, branch: matched.branch };
  if (matched === primaryEntry || matched.bare) {
    return skipResult('primary_worktree', baseFields, 'Target is the primary repository checkout; skipping worktree removal.');
  }

  const manualCommand = buildManualCommand(primaryRepoRoot, matched.path, matched.branch, preferredBase ? stripRemotePrefix(preferredBase) : null);
  if (matched.locked) {
    const reason = matched.lockReason ? ` (${matched.lockReason})` : '';
    return skipResult('worktree_locked', { ...baseFields, lockReason: matched.lockReason, manualCommand }, `Worktree "${matched.path}" is locked${reason}; skipping removal.`);
  }

  const statusRes = run('git', ['status', '--porcelain'], { cwd: matched.path, timeout: timeoutMs });
  if (isTimedOut(statusRes) || statusRes?.status !== 0) {
    return skipResult('git_status_failed', { ...baseFields, detail: formatRunDetail(statusRes), manualCommand }, `Could not verify clean status for "${matched.path}"; skipping removal.`);
  }
  const dirtyFiles = parseDirtyFiles(statusRes.stdout);
  if (dirtyFiles.length > 0) {
    return skipResult('dirty_worktree', { ...baseFields, dirtyFiles, manualCommand }, `Worktree "${matched.path}" has uncommitted or untracked files; skipping removal.`);
  }

  let worktreeHead = matched.head;
  if (!worktreeHead) {
    const headRes = run('git', ['rev-parse', 'HEAD'], { cwd: matched.path, timeout: timeoutMs });
    if (!isTimedOut(headRes) && headRes?.status === 0) worktreeHead = String(headRes.stdout ?? '').trim() || null;
  }
  if (!worktreeHead) {
    return skipResult('missing_head', { ...baseFields, manualCommand }, `Could not determine HEAD commit for "${matched.path}"; skipping removal.`);
  }

  const resolvedBase = resolveDefaultBranch(primaryRepoRoot, { run, preferredBase, timeoutMs });
  if (!resolvedBase) {
    return skipResult('default_branch_not_found', { ...baseFields, manualCommand }, 'Could not resolve remote default branch (origin/HEAD, origin/main, or origin/master).');
  }

  const { baseBranch, remoteRef } = resolvedBase;
  const resolvedManualCommand = buildManualCommand(primaryRepoRoot, matched.path, matched.branch, baseBranch);
  const warnings = [];
  const fetchRes = fetchRemoteBase(primaryRepoRoot, baseBranch, { run, timeoutMs });
  if (!fetchRes.ok) warnings.push(`Fetch of origin/${baseBranch} failed: ${fetchRes.detail}`);

  const ancestorRes = run('git', ['merge-base', '--is-ancestor', worktreeHead, remoteRef], { cwd: primaryRepoRoot, timeout: timeoutMs });
  let mergeProof;
  let branchDeleteFlag;
  let verifiedPrNumber = prNumber;
  if (!isTimedOut(ancestorRes) && ancestorRes?.status === 0) {
    mergeProof = 'git_ancestry';
    branchDeleteFlag = '-d';
  } else {
    const prCheck = verifyGitHubPrMerged(primaryRepoRoot, { branch: matched.branch, worktreeHead, baseBranch, prNumber, run, env, timeoutMs });
    if (prCheck.status !== 'merged') {
      const code = prCheck.status === 'unavailable' ? 'merge_verification_unavailable' : 'not_merged';
      const msg =
        code === 'merge_verification_unavailable'
          ? `Commit ${worktreeHead} is not an ancestor of ${remoteRef} and GitHub PR verification is unavailable; skipping removal.`
          : `Worktree HEAD (${worktreeHead}) is not verified merged into ${baseBranch}; skipping removal.`;
      return skipResult(code, { ...baseFields, baseBranch, detail: prCheck.detail, warnings, manualCommand: resolvedManualCommand }, msg);
    }
    mergeProof = 'github_pr';
    branchDeleteFlag = '-D';
    verifiedPrNumber = prCheck.prNumber;
  }

  const shouldDeleteBranch = Boolean(matched.branch && matched.branch !== baseBranch);
  if (dryRun) {
    return {
      ok: true,
      status: 'dry_run',
      mergeProof,
      ...baseFields,
      baseBranch,
      prNumber: verifiedPrNumber,
      wouldDeleteBranch: shouldDeleteBranch,
      branchDeleteFlag: shouldDeleteBranch ? branchDeleteFlag : null,
      warnings,
    };
  }

  const removeRes = run('git', ['worktree', 'remove', matched.path], { cwd: primaryRepoRoot, timeout: timeoutMs });
  if (isTimedOut(removeRes) || removeRes?.status !== 0) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: 'worktree_remove_failed',
      ...baseFields,
      baseBranch,
      mergeProof,
      detail: formatRunDetail(removeRes),
      warnings,
      manualCommand: resolvedManualCommand,
      message: `Failed to remove worktree "${matched.path}".`,
    };
  }

  let branchDeleted = false;
  if (shouldDeleteBranch) {
    const branchRes = run('git', ['branch', branchDeleteFlag, matched.branch], { cwd: primaryRepoRoot, timeout: timeoutMs });
    if (!isTimedOut(branchRes) && branchRes?.status === 0) branchDeleted = true;
    else warnings.push(`Removed worktree but could not delete branch "${matched.branch}": ${formatRunDetail(branchRes) || 'unknown error'}`);
  }

  const pruneRes = run('git', ['worktree', 'prune'], { cwd: primaryRepoRoot, timeout: timeoutMs });
  const pruned = !isTimedOut(pruneRes) && pruneRes?.status === 0;
  if (!pruned) warnings.push(`git worktree prune failed: ${formatRunDetail(pruneRes) || 'unknown error'}`);

  return {
    ok: true,
    status: 'cleaned',
    mergeProof,
    ...baseFields,
    branchDeleted,
    branchDeleteFlag: branchDeleted ? branchDeleteFlag : null,
    pruned,
    baseBranch,
    prNumber: verifiedPrNumber,
    warnings,
  };
}
