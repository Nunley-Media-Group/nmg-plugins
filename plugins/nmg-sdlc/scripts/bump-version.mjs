#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildRolledChangelog } from './lib/changelog-guard.mjs';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import {
  defaultHasBinary,
  getDirtyFiles,
  getStampPath,
  isReviewStampValid,
  isTier2StampValid,
  loadHooksConfig,
  normalizePosixPath,
  readStamp,
  writeStamp,
} from './lib/hooks-core.mjs';
import { runHooks } from './run-hooks.mjs';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const MAJOR_NOTE_RE = /^\*\*Version bump\*\*:\s*major\s*$/im;
const BREAKING_RE = /\bBREAKING\b/;

export class VersionBumpError extends Error {
  constructor(reasonCode, message) {
    super(message);
    this.name = 'VersionBumpError';
    this.reasonCode = reasonCode;
  }
}

/**
 * Parse semver `X.Y.Z` into numeric parts.
 */
export function parseSemver(value) {
  const match = SEMVER_RE.exec(String(value ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/**
 * Compute next version string from current semver and bump kind.
 */
export function incrementSemver(current, kind) {
  const parsed = parseSemver(current);
  if (!parsed) throw new VersionBumpError('invalid_version', `Invalid VERSION: ${current}`);
  if (kind === 'major') return `${parsed.major + 1}.0.0`;
  if (kind === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  if (kind === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  throw new VersionBumpError('invalid_bump_kind', `Unsupported bump kind: ${kind}`);
}

/**
 * Determine bump kind from labels and explicit major signals.
 * Matrix: `bug` -> patch; `enhancement` or unmatched -> minor; major only when explicitly authorized.
 * Fails closed (`major_bump_required`) if `BREAKING` appears without explicit major approval.
 */
export function resolveBumpKind({ labels = [], title = '', issueBody = '', major = false } = {}) {
  const explicitMajor = Boolean(major) || MAJOR_NOTE_RE.test(String(issueBody ?? ''));
  const hasBreaking = BREAKING_RE.test(`${title}\n${issueBody}`);
  if (hasBreaking && !explicitMajor) {
    throw new VersionBumpError(
      'major_bump_required',
      'Issue contains BREAKING without --major or "**Version bump**: major".',
    );
  }
  if (explicitMajor) return 'major';
  const normalized = labels.map((label) => String(label ?? '').trim().toLowerCase()).filter(Boolean);
  if (normalized.includes('bug') && !normalized.includes('enhancement')) return 'patch';
  return 'minor';
}

function stripBackticks(value) {
  return String(value ?? '').trim().replace(/^`+|`+$/g, '').trim();
}

/**
 * Parse `| File | Field |` rows under `## Versioning` in AGENTS.md.
 */
export function parseVersioningMirrors(agentsMarkdown) {
  const text = String(agentsMarkdown ?? '');
  const headingMatch = /^##\s+Versioning\s*$/m.exec(text);
  if (!headingMatch) return [];
  const afterHeading = text.slice(headingMatch.index + headingMatch[0].length);
  const nextSection = /\n##\s+/.exec(afterHeading);
  const section = nextSection ? afterHeading.slice(0, nextSection.index) : afterHeading;

  const mirrors = [];
  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) continue;
    const file = stripBackticks(cells[0]);
    const field = stripBackticks(cells[1]);
    if (!file || /^[-:]+$/.test(file) || file.toLowerCase() === 'file') continue;
    if (file === 'VERSION') continue;
    mirrors.push({ file, field });
  }
  return mirrors;
}

function resolveSafePath(projectRoot, relativePath) {
  const root = path.resolve(projectRoot);
  if (path.isAbsolute(relativePath)) {
    throw new VersionBumpError('unsafe_mirror_path', `Mirror path must be relative: ${relativePath}`);
  }
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new VersionBumpError('unsafe_mirror_path', `Mirror path escapes project root: ${relativePath}`);
  }
  return resolved;
}

function readJsonDot(obj, dotPath) {
  let cursor = obj;
  for (const key of dotPath.split('.')) {
    if (!cursor || typeof cursor !== 'object' || !(key in cursor)) return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

function writeJsonDot(obj, dotPath, value) {
  const keys = dotPath.split('.');
  let cursor = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    cursor = cursor[keys[i]];
  }
  cursor[keys[keys.length - 1]] = value;
}

function updateTomlOrIniField(content, field, currentVersion, nextVersion, fileLabel) {
  const parts = field.split('.');
  const key = parts[parts.length - 1];
  const section = parts.length > 1 ? parts.slice(0, -1).join('.') : null;
  const lines = content.split(/\r?\n/);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';

  let activeSection = null;
  const matches = [];
  const keyRe = new RegExp(`^(\\s*${escapeRegExp(key)}\\s*=\\s*)(["'])${escapeRegExp(currentVersion)}\\2(.*)$`);

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      activeSection = secMatch[1].trim();
      continue;
    }
    if (section !== null && activeSection !== section) continue;
    const match = keyRe.exec(lines[i]);
    if (match) {
      matches.push({ index: i, replacement: `${match[1]}${match[2]}${nextVersion}${match[2]}${match[3]}` });
    }
  }

  if (matches.length !== 1) {
    throw new VersionBumpError(
      'mirror_mismatch',
      `Expected 1 matching "${field}" = "${currentVersion}" in ${fileLabel}, found ${matches.length}.`,
    );
  }
  lines[matches[0].index] = matches[0].replacement;
  return lines.join(eol);
}

function updateTextField(content, field, currentVersion, nextVersion, fileLabel) {
  const lines = content.split(/\r?\n/);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lineRe = new RegExp(`^(.*\\b${escapeRegExp(field)}\\b[^\\n]*?)${escapeRegExp(currentVersion)}(.*)$`);
  const matches = [];

  for (let i = 0; i < lines.length; i += 1) {
    const match = lineRe.exec(lines[i]);
    if (match) {
      matches.push({ index: i, replacement: `${match[1]}${nextVersion}${match[2]}` });
    }
  }

  if (matches.length !== 1) {
    throw new VersionBumpError(
      'mirror_mismatch',
      `Expected 1 matching "${field}" line with "${currentVersion}" in ${fileLabel}, found ${matches.length}.`,
    );
  }
  lines[matches[0].index] = matches[0].replacement;
  return lines.join(eol);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildYamlFieldMatchers(key, currentVersion) {
  const escapedKey = escapeRegExp(key);
  const escapedVer = escapeRegExp(currentVersion);
  return {
    quotedRe: new RegExp(`^(\\s*${escapedKey}:\\s*)(["'])${escapedVer}(\\+\\d+)?\\2((?:\\s+#.*|\\s*))$`),
    unquotedRe: new RegExp(`^(\\s*${escapedKey}:\\s*)${escapedVer}(\\+\\d+)?((?:\\s+#.*|\\s*))$`),
  };
}

function replaceYamlFieldLine(line, matchers, nextVersion) {
  const quoted = matchers.quotedRe.exec(line);
  if (quoted) {
    return `${quoted[1]}${quoted[2]}${nextVersion}${quoted[3] ?? ''}${quoted[2]}${quoted[4]}`;
  }
  const unquoted = matchers.unquotedRe.exec(line);
  if (unquoted) {
    return `${unquoted[1]}${nextVersion}${unquoted[2] ?? ''}${unquoted[3]}`;
  }
  return null;
}

function updateYamlField(content, field, currentVersion, nextVersion, fileLabel) {
  const key = String(field ?? '').trim();
  if (!key) {
    throw new VersionBumpError(
      'mirror_mismatch',
      `Expected non-empty YAML field name for ${fileLabel}.`,
    );
  }
  const lines = content.split(/\r?\n/);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const matchers = buildYamlFieldMatchers(key, currentVersion);
  const matches = [];

  for (let i = 0; i < lines.length; i += 1) {
    const replacement = replaceYamlFieldLine(lines[i], matchers, nextVersion);
    if (replacement !== null) {
      matches.push({ index: i, replacement });
    }
  }

  if (matches.length !== 1) {
    throw new VersionBumpError(
      'mirror_mismatch',
      `Expected 1 matching YAML "${key}" with "${currentVersion}" in ${fileLabel}, found ${matches.length}.`,
    );
  }
  lines[matches[0].index] = matches[0].replacement;
  return lines.join(eol);
}

const IGNORED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'build',
  'dist',
  '.dart_tool',
  'vendor',
  'target',
]);
const SHALLOW_MANIFEST_NAMES = new Set(['package.json', 'pubspec.yaml', 'pyproject.toml']);
const MAX_CHART_SCAN_DEPTH = 8;

