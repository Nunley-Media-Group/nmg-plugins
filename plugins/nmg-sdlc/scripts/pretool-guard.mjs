#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import {
  fileMatchesPatterns,
  getChangedFiles,
  getMatchedTier2RequiredPaths,
  getStampPath,
  hasApplicableBlockingHooks,
  isDocsAndAssetsOnlyDiff,
  isEventStampFresh,
  isExistingFile,
  isReviewStampValid,
  isTier2StampValid,
  isVisualParityRequired,
  loadHooksConfig,
  matchesAnyPath,
  readStamp,
  resolveBaseRef,
  resolveSafeArtifactPath,
  verifyTier2HookStamp,
} from './lib/hooks-core.mjs';
import { checkTier2ProofForMerge } from './lib/tier2-proof-gate.mjs';
import {
  splitShellSegments,
  stripLeadingTokenPrefixes,
  tokenizeSegment,
} from './lib/shell-parse.mjs';

function hasBypassInTokens(tokens) {
  if (tokens[0]?.value === 'export') {
    return tokens.slice(1).some((t) => /^NMG_SDLC_BYPASS=/.test(t.value));
  }
  const rest = stripLeadingTokenPrefixes(tokens);
  const prefixCount = tokens.length - rest.length;
  for (let i = 0; i < prefixCount; i += 1) {
    if (/^NMG_SDLC_BYPASS=/.test(tokens[i].value)) return true;
  }
  if (tokens.some((t) => (!t.quoted || t.isEnvAssign) && /^NMG_SDLC_BYPASS=/.test(t.value))) return true;
  return false;
}

function hasCommandNamed(segmentTokensList, binaryName) {
  return segmentTokensList.some((tokens) => {
    const cmdTokens = stripLeadingTokenPrefixes(tokens);
    return cmdTokens[0]?.value === binaryName;
  });
}

export function detectHarness(payload) {
  if (payload && typeof payload === 'object') {
    if ('toolCall' in payload || 'hookEventName' in payload) return 'antigravity';
    if ('tool_input' in payload || 'hook_event_name' in payload) return 'claude';
  }
  return 'antigravity';
}

export function extractCommand(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (payload.toolCall?.args) {
    return String(payload.toolCall.args.CommandLine ?? payload.toolCall.args.command ?? '');
  }
  if (payload.tool_input) {
    return String(payload.tool_input.command ?? '');
  }
  return '';
}

export function formatGuardResponse(harness, decision, reason = '') {
  if (harness === 'claude') {
    if (decision === 'allow') return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    };
  }
  if (decision === 'allow') {
    return { decision: 'allow' };
  }
  return { decision: 'deny', reason };
}

function unquote(token) {
  const s = String(token ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function extractTargetDirectory(command, defaultCwd) {
  const gitCMatch = /\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/.exec(command);
  if (gitCMatch) {
    const candidate = unquote(gitCMatch[1]);
    return path.isAbsolute(candidate) ? candidate : path.resolve(defaultCwd, candidate);
  }
  const cdMatch = /^\s*cd\s+("[^"]+"|'[^']+'|[^;&\n]+?)\s*(?:&&|;)/.exec(command);
  if (cdMatch) {
    const candidate = unquote(cdMatch[1]);
    return path.isAbsolute(candidate) ? candidate : path.resolve(defaultCwd, candidate);
  }
  return defaultCwd;
}

function resolveRepoRoot(targetDir, run) {
  const res = run('git', ['rev-parse', '--show-toplevel'], { cwd: targetDir });
  if (res?.status === 0) {
    const top = String(res.stdout ?? '').trim();
    if (top) return path.resolve(top);
  }
  return path.resolve(targetDir);
}

function isSdlcRepo(repoRoot) {
  if (existsSync(path.join(repoRoot, '.agents', 'sdlc-hooks.json'))) return true;
  if (existsSync(path.join(repoRoot, '.githooks', 'pre-push'))) return true;
  const hasAgents = existsSync(path.join(repoRoot, 'AGENTS.md'));
  const hasReviewOrVersion =
    existsSync(path.join(repoRoot, 'REVIEW.md')) || existsSync(path.join(repoRoot, 'VERSION'));
  return hasAgents && hasReviewOrVersion;
}

function hasRepoHooks(repoRoot) {
  return (
    existsSync(path.join(repoRoot, '.agents', 'sdlc-hooks.json')) ||
    existsSync(path.join(repoRoot, '.githooks', 'pre-push'))
  );
}

const GIT_NEXT_ARG_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '-m',
  '--message',
  '-F',
  '--file',
  '--author',
  '--date',
  '--cleanup',
  '--trailer',
  '--pathspec-from-file',
  '--fixup',
  '--squash',
  '--template',
  '-t',
  '--repo',
  '--receive-pack',
  '--exec',
  '-o',
  '--push-option',
]);

