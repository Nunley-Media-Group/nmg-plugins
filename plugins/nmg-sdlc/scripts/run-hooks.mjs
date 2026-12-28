#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import { runDiffHygiene } from './lib/diff-hygiene.mjs';
import {
  BUILTIN_HYGIENE_EVENTS,
  CODE_OR_VERSION_GATED_EVENTS,
  HookConfigError,
  VALID_HOOK_EVENTS,
  computePrDiffFingerprint,
  defaultHasBinary,
  fileMatchesPatterns,
  getChangedFiles,
  getDisallowedDirtyFiles,
  getHeadSha,
  getMatchedTier2RequiredPaths,
  getStampPath,
  isDocsAndAssetsOnlyDiff,
  isEventStampFresh,
  isReviewStampValid,
  isTier2StampValid,
  isVisualParityRequired,
  loadDesignParityConfig,
  loadHooksConfig,
  matchesAnyPath,
  normalizePlatform,
  normalizePosixPath,
  readStamp,
  resolveBaseRef,
  validateVisualParityReports,
  verifyTier2HookStamp,
  writeStamp,
} from './lib/hooks-core.mjs';
import { validateTier2ProofForRecord } from './lib/tier2-proof-gate.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESIGN_TOKEN_PARITY_EVENTS = new Set(['verify:tier1', 'pre-push']);
const MAX_SNIPPET_CHARS = 1000;

function snippet(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  return raw.length > MAX_SNIPPET_CHARS ? `${raw.slice(0, MAX_SNIPPET_CHARS)}...` : raw;
}

function resolveHookBuckets(config, event) {
  const hooksMap = config?.hooks ?? {};
  if (event === 'verify:tier1') {
    return [
      ['before:verify:tier1', hooksMap['before:verify:tier1'] ?? []],
      ['verify:tier1', hooksMap['verify:tier1'] ?? []],
      ['after:verify:tier1', hooksMap['after:verify:tier1'] ?? []],
    ];
  }
  if (event === 'verify:tier2') {
    return [
      ['before:verify:tier2', hooksMap['before:verify:tier2'] ?? []],
      ['verify:tier2', hooksMap['verify:tier2'] ?? []],
      ['after:verify:tier2', hooksMap['after:verify:tier2'] ?? []],
    ];
  }
  return [[event, hooksMap[event] ?? []]];
}

function executeCommandHook(hook, hookEvent, { projectRoot, head, changedFiles, extraEnv, env, platform, run }) {
  const normPlatform = normalizePlatform(platform);
  const shell = normPlatform === 'win32' ? 'cmd' : 'sh';
  const shellArgs = normPlatform === 'win32' ? ['/c', hook.command] : ['-c', hook.command];

  const hookEnv = {
    ...env,
    ...extraEnv,
    NMG_SDLC_HOOK_EVENT: hookEvent,
    NMG_SDLC_PROJECT_ROOT: path.resolve(projectRoot),
    NMG_SDLC_HEAD: head ?? '',
    NMG_SDLC_CHANGED_FILES: changedFiles.join('\n'),
  };

  const res = run(shell, shellArgs, {
    cwd: projectRoot,
    env: hookEnv,
    timeout: hook.timeoutSec * 1000,
  });

  const timedOut = Boolean(res?.error?.code === 'ETIMEDOUT' || res?.signal === 'SIGTERM');
  const exitCode = res?.status ?? null;
  if (!timedOut && exitCode === 0) {
    return {
      id: hook.id,
      event: hookEvent,
      type: 'command',
      status: 'passed',
      onFail: hook.onFail,
      exitCode: 0,
      stdoutSnippet: snippet(res?.stdout),
    };
  }

  const failedStatus = hook.onFail === 'warn' ? 'warned' : 'failed';
  return {
    id: hook.id,
    event: hookEvent,
    type: 'command',
    status: failedStatus,
    onFail: hook.onFail,
    reason: timedOut ? 'timeout' : 'command_failed',
    exitCode,
    timedOut,
    stdoutSnippet: snippet(res?.stdout),
    stderrSnippet: snippet(res?.stderr || res?.error?.message),
    remediation: timedOut
      ? `Command "${hook.command}" exceeded ${hook.timeoutSec}s timeout. Optimize or raise timeoutSec in .agents/sdlc-hooks.json.`
      : `Fix the failure from "${hook.command}" (exit ${exitCode ?? 'unknown'}) and re-run hook "${hookEvent}".`,
  };
}

