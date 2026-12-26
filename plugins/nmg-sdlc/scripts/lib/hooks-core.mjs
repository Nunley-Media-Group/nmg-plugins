import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defaultRun } from './github-rest.mjs';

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
  constructor(reasonCode, message) {
    super(message);
    this.name = 'HookConfigError';
    this.reasonCode = reasonCode;
  }
}

export function normalizePosixPath(filePath) {
  return String(filePath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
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

export function loadHooksConfig(projectRoot) {
  const configPath = path.join(projectRoot, '.agents', 'sdlc-hooks.json');
  if (!existsSync(configPath)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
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

  return {
    schemaVersion: parsed.schemaVersion ?? 1,
    builtins,
    hooks: normalizedHooks,
  };
}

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

export function resolveBaseRef(projectRoot, run = defaultRun, preferredBase = null) {
  const candidates = [preferredBase, 'origin/main', 'origin/master', 'main', 'master', 'HEAD~1'].filter(Boolean);
  for (const ref of candidates) {
    const check = run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: projectRoot });
    if (check?.status === 0) return ref;
  }
  return null;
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

function validateHeadBoundStamp(projectRoot, entry, { run = defaultRun, kind, headKey }) {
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

  if (entry.versionBump?.baseHead !== entry.head) {
    return { valid: false, reason: `${kind}_head_mismatch`, currentHead, [headKey]: entry.head };
  }

  const diffRes = run('git', ['diff', '--name-only', entry.head, currentHead], { cwd: projectRoot });
  if (diffRes?.status !== 0) {
    return { valid: false, reason: `${kind}_diff_failed`, currentHead, [headKey]: entry.head };
  }

  const committedSince = splitLines(diffRes.stdout).map(normalizePosixPath);
  const disallowedCommitted = committedSince.filter((f) => !allowedFiles.has(f));
  const disallowedDirty = dirtyFiles.filter((f) => !allowedFiles.has(f));
  if (committedSince.length === 0 || disallowedCommitted.length > 0 || disallowedDirty.length > 0) {
    return {
      valid: false,
      reason: `post_${kind}_code_changed`,
      files: [...new Set([...disallowedCommitted, ...disallowedDirty])],
    };
  }

  return { valid: true, reason: `version_bump_only_since_${kind}`, currentHead, [headKey]: entry.head };
}

export function isReviewStampValid(projectRoot, stamp, { run = defaultRun } = {}) {
  const review = stamp?.review;
  if (!review || review.verdict !== 'PASS' || !review.head) {
    return { valid: false, reason: review ? `review_verdict_${String(review.verdict ?? 'missing').toLowerCase()}` : 'missing_review_stamp' };
  }
  return validateHeadBoundStamp(projectRoot, review, { run, kind: 'review', headKey: 'reviewHead' });
}

export function isTier2StampValid(projectRoot, stamp, { run = defaultRun } = {}) {
  const tier2 = stamp?.tier2;
  if (!tier2 || !tier2.head) {
    return { valid: false, reason: 'missing_tier2_stamp' };
  }
  if (!VALID_TIER2_VERDICTS.has(tier2.verdict)) {
    return { valid: false, reason: `tier2_verdict_${String(tier2.verdict ?? 'missing').toLowerCase()}` };
  }
  const evidence = typeof tier2.evidence === 'string' ? tier2.evidence.trim() : '';
  if (!evidence) {
    return { valid: false, reason: 'missing_tier2_evidence' };
  }
  const result = validateHeadBoundStamp(projectRoot, tier2, { run, kind: 'tier2', headKey: 'tier2Head' });
  return result.valid ? { ...result, verdict: tier2.verdict } : result;
}

export function isEventStampFresh(projectRoot, eventStamp, { stamp = null, run = defaultRun } = {}) {
  if (!eventStamp || !eventStamp.head) return false;
  const currentHead = getHeadSha(projectRoot, run);
  if (!currentHead) return false;

  const dirtyFiles = getDirtyFiles(projectRoot, run);
  const versionBump = [stamp?.review?.versionBump, stamp?.tier2?.versionBump].find(
    (vb) => vb?.baseHead === eventStamp.head,
  );
  const allowedVersionFiles = versionBump
    ? new Set((versionBump.allowedFiles ?? []).map(normalizePosixPath))
    : new Set();

  if (eventStamp.head === currentHead) {
    return dirtyFiles.every((f) => allowedVersionFiles.has(f));
  }

  if (!versionBump) {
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
