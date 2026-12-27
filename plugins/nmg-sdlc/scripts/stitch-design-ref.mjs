#!/usr/bin/env node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultRun, ghRestJson, isCliEntry, resolveRepository } from './lib/github-rest.mjs';
import { defaultHasBinary } from './lib/hooks-core.mjs';
import {
  AUTH_ERROR_CODES,
  DEFAULT_TIMEOUT_SEC,
  StitchDesignRefError,
  fetchCanvasProject,
  fetchClassicProject,
  probeStitchCli,
  runStitchJson,
} from './lib/stitch-fetch.mjs';
import {
  normalizeRelativePosix,
  parseStitchDesignReference,
  resolveSafeScratchPath,
} from './lib/stitch-parser.mjs';

export { StitchDesignRefError, probeStitchCli };

const DEFAULT_LOCAL_DESIGN_MD_CANDIDATES = ['DESIGN.md', 'docs/DESIGN.md', '.stitch/DESIGN.md'];
const DEFAULT_LOCAL_SNAPSHOT_CANDIDATES = ['.stitch/captured-dom.html', '.stitch/verify-capture.png'];

/**
 * Discover any committed local DESIGN.md or Stitch snapshot files inside projectRoot safely.
 */
export function findLocalDesignArtifacts(projectRoot, designMdHint = null) {
  const root = path.resolve(projectRoot);
  const designMd = [];
  const snapshots = [];

  const designCandidates = [];
  if (designMdHint) designCandidates.push(normalizeRelativePosix(designMdHint));
  for (const rel of DEFAULT_LOCAL_DESIGN_MD_CANDIDATES) {
    if (!designCandidates.includes(rel)) designCandidates.push(rel);
  }

  for (const rel of designCandidates) {
    try {
      const full = resolveSafeScratchPath(root, rel);
      if (existsSync(full) && statSync(full).isFile()) {
        const normalized = normalizeRelativePosix(path.relative(root, full));
        if (!designMd.includes(normalized)) designMd.push(normalized);
      }
    } catch {
      // Ignore unsafe or unreadable hint paths
    }
  }

  for (const rel of DEFAULT_LOCAL_SNAPSHOT_CANDIDATES) {
    try {
      const full = resolveSafeScratchPath(root, rel);
      if (existsSync(full) && statSync(full).isFile()) snapshots.push(rel);
    } catch {
      // Ignore invalid paths
    }
  }

  return { designMd, snapshots };
}

function buildAuthFallbackResult({ status, reason, warning, remediation, parsed, localFallback, warnings }) {
  return {
    ok: true,
    exitCode: 0,
    status,
    hasDesignRef: true,
    fallback: 'warn_only',
    reason,
    warning,
    remediation,
    parsed,
    localFallback,
    outDir: null,
    projects: [],
    warnings,
  };
}

/**
 * Parse Design Reference from an issue body and fetch Stitch Canvas/classic artifacts into scratch storage.
 */