export function runHooks({
  projectRoot,
  event,
  baseRef: preferredBase = null,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  now = () => new Date(),
  hasBinary = defaultHasBinary,
  extraEnv = {},
} = {}) {
  if (!VALID_HOOK_EVENTS.has(event)) {
    throw new HookConfigError('invalid_hook_event', `Unsupported hook event "${event}".`);
  }

  const resolvedRoot = path.resolve(projectRoot);
  const config = loadHooksConfig(resolvedRoot);
  const baseRef = resolveBaseRef(resolvedRoot, run, preferredBase);
  const head = getHeadSha(resolvedRoot, run);
  const changedFiles = getChangedFiles(resolvedRoot, run, baseRef);
  const docsAndAssetsOnly = isDocsAndAssetsOnlyDiff(changedFiles);
  const currentPlatform = normalizePlatform(platform);

  const results = [];
  const instructions = [];

  // Built-in stack-agnostic diff hygiene runs FIRST on supported events
  if (BUILTIN_HYGIENE_EVENTS.has(event)) {
    if (docsAndAssetsOnly) {
      results.push({
        id: 'builtin:diff-hygiene',
        event,
        type: 'builtin',
        status: 'skipped',
        reason: 'docs_assets_only_bypass',
        onFail: 'block',
      });
    } else {
      const hygiene = runDiffHygiene({
        projectRoot: resolvedRoot,
        baseRef,
        builtinsConfig: config?.builtins ?? true,
        fileBloatIgnorePaths: config?.fileBloatIgnorePaths ?? [],
        run,
      });
      if (hygiene.skipped) {
        results.push({
          id: 'builtin:diff-hygiene',
          event,
          type: 'builtin',
          status: 'skipped',
          reason: hygiene.reason,
          onFail: 'block',
        });
      } else {
        for (const check of hygiene.checks) {
          results.push({
            id: `builtin:${check.id}`,
            event,
            type: 'builtin',
            status: check.status === 'disabled' ? 'skipped' : check.status,
            reason: check.status === 'disabled' ? 'disabled_by_config' : check.status === 'failed' ? 'hygiene_violation' : undefined,
            onFail: 'block',
            findings: check.findings,
            remediation:
              check.findings.length > 0
                ? check.findings.map((f) => `${f.file}:${f.line} — ${f.remediation}`).join(' | ')
                : undefined,
          });
        }
      }
    }
  }

  // Auto-run design token / font / contract parity gate when opted in via .stitch/design-parity.json
  if (DESIGN_TOKEN_PARITY_EVENTS.has(event) && !docsAndAssetsOnly) {
    const parityConfig = loadDesignParityConfig(resolvedRoot);
    if (parityConfig?.enforce === true) {
      const parityScript = path.join(SCRIPTS_DIR, 'design-token-parity.mjs');
      const parityRes = run(process.execPath, [parityScript, '--project', resolvedRoot, '--json'], {
        cwd: resolvedRoot,
        env,
        timeout: 120000,
      });
      const timedOut = Boolean(parityRes?.error?.code === 'ETIMEDOUT' || parityRes?.signal === 'SIGTERM');
      const parityExitCode = parityRes?.status ?? null;
      if (!timedOut && parityExitCode === 0) {
        results.push({
          id: 'builtin:design-token-parity',
          event,
          type: 'builtin',
          status: 'passed',
          onFail: 'block',
          exitCode: 0,
          stdoutSnippet: snippet(parityRes?.stdout),
        });
      } else {
        let parsedParity = null;
        try {
          parsedParity = JSON.parse(String(parityRes?.stdout ?? ''));
        } catch {
          parsedParity = null;
        }
        const findings = Array.isArray(parsedParity?.violations) ? parsedParity.violations : undefined;
        results.push({
          id: 'builtin:design-token-parity',
          event,
          type: 'builtin',
          status: 'failed',
          reason: timedOut ? 'timeout' : 'design_token_parity_failed',
          onFail: 'block',
          exitCode: parityExitCode,
          timedOut,
          ...(findings ? { findings } : {}),
          stdoutSnippet: snippet(parityRes?.stdout),
          stderrSnippet: snippet(parityRes?.stderr || parityRes?.error?.message),
          remediation: timedOut
            ? 'design-token-parity.mjs exceeded 120s timeout.'
            : 'Fix the design token, font, or Stitch contract parity violations reported by design-token-parity.mjs and re-run.',
        });
      }
    }
  }

  for (const [bucketEvent, entries] of resolveHookBuckets(config, event)) {
    for (const hook of entries) {
      const hasPaths = hook.paths.length > 0;
      if (hasPaths && !matchesAnyPath(changedFiles, hook.paths)) {
        results.push({
          id: hook.id,
          event: bucketEvent,
          type: hook.type,
          status: 'skipped',
          reason: 'path_not_matched',
          onFail: hook.onFail,
        });
        continue;
      }

      if (!hasPaths && docsAndAssetsOnly && CODE_OR_VERSION_GATED_EVENTS.has(bucketEvent)) {
        results.push({
          id: hook.id,
          event: bucketEvent,
          type: hook.type,
          status: 'skipped',
          reason: 'docs_assets_only_bypass',
          onFail: hook.onFail,
        });
        continue;
      }

      if (hook.platforms.length > 0) {
        const allowedPlatforms = hook.platforms.map(normalizePlatform);
        if (!allowedPlatforms.includes(currentPlatform)) {
          results.push({
            id: hook.id,
            event: bucketEvent,
            type: hook.type,
            status: 'unrunnable',
            reason: 'platform_mismatch',
            requiredPlatforms: hook.platforms,
            currentPlatform,
            onFail: hook.onFail,
            remediation: `Run hook "${hook.id}" on supported platform (${hook.platforms.join(', ')}) before merging.`,
          });
          continue;
        }
      }

      if (hook.requires.length > 0) {
        const missing = hook.requires.filter(
          (bin) => !hasBinary(bin, { run, platform: currentPlatform, env }),
        );
        if (missing.length > 0) {
          results.push({
            id: hook.id,
            event: bucketEvent,
            type: hook.type,
            status: 'failed',
            reason: 'missing_binary',
            missingBinaries: missing,
            onFail: 'block',
            remediation: `Install required tool(s) (${missing.join(', ')}) on ${currentPlatform} and re-run "${bucketEvent}".`,
          });
          continue;
        }
      }

      if (hook.type === 'instruction') {
        const matchedPaths = hasPaths ? changedFiles.filter((f) => matchesAnyPath([f], hook.paths)) : changedFiles;
        instructions.push({
          id: hook.id,
          event: bucketEvent,
          text: hook.text,
          matchedPaths,
        });
        results.push({
          id: hook.id,
          event: bucketEvent,
          type: 'instruction',
          status: 'emitted',
          onFail: hook.onFail,
        });
        continue;
      }

      results.push(
        executeCommandHook(hook, bucketEvent, {
          projectRoot: resolvedRoot,
          head,
          changedFiles,
          extraEnv,
          env,
          platform: currentPlatform,
          run,
        }),
      );
    }
  }

  const hasBlockingFailure = results.some(
    (r) => r.status === 'failed' && (r.onFail !== 'warn' || r.reason === 'missing_binary'),
  );
  const unrunnableHooks = results.filter((r) => r.status === 'unrunnable' && r.onFail !== 'warn');

  let status = 'passed';
  let exitCode = 0;
  if (hasBlockingFailure) {
    status = 'failed';
    exitCode = 1;
  } else if (unrunnableHooks.length > 0) {
    status = 'unrunnable';
    exitCode = 3;
  }

  const timestamp = now().toISOString();
  const stampPath = getStampPath(resolvedRoot, run);
  if (stampPath && head) {
    const stamp = readStamp(stampPath);
    stamp.events = stamp.events ?? {};
    stamp.events[event] = {
      head,
      status,
      exitCode,
      docsAndAssetsOnly,
      unrunnableHooks: unrunnableHooks.map((r) => r.id),
      timestamp,
    };
    writeStamp(stampPath, stamp);
  }

  return {
    ok: exitCode === 0,
    event,
    status,
    exitCode,
    head,
    baseRef,
    docsAndAssetsOnly,
    changedFiles,
    instructions,
    results,
    unrunnableHooks: unrunnableHooks.map((r) => ({ id: r.id, requiredPlatforms: r.requiredPlatforms, remediation: r.remediation })),
    diagnostics: results.filter((r) => r.status === 'failed' || r.status === 'unrunnable'),
    timestamp,
  };
}