function isGitCommitOrPushWithBypassFlag(segmentTokensList) {
  for (const tokens of segmentTokensList) {
    const cmdTokens = stripLeadingTokenPrefixes(tokens);
    if (cmdTokens[0]?.value !== 'git') continue;
    const args = cmdTokens.slice(1);
    let subcommand = null;
    for (let i = 0; i < args.length; i += 1) {
      const val = args[i].value;
      if (val === '-C' || val === '-c' || val === '--git-dir' || val === '--work-tree') {
        i += 1;
        continue;
      }
      if (!val.startsWith('-')) {
        subcommand = val;
        break;
      }
    }
    if (subcommand !== 'commit' && subcommand !== 'push') continue;

    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i += 1) {
      const tok = args[i];
      if (tok.value === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (afterDoubleDash) continue;
      if (tok.value === '-c' && args[i + 1]?.value && /^core\.hooksPath=/i.test(args[i + 1].value)) {
        return true;
      }
      if (/^-c\s*core\.hooksPath=/i.test(tok.value)) return true;
      if (GIT_NEXT_ARG_FLAGS.has(tok.value)) {
        i += 1;
        continue;
      }
      if (/^-[A-Za-z]*[mFtCo]$/.test(tok.value)) {
        if (subcommand === 'commit' && /^-[A-Za-z]*n[A-Za-z]*$/.test(tok.value)) return true;
        i += 1;
        continue;
      }
      if (tok.value === '--no-verify') return true;
      if (subcommand === 'commit' && /^-[A-Za-z]*n[A-Za-z]*$/.test(tok.value)) return true;
      if (subcommand === 'push' && tok.value === '-n') return true;
    }
  }
  return false;
}

function parseGhApiArgs(args) {
  const valueFlags = new Set([
    '-X',
    '--method',
    '-f',
    '-F',
    '--field',
    '--raw-field',
    '-H',
    '--header',
    '--input',
    '--hostname',
    '--jq',
    '-q',
    '--template',
    '-t',
    '--cache',
  ]);
  const fieldFlags = new Set(['-f', '-F', '--field', '--raw-field']);
  let endpoint = '';
  let method = '';
  const fields = [];
  const inputFiles = [];

  for (let i = 0; i < args.length; i += 1) {
    const val = args[i].value;
    if (val === '-X' || val === '--method') {
      method = String(args[i + 1]?.value ?? '').toUpperCase();
      i += 1;
      continue;
    }
    if (val.startsWith('--method=')) {
      method = val.slice('--method='.length).toUpperCase();
      continue;
    }
    if (val.startsWith('-X') && val.length > 2) {
      method = val.slice(2).toUpperCase();
      continue;
    }
    if (fieldFlags.has(val)) {
      if (i + 1 < args.length) fields.push(args[i + 1].value);
      i += 1;
      continue;
    }
    const eqField = /^(?:--field|--raw-field)=(.+)$/.exec(val);
    if (eqField) {
      fields.push(eqField[1]);
      continue;
    }
    if (/^-[fF].+/.test(val)) {
      fields.push(val.slice(2));
      continue;
    }
    if (val === '--input') {
      if (i + 1 < args.length) inputFiles.push(args[i + 1].value);
      i += 1;
      continue;
    }
    if (val.startsWith('--input=')) {
      inputFiles.push(val.slice('--input='.length));
      continue;
    }
    if (valueFlags.has(val)) {
      i += 1;
      continue;
    }
    if (val.startsWith('-')) continue;
    if (!endpoint) endpoint = val;
  }

  return { endpoint, method, fields, inputFiles };
}