function manifestMatchesVersion(fullPath, fileName, currentVersion) {
  let raw;
  try {
    raw = readFileSync(fullPath, 'utf8');
  } catch {
    return false;
  }

  if (fileName === 'package.json') {
    try {
      const parsed = JSON.parse(raw);
      return parsed?.version === currentVersion;
    } catch {
      return false;
    }
  }

  if (fileName === 'pyproject.toml') {
    const versionRe = new RegExp(`^[ \\t]*version[ \\t]*=[ \\t]*(["'])${escapeRegExp(currentVersion)}\\1[ \\t]*(?:#.*)?$`);
    return raw.split(/\r?\n/).some((line) => versionRe.test(line));
  }

  if (fileName === 'pubspec.yaml') {
    const matchers = buildYamlFieldMatchers('version', currentVersion);
    return raw.split(/\r?\n/).some((line) => replaceYamlFieldLine(line, matchers, currentVersion) !== null);
  }

  if (fileName === 'Chart.yaml') {
    const versionMatchers = buildYamlFieldMatchers('version', currentVersion);
    const appVersionMatchers = buildYamlFieldMatchers('appVersion', currentVersion);
    return raw.split(/\r?\n/).some(
      (line) =>
        replaceYamlFieldLine(line, versionMatchers, currentVersion) !== null ||
        replaceYamlFieldLine(line, appVersionMatchers, currentVersion) !== null,
    );
  }

  return false;
}