function collectActiveVersionBumpForHead(stamp, head) {
  if (!head) return null;
  const matching = [stamp?.review?.versionBump, stamp?.tier2?.versionBump].filter(
    (vb) => vb && (vb.baseHead === head || vb.bumpedFromHead === head),
  );
  if (matching.length === 0) return null;
  const allowedFiles = [
    ...new Set(
      matching.flatMap((vb) => (vb.allowedFiles ?? []).map(normalizePosixPath)).filter(Boolean),
    ),
  ];
  return {
    baseHead: head,
    allowedFiles,
    bumpedAt: matching[matching.length - 1].bumpedAt,
  };
}

export function recordReviewStamp({
  projectRoot,
  verdict,
  notes = '',
  baseRef = null,
  run = defaultRun,
  now = () => new Date(),
} = {}) {
  const normalizedVerdict = String(verdict ?? '').trim().toUpperCase();
  if (normalizedVerdict !== 'PASS' && normalizedVerdict !== 'CHANGES_REQUIRED') {
    throw new HookConfigError('invalid_review_verdict', `Verdict must be PASS or CHANGES_REQUIRED (got "${verdict ?? ''}").`);
  }
  const resolvedRoot = path.resolve(projectRoot);
  const head = getHeadSha(resolvedRoot, run);
  const stampPath = getStampPath(resolvedRoot, run);
  if (!head || !stampPath) {
    throw new HookConfigError('git_repo_required', `Cannot record review stamp outside a git repository with HEAD (${resolvedRoot}).`);
  }

  const hooksConfig = loadHooksConfig(resolvedRoot);
  const stamp = readStamp(stampPath);
  const disallowedDirty = getDisallowedDirtyFiles(resolvedRoot, stamp, { run, head });
  if (disallowedDirty.length > 0) {
    throw new HookConfigError(
      'working_tree_dirty',
      `Cannot record review stamp with uncommitted or untracked files: ${disallowedDirty.join(', ')}. Commit, stash, or remove them first.`,
      { files: disallowedDirty },
    );
  }

  const preservedVersionBump = collectActiveVersionBumpForHead(stamp, head);
  const fingerprint = computePrDiffFingerprint(resolvedRoot, {
    run,
    baseRef,
    hooksConfig,
    stampEntry: preservedVersionBump ? { versionBump: preservedVersionBump } : null,
  });

  stamp.review = {
    verdict: normalizedVerdict,
    head,
    notes: String(notes ?? ''),
    recordedAt: now().toISOString(),
    ...(fingerprint ?? {}),
    ...(preservedVersionBump ? { versionBump: preservedVersionBump } : {}),
  };
  writeStamp(stampPath, stamp);

  return {
    ok: true,
    stampPath,
    review: stamp.review,
  };
}