function readJsonDraftField(inputFiles, targetDir, defaultCwd) {
  for (const rawPath of inputFiles) {
    const candidates = path.isAbsolute(rawPath)
      ? [rawPath]
      : [path.resolve(targetDir, rawPath), path.resolve(defaultCwd, rawPath)];
    for (const resolved of candidates) {
      if (!existsSync(resolved)) continue;
      try {
        const body = JSON.parse(readFileSync(resolved, 'utf8'));
        if (typeof body?.draft === 'boolean') return body.draft;
      } catch {
        // Ignore unparseable payload files
      }
    }
  }
  return undefined;
}

function classifyGhPrActions(segmentTokensList, targetDir, defaultCwd) {
  let hasMerge = false;
  let hasReadyCreate = false;
  let hasDraftCreate = false;

  for (const tokens of segmentTokensList) {
    const cmdTokens = stripLeadingTokenPrefixes(tokens);
    if (cmdTokens[0]?.value !== 'gh') continue;

    if (cmdTokens[1]?.value === 'pr') {
      const sub = cmdTokens[2]?.value;
      if (sub === 'merge') {
        hasMerge = true;
      } else if (sub === 'ready') {
        hasReadyCreate = true;
      } else if (sub === 'create') {
        const isDraft = cmdTokens.slice(3).some((t) => !t.quoted && (t.value === '--draft' || t.value === '-d'));
        if (isDraft) hasDraftCreate = true;
        else hasReadyCreate = true;
      }
      continue;
    }

    if (cmdTokens[1]?.value === 'api') {
      const { endpoint, method, fields, inputFiles } = parseGhApiArgs(cmdTokens.slice(2));
      if (/\/pulls\/\d+\/merge(?:$|[?#])/.test(endpoint)) {
        hasMerge = true;
        continue;
      }
      if (
        /\/pulls(?:$|[?#])/.test(endpoint) &&
        method !== 'GET' &&
        (method === 'POST' || (!method && (fields.length > 0 || inputFiles.length > 0)))
      ) {
        const isDraft =
          fields.some((f) => f.toLowerCase() === 'draft=true') ||
          readJsonDraftField(inputFiles, targetDir, defaultCwd) === true;
        if (isDraft) hasDraftCreate = true;
        else hasReadyCreate = true;
        continue;
      }
      if (
        /\/pulls\/\d+(?:$|[?#])/.test(endpoint) &&
        method === 'PATCH' &&
        (fields.some((f) => f.toLowerCase() === 'draft=false') ||
          readJsonDraftField(inputFiles, targetDir, defaultCwd) === false)
      ) {
        hasReadyCreate = true;
      }
    }
  }

  return { hasMerge, hasReadyCreate, hasDraftCreate };
}

function hasExplicitPathHookMatch(hooksConfig, eventNames, changedFiles) {
  if (!hooksConfig?.hooks) return false;
  for (const ev of eventNames) {
    for (const hook of hooksConfig.hooks[ev] ?? []) {
      if (hook.paths?.length > 0 && matchesAnyPath(changedFiles, hook.paths)) {
        return true;
      }
    }
  }
  return false;
}

function checkVersionBumped(repoRoot, run) {
  const versionPath = path.join(repoRoot, 'VERSION');
  if (!existsSync(versionPath)) return { ok: true };
  const currentVersion = readFileSync(versionPath, 'utf8').trim();
  const baseRef = resolveBaseRef(repoRoot, run);
  if (!baseRef) return { ok: true };
  const baseRes = run('git', ['show', `${baseRef}:VERSION`], { cwd: repoRoot });
  if (baseRes?.status !== 0) return { ok: true };
  const baseVersion = String(baseRes.stdout ?? '').trim();
  if (baseVersion && currentVersion === baseVersion) {
    return {
      ok: false,
      reason: `Root VERSION is still ${currentVersion} (unchanged from ${baseRef}). Run bump-version.mjs before merging.`,
    };
  }
  return { ok: true };
}

function checkHookStamps({
  repoRoot,
  hooksConfig,
  stamp,
  events,
  changedFiles,
  docsOnly,
  allowUnrunnable,
  actionLabel,
  run,
}) {
  const hasPathHook = hasExplicitPathHookMatch(hooksConfig, events, changedFiles);
  if (docsOnly && !hasPathHook) return null;

  const freshByEvent = new Map(
    events
      .map((ev) => [ev, stamp.events?.[ev]])
      .filter(([, entry]) => entry && isEventStampFresh(repoRoot, entry, { stamp, run })),
  );

  const failedEntry = [...freshByEvent.entries()].find(([, entry]) => entry.status === 'failed');
  if (failedEntry) {
    return {
      decision: 'deny',
      reason: `Cannot ${actionLabel}: "${failedEntry[0]}" hook failed at HEAD. Fix failures and re-run run-hooks.mjs --hook ${failedEntry[0]}.`,
    };
  }

  if (!allowUnrunnable) {
    const unrunnableEntry = [...freshByEvent.entries()].find(([, entry]) => entry.status === 'unrunnable');
    if (unrunnableEntry) {
      const [evName, entry] = unrunnableEntry;
      return {
        decision: 'deny',
        reason: `Cannot ${actionLabel}: platform-mismatched hooks (${(entry.unrunnableHooks ?? []).join(', ') || evName}) are unrunnable on this host. Verify on a supported OS before merging.`,
      };
    }
  }

  const isStatusOk = (entry) =>
    entry && (entry.status === 'passed' || (allowUnrunnable && entry.status === 'unrunnable'));

  for (const requiredEv of events) {
    if (!hasApplicableBlockingHooks(hooksConfig, requiredEv, changedFiles, docsOnly)) continue;
    if (!isStatusOk(freshByEvent.get(requiredEv))) {
      return {
        decision: 'deny',
        reason: `Cannot ${actionLabel}: missing or stale "${requiredEv}" hook stamp for current HEAD. Run run-hooks.mjs --hook ${requiredEv} first.`,
      };
    }
  }

  if (![...freshByEvent.values()].some(isStatusOk)) {
    return {
      decision: 'deny',
      reason: `Cannot ${actionLabel}: missing or stale hook stamp for current HEAD. Run run-hooks.mjs --hook before:pr first.`,
    };
  }
  return null;
}

function checkVisualParityForMerge(repoRoot, hooksConfig, stamp, changedFiles, docsOnly) {
  const vpRequired =
    isVisualParityRequired(hooksConfig, changedFiles, docsOnly) ||
    stamp?.tier2?.visualParity?.required === true;
  const vp = stamp?.tier2?.visualParity;
  const storedReports = Array.isArray(vp?.reports) ? vp.reports : [];
  if (!vpRequired && storedReports.length === 0) return null;

  if (vpRequired) {
    if (!vp || storedReports.length === 0) {
      return {
        decision: 'deny',
        reason:
          'Cannot merge PR (visual_parity_required): visual parity reports are required but missing from the Tier 2 stamp. Run visual-parity-check.mjs and re-record --record-tier2 --verdict PASS --visual-parity-report <json> --visual-parity-inspected.',
      };
    }

    if (vp.inspected !== true) {
      return {
        decision: 'deny',
        reason:
          'Cannot merge PR (visual_parity_uninspected): 3-up composite diff PNG(s) have not been marked inspected. Inspect every composite PNG and re-record --record-tier2 with --visual-parity-inspected.',
      };
    }
  }

  const overrideReason =
    typeof vp?.thresholdOverrideReason === 'string' ? vp.thresholdOverrideReason.trim() : '';

  for (const report of storedReports) {
    if (!report || report.verdict !== 'PASS' || (report.ok !== undefined && report.ok !== true)) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (visual_parity_failed): stored visual parity report "${report?.screenId || report?.reportPath || 'unknown'}" has non-PASS verdict "${report?.verdict ?? 'missing'}".`,
      };
    }
    const hasOverrides =
      report.thresholdOverrides &&
      typeof report.thresholdOverrides === 'object' &&
      !Array.isArray(report.thresholdOverrides) &&
      Object.keys(report.thresholdOverrides).length > 0;
    if ((report.thresholdRelaxed === true || hasOverrides) && !overrideReason) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (visual_parity_threshold_relaxed): stored visual parity report "${report?.screenId || report?.reportPath || 'unknown'}" relaxed configured thresholds without --allow-threshold-override-reason.`,
      };
    }
    const resolvedComposite = resolveSafeArtifactPath(repoRoot, report.compositePath);
    if (!resolvedComposite || !isExistingFile(resolvedComposite)) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR (visual_parity_missing_artifact): composite diff PNG "${report?.compositePath ?? 'missing'}" does not exist on disk.`,
      };
    }
  }

  return null;
}

export function evaluatePreToolUse(payload, { run = defaultRun } = {}) {
  const command = extractCommand(payload).trim();
  if (!command) return { decision: 'allow' };

  const defaultCwd = path.resolve(
    payload?.cwd || payload?.workspacePaths?.[0] || process.cwd(),
  );
  const targetDir = extractTargetDirectory(command, defaultCwd);

  const segmentTokensList = splitShellSegments(command).map(({ raw }) => tokenizeSegment(raw));
  const hasBypass = segmentTokensList.some(hasBypassInTokens);
  const maybeGit = hasCommandNamed(segmentTokensList, 'git');
  const maybeGh = hasCommandNamed(segmentTokensList, 'gh');
  const prActions = maybeGh
    ? classifyGhPrActions(segmentTokensList, targetDir, defaultCwd)
    : { hasMerge: false, hasReadyCreate: false, hasDraftCreate: false };

  if (!hasBypass && !maybeGit && !prActions.hasMerge && !prActions.hasReadyCreate) {
    return { decision: 'allow' };
  }

  const repoRoot = resolveRepoRoot(targetDir, run);

  if (!isSdlcRepo(repoRoot)) {
    return { decision: 'allow' };
  }

  if (hasBypass) {
    return {
      decision: 'deny',
      reason:
        'Blocked agent command setting NMG_SDLC_BYPASS. Only a human operator may bypass hooks interactively.',
    };
  }

  if (maybeGit && hasRepoHooks(repoRoot) && isGitCommitOrPushWithBypassFlag(segmentTokensList)) {
    return {
      decision: 'deny',
      reason:
        'Blocked git --no-verify / -n / hooksPath override in a repository with nmg-sdlc hooks (.agents/sdlc-hooks.json or .githooks/pre-push).',
    };
  }

  if (!prActions.hasMerge && !prActions.hasReadyCreate) {
    return { decision: 'allow' };
  }

  let hooksConfig = null;
  try {
    hooksConfig = loadHooksConfig(repoRoot);
  } catch (error) {
    return {
      decision: 'deny',
      reason: `Invalid .agents/sdlc-hooks.json: ${error.message}`,
    };
  }

  const baseRef = resolveBaseRef(repoRoot, run);
  const changedFiles = getChangedFiles(repoRoot, run, baseRef);
  const docsOnly = isDocsAndAssetsOnlyDiff(changedFiles);
  const stampPath = getStampPath(repoRoot, run);
  const stamp = readStamp(stampPath);

  if (prActions.hasReadyCreate) {
    const createDenial = checkHookStamps({
      repoRoot,
      hooksConfig,
      stamp,
      events: ['before:pr', 'pre-push'],
      changedFiles,
      docsOnly,
      allowUnrunnable: true,
      actionLabel: 'create ready-for-review PR',
      run,
    });
    if (createDenial) return createDenial;
    if (!prActions.hasMerge) {
      return { decision: 'allow' };
    }
  }

  // pr_merge
  const preCheckReviewValidity = !docsOnly ? isReviewStampValid(repoRoot, stamp, { run, baseRef, hooksConfig }) : null;
  if (preCheckReviewValidity?.reason === 'post_review_working_tree_dirty') {
    const filesList = (preCheckReviewValidity.files ?? []).join(', ') || 'unknown';
    return {
      decision: 'deny',
      reason: `Cannot merge PR: working tree has uncommitted or untracked files since review (${preCheckReviewValidity.reason}): ${filesList}. Commit, stash, or remove them (and re-run Tier 1 + fresh-context review if they include code changes) rather than re-running --record-review on a dirty tree.`,
    };
  }
  const preCheckTier2Validity = !docsOnly ? isTier2StampValid(repoRoot, stamp, { run, baseRef, hooksConfig }) : null;
  if (preCheckTier2Validity?.reason === 'post_tier2_working_tree_dirty') {
    const filesList = (preCheckTier2Validity.files ?? []).join(', ') || 'unknown';
    return {
      decision: 'deny',
      reason: `Cannot merge PR: working tree has uncommitted or untracked files since Tier 2 verification (${preCheckTier2Validity.reason}): ${filesList}. Commit, stash, or remove them (and re-run Tier 1 + review + Tier 2 if they include code changes) rather than re-running --record-tier2 on a dirty tree.`,
    };
  }

  const mergeDenial = checkHookStamps({
    repoRoot,
    hooksConfig,
    stamp,
    events: ['before:merge', 'before:pr', 'pre-push'],
    changedFiles,
    docsOnly,
    allowUnrunnable: false,
    actionLabel: 'merge PR',
    run,
  });
  if (mergeDenial) return mergeDenial;

  if (!docsOnly) {
    const versionCheck = checkVersionBumped(repoRoot, run);
    if (!versionCheck.ok) {
      return { decision: 'deny', reason: versionCheck.reason };
    }

    const reviewValidity = preCheckReviewValidity;
    if (!reviewValidity.valid) {
      const filesSuffix = reviewValidity.files?.length ? ` [files: ${reviewValidity.files.join(', ')}]` : '';
      return {
        decision: 'deny',
        reason: `Cannot merge PR: HEAD-bound fresh-context review stamp is missing or stale (${reviewValidity.reason})${filesSuffix}. Run fresh-context review and record PASS via run-hooks.mjs --record-review --verdict PASS.`,
      };
    }

    const tier2Validity = preCheckTier2Validity;
    if (!tier2Validity.valid) {
      const filesSuffix = tier2Validity.files?.length ? ` [files: ${tier2Validity.files.join(', ')}]` : '';
      return {
        decision: 'deny',
        reason: `Cannot merge PR: HEAD-bound Tier 2 verification stamp is missing or stale (${tier2Validity.reason})${filesSuffix}. Prove live Tier 2 behavior and record it via run-hooks.mjs --record-tier2 --verdict PASS --evidence "<proof>" (or --verdict NOT_APPLICABLE --evidence "<reason>").`,
      };
    }

    if (tier2Validity.verdict === 'NOT_APPLICABLE') {
      const matchedRequired = getMatchedTier2RequiredPaths(hooksConfig, changedFiles);
      if (matchedRequired.length > 0) {
        return {
          decision: 'deny',
          reason: `Cannot merge PR: Tier 2 verdict NOT_APPLICABLE is disallowed because changed files match tier2RequiredPaths: ${matchedRequired.join(', ')}. Run live Tier 2 verification and record --verdict PASS via run-hooks.mjs --record-tier2 --verdict PASS --evidence "<proof>".`,
        };
      }
    }

    const tier2HookCheck = verifyTier2HookStamp(repoRoot, hooksConfig, stamp, changedFiles, docsOnly, {
      run,
      tier2Validity,
    });
    if (!tier2HookCheck.ok) {
      return {
        decision: 'deny',
        reason: `Cannot merge PR: ${tier2HookCheck.message}`,
      };
    }

    const visualParityDenial = checkVisualParityForMerge(repoRoot, hooksConfig, stamp, changedFiles, docsOnly);
    if (visualParityDenial) {
      return visualParityDenial;
    }

    if (tier2Validity.verdict === 'PASS') {
      const proofDenial = checkTier2ProofForMerge({
        repoRoot,
        hooksConfig,
        stamp,
        changedFiles,
        docsOnly,
        fileMatchesPatternsFn: fileMatchesPatterns,
        matchesAnyPathFn: matchesAnyPath,
      });
      if (proofDenial) {
        return proofDenial;
      }
    }
  }

  return { decision: 'allow' };
}

export function runCli(
  rawStdin,
  { run = defaultRun, stdout = process.stdout } = {},
) {
  let payload = null;
  const trimmed = String(rawStdin ?? '').trim();
  if (!trimmed) {
    stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
    return 0;
  }

  try {
    payload = JSON.parse(trimmed);
  } catch {
    stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
    return 0;
  }

  const harness = detectHarness(payload);
  const verdict = evaluatePreToolUse(payload, { run });
  const response = formatGuardResponse(harness, verdict.decision, verdict.reason);
  stdout.write(`${JSON.stringify(response)}\n`);
  return 0;
}

if (isCliEntry(import.meta.url)) {
  const chunks = [];
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('end', () => {
    process.exitCode = runCli(Buffer.concat(chunks).toString('utf8'));
  });
}
