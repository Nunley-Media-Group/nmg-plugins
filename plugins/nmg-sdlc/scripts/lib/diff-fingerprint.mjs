import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultRun } from './github-rest.mjs';

export function normalizePosixPath(filePath) {
  return String(filePath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/');
}

function splitLines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function resolveBaseRef(projectRoot, run = defaultRun, preferredBase = null) {
  const candidates = [preferredBase, 'origin/main', 'origin/master', 'main', 'master', 'HEAD~1'].filter(Boolean);
  for (const ref of candidates) {
    const check = run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: projectRoot });
    if (check?.status === 0) return ref;
  }
  return null;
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

export function getVersionManagedFiles(projectRoot, { hooksConfig = null, stampEntry = null } = {}) {
  const managed = new Set(['VERSION', 'CHANGELOG.md']);
  const agentsPath = path.join(projectRoot, 'AGENTS.md');
  if (existsSync(agentsPath)) {
    try {
      const agentsText = readFileSync(agentsPath, 'utf8');
      for (const mirror of parseVersioningMirrors(agentsText)) {
        const norm = normalizePosixPath(mirror.file);
        if (norm) managed.add(norm);
      }
    } catch {
      // Ignore unreadable AGENTS.md
    }
  }

  for (const hook of hooksConfig?.hooks?.['after:version'] ?? []) {
    for (const out of hook.outputs ?? []) {
      const norm = normalizePosixPath(out);
      if (norm) managed.add(norm);
    }
  }

  for (const file of stampEntry?.versionBump?.allowedFiles ?? []) {
    const norm = normalizePosixPath(file);
    if (norm) managed.add(norm);
  }

  return managed;
}

function unquoteDiffPath(raw) {
  let s = String(raw ?? '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1);
  }
  return s;
}

function stripDiffSidePrefix(raw, side) {
  const unquoted = unquoteDiffPath(raw);
  if (!unquoted || unquoted === '/dev/null') return null;
  if (unquoted.startsWith(`${side}/`)) return normalizePosixPath(unquoted.slice(2));
  return normalizePosixPath(unquoted);
}

export function computeNormalizedDiffHash(diffText, excludedFiles = new Set()) {
  const excluded =
    excludedFiles instanceof Set
      ? new Set([...excludedFiles].map(normalizePosixPath))
      : new Set([...(excludedFiles ?? [])].map(normalizePosixPath));

  const lines = String(diffText ?? '').split(/\r?\n/);
  const rawSections = [];
  let current = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) rawSections.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) rawSections.push(current);

  const kept = [];
  for (const sectionLines of rawSections) {
    let pathA = null;
    let pathB = null;
    let isBinary = false;

    const headerLine = sectionLines[0] ?? '';
    const gitMatch = /^diff --git ("[^"]+"|\S+)\s+("[^"]+"|\S+)$/.exec(headerLine);
    if (gitMatch) {
      pathA = stripDiffSidePrefix(gitMatch[1], 'a');
      pathB = stripDiffSidePrefix(gitMatch[2], 'b');
    }

    for (let i = 1; i < sectionLines.length; i += 1) {
      const line = sectionLines[i];
      if (line.startsWith('@@ ')) break;
      if (line.startsWith('rename from ')) {
        pathA = normalizePosixPath(unquoteDiffPath(line.slice('rename from '.length)));
      } else if (line.startsWith('rename to ')) {
        pathB = normalizePosixPath(unquoteDiffPath(line.slice('rename to '.length)));
      } else if (line.startsWith('--- ')) {
        pathA = stripDiffSidePrefix(line.slice(4), 'a');
      } else if (line.startsWith('+++ ')) {
        pathB = stripDiffSidePrefix(line.slice(4), 'b');
      } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        isBinary = true;
      }
    }

    // Check binary markers anywhere in hunkless binary diffs
    if (!isBinary) {
      for (const line of sectionLines) {
        if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
          isBinary = true;
          break;
        }
      }
    }

    const nonNullPaths = [pathA, pathB].filter(Boolean);
    if (nonNullPaths.length > 0 && nonNullPaths.every((p) => excluded.has(p))) {
      continue;
    }

    const normalizedLines = [];
    for (const line of sectionLines) {
      if (!isBinary && line.startsWith('index ')) {
        continue;
      }
      if (!isBinary && line.startsWith('@@ ')) {
        const secondAt = line.indexOf('@@', 3);
        if (secondAt !== -1) {
          normalizedLines.push(line.slice(0, secondAt + 2));
          continue;
        }
      }
      normalizedLines.push(line);
    }

    kept.push({
      key: `${pathB || pathA || ''}\0${pathA || ''}`,
      content: normalizedLines.join('\n'),
    });
  }

  kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const canonical = kept.map((s) => s.content).join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

export function resolveBaseSha(projectRoot, baseRef, run = defaultRun) {
  if (!baseRef) return null;
  const mergeBase = run('git', ['merge-base', baseRef, 'HEAD'], { cwd: projectRoot });
  if (mergeBase?.status === 0) {
    const sha = String(mergeBase.stdout ?? '').trim();
    if (sha) return sha;
  }
  const verify = run('git', ['rev-parse', '--verify', '--quiet', baseRef], { cwd: projectRoot });
  if (verify?.status === 0) {
    const sha = String(verify.stdout ?? '').trim();
    if (sha) return sha;
  }
  return null;
}

export function computePrDiffFingerprint(
  projectRoot,
  { run = defaultRun, baseRef = null, hooksConfig = null, stampEntry = null } = {},
) {
  const resolvedBase = baseRef ?? resolveBaseRef(projectRoot, run);
  if (!resolvedBase) return null;
  const baseSha = resolveBaseSha(projectRoot, resolvedBase, run);
  if (!baseSha) return null;

  const versionExcluded = getVersionManagedFiles(projectRoot, { hooksConfig, stampEntry });
  const filesRes = run('git', ['diff', '--name-only', `${resolvedBase}...HEAD`], { cwd: projectRoot });
  if (filesRes?.status !== 0) return null;
  const nonVersionFiles = [
    ...new Set(
      splitLines(filesRes.stdout)
        .map(normalizePosixPath)
        .filter((f) => f && !versionExcluded.has(f)),
    ),
  ].sort();

  const diffRes = run('git', ['diff', '-U0', `${resolvedBase}...HEAD`], { cwd: projectRoot });
  if (diffRes?.status !== 0) return null;
  const diffPatchId = computeNormalizedDiffHash(diffRes.stdout, versionExcluded);

  return {
    baseRef: resolvedBase,
    baseSha,
    diffPatchId,
    nonVersionFiles,
  };
}