export function recordTier2Stamp({
  projectRoot,
  verdict,
  evidence = '',
  visualParityReports = [],
  visualParityInspected = false,
  requireVisualParity = false,
  allowThresholdOverrideReason = '',
  motionClip = '',
  motionClipInspected = false,
  liveCaptures = [],
  unscriptedCheck = '',
  baseRef = null,
  run = defaultRun,
  now = () => new Date(),
} = {}) {
  const normalizedVerdict = String(verdict ?? '').trim().toUpperCase();
  if (normalizedVerdict !== 'PASS' && normalizedVerdict !== 'NOT_APPLICABLE') {
    throw new HookConfigError('invalid_tier2_verdict', `Verdict must be PASS or NOT_APPLICABLE (got "${verdict ?? ''}").`);
  }
  const trimmedEvidence = String(evidence ?? '').trim();
  if (!trimmedEvidence) {
    throw new HookConfigError('missing_tier2_evidence', 'Non-empty --evidence is required when recording a Tier 2 stamp.');
  }
  const resolvedRoot = path.resolve(projectRoot);
  const head = getHeadSha(resolvedRoot, run);
  const stampPath = getStampPath(resolvedRoot, run);
  if (!head || !stampPath) {
    throw new HookConfigError('git_repo_required', `Cannot record Tier 2 stamp outside a git repository with HEAD (${resolvedRoot}).`);
  }

  const hooksConfig = loadHooksConfig(resolvedRoot);
  const stamp = readStamp(stampPath);
  const disallowedDirty = getDisallowedDirtyFiles(resolvedRoot, stamp, { run, head });
  if (disallowedDirty.length > 0) {
    throw new HookConfigError(
      'working_tree_dirty',
      `Cannot record Tier 2 stamp with uncommitted or untracked files: ${disallowedDirty.join(', ')}. Commit, stash, or remove them first.`,
      { files: disallowedDirty },
    );
  }

  const resolvedBase = resolveBaseRef(resolvedRoot, run, baseRef);
  const changedFiles = getChangedFiles(resolvedRoot, run, resolvedBase);
  const docsOnly = isDocsAndAssetsOnlyDiff(changedFiles);

  if (normalizedVerdict === 'NOT_APPLICABLE') {
    const matchedRequired = getMatchedTier2RequiredPaths(hooksConfig, changedFiles);
    if (matchedRequired.length > 0) {
      throw new HookConfigError(
        'tier2_not_applicable_disallowed',
        `Cannot record Tier 2 verdict NOT_APPLICABLE because changed files match tier2RequiredPaths: ${matchedRequired.join(', ')}. Run live Tier 2 verification and record --verdict PASS.`,
        { matchedPaths: matchedRequired },
      );
    }
  }

  if (normalizedVerdict === 'PASS') {
    const hookCheck = verifyTier2HookStamp(resolvedRoot, hooksConfig, stamp, changedFiles, docsOnly, { run });
    if (!hookCheck.ok) {
      throw new HookConfigError(
        'tier2_hook_required',
        hookCheck.message,
        {
          hookStatus: hookCheck.status,
          ...(hookCheck.unrunnableHooks ? { unrunnableHooks: hookCheck.unrunnableHooks } : {}),
        },
      );
    }
  }

  const visualParityRequired = Boolean(
    requireVisualParity || isVisualParityRequired(hooksConfig, changedFiles, docsOnly),
  );
  const reportPaths = (Array.isArray(visualParityReports) ? visualParityReports : [visualParityReports])
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);

  let visualParitySummaries = [];
  let thresholdOverrideReason = null;
  if (visualParityRequired && normalizedVerdict === 'NOT_APPLICABLE') {
    throw new HookConfigError(
      'visual_parity_required',
      'Cannot record Tier 2 verdict NOT_APPLICABLE because visual parity is required. Run visual-parity-check.mjs, inspect the 3-up composite diff PNG(s), and record --verdict PASS with --visual-parity-report and --visual-parity-inspected.',
    );
  }
  if (visualParityRequired || (reportPaths.length > 0 && normalizedVerdict === 'PASS')) {
    const vpCheck = validateVisualParityReports(resolvedRoot, reportPaths, {
      inspected: Boolean(visualParityInspected),
      allowThresholdOverrideReason,
    });
    if (!vpCheck.ok) {
      throw new HookConfigError(vpCheck.reasonCode, vpCheck.message);
    }
    visualParitySummaries = vpCheck.summaries;
    thresholdOverrideReason = vpCheck.thresholdOverrideReason ?? null;
  }

  const proofCheck = validateTier2ProofForRecord({
    projectRoot: resolvedRoot,
    hooksConfig,
    changedFiles,
    docsOnly,
    verdict: normalizedVerdict,
    motionClipPath: motionClip,
    motionClipInspected: Boolean(motionClipInspected),
    liveCaptures,
    unscriptedCheck,
    fileMatchesPatternsFn: fileMatchesPatterns,
    matchesAnyPathFn: matchesAnyPath,
  });
  if (!proofCheck.ok) {
    throw new HookConfigError(proofCheck.reasonCode, proofCheck.message, proofCheck.details ?? null);
  }

  const preservedVersionBump = collectActiveVersionBumpForHead(stamp, head);
  const fingerprint = computePrDiffFingerprint(resolvedRoot, {
    run,
    baseRef: resolvedBase,
    hooksConfig,
    stampEntry: preservedVersionBump ? { versionBump: preservedVersionBump } : null,
  });

  stamp.tier2 = {
    verdict: normalizedVerdict,
    head,
    evidence: trimmedEvidence,
    recordedAt: now().toISOString(),
    visualParity: {
      required: visualParityRequired,
      inspected: Boolean(visualParityInspected),
      thresholdOverrideReason,
      reports: visualParitySummaries,
    },
    motionVideo: proofCheck.motionVideo,
    liveSurfaces: proofCheck.liveSurfaces,
    unscriptedCheck: proofCheck.unscriptedCheck,
    ...(fingerprint ?? {}),
    ...(preservedVersionBump ? { versionBump: preservedVersionBump } : {}),
  };
  writeStamp(stampPath, stamp);

  return {
    ok: true,
    stampPath,
    tier2: stamp.tier2,
  };
}

