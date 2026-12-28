import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  computeNormalizedDiffHash, computePrDiffFingerprint, getVersionManagedFiles,
  normalizePosixPath, parseVersioningMirrors, resolveBaseRef, resolveBaseSha,
} from './diff-fingerprint.mjs';
import { defaultRun } from './github-rest.mjs';
import {
  isVisualParityRequired as _isVisualParityRequired, loadDesignParityConfig as _loadDesignParityConfig,
  isExistingFile, parseNonEmptyStringArray, parseVisualParityConfig, resolveSafeArtifactPath, validateVisualParityReports,
} from './visual-parity-gate.mjs';
import { parseTier2ProofConfig } from './tier2-proof-gate.mjs';

export {
  computeNormalizedDiffHash, computePrDiffFingerprint, getVersionManagedFiles, isExistingFile, normalizePosixPath,
  parseVersioningMirrors, resolveBaseRef, resolveBaseSha, resolveSafeArtifactPath, validateVisualParityReports,
};

export const TIER2_HOOK_BUCKET_EVENTS = [
  'before:verify:tier2',
  'verify:tier2',
  'after:verify:tier2',
];

export const HOOK_STAGES = [
  'draft',
  'scope',
  'verify:tier1',
  'review',
  'verify:tier2',
  'version',
  'pr',
  'merge',
];

export const VALID_HOOK_EVENTS = new Set([
  ...HOOK_STAGES.flatMap((stage) => [`before:${stage}`, `after:${stage}`]),
  'verify:tier1',
  'verify:tier2',
  'pre-push',
]);

export const BUILTIN_HYGIENE_EVENTS = new Set([
  'verify:tier1',
  'before:verify:tier1',
  'after:verify:tier1',
  'before:pr',
  'pre-push',
]);

export const CODE_OR_VERSION_GATED_EVENTS = new Set([
  'verify:tier1',
  'before:verify:tier1',
  'after:verify:tier1',
  'verify:tier2',
  'before:verify:tier2',
  'after:verify:tier2',
  'before:version',
  'after:version',
  'before:pr',
  'pre-push',
  'before:merge',
]);

const DOCS_BASENAMES = new Set([
  'readme',
  'contributing.md',
  'security.md',
  'code_of_conduct.md',
]);

const ASSET_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.pdf',
  '.mp4',
  '.mov',
  '.webm',
  '.mp3',
  '.wav',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
]);

const NON_DOC_CONFIG_OR_CODE_EXTENSIONS = new Set([
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.ini',
  '.cfg',
  '.mjs',
  '.cjs',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.py',
  '.dart',
  '.go',
  '.rs',
  '.rb',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sql',
]);

export class HookConfigError extends Error {
  constructor(reasonCode, message, details = null) {
    super(message);
    this.name = 'HookConfigError';
    this.reasonCode = reasonCode;
    this.details = details;
  }
}

export function normalizePlatform(platformValue = process.platform) {
  const raw = String(platformValue ?? '').trim().toLowerCase();
  if (raw === 'macos' || raw === 'osx') return 'darwin';
  if (raw === 'windows') return 'win32';
  return raw;
}

function expandBraces(pattern) {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match) return [pattern];
  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const parts = match[1].split(',');
  const results = [];
  for (const part of parts) {
    results.push(...expandBraces(`${prefix}${part}${suffix}`));
  }
  return results;
}

function globToRegExp(pattern) {
  const norm = normalizePosixPath(pattern);
  let regex = '^';
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 2;
        } else {
          regex += '.*';
          i += 1;
        }
      } else {
        regex += '[^/]*';
      }
    } else if (ch === '?') {
      regex += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += '$';
  return new RegExp(regex);
}

export function matchGlob(filePath, pattern) {
  const normFile = normalizePosixPath(filePath);
  for (const expanded of expandBraces(pattern)) {
    if (globToRegExp(expanded).test(normFile)) return true;
  }
  return false;
}

export function fileMatchesPatterns(filePath, patterns = []) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  const hasPositive = patterns.some((p) => !String(p).startsWith('!'));
  let matched = !hasPositive;
  for (const raw of patterns) {
    const pattern = String(raw ?? '').trim();
    if (!pattern) continue;
    if (pattern.startsWith('!')) {
      if (matchGlob(filePath, pattern.slice(1))) matched = false;
    } else if (matchGlob(filePath, pattern)) {
      matched = true;
    }
  }
  return matched;
}