/**
 * Scan bounded standard manifest locations for undeclared files matching currentVersion.
 */
export function findUndeclaredVersionMirrors(projectRoot, currentVersion) {
  const root = path.resolve(projectRoot);
  const found = [];

  function walk(dir, depth) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
        if (depth < MAX_CHART_SCAN_DEPTH) {
          walk(fullPath, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const isShallow = depth <= 1 && SHALLOW_MANIFEST_NAMES.has(entry.name);
      const isChart = entry.name === 'Chart.yaml';
      if ((isShallow || isChart) && manifestMatchesVersion(fullPath, entry.name, currentVersion)) {
        found.push(path.relative(root, fullPath).split(path.sep).join('/'));
      }
    }
  }

  walk(root, 0);
  found.sort();
  return found;
}

function prepareMirrorUpdate(projectRoot, mirror, currentVersion, nextVersion, stagedContents) {
  const fullPath = resolveSafePath(projectRoot, mirror.file);
  if (!existsSync(fullPath)) {
    throw new VersionBumpError('mirror_missing', `Declared version mirror missing: ${mirror.file}`);
  }
  const raw = stagedContents?.has(fullPath) ? stagedContents.get(fullPath) : readFileSync(fullPath, 'utf8');
  const ext = path.extname(mirror.file).toLowerCase();

  if (ext === '.json') {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new VersionBumpError('mirror_invalid', `Invalid JSON in ${mirror.file}: ${error.message}`);
    }
    const found = readJsonDot(parsed, mirror.field);
    if (found !== currentVersion) {
      throw new VersionBumpError(
        'mirror_mismatch',
        `Mirror ${mirror.file}#${mirror.field} is "${found}" (expected "${currentVersion}").`,
      );
    }
    writeJsonDot(parsed, mirror.field, nextVersion);
    return { fullPath, content: `${JSON.stringify(parsed, null, 2)}\n` };
  }

  if (ext === '.toml' || ext === '.cfg' || ext === '.ini') {
    return {
      fullPath,
      content: updateTomlOrIniField(raw, mirror.field, currentVersion, nextVersion, mirror.file),
    };
  }

  if (ext === '.yaml' || ext === '.yml') {
    return {
      fullPath,
      content: updateYamlField(raw, mirror.field, currentVersion, nextVersion, mirror.file),
    };
  }

  return {
    fullPath,
    content: updateTextField(raw, mirror.field, currentVersion, nextVersion, mirror.file),
  };
}

/**
 * Roll CHANGELOG.md `[Unreleased]` entries under `## [nextVersion] - YYYY-MM-DD`
 * with Keep a Changelog subsections (`### Features`, `### Bug Fixes`, `### Internal`).
 * Uncurated fallbacks default safely to `### Internal`; user-facing subsections fail closed
 * on internal/technical leakage.
 */
export function rollChangelog(changelogText, options) {
  return buildRolledChangelog(changelogText, {
    ...options,
    createError: (code, message) => new VersionBumpError(code, message),
  });
}

/**
 * Perform (or dry-run) a label-driven version + mirror + CHANGELOG bump.
 */
