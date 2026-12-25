#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { defaultRun, isCliEntry } from './lib/github-rest.mjs';
import { WorktreeCleanupError, cleanupWorktree } from './lib/worktree-cleanup.mjs';

export { WorktreeCleanupError, cleanupWorktree } from './lib/worktree-cleanup.mjs';

function usage() {
  return (
    'Usage:\n' +
    '  cleanup-worktree.mjs [--worktree <path>] [--project <dir>] [--pr <number>] [--base <branch>] [--dry-run]\n'
  );
}

function parsePrNumber(raw) {
  if (raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new WorktreeCleanupError('invalid_pr_number', `Invalid --pr value "${raw}" (expected positive integer).`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new WorktreeCleanupError('invalid_pr_number', `Invalid --pr value "${raw}" (expected positive integer).`);
  }
  return value;
}

export function runCli(
  argv,
  {
    run = defaultRun,
    env = process.env,
    realpath = realpathSync,
    stdout = process.stdout,
    stderr = process.stderr,
  } = {},
) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        worktree: { type: 'string', default: '.' },
        project: { type: 'string' },
        pr: { type: 'string' },
        base: { type: 'string' },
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

  try {
    const prNumber = parsePrNumber(values.pr);
    const result = cleanupWorktree({
      worktreePath: values.worktree,
      projectRoot: values.project ?? null,
      prNumber,
      baseBranch: values.base ?? null,
      dryRun: values['dry-run'],
      run,
      env,
      realpath,
    });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? 0 : 1;
  } catch (error) {
    const reasonCode = error instanceof WorktreeCleanupError ? error.reasonCode : 'worktree_cleanup_error';
    stdout.write(`${JSON.stringify({ ok: false, reasonCode, message: String(error?.message ?? error) }, null, 2)}\n`);
    return 2;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
