#!/usr/bin/env node

import { parseArgs } from 'node:util';
import { createDependencyClient, readBlockedBy } from './gh-issue-deps.mjs';
import { defaultRun, fetchOpenIssues, isCliEntry, paginateGitHubRest } from './lib/github-rest.mjs';

export const READY_SET_UNAVAILABLE = 'ready_set_unavailable';

class ReadySetError extends Error {
  constructor(message) {
    super(message);
    this.reasonCode = READY_SET_UNAVAILABLE;
  }
}

/**
 * List open GitHub issues (excluding pull requests) using REST only.
 */
export function listOpenIssues(client) {
  try {
    return fetchOpenIssues({ cwd: client.cwd, repository: client.repository, run: client.run });
  } catch (error) {
    throw new ReadySetError(error.message);
  }
}

/**
 * List open PRs and index any issues they reference with closing keywords or branch prefix (`N-*`).
 */
export function listInFlightIssueNumbers(client) {
  let prs;
  try {
    prs = paginateGitHubRest({
      cwd: client.cwd,
      run: client.run,
      pathWithoutQuery: `repos/${client.repository}/pulls`,
      description: 'Open pull requests',
    });
  } catch (error) {
    throw new ReadySetError(error.message);
  }
  const inFlight = new Map();
  const closingRe = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#([1-9]\d*)\b/gi;
  for (const pr of prs) {
    if (!Number.isSafeInteger(pr?.number)) continue;
    const refs = new Set();
    const branchMatch = String(pr?.head?.ref ?? '').match(/^([1-9]\d*)(?:-|\/|$)/);
    if (branchMatch) refs.add(Number(branchMatch[1]));
    for (const match of String(pr?.body ?? '').matchAll(closingRe)) {
      refs.add(Number(match[1]));
    }
    for (const num of refs) {
      if (!inFlight.has(num)) inFlight.set(num, []);
      inFlight.get(num).push({ number: pr.number, branch: pr?.head?.ref ?? null });
    }
  }
  return inFlight;
}

function matchesFilter(issue, filter) {
  const q = String(filter ?? '').trim().toLowerCase();
  if (!q) return true;
  if (/^#?\d+$/.test(q)) {
    return issue.number === Number(q.replace(/^#/, ''));
  }
  if (issue.labels.some((label) => label.toLowerCase().includes(q))) return true;
  if (issue.milestone && issue.milestone.toLowerCase().includes(q)) return true;
  return `${issue.title}\n${issue.body}`.toLowerCase().includes(q);
}

/**
 * Compute ready, inFlight, and blocked open issues without any local `specs/` or `spec-created` requirement.
 */
export function computeReadySet({ projectRoot, filter = '', client } = {}) {
  const depClient = client ?? createDependencyClient({ cwd: projectRoot });
  const openIssues = listOpenIssues(depClient);
  const openPrMap = listInFlightIssueNumbers(depClient);

  const ready = [];
  const inFlight = [];
  const blocked = [];

  for (const issue of openIssues) {
    if (!matchesFilter(issue, filter)) continue;
    let openBlockers;
    try {
      openBlockers = readBlockedBy(depClient, issue.number)
        .filter((blocker) => blocker.state === 'OPEN')
        .map((blocker) => blocker.number);
    } catch (error) {
      throw new ReadySetError(`Unable to read blockers for #${issue.number}: ${error.message}`);
    }

    const baseRow = {
      number: issue.number,
      title: issue.title,
      labels: issue.labels,
      milestone: issue.milestone,
      blockedBy: openBlockers,
    };

    const openPrs = openPrMap.get(issue.number) ?? [];
    if (issue.labels.includes('in-flight') || openPrs.length > 0) {
      inFlight.push({ ...baseRow, pullRequests: openPrs });
    } else if (openBlockers.length > 0) {
      blocked.push({ ...baseRow, reasonCode: 'dependency_blocked' });
    } else {
      ready.push(baseRow);
    }
  }

  return {
    ok: true,
    repository: depClient.repository,
    ready,
    inFlight,
    blocked,
  };
}

function usage() {
  return 'Usage: ready-set.mjs --project <dir> [--filter <text|label|milestone>]\n';
}

export function runCli(argv, { stdout = process.stdout, stderr = process.stderr, run = defaultRun } = {}) {
  let values;
  try {
    values = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' },
        filter: { type: 'string', default: '' },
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
  if (!values.project) {
    stderr.write(`Argument error: --project is required\n${usage()}`);
    return 2;
  }

  try {
    const client = createDependencyClient({ cwd: values.project, run });
    const result = computeReadySet({ projectRoot: values.project, filter: values.filter, client });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (error) {
    stdout.write(
      `${JSON.stringify({ ok: false, reasonCode: READY_SET_UNAVAILABLE, message: String(error.message ?? error) })}\n`,
    );
    return 1;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