export function getHookStatus({ projectRoot, baseRef = null, run = defaultRun } = {}) {
  const resolvedRoot = path.resolve(projectRoot);
  const head = getHeadSha(resolvedRoot, run);
  const stampPath = getStampPath(resolvedRoot, run);
  const stamp = readStamp(stampPath);
  let hooksConfig = null;
  try {
    hooksConfig = loadHooksConfig(resolvedRoot);
  } catch {
    hooksConfig = null;
  }
  const reviewValidity = isReviewStampValid(resolvedRoot, stamp, { run, baseRef, hooksConfig });
  const tier2Validity = isTier2StampValid(resolvedRoot, stamp, { run, baseRef, hooksConfig });
  const events = {};
  for (const [ev, entry] of Object.entries(stamp.events ?? {})) {
    events[ev] = {
      ...entry,
      fresh: isEventStampFresh(resolvedRoot, entry, { stamp, run }),
    };
  }
  return {
    ok: true,
    head,
    stampPath,
    review: stamp.review ?? null,
    reviewValid: reviewValidity.valid,
    reviewValidity,
    tier2: stamp.tier2 ?? null,
    tier2Valid: tier2Validity.valid,
    tier2Validity,
    events,
  };
}

function usage() {
  return (
    'Usage:\n' +
    '  run-hooks.mjs --project <dir> --hook <event> [--base <ref>]\n' +
    '  run-hooks.mjs --project <dir> --record-review --verdict <PASS|CHANGES_REQUIRED> [--notes "<text>"] [--base <ref>]\n' +
    '  run-hooks.mjs --project <dir> --record-tier2 --verdict <PASS|NOT_APPLICABLE> --evidence "<text>" [--visual-parity-report <json>]... [--visual-parity-inspected] [--require-visual-parity] [--allow-threshold-override-reason "<reason>"] [--motion-clip <video>] [--motion-clip-inspected] [--live-capture <surface>=<path>]... [--unscripted-check "<summary>"] [--base <ref>]\n' +
    '  run-hooks.mjs --project <dir> --status [--base <ref>]\n'
  );
}

