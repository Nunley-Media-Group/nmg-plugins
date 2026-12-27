import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { defaultRun } from './github-rest.mjs';
import { fileMatchesPatterns, isDocsOrAssetFile, normalizePosixPath } from './hooks-core.mjs';

export const BUILTIN_CHECK_IDS = [
  'skipped-tests',
  'blind-suppressions',
  'file-bloat',
  'hardcoded-secrets',
];

const DEFAULT_MAX_FILE_LINES = 800;
const DEFAULT_MAX_ADDED_LINES = 600;
const MAX_INSPECT_FILE_BYTES = 1024 * 1024;

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|spec|e2e|integration_test)\/|\.(?:test|spec)\.[^/]+$|_test\.[^/]+$/i;
const GENERATED_FILE_RE = /\.(?:g|freezed|gr|pb|generated)\.[^/]+$/i;
const LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
  'pubspec.lock',
  'poetry.lock',
  'podfile.lock',
  'gemfile.lock',
]);

const SKIPPED_TEST_PATTERNS = [
  /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/,
  /\b(?:xit|xtest|xdescribe)\s*\(/,
  /\btest\s*\([^)]*,\s*\{\s*skip\s*:\s*(?:true|['"])/,
  /^\s*@(?:pytest\.mark\.skip(?:if)?|unittest\.skip(?:If|Unless)?)\b/,
  /\bpytest\.skip\s*\(/,
  /,\s*skip\s*:\s*(?:true|['"])/,
  /\bt\.Skip(?:f|Now)?\s*\(/,
  /^\s*#\[ignore(?:\s*=|\s*\])/,
  /^\s*@(?:Disabled|Ignore)\b/,
];

const SUPPRESSION_COMMENT_RE = new RegExp(
  [
    '(?:\\/\\/|\\/\\*)\\s*(?:eslint-' + 'disable(?:-next-line|-line)?|@ts-(?:ignore|nocheck|expect-error)|nolint|ignore:|ignore_for_file:)',
    '#\\s*(?:no' + 'qa|type:\\s*ignore)',
    '#!?\\[allow\\(warnings\\)\\]',
  ].join('|'),
);

const SUPPRESSION_JUSTIFICATION_RE =
  /(?:--\s+\S|\bbecause\s+\S|\breason\s*:\s*\S|(?:noqa|type:\s*ignore)(?::\s*[A-Z0-9_, ]+|\[[^\]]+\])\s+#\s+\S)/i;

const SECRET_PATTERNS = [
  { label: 'AWS key', regex: new RegExp(`\\b(?:${['AK', 'IA'].join('')}|${['AS', 'IA'].join('')})[0-9A-Z]{16}\\b`) },
  { label: 'GitHub token', regex: new RegExp(`\\b(?:${['gh', 'p_'].join('')}|${['gh', 'o_'].join('')}|${['gh', 'u_'].join('')}|${['gh', 's_'].join('')}|${['gh', 'r_'].join('')}|${['github', '_pat_'].join('')})[A-Za-z0-9_]{20,}\\b`) },
  { label: 'PEM private key', regex: new RegExp(`-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?${['PRIVATE', 'KEY'].join(' ')}-----`) },
  { label: 'Stripe live key', regex: new RegExp(`\\b${['sk', 'live'].join('_')}_[0-9a-zA-Z]{16,}\\b`) },
  { label: 'Slack token', regex: new RegExp(`\\b${['xo', 'x'].join('')}[baprs]-[0-9A-Za-z-]{10,}\\b`) },
  { label: 'AI API key', regex: new RegExp(`\\b${['sk', 'proj'].join('-')}-[A-Za-z0-9_-]{20,}\\b|\\b${['sk', 'ant-api'].join('-')}\\d*-[A-Za-z0-9_-]{20,}\\b`) },
];

const PLACEHOLDER_RE = /(?:EXAMPLE|DUMMY|REDACTED|YOUR_|PLACEHOLDER|00000000)/i;

export function parseUnifiedDiff(diffText) {
  const addedLines = [];
  const fileStats = new Map();
  let currentFile = null;
  let newLineNum = 0;
  let inFileHeader = false;

  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      inFileHeader = true;
      currentFile = null;
      continue;
    }

    if ((inFileHeader || !currentFile) && line.startsWith('--- ')) {
      inFileHeader = true;
      continue;
    }

    if (inFileHeader && line.startsWith('+++ ')) {
      inFileHeader = false;
      const rawPath = line.slice(4).trim();
      if (rawPath === '/dev/null') {
        currentFile = null;
      } else {
        currentFile = normalizePosixPath(rawPath.replace(/^b\//, ''));
        if (!fileStats.has(currentFile)) {
          fileStats.set(currentFile, { added: 0, removed: 0 });
        }
      }
      continue;
    }

    if (line.startsWith('@@ ')) {
      inFileHeader = false;
      const hunkMatch = /\+(\d+)(?:,\d+)?/.exec(line);
      newLineNum = hunkMatch ? Number(hunkMatch[1]) : 1;
      continue;
    }

    if (inFileHeader || !currentFile) continue;

    if (line.startsWith('+')) {
      const stats = fileStats.get(currentFile);
      stats.added += 1;
      addedLines.push({ file: currentFile, line: newLineNum, text: line.slice(1) });
      newLineNum += 1;
    } else if (line.startsWith('-')) {
      const stats = fileStats.get(currentFile);
      stats.removed += 1;
    } else if (line.startsWith(' ')) {
      newLineNum += 1;
    }
  }

  return { addedLines, fileStats };
}

function collectDiffInputs(projectRoot, baseRef, run) {
  const diffCommands = [];
  let usedMergeBase = false;
  if (baseRef) {
    const mergeBaseRes = run('git', ['merge-base', baseRef, 'HEAD'], { cwd: projectRoot });
    const mergeBaseSha = String(mergeBaseRes?.stdout ?? '').trim();
    if (mergeBaseRes?.status === 0 && /^[0-9a-f]{7,64}$/i.test(mergeBaseSha)) {
      diffCommands.push(['diff', '-U0', mergeBaseSha]);
      usedMergeBase = true;
    } else {
      diffCommands.push(['diff', '-U0', `${baseRef}...HEAD`]);
    }
  } else {
    diffCommands.push(['diff-tree', '-p', '-U0', '--root', 'HEAD']);
  }
  if (!usedMergeBase) {
    diffCommands.push(['diff', '-U0']);
    diffCommands.push(['diff', '-U0', '--cached']);
  }

  const addedLines = [];
  const fileStats = new Map();

  for (const args of diffCommands) {
    const res = run('git', args, { cwd: projectRoot });
    if (res?.status !== 0 || !res.stdout) continue;
    const parsed = parseUnifiedDiff(res.stdout);
    for (const line of parsed.addedLines) {
      addedLines.push(line);
    }
    for (const [file, stat] of parsed.fileStats.entries()) {
      const existing = fileStats.get(file) ?? { added: 0, removed: 0 };
      fileStats.set(file, {
        added: existing.added + stat.added,
        removed: existing.removed + stat.removed,
      });
    }
  }

  const untrackedRes = run('git', ['ls-files', '--others', '--exclude-standard'], { cwd: projectRoot });
  if (untrackedRes?.status === 0 && untrackedRes.stdout) {
    for (const rawFile of untrackedRes.stdout.split(/\r?\n/)) {
      const relFile = normalizePosixPath(rawFile.trim());
      if (!relFile) continue;
      const fullPath = path.join(projectRoot, relFile);
      if (!existsSync(fullPath)) continue;
      try {
        const stat = statSync(fullPath);
        if (!stat.isFile() || stat.size > MAX_INSPECT_FILE_BYTES) continue;
        const buf = readFileSync(fullPath);
        if (buf.includes(0)) continue;
        const lines = buf.toString('utf8').split(/\r?\n/);
        const prev = fileStats.get(relFile) ?? { added: 0, removed: 0 };
        fileStats.set(relFile, { added: prev.added + lines.length, removed: prev.removed });
        for (let i = 0; i < lines.length; i += 1) {
          addedLines.push({ file: relFile, line: i + 1, text: lines[i] });
        }
      } catch {
        // Ignore unreadable untracked entries
      }
    }
  }

  return { addedLines, fileStats };
}

function isProductionBloatCandidate(filePath) {
  const norm = normalizePosixPath(filePath);
  const base = path.posix.basename(norm).toLowerCase();
  if (isDocsOrAssetFile(norm)) return false;
  if (base === 'changelog.md' || base.endsWith('.json') || base.endsWith('.lock')) return false;
  if (LOCKFILE_BASENAMES.has(base)) return false;
  if (TEST_FILE_RE.test(norm) || GENERATED_FILE_RE.test(norm)) return false;
  return true;
}

function countFileLines(projectRoot, relPath) {
  const fullPath = path.join(projectRoot, relPath);
  if (!existsSync(fullPath)) return 0;
  try {
    const stat = statSync(fullPath);
    if (!stat.isFile() || stat.size > MAX_INSPECT_FILE_BYTES) return 0;
    const raw = readFileSync(fullPath, 'utf8');
    return raw.split(/\r?\n/).length;
  } catch {
    return 0;
  }
}

export function runDiffHygiene({
  projectRoot,
  baseRef = null,
  builtinsConfig = true,
  fileBloatIgnorePaths = [],
  run = defaultRun,
} = {}) {
  if (builtinsConfig === false) {
    return { ok: true, skipped: true, reason: 'builtins_disabled', checks: [] };
  }

  const disabled = new Set(
    Array.isArray(builtinsConfig?.disable) ? builtinsConfig.disable.map((id) => String(id).trim()) : [],
  );
  const bloatIgnorePatterns = Array.isArray(fileBloatIgnorePaths)
    ? fileBloatIgnorePaths
        .map((p) => String(p ?? '').trim())
        .filter((p) => p && (!p.startsWith('!') || p.slice(1).trim().length > 0))
    : [];
  const hasPositiveBloatIgnore = bloatIgnorePatterns.some((p) => !p.startsWith('!'));
  const maxFileLines =
    typeof builtinsConfig?.maxFileLines === 'number' && builtinsConfig.maxFileLines > 0
      ? builtinsConfig.maxFileLines
      : DEFAULT_MAX_FILE_LINES;
  const maxAddedLines =
    typeof builtinsConfig?.maxAddedLines === 'number' && builtinsConfig.maxAddedLines > 0
      ? builtinsConfig.maxAddedLines
      : DEFAULT_MAX_ADDED_LINES;

  const { addedLines, fileStats } = collectDiffInputs(projectRoot, baseRef, run);

  const findingsByCheck = new Map(BUILTIN_CHECK_IDS.map((id) => [id, []]));

  for (const entry of addedLines) {
    if (isDocsOrAssetFile(entry.file)) continue;

    if (!disabled.has('skipped-tests') && SKIPPED_TEST_PATTERNS.some((re) => re.test(entry.text))) {
      findingsByCheck.get('skipped-tests').push({
        check: 'skipped-tests',
        file: entry.file,
        line: entry.line,
        message: `Newly added skipped/disabled test detected: ${entry.text.trim().slice(0, 120)}`,
        remediation: 'Fix or remove the skipped test instead of skipping assertions.',
      });
    }

    if (
      !disabled.has('blind-suppressions') &&
      SUPPRESSION_COMMENT_RE.test(entry.text) &&
      !SUPPRESSION_JUSTIFICATION_RE.test(entry.text)
    ) {
      findingsByCheck.get('blind-suppressions').push({
        check: 'blind-suppressions',
        file: entry.file,
        line: entry.line,
        message: `Unjustified lint/type/analyzer suppression added: ${entry.text.trim().slice(0, 120)}`,
        remediation: 'Fix the underlying diagnostic or append an inline justification (e.g. "-- reason").',
      });
    }

    if (!disabled.has('hardcoded-secrets') && !PLACEHOLDER_RE.test(entry.text)) {
      for (const secretPattern of SECRET_PATTERNS) {
        if (secretPattern.regex.test(entry.text)) {
          findingsByCheck.get('hardcoded-secrets').push({
            check: 'hardcoded-secrets',
            file: entry.file,
            line: entry.line,
            message: `Potential hardcoded ${secretPattern.label} detected in diff.`,
            remediation: 'Move credentials to environment variables or a secret manager and rotate if real.',
          });
          break;
        }
      }
    }
  }

  if (!disabled.has('file-bloat')) {
    for (const [file, stat] of fileStats.entries()) {
      if (!isProductionBloatCandidate(file)) continue;
      if (hasPositiveBloatIgnore && fileMatchesPatterns(file, bloatIgnorePatterns)) continue;
      if (stat.added > maxAddedLines) {
        findingsByCheck.get('file-bloat').push({
          check: 'file-bloat',
          file,
          line: 1,
          message: `Extreme diff growth: +${stat.added} lines added to single production file ${file} (limit ${maxAddedLines}).`,
          remediation: 'Decompose new responsibilities into focused modules per SOLID/SRP.',
        });
        continue;
      }
      if (stat.added > stat.removed) {
        const totalLines = countFileLines(projectRoot, file);
        if (totalLines > maxFileLines) {
          findingsByCheck.get('file-bloat').push({
            check: 'file-bloat',
            file,
            line: totalLines,
            message: `Production file bloat: ${file} grew (+${stat.added}/-${stat.removed}) to ${totalLines} lines (limit ${maxFileLines}).`,
            remediation: 'Extract cohesive helpers/modules instead of expanding an oversized file.',
          });
        }
      }
    }
  }

  const checks = BUILTIN_CHECK_IDS.map((id) => {
    if (disabled.has(id)) {
      return { id, status: 'disabled', findings: [] };
    }
    const findings = findingsByCheck.get(id);
    return {
      id,
      status: findings.length > 0 ? 'failed' : 'passed',
      findings,
    };
  });

  const ok = checks.every((c) => c.status !== 'failed');
  return { ok, skipped: false, checks };
}