export function matchesAnyPath(changedFiles = [], patterns = []) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  return changedFiles.some((file) => fileMatchesPatterns(file, patterns));
}

export function isDocsOrAssetFile(filePath) {
  const norm = normalizePosixPath(filePath);
  if (!norm) return false;
  const base = path.posix.basename(norm).toLowerCase();

  // Release/version/config artifacts are never docs-only
  if (base === 'changelog.md' || base === 'version' || base.startsWith('whats_new')) {
    return false;
  }

  const ext = path.posix.extname(base);
  if (ASSET_EXTENSIONS.has(ext)) return true;
  if (NON_DOC_CONFIG_OR_CODE_EXTENSIONS.has(ext)) return false;

  if (base.startsWith('readme') && (ext === '.md' || ext === '.mdx' || ext === '')) return true;
  if (base.startsWith('license')) return true;
  if (DOCS_BASENAMES.has(base)) return true;

  if ((norm.startsWith('docs/') || norm.includes('/docs/')) && (ext === '.md' || ext === '.mdx' || ext === '.txt' || ext === '.rst' || ext === '.adoc')) {
    return true;
  }

  return false;
}

export function isDocsAndAssetsOnlyDiff(changedFiles = []) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return false;
  return changedFiles.every((file) => isDocsOrAssetFile(file));
}

function validateHookEntry(eventName, entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new HookConfigError('invalid_hooks_config', `Hook ${eventName}[${index}] must be an object.`);
  }
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `${eventName}#${index + 1}`;
  const type = entry.type ?? (entry.command ? 'command' : entry.text || entry.instruction ? 'instruction' : null);
  if (type !== 'command' && type !== 'instruction') {
    throw new HookConfigError('invalid_hooks_config', `Hook "${id}" in ${eventName} has invalid or missing type.`);
  }
  if (type === 'command' && (typeof entry.command !== 'string' || !entry.command.trim())) {
    throw new HookConfigError('invalid_hooks_config', `Command hook "${id}" in ${eventName} requires a non-empty command.`);
  }
  const text = entry.text ?? entry.instruction;
  if (type === 'instruction' && (typeof text !== 'string' || !text.trim())) {
    throw new HookConfigError('invalid_hooks_config', `Instruction hook "${id}" in ${eventName} requires non-empty text.`);
  }
  const onFail = entry.onFail ?? 'block';
  if (onFail !== 'block' && onFail !== 'warn') {
    throw new HookConfigError('invalid_hooks_config', `Hook "${id}" onFail must be "block" or "warn".`);
  }
  for (const arrayField of ['paths', 'platforms', 'requires', 'outputs']) {
    if (entry[arrayField] !== undefined && (!Array.isArray(entry[arrayField]) || entry[arrayField].some((v) => typeof v !== 'string'))) {
      throw new HookConfigError('invalid_hooks_config', `Hook "${id}" field "${arrayField}" must be an array of strings.`);
    }
  }
  if (entry.timeoutSec !== undefined && (typeof entry.timeoutSec !== 'number' || entry.timeoutSec <= 0)) {
    throw new HookConfigError('invalid_hooks_config', `Hook "${id}" timeoutSec must be a positive number.`);
  }
  return {
    id,
    type,
    command: entry.command?.trim(),
    text: text?.trim(),
    paths: entry.paths ?? [],
    platforms: entry.platforms ?? [],
    requires: entry.requires ?? [],
    onFail,
    timeoutSec: entry.timeoutSec ?? 120,
    outputs: entry.outputs ?? [],
  };
}