export function resolveStitchDesignReference({
  issueBody,
  issueNumber = null,
  projectRoot = '.',
  outDir = null,
  parseOnly = false,
  timeoutSec = DEFAULT_TIMEOUT_SEC,
  run = defaultRun,
  env = process.env,
  platform = process.platform,
  hasBinary = defaultHasBinary,
  tmpdir = osTmpdir,
} = {}) {
  const parsed = parseStitchDesignReference(issueBody);
  const resolvedRoot = path.resolve(projectRoot);
  const localFallback = findLocalDesignArtifacts(resolvedRoot, parsed.designMdHint);

  if (!parsed.hasDesignRef) {
    return {
      ok: true,
      exitCode: 0,
      status: 'no_design_ref',
      hasDesignRef: false,
      parsed,
      localFallback,
      outDir: null,
      projects: [],
      warnings: [],
    };
  }

  if (parsed.projects.length === 0) {
    return {
      ok: true,
      exitCode: 0,
      status: 'local_only',
      hasDesignRef: true,
      parsed,
      localFallback,
      outDir: null,
      projects: [],
      warnings:
        localFallback.designMd.length === 0
          ? ['Issue includes ## Design Reference without a Stitch project ID and no local DESIGN.md was found.']
          : [],
    };
  }

  if (parseOnly) {
    return {
      ok: true,
      exitCode: 0,
      status: 'parsed_only',
      hasDesignRef: true,
      parsed,
      localFallback,
      outDir: null,
      projects: [],
      warnings: [],
    };
  }

  const timeoutMs = Math.max(1, Number(timeoutSec) || DEFAULT_TIMEOUT_SEC) * 1000;
  const cliStatus = probeStitchCli({ run, env, platform, cwd: resolvedRoot, hasBinary, timeoutMs });

  if (!cliStatus.available) {
    const localNote =
      localFallback.designMd.length > 0
        ? ` Local fallback available: ${localFallback.designMd.join(', ')}.`
        : ' No committed local DESIGN.md fallback found.';
    return buildAuthFallbackResult({
      status: cliStatus.status,
      reason: cliStatus.reason,
      warning: `Stitch CLI is ${cliStatus.status} (${cliStatus.reason}); live Stitch mockup verification was skipped.${localNote} Record this warning in the PR Verification Summary; auto-merge remains allowed when Tier 1, review, and non-Stitch Tier 2 pass.`,
      remediation: cliStatus.remediation,
      parsed,
      localFallback,
      warnings: [cliStatus.remediation],
    });
  }

  let resolvedOutDir;
  try {
    if (outDir) {
      resolvedOutDir = path.resolve(outDir);
      mkdirSync(resolvedOutDir, { recursive: true });
    } else {
      resolvedOutDir = mkdtempSync(path.join(tmpdir(), 'nmg-sdlc-stitch-'));
    }
  } catch (error) {
    return {
      ok: false,
      exitCode: 1,
      status: 'fetch_error',
      hasDesignRef: true,
      reason: 'out_dir_error',
      error: `Failed to prepare Stitch scratch directory: ${error.message}`,
      remediation: 'Pass a writable --out-dir path outside the repository working tree.',
      parsed,
      localFallback,
      outDir: null,
      projects: [],
      warnings: [],
    };
  }

  const ctx = {
    run,
    env,
    cwd: resolvedRoot,
    timeoutMs,
    issueNumber: Number.isSafeInteger(issueNumber) && issueNumber > 0 ? issueNumber : null,
  };
  const fetchedProjects = [];
  const warnings = [];

  for (const projectRef of parsed.projects) {
    const projRes = runStitchJson(['get', 'project', projectRef.projectId, '--json'], ctx);
    if (!projRes.ok) {
      if (AUTH_ERROR_CODES.has(projRes.code)) {
        return buildAuthFallbackResult({
          status: 'unauthenticated',
          reason: projRes.code.toLowerCase(),
          warning: `Stitch authentication rejected (${projRes.code}); live Stitch mockup fetch skipped. Record this warning in the PR Verification Summary.`,
          remediation: projRes.remediation || 'Run `stitch login` to refresh Stitch credentials.',
          parsed,
          localFallback,
          warnings: [projRes.message],
        });
      }
      return {
        ok: false,
        exitCode: 1,
        status: 'fetch_error',
        hasDesignRef: true,
        reason: projRes.code,
        error: `Failed to fetch Stitch project ${projectRef.projectId}: ${projRes.message}`,
        remediation:
          projRes.remediation ||
          `Verify project ID "${projectRef.projectId}" exists and is accessible to your Stitch account.`,
        parsed,
        localFallback,
        outDir: resolvedOutDir,
        projects: fetchedProjects,
        warnings,
      };
    }

    const projectMeta = projRes.data ?? {};
    try {
      const projectOutDir = resolveSafeScratchPath(resolvedOutDir, projectRef.projectId);
      mkdirSync(projectOutDir, { recursive: true });
      const isCanvas =
        projectMeta.projectType === 'DESIGN_V2' ||
        (projectMeta.projectType === undefined && cliStatus.canvasEnabled);
      const result = isCanvas
        ? fetchCanvasProject(projectRef, projectMeta, projectOutDir, ctx)
        : fetchClassicProject(projectRef, projectMeta, projectOutDir, ctx);
      fetchedProjects.push(result);
      warnings.push(...result.warnings);
    } catch (error) {
      if (error instanceof StitchDesignRefError && error.reasonCode === 'unauthenticated') {
        return buildAuthFallbackResult({
          status: 'unauthenticated',
          reason: String(error.details?.code ?? 'unauthenticated').toLowerCase(),
          warning: `Stitch authentication failed during fetch (${error.message}); live Stitch verification skipped.`,
          remediation: 'Run `stitch login` on this host to refresh Stitch credentials.',
          parsed,
          localFallback,
          warnings: [error.message],
        });
      }
      return {
        ok: false,
        exitCode: 1,
        status: 'fetch_error',
        hasDesignRef: true,
        reason: error instanceof StitchDesignRefError ? error.reasonCode : 'fetch_error',
        error: String(error.message ?? error),
        remediation: 'Check the Stitch project ID, node/screen IDs, and network access, then retry.',
        parsed,
        localFallback,
        outDir: resolvedOutDir,
        projects: fetchedProjects,
        warnings,
      };
    }
  }

  return {
    ok: true,
    exitCode: 0,
    status: 'fetched',
    hasDesignRef: true,
    stitchUser: cliStatus.user,
    parsed,
    localFallback,
    outDir: resolvedOutDir,
    projects: fetchedProjects,
    warnings,
  };
}