export function runCli(
  argv,
  {
    run = defaultRun,
    env = process.env,
    platform = process.platform,
    now = () => new Date(),
    hasBinary = defaultHasBinary,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        project: { type: 'string', default: '.' },
        hook: { type: 'string' },
        base: { type: 'string' },
        'record-review': { type: 'boolean', default: false },
        'record-tier2': { type: 'boolean', default: false },
        verdict: { type: 'string' },
        notes: { type: 'string', default: '' },
        evidence: { type: 'string', default: '' },
        'visual-parity-report': { type: 'string', multiple: true, default: [] },
        'visual-parity-inspected': { type: 'boolean', default: false },
        'require-visual-parity': { type: 'boolean', default: false },
        'allow-threshold-override-reason': { type: 'string', default: '' },
        'motion-clip': { type: 'string', default: '' },
        'motion-clip-inspected': { type: 'boolean', default: false },
        'live-capture': { type: 'string', multiple: true, default: [] },
        'unscripted-check': { type: 'string', default: '' },
        status: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  if (values.help) {
    stdout.write(usage());
    return 0;
  }

  try {
    const modeCount = [
      values.status,
      values['record-review'],
      values['record-tier2'],
      Boolean(values.hook),
    ].filter(Boolean).length;
    if (modeCount > 1) {
      stderr.write(`Argument error: --hook, --record-review, --record-tier2, and --status are mutually exclusive.\n${usage()}`);
      return 2;
    }

    if (values.status) {
      const result = getHookStatus({ projectRoot: values.project, baseRef: values.base ?? null, run });
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    if (values['record-review']) {
      const result = recordReviewStamp({
        projectRoot: values.project,
        verdict: values.verdict,
        notes: values.notes,
        baseRef: values.base ?? null,
        run,
        now,
      });
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    if (values['record-tier2']) {
      const result = recordTier2Stamp({
        projectRoot: values.project,
        verdict: values.verdict,
        evidence: values.evidence,
        visualParityReports: values['visual-parity-report'],
        visualParityInspected: values['visual-parity-inspected'],
        requireVisualParity: values['require-visual-parity'],
        allowThresholdOverrideReason: values['allow-threshold-override-reason'],
        motionClip: values['motion-clip'],
        motionClipInspected: values['motion-clip-inspected'],
        liveCaptures: values['live-capture'],
        unscriptedCheck: values['unscripted-check'],
        baseRef: values.base ?? null,
        run,
        now,
      });
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    if (!values.hook) {
      stderr.write(`Argument error: --hook, --record-review, --record-tier2, or --status is required.\n${usage()}`);
      return 2;
    }

    const result = runHooks({
      projectRoot: values.project,
      event: values.hook,
      baseRef: values.base ?? null,
      run,
      env,
      platform,
      now,
      hasBinary,
    });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.exitCode;
  } catch (error) {
    const reasonCode = error instanceof HookConfigError ? error.reasonCode : 'hook_runner_error';
    const extra = error instanceof HookConfigError && error.details ? error.details : {};
    stdout.write(`${JSON.stringify({ ok: false, reasonCode, message: String(error.message ?? error), ...extra }, null, 2)}\n`);
    return 2;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