export function bumpProjectVersion({
  projectRoot,
  issueNumber,
  labels = [],
  title = '',
  issueBody = '',
  section = '',
  entry = '',
  major = false,
  dryRun = false,
  allowNoMirrors = false,
  skipHooks = false,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
  now = () => new Date(),
} = {}) {
  const versionPath = path.join(projectRoot, 'VERSION');
  if (!existsSync(versionPath)) {
    throw new VersionBumpError('version_missing', `Missing VERSION file in ${projectRoot}`);
  }
  const currentVersion = readFileSync(versionPath, 'utf8').trim();
  const bump = resolveBumpKind({ labels, title, issueBody, major });
  const nextVersion = incrementSemver(currentVersion, bump);

  const agentsPath = path.join(projectRoot, 'AGENTS.md');
  const agentsText = existsSync(agentsPath) ? readFileSync(agentsPath, 'utf8') : '';
  const mirrors = parseVersioningMirrors(agentsText);
  if (mirrors.length === 0 && !allowNoMirrors) {
    const detected = findUndeclaredVersionMirrors(projectRoot, currentVersion);
    if (detected.length > 0) {
      throw new VersionBumpError(
        'undeclared_mirrors',
        `No ## Versioning mirrors declared in AGENTS.md, but matching version ${currentVersion} was found in: ${detected.join(', ')}. Declare them in AGENTS.md ## Versioning or pass --allow-no-mirrors.`,
      );
    }
  }
  const stagedUpdates = new Map();
  for (const mirror of mirrors) {
    const update = prepareMirrorUpdate(projectRoot, mirror, currentVersion, nextVersion, stagedUpdates);
    stagedUpdates.set(update.fullPath, update.content);
  }

  const date = now().toISOString().slice(0, 10);
  const changelogPath = path.join(projectRoot, 'CHANGELOG.md');
  const changelogRaw = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
  const nextChangelog = rollChangelog(changelogRaw, {
    nextVersion,
    date,
    issueNumber,
    title,
    section,
    entry,
  });

  const uniqueMirrorFiles = [...new Set(mirrors.map((mirror) => mirror.file))];
  const hookEnv = {
    NMG_SDLC_PREVIOUS_VERSION: currentVersion,
    NMG_SDLC_NEXT_VERSION: nextVersion,
    NMG_SDLC_BUMP_KIND: bump,
    NMG_SDLC_ISSUE: String(issueNumber),
  };

  let beforeVersionHook = null;
  let afterVersionHook = null;
  let hooksConfig = null;
  let stampPath = null;
  let hadValidReview = false;
  let hadValidTier2 = false;
  let preDirty = new Set();

  if (!dryRun) {
    stampPath = getStampPath(projectRoot, run);
    if (stampPath) {
      const existingStamp = readStamp(stampPath);
      hadValidReview = isReviewStampValid(projectRoot, existingStamp, { run }).valid;
      hadValidTier2 = isTier2StampValid(projectRoot, existingStamp, { run }).valid;
      if (hadValidReview || hadValidTier2) {
        preDirty = new Set(getDirtyFiles(projectRoot, run));
      }
    }

    if (!skipHooks) {
      hooksConfig = loadHooksConfig(projectRoot);
      if (hooksConfig?.hooks?.['before:version']?.length) {
        beforeVersionHook = runHooks({
          projectRoot,
          event: 'before:version',
          run,
          env,
          platform,
          now,
          hasBinary,
          extraEnv: hookEnv,
        });
        if (!beforeVersionHook.ok) {
          throw new VersionBumpError(
            'before_version_hook_failed',
            `before:version hook failed (${beforeVersionHook.status}): ${beforeVersionHook.diagnostics.map((d) => d.remediation || d.id).join('; ')}`,
          );
        }
      }
    }

    const rollbackSnapshots = [
      { filePath: versionPath, existed: true, content: readFileSync(versionPath, 'utf8') },
      { filePath: changelogPath, existed: existsSync(changelogPath), content: changelogRaw },
      ...[...stagedUpdates.keys()].map((fullPath) => ({
        filePath: fullPath,
        existed: true,
        content: readFileSync(fullPath, 'utf8'),
      })),
    ];

    const rollbackVersionWrites = () => {
      for (const snap of rollbackSnapshots) {
        if (snap.existed) {
          writeFileSync(snap.filePath, snap.content);
        } else if (existsSync(snap.filePath)) {
          unlinkSync(snap.filePath);
        }
      }
    };

    writeFileSync(versionPath, `${nextVersion}\n`);
    for (const [fullPath, content] of stagedUpdates) {
      writeFileSync(fullPath, content);
    }
    writeFileSync(changelogPath, nextChangelog);

    if (!skipHooks && hooksConfig?.hooks?.['after:version']?.length) {
      try {
        afterVersionHook = runHooks({
          projectRoot,
          event: 'after:version',
          run,
          env,
          platform,
          now,
          hasBinary,
          extraEnv: hookEnv,
        });
      } catch (error) {
        rollbackVersionWrites();
        throw error;
      }
      if (!afterVersionHook.ok) {
        rollbackVersionWrites();
        throw new VersionBumpError(
          'after_version_hook_failed',
          `after:version hook failed (${afterVersionHook.status}): ${afterVersionHook.diagnostics.map((d) => d.remediation || d.id).join('; ')}`,
        );
      }
    }

    if ((hadValidReview || hadValidTier2) && stampPath) {
      const afterDirty = getDirtyFiles(projectRoot, run);
      const newlyDirtyFromHooks = afterDirty.filter((f) => !preDirty.has(f));
      const declaredOutputs = (hooksConfig?.hooks?.['after:version'] ?? []).flatMap((h) => h.outputs ?? []);
      const allowedFiles = [
        ...new Set(
          ['VERSION', 'CHANGELOG.md', ...uniqueMirrorFiles, ...declaredOutputs, ...newlyDirtyFromHooks].map(
            normalizePosixPath,
          ),
        ),
      ];
      const latestStamp = readStamp(stampPath);
      const bumpedAt = now().toISOString();
      let updated = false;
      const attachVersionBump = (entry) => {
        const existingAllowed =
          entry.versionBump?.baseHead === entry.head
            ? (entry.versionBump.allowedFiles ?? []).map(normalizePosixPath)
            : [];
        entry.versionBump = {
          baseHead: entry.head,
          allowedFiles: [...new Set([...existingAllowed, ...allowedFiles])],
          bumpedAt,
        };
        updated = true;
      };
      if (hadValidReview && latestStamp?.review?.head) {
        attachVersionBump(latestStamp.review);
      }
      if (hadValidTier2 && latestStamp?.tier2?.head) {
        attachVersionBump(latestStamp.tier2);
      }
      if (updated) {
        writeStamp(stampPath, latestStamp);
      }
    }
  }

  return {
    ok: true,
    bump,
    previousVersion: currentVersion,
    version: nextVersion,
    updatedFiles: ['VERSION', 'CHANGELOG.md', ...uniqueMirrorFiles],
    dryRun,
    hooks: {
      skipped: dryRun || skipHooks,
      beforeVersion: beforeVersionHook ? { status: beforeVersionHook.status, exitCode: beforeVersionHook.exitCode } : null,
      afterVersion: afterVersionHook ? { status: afterVersionHook.status, exitCode: afterVersionHook.exitCode } : null,
    },
  };
}

