#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import { defaultHasBinary } from './lib/hooks-core.mjs';
import {
  DEFAULT_MAX_SLOTS,
  checkWritebackGuard,
  clearBaseline,
  snapshotBaseline,
} from './lib/stitch-baseline.mjs';
import { DEFAULT_TIMEOUT_SEC } from './lib/stitch-fetch.mjs';

const POSITIVE_INT_RE = /^[1-9]\d*$/;

function parsePositiveInt(raw, flagName) {
  const text = String(raw ?? '').trim();
  if (!POSITIVE_INT_RE.test(text)) {
    throw new Error(`${flagName} must be a positive integer.`);
  }
  return Number(text);
}

function loadOpenIssuesJson(rawPath, cwd) {
  if (!rawPath) return null;
  const resolved = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath);
  if (!existsSync(resolved)) {
    throw new Error(`--open-issues-json file not found: ${resolved}`);
  }
  const parsed = JSON.parse(readFileSync(resolved, 'utf8'));
  if (!Array.isArray(parsed)) {
    throw new Error('--open-issues-json must contain a JSON array of issue objects.');
  }
  return parsed;
}

function usage() {
  return (
    'Usage:\n' +
    '  stitch-baseline.mjs snapshot --project <dir> --stitch-project <id> --node <nodeId> --source-uri <screens/X.html>\n' +
    '    [--issue <N>] [--owner-issue <A>] [--max-slots <n>] [--wire-deps] [--open-issues-json <file>] [--dry-run] [--json]\n' +
    '  stitch-baseline.mjs clear --project <dir> --stitch-project <id> --issue <N> [--dry-run] [--json]\n' +
    '  stitch-baseline.mjs check-writeback --project <dir> --node <nodeId> [--stitch-project <id>] [--issue <N>]\n' +
    '    [--source-uri <screens/X.html>] [--pinned-etag <etag>] [--diverged] [--open-issues-json <file>] [--json]\n' +
    '    (exits 0 when live writeback is allowed, 1 when blocked -> update baseline slot / local contracts only)\n'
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
    now = () => new Date().toISOString(),
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    stdout.write(usage());
    return command ? 0 : 2;
  }

  let values;
  try {
    values = parseArgs({
      args: rest,
      options: {
        project: { type: 'string', default: '.' },
        'stitch-project': { type: 'string' },
        issue: { type: 'string' },
        'owner-issue': { type: 'string' },
        node: { type: 'string' },
        'source-uri': { type: 'string' },
        'pinned-etag': { type: 'string' },
        diverged: { type: 'boolean', default: false },
        'max-slots': { type: 'string' },
        'wire-deps': { type: 'boolean', default: false },
        'open-issues-json': { type: 'string' },
        'timeout-sec': { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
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

  const projectRoot = path.isAbsolute(values.project) ? values.project : path.resolve(cwd, values.project);
  let issueNumber = null;
  let ownerIssue = null;
  let maxSlots = DEFAULT_MAX_SLOTS;
  let timeoutSec = DEFAULT_TIMEOUT_SEC;
  let openIssues = null;

  try {
    if (values.issue !== undefined) issueNumber = parsePositiveInt(values.issue, '--issue');
    if (values['owner-issue'] !== undefined) ownerIssue = parsePositiveInt(values['owner-issue'], '--owner-issue');
    if (values['max-slots'] !== undefined) maxSlots = parsePositiveInt(values['max-slots'], '--max-slots');
    if (values['timeout-sec'] !== undefined) {
      timeoutSec = Number(values['timeout-sec']);
      if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
        throw new Error('--timeout-sec must be a positive number.');
      }
    }
    openIssues = loadOpenIssuesJson(values['open-issues-json'], cwd);
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  const common = { projectRoot, timeoutSec, run, env, platform, hasBinary, tmpdir, now };
  let result;

  if (command === 'snapshot') {
    if (!values['stitch-project'] || !values.node || !values['source-uri']) {
      stderr.write(`Argument error: snapshot requires --stitch-project, --node, and --source-uri.\n${usage()}`);
      return 2;
    }
    result = snapshotBaseline({
      ...common,
      stitchProject: values['stitch-project'],
      issueNumber,
      nodeId: values.node,
      sourceUri: values['source-uri'],
      ownerIssue,
      openIssues,
      wireDeps: values['wire-deps'],
      maxSlots,
      dryRun: values['dry-run'],
    });
  } else if (command === 'clear') {
    if (!values['stitch-project'] || issueNumber === null) {
      stderr.write(`Argument error: clear requires --stitch-project and --issue.\n${usage()}`);
      return 2;
    }
    result = clearBaseline({
      ...common,
      stitchProject: values['stitch-project'],
      issueNumber,
      dryRun: values['dry-run'],
    });
  } else if (command === 'check-writeback') {
    if (!values.node) {
      stderr.write(`Argument error: check-writeback requires --node.\n${usage()}`);
      return 2;
    }
    result = checkWritebackGuard({
      ...common,
      stitchProject: values['stitch-project'] ?? null,
      issueNumber,
      nodeId: values.node,
      sourceUri: values['source-uri'] ?? null,
      pinnedEtag: values['pinned-etag'] ?? null,
      diverged: values.diverged,
      openIssues,
    });
  } else {
    stderr.write(`Unknown subcommand: ${command}\n${usage()}`);
    return 2;
  }

  stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.exitCode;
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