function readIssueBodyArg(rawBody, cwd) {
  const raw = String(rawBody ?? '');
  if (!raw || raw.includes('\n') || raw.includes('\r') || raw.includes('\0')) {
    return raw;
  }
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
  try {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return readFileSync(candidate, 'utf8');
    }
  } catch {
    // Treat as inline body if stat/read fails
  }
  return raw;
}

function fetchIssueBodyFromGitHub(projectRoot, issueNumber, run) {
  const repo = resolveRepository(projectRoot, run);
  if (!repo) {
    throw new StitchDesignRefError(
      'repository_unresolved',
      `Could not resolve GitHub origin repository from ${projectRoot}.`,
    );
  }
  const issue = ghRestJson(
    projectRoot,
    ['--method', 'GET', `repos/${repo.fullName}/issues/${issueNumber}`],
    { run, description: `Fetch issue #${issueNumber}` },
  );
  return typeof issue?.body === 'string' ? issue.body : '';
}

function usage() {
  return (
    'Usage:\n' +
    '  stitch-design-ref.mjs --issue <N> [--project <dir>] [--out-dir <dir>] [--parse-only] [--timeout-sec <sec>]\n' +
    '  stitch-design-ref.mjs --issue-body <text-or-path> [--project <dir>] [--out-dir <dir>] [--parse-only] [--timeout-sec <sec>]\n'
  );
}

export function runCli(
  argv,
  {
    cwd = process.cwd(),
    run = defaultRun,
    env = process.env,
    platform = process.platform,
    hasBinary = defaultHasBinary,
    tmpdir = osTmpdir,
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
        issue: { type: 'string' },
        'issue-body': { type: 'string' },
        'out-dir': { type: 'string' },
        'parse-only': { type: 'boolean', default: false },
        'timeout-sec': { type: 'string' },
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

  const hasIssue = values.issue !== undefined;
  const hasBody = values['issue-body'] !== undefined;
  if (hasIssue === hasBody) {
    stderr.write(`Argument error: provide exactly one of --issue or --issue-body.\n${usage()}`);
    return 2;
  }

  let timeoutSec = DEFAULT_TIMEOUT_SEC;
  if (values['timeout-sec'] !== undefined) {
    timeoutSec = Number(values['timeout-sec']);
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
      stderr.write(`Argument error: --timeout-sec must be a positive number.\n${usage()}`);
      return 2;
    }
  }

  const projectRoot = path.isAbsolute(values.project) ? values.project : path.resolve(cwd, values.project);
  const resolvedOutDir = values['out-dir']
    ? path.isAbsolute(values['out-dir'])
      ? values['out-dir']
      : path.resolve(cwd, values['out-dir'])
    : null;

  let issueBody = '';
  let issueNumber = null;
  if (hasIssue) {
    if (!/^[1-9]\d*$/.test(String(values.issue))) {
      stderr.write(`Argument error: --issue must be a positive integer.\n${usage()}`);
      return 2;
    }
    issueNumber = Number(values.issue);
    try {
      issueBody = fetchIssueBodyFromGitHub(projectRoot, issueNumber, run);
    } catch (error) {
      stdout.write(
        `${JSON.stringify({ ok: false, status: 'issue_fetch_failed', message: String(error.message ?? error) }, null, 2)}\n`,
      );
      return 2;
    }
  } else {
    issueBody = readIssueBodyArg(values['issue-body'], cwd);
  }

  const result = resolveStitchDesignReference({
    issueBody,
    issueNumber,
    projectRoot,
    outDir: resolvedOutDir,
    parseOnly: values['parse-only'],
    timeoutSec,
    run,
    env,
    platform,
    hasBinary,
    tmpdir,
  });

  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.exitCode;
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