function usage() {
  return (
    'Usage: bump-version.mjs --project <dir> --issue <N> [--label <name>...] ' +
    '[--title "<title>"] [--issue-body "<text-or-path>"] ' +
    '[--section <features|fixes|internal>] [--entry "<user-facing-note>"] ' +
    '[--major] [--dry-run] [--allow-no-mirrors] [--skip-hooks]\n'
  );
}

export function runCli(
  argv,
  {
    stdout = process.stdout,
    stderr = process.stderr,
    now = () => new Date(),
    run = defaultRun,
    env = process.env,
    platform = process.platform,
    hasBinary = defaultHasBinary,
  } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' },
        issue: { type: 'string' },
        label: { type: 'string', multiple: true, default: [] },
        title: { type: 'string', default: '' },
        'issue-body': { type: 'string', default: '' },
        section: { type: 'string', default: '' },
        entry: { type: 'string', default: '' },
        major: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        'allow-no-mirrors': { type: 'boolean', default: false },
        'skip-hooks': { type: 'boolean', default: false },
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
  if (!values.project || !/^[1-9]\d*$/.test(String(values.issue ?? ''))) {
    stderr.write(`Argument error: --project and positive integer --issue are required\n${usage()}`);
    return 2;
  }

  let issueBody = values['issue-body'] ?? '';
  if (issueBody && existsSync(issueBody)) {
    issueBody = readFileSync(issueBody, 'utf8');
  }

  try {
    const result = bumpProjectVersion({
      projectRoot: values.project,
      issueNumber: Number(values.issue),
      labels: values.label,
      title: values.title,
      issueBody,
      section: values.section,
      entry: values.entry,
      major: values.major,
      dryRun: values['dry-run'],
      allowNoMirrors: values['allow-no-mirrors'],
      skipHooks: values['skip-hooks'],
      run,
      env,
      platform,
      hasBinary,
      now,
    });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    const reasonCode = error instanceof VersionBumpError ? error.reasonCode : 'version_bump_failed';
    stdout.write(`${JSON.stringify({ ok: false, reasonCode, message: String(error.message ?? error) })}\n`);
    return reasonCode === 'major_bump_required' ? 2 : 1;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
