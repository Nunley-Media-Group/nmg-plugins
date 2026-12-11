#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isCliEntry } from './lib/github-rest.mjs';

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

function prepareMirrorUpdate(projectRoot, mirror, currentVersion, nextVersion) {
  const fullPath = resolveSafePath(projectRoot, mirror.file);
  if (!existsSync(fullPath)) {
    throw new VersionBumpError('mirror_missing', `Declared version mirror missing: ${mirror.file}`);
  }
  const raw = readFileSync(fullPath, 'utf8');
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

  return {
    fullPath,
    content: updateTextField(raw, mirror.field, currentVersion, nextVersion, mirror.file),
  };
}

/**
 * Roll CHANGELOG.md `[Unreleased]` entries under `## [nextVersion] - YYYY-MM-DD`.
 * Preserves any bullet mentioning `(#N)`; adds `- <title> (#N)` otherwise.
 */
export function rollChangelog(changelogText, { nextVersion, date, issueNumber, title }) {
  const text = String(changelogText ?? '');
  const unreleasedRe = /^##\s+\[Unreleased\][ \t]*$/m;
  const match = unreleasedRe.exec(text);
  const heading = `## [${nextVersion}] - ${date}`;
  const fallbackBullet = `- ${String(title || `Deliver issue #${issueNumber}`).trim()} (#${issueNumber})`;

  if (!match) {
    return `# Changelog\n\n## [Unreleased]\n\n${heading}\n\n${fallbackBullet}\n`;
  }

  const bodyStart = match.index + match[0].length;
  const rest = text.slice(bodyStart);
  const nextHeadingMatch = /\n##\s+\[/.exec(rest);
  const unreleasedBody = (nextHeadingMatch ? rest.slice(0, nextHeadingMatch.index) : rest).trim();
  const tail = nextHeadingMatch ? rest.slice(nextHeadingMatch.index).replace(/^\n+/, '') : '';

  const citationRe = new RegExp(`#${issueNumber}(?!\\d)`);
  let releaseBody = unreleasedBody;
  if (!releaseBody) {
    releaseBody = fallbackBullet;
  } else if (!citationRe.test(releaseBody)) {
    releaseBody = `${releaseBody}\n${fallbackBullet}`;
  }

  const prefix = text.slice(0, match.index + match[0].length);
  return `${prefix}\n\n${heading}\n\n${releaseBody}\n${tail ? `\n${tail}` : ''}`;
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
  major = false,
  dryRun = false,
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
  const updates = mirrors.map((mirror) => prepareMirrorUpdate(projectRoot, mirror, currentVersion, nextVersion));

  const date = now().toISOString().slice(0, 10);
  const changelogPath = path.join(projectRoot, 'CHANGELOG.md');
  const changelogRaw = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : '';
  const nextChangelog = rollChangelog(changelogRaw, {
    nextVersion,
    date,
    issueNumber,
    title,
  });

  if (!dryRun) {
    writeFileSync(versionPath, `${nextVersion}\n`);
    for (const update of updates) {
      writeFileSync(update.fullPath, update.content);
    }
    writeFileSync(changelogPath, nextChangelog);
  }

  return {
    ok: true,
    bump,
    previousVersion: currentVersion,
    version: nextVersion,
    updatedFiles: ['VERSION', 'CHANGELOG.md', ...mirrors.map((mirror) => mirror.file)],
    dryRun,
  };
}

function usage() {
  return (
    'Usage: bump-version.mjs --project <dir> --issue <N> [--label <name>...] ' +
    '[--title "<title>"] [--issue-body "<text-or-path>"] [--major] [--dry-run]\n'
  );
}

export function runCli(argv, { stdout = process.stdout, stderr = process.stderr, now = () => new Date() } = {}) {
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
        major: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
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
      major: values.major,
      dryRun: values['dry-run'],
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