export function loadHooksConfig(projectRoot, { exists = null, readFile = null } = {}) {
  const configPath = path.join(projectRoot, '.agents', 'sdlc-hooks.json');
  const checkExists = typeof exists === 'function' ? exists : typeof readFile === 'function' ? null : existsSync;
  if (checkExists && !checkExists(configPath)) return null;
  let rawText;
  try {
    rawText = (readFile ?? readFileSync)(configPath, 'utf8');
  } catch (error) {
    if (!checkExists && error?.code === 'ENOENT') return null;
    throw new HookConfigError('invalid_hooks_config', `Failed to read .agents/sdlc-hooks.json: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new HookConfigError('invalid_hooks_config', `Invalid JSON in .agents/sdlc-hooks.json: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HookConfigError('invalid_hooks_config', '.agents/sdlc-hooks.json must be a JSON object.');
  }
  if (parsed.schemaVersion !== undefined && (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1)) {
    throw new HookConfigError('invalid_hooks_config', '.agents/sdlc-hooks.json schemaVersion must be a positive integer.');
  }

  let builtins = true;
  if (parsed.builtins !== undefined) {
    if (typeof parsed.builtins === 'boolean') {
      builtins = parsed.builtins;
    } else if (parsed.builtins && typeof parsed.builtins === 'object' && !Array.isArray(parsed.builtins)) {
      if (
        parsed.builtins.disable !== undefined &&
        (!Array.isArray(parsed.builtins.disable) || parsed.builtins.disable.some((v) => typeof v !== 'string'))
      ) {
        throw new HookConfigError('invalid_hooks_config', 'builtins.disable must be an array of strings.');
      }
      builtins = {
        disable: parsed.builtins.disable ?? [],
        maxFileLines: parsed.builtins.maxFileLines,
        maxAddedLines: parsed.builtins.maxAddedLines,
      };
    } else {
      throw new HookConfigError('invalid_hooks_config', 'builtins must be a boolean or object.');
    }
  }

  const normalizedHooks = {};
  if (parsed.hooks !== undefined) {
    if (!parsed.hooks || typeof parsed.hooks !== 'object' || Array.isArray(parsed.hooks)) {
      throw new HookConfigError('invalid_hooks_config', 'hooks must be an object keyed by event name.');
    }
    for (const [eventName, entries] of Object.entries(parsed.hooks)) {
      if (!VALID_HOOK_EVENTS.has(eventName)) {
        throw new HookConfigError('invalid_hooks_config', `Unknown hook event "${eventName}" in .agents/sdlc-hooks.json.`);
      }
      if (!Array.isArray(entries)) {
        throw new HookConfigError('invalid_hooks_config', `hooks["${eventName}"] must be an array.`);
      }
      normalizedHooks[eventName] = entries.map((entry, idx) => validateHookEntry(eventName, entry, idx));
    }
  }

  const tier2RequiredPaths = parseNonEmptyStringArray(parsed, 'tier2RequiredPaths', HookConfigError);
  const fileBloatIgnorePaths = parseNonEmptyStringArray(parsed, 'fileBloatIgnorePaths', HookConfigError);
  if (fileBloatIgnorePaths.some((p) => p.startsWith('!') && !p.slice(1).trim())) {
    throw new HookConfigError('invalid_hooks_config', '.agents/sdlc-hooks.json fileBloatIgnorePaths negation entry must include a non-empty glob pattern.');
  }
  if (fileBloatIgnorePaths.length > 0 && !fileBloatIgnorePaths.some((p) => !p.startsWith('!'))) {
    throw new HookConfigError('invalid_hooks_config', '.agents/sdlc-hooks.json fileBloatIgnorePaths must include at least one positive glob pattern.');
  }

  const { requireVisualParity, visualParityRequiredPaths, visualParity } = parseVisualParityConfig(parsed, HookConfigError);
  const { motionVideoRequiredPaths, requiredLiveSurfaces, requireUnscriptedCheck } = parseTier2ProofConfig(parsed, HookConfigError);
  return { schemaVersion: parsed.schemaVersion ?? 1, builtins, tier2RequiredPaths, fileBloatIgnorePaths, requireVisualParity, visualParityRequiredPaths, visualParity, motionVideoRequiredPaths, requiredLiveSurfaces, requireUnscriptedCheck, hooks: normalizedHooks };
}

export const loadDesignParityConfig = (projectRoot) => _loadDesignParityConfig(projectRoot, HookConfigError);
export const isVisualParityRequired = (hooksConfig, changedFiles = [], docsOnly = false) =>
  _isVisualParityRequired(hooksConfig, changedFiles, docsOnly, matchesAnyPath);

export function resolveGitDir(projectRoot, run = defaultRun) {
  const res = run('git', ['rev-parse', '--git-dir'], { cwd: projectRoot });
  if (res?.status !== 0) return null;
  const raw = String(res.stdout ?? '').trim();
  if (!raw) return null;
  return path.isAbsolute(raw) ? raw : path.resolve(projectRoot, raw);
}

export function getStampPath(projectRoot, run = defaultRun) {
  const gitDir = resolveGitDir(projectRoot, run);
  if (!gitDir) return null;
  return path.join(gitDir, '.nmg-sdlc-hook-stamp.json');
}

export function readStamp(stampPath) {
  if (!stampPath || !existsSync(stampPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(stampPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeStamp(stampPath, data) {
  if (!stampPath) return;
  mkdirSync(path.dirname(stampPath), { recursive: true });
  const tmpPath = `${stampPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmpPath, stampPath);
}

export function getHeadSha(projectRoot, run = defaultRun) {
  const res = run('git', ['rev-parse', 'HEAD'], { cwd: projectRoot });
  if (res?.status !== 0) return null;
  const sha = String(res.stdout ?? '').trim();
  return sha || null;
}

function splitLines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function getDirtyFiles(projectRoot, run = defaultRun) {
  const res = run('git', ['status', '--porcelain'], { cwd: projectRoot });
  if (res?.status !== 0) return [];
  const files = new Set();
  for (const rawLine of String(res.stdout ?? '').split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop().trim();
    }
    filePart = filePart.replace(/^"|"$/g, '');
    if (filePart) files.add(normalizePosixPath(filePart));
  }
  return [...files].sort();
}

export function getChangedFiles(projectRoot, run = defaultRun, baseRef = null) {
  const files = new Set();
  const resolvedBase = baseRef ?? resolveBaseRef(projectRoot, run);

  if (resolvedBase) {
    const committed = run('git', ['diff', '--name-only', `${resolvedBase}...HEAD`], { cwd: projectRoot });
    if (committed?.status === 0) {
      for (const f of splitLines(committed.stdout)) files.add(normalizePosixPath(f));
    } else {
      const direct = run('git', ['diff', '--name-only', resolvedBase], { cwd: projectRoot });
      if (direct?.status === 0) {
        for (const f of splitLines(direct.stdout)) files.add(normalizePosixPath(f));
      }
    }
  } else {
    const headFiles = run('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], { cwd: projectRoot });
    if (headFiles?.status === 0) {
      for (const f of splitLines(headFiles.stdout)) files.add(normalizePosixPath(f));
    }
  }

  for (const args of [
    ['diff', '--name-only'],
    ['diff', '--name-only', '--cached'],
    ['ls-files', '--others', '--exclude-standard'],
  ]) {
    const res = run('git', args, { cwd: projectRoot });
    if (res?.status === 0) {
      for (const f of splitLines(res.stdout)) files.add(normalizePosixPath(f));
    }
  }

  return [...files].sort();
}

export function defaultHasBinary(name, { run = defaultRun, platform = process.platform, env = process.env } = {}) {
  const normPlatform = normalizePlatform(platform);
  if (normPlatform === 'win32') {
    const res = run('where', [name], { env });
    return res?.status === 0;
  }
  const res = run('sh', ['-c', 'command -v "$1" >/dev/null 2>&1', '_', name], { env });
  return res?.status === 0;
}

const VALID_TIER2_VERDICTS = new Set(['PASS', 'NOT_APPLICABLE']);

export function getActiveVersionBumpAllowedFiles(stamp, head) {
  const allowed = new Set();
  if (!head) return allowed;
  for (const vb of [stamp?.review?.versionBump, stamp?.tier2?.versionBump]) {
    if (!vb) continue;
    if (vb.baseHead === head || vb.bumpedFromHead === head) {
      for (const file of vb.allowedFiles ?? []) {
        const norm = normalizePosixPath(file);
        if (norm) allowed.add(norm);
      }
    }
  }
  return allowed;
}

export function getDisallowedDirtyFiles(projectRoot, stamp, { run = defaultRun, head = null } = {}) {
  const currentHead = head ?? getHeadSha(projectRoot, run);
  const dirtyFiles = getDirtyFiles(projectRoot, run);
  const allowed = getActiveVersionBumpAllowedFiles(stamp, currentHead);
  return dirtyFiles.filter((f) => !allowed.has(f)).sort();
}

export function hasApplicableBlockingHooks(hooksConfig, eventNames, changedFiles, docsOnly) {
  const events = Array.isArray(eventNames) ? eventNames : [eventNames];
  for (const eventName of events) {
    const entries = hooksConfig?.hooks?.[eventName] ?? [];
    const matched = entries.some((hook) => {
      if (hook.type !== 'command' || hook.onFail === 'warn') return false;
      if (hook.paths?.length > 0) return matchesAnyPath(changedFiles, hook.paths);
      return !docsOnly;
    });
    if (matched) return true;
  }
  return false;
}

export function hasApplicableBlockingTier2Hooks(hooksConfig, changedFiles, docsOnly) {
  return hasApplicableBlockingHooks(hooksConfig, TIER2_HOOK_BUCKET_EVENTS, changedFiles, docsOnly);
}

export function verifyTier2HookStamp(
  projectRoot,
  hooksConfig,
  stamp,
  changedFiles,
  docsOnly,
  { run = defaultRun, tier2Validity = null } = {},
) {
  if (!hasApplicableBlockingTier2Hooks(hooksConfig, changedFiles, docsOnly)) {
    return { ok: true, required: false };
  }

  const entry = stamp?.events?.['verify:tier2'];
  if (!entry) {
    return {
      ok: false,
      required: true,
      reasonCode: 'tier2_hook_required',
      status: 'missing',
      message:
        'Applicable blocking verify:tier2 hooks exist, but no verify:tier2 hook stamp is recorded. Run run-hooks.mjs --project . --hook verify:tier2 first.',
    };
  }

  const fresh = isEventStampFresh(projectRoot, entry, { stamp, run });
  const validAcrossCleanRebase = Boolean(
    entry.status === 'passed' &&
      tier2Validity?.valid &&
      tier2Validity.reason === 'clean_rebase_since_tier2' &&
      stamp?.tier2?.head &&
      entry.head === stamp.tier2.head,
  );

  if (!fresh && !validAcrossCleanRebase) {
    return {
      ok: false,
      required: true,
      reasonCode: 'tier2_hook_required',
      status: 'stale',
      message:
        'Applicable blocking verify:tier2 hook stamp is stale for current HEAD. Run run-hooks.mjs --project . --hook verify:tier2 first.',
    };
  }

  if (entry.status === 'failed') {
    return {
      ok: false,
      required: true,
      reasonCode: 'tier2_hook_required',
      status: 'failed',
      message:
        'Applicable blocking verify:tier2 hook failed at HEAD. Fix failures and re-run run-hooks.mjs --project . --hook verify:tier2.',
    };
  }

  if (entry.status === 'unrunnable') {
    const ids = (entry.unrunnableHooks ?? []).join(', ') || 'verify:tier2';
    return {
      ok: false,
      required: true,
      reasonCode: 'tier2_hook_required',
      status: 'unrunnable',
      unrunnableHooks: entry.unrunnableHooks ?? [],
      message: `Applicable blocking verify:tier2 hooks (${ids}) are unrunnable on this host. Run run-hooks.mjs --project . --hook verify:tier2 on a supported OS before merging.`,
    };
  }

  if (entry.status !== 'passed') {
    return {
      ok: false,
      required: true,
      reasonCode: 'tier2_hook_required',
      status: String(entry.status || 'unknown'),
      message: `Applicable blocking verify:tier2 hook stamp has non-passing status "${entry.status || 'unknown'}". Run run-hooks.mjs --project . --hook verify:tier2 first.`,
    };
  }

  return { ok: true, required: true, status: 'passed' };
}

export function getMatchedTier2RequiredPaths(hooksConfig, changedFiles = []) {
  const patterns = hooksConfig?.tier2RequiredPaths;
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  return [
    ...new Set(
      changedFiles
        .map(normalizePosixPath)
        .filter((f) => f && fileMatchesPatterns(f, patterns)),
    ),
  ].sort();
}

function validateHeadBoundStamp(
  projectRoot,
  entry,
  { run = defaultRun, kind, headKey, baseRef = null, hooksConfig = null },
) {
  const currentHead = getHeadSha(projectRoot, run);
  if (!currentHead) {
    return { valid: false, reason: 'missing_git_head' };
  }

  const dirtyFiles = getDirtyFiles(projectRoot, run);
  const allowedFiles =
    entry.versionBump?.baseHead === entry.head
      ? new Set((entry.versionBump.allowedFiles ?? []).map(normalizePosixPath))
      : new Set();

  if (currentHead === entry.head) {
    const disallowedDirty = dirtyFiles.filter((f) => !allowedFiles.has(f));
    if (disallowedDirty.length > 0) {
      return { valid: false, reason: `post_${kind}_working_tree_dirty`, files: disallowedDirty };
    }
    return { valid: true, reason: 'head_matches', currentHead, [headKey]: entry.head };
  }

  const disallowedDirty = dirtyFiles.filter((f) => !allowedFiles.has(f));
  let legacyFailure = { valid: false, reason: `${kind}_head_mismatch`, currentHead, [headKey]: entry.head };

  if (entry.versionBump?.baseHead === entry.head) {
    const diffRes = run('git', ['diff', '--name-only', entry.head, currentHead], { cwd: projectRoot });
    if (diffRes?.status !== 0) {
      legacyFailure = { valid: false, reason: `${kind}_diff_failed`, currentHead, [headKey]: entry.head };
    } else {
      const committedSince = splitLines(diffRes.stdout).map(normalizePosixPath);
      const disallowedCommitted = committedSince.filter((f) => !allowedFiles.has(f));
      if (committedSince.length > 0 && disallowedCommitted.length === 0 && disallowedDirty.length === 0) {
        return { valid: true, reason: `version_bump_only_since_${kind}`, currentHead, [headKey]: entry.head };
      }
      legacyFailure = {
        valid: false,
        reason: `post_${kind}_code_changed`,
        files: [...new Set([...disallowedCommitted, ...disallowedDirty])],
      };
    }
  }

  // Clean-rebase verification (only when rebase fingerprint metadata was captured)
  if (
    entry.baseSha &&
    entry.diffPatchId &&
    Array.isArray(entry.nonVersionFiles) &&
    entry.nonVersionFiles.length > 0
  ) {
    if (disallowedDirty.length > 0) {
      return { valid: false, reason: `post_${kind}_working_tree_dirty`, files: disallowedDirty };
    }

    const effectiveBaseRef = baseRef ?? entry.baseRef ?? null;
    const currentFp = computePrDiffFingerprint(projectRoot, {
      run,
      baseRef: effectiveBaseRef,
      hooksConfig,
      stampEntry: entry,
    });

    if (currentFp && currentFp.baseSha && currentFp.baseSha !== entry.baseSha) {
      const ancestorRes = run('git', ['merge-base', '--is-ancestor', entry.baseSha, currentFp.baseSha], {
        cwd: projectRoot,
      });
      if (ancestorRes?.status !== 0) {
        return { valid: false, reason: `${kind}_head_mismatch`, currentHead, [headKey]: entry.head };
      }

      const upstreamRes = run('git', ['diff', '--name-only', entry.baseSha, currentFp.baseSha], {
        cwd: projectRoot,
      });
      if (upstreamRes?.status !== 0) {
        return { valid: false, reason: `${kind}_diff_failed`, currentHead, [headKey]: entry.head };
      }

      const versionExcluded = getVersionManagedFiles(projectRoot, { hooksConfig, stampEntry: entry });
      const entryNonVersion = [...new Set(entry.nonVersionFiles.map(normalizePosixPath))].sort();
      const entryFileSet = new Set(entryNonVersion);

      const upstreamNonVersion = splitLines(upstreamRes.stdout)
        .map(normalizePosixPath)
        .filter((f) => f && !versionExcluded.has(f));
      const overlapping = [...new Set(upstreamNonVersion.filter((f) => entryFileSet.has(f)))].sort();
      if (overlapping.length > 0) {
        return {
          valid: false,
          reason: `${kind}_rebase_overlap`,
          files: overlapping,
          currentHead,
          [headKey]: entry.head,
        };
      }

      const currentNonVersion = [...new Set(currentFp.nonVersionFiles.map(normalizePosixPath))].sort();
      const filesMatch =
        entryNonVersion.length === currentNonVersion.length &&
        entryNonVersion.every((f, idx) => f === currentNonVersion[idx]);

      if (!filesMatch || currentFp.diffPatchId !== entry.diffPatchId) {
        const currentFileSet = new Set(currentNonVersion);
        const symDiff = [
          ...entryNonVersion.filter((f) => !currentFileSet.has(f)),
          ...currentNonVersion.filter((f) => !entryFileSet.has(f)),
        ].sort();
        return {
          valid: false,
          reason: `post_${kind}_code_changed`,
          files: symDiff.length > 0 ? symDiff : currentNonVersion,
          currentHead,
          [headKey]: entry.head,
        };
      }

      return {
        valid: true,
        reason: `clean_rebase_since_${kind}`,
        currentHead,
        [headKey]: entry.head,
        baseSha: currentFp.baseSha,
      };
    }
  }

  return legacyFailure;
}

export function isReviewStampValid(projectRoot, stamp, { run = defaultRun, baseRef = null, hooksConfig = null } = {}) {
  const review = stamp?.review;
  if (!review || !review.head) {
    return { valid: false, reason: 'missing_review_stamp' };
  }
  if (review.verdict !== 'PASS') {
    const verdictLabel = String(review.verdict ?? '').trim().toLowerCase() || 'missing';
    return { valid: false, reason: `review_verdict_${verdictLabel}` };
  }
  return validateHeadBoundStamp(projectRoot, review, { run, kind: 'review', headKey: 'reviewHead', baseRef, hooksConfig });
}

export function isTier2StampValid(projectRoot, stamp, { run = defaultRun, baseRef = null, hooksConfig = null } = {}) {
  const tier2 = stamp?.tier2;
  if (!tier2 || !tier2.head) {
    return { valid: false, reason: 'missing_tier2_stamp' };
  }
  if (!VALID_TIER2_VERDICTS.has(tier2.verdict)) {
    const verdictLabel = String(tier2.verdict ?? '').trim().toLowerCase() || 'missing';
    return { valid: false, reason: `tier2_verdict_${verdictLabel}` };
  }
  const evidence = typeof tier2.evidence === 'string' ? tier2.evidence.trim() : '';
  if (!evidence) {
    return { valid: false, reason: 'missing_tier2_evidence' };
  }
  const result = validateHeadBoundStamp(projectRoot, tier2, { run, kind: 'tier2', headKey: 'tier2Head', baseRef, hooksConfig });
  return result.valid ? { ...result, verdict: tier2.verdict } : result;
}

export function isEventStampFresh(projectRoot, eventStamp, { stamp = null, run = defaultRun } = {}) {
  if (!eventStamp || !eventStamp.head) return false;
  const currentHead = getHeadSha(projectRoot, run);
  if (!currentHead) return false;

  const dirtyFiles = getDirtyFiles(projectRoot, run);
  const matchingVersionBumps = [stamp?.review?.versionBump, stamp?.tier2?.versionBump].filter(
    (vb) => vb && (vb.baseHead === eventStamp.head || vb.bumpedFromHead === eventStamp.head),
  );
  const allowedVersionFiles = getActiveVersionBumpAllowedFiles(stamp, eventStamp.head);

  if (eventStamp.head === currentHead) {
    return dirtyFiles.every((f) => allowedVersionFiles.has(f));
  }

  if (matchingVersionBumps.length === 0) {
    return false;
  }

  const diffRes = run('git', ['diff', '--name-only', eventStamp.head, currentHead], { cwd: projectRoot });
  if (diffRes?.status !== 0) return false;
  const committed = splitLines(diffRes.stdout).map(normalizePosixPath);
  return (
    committed.length > 0 &&
    committed.every((f) => allowedVersionFiles.has(f)) &&
    dirtyFiles.every((f) => allowedVersionFiles.has(f))
  );
}
