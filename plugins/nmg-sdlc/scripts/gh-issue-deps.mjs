#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { DEFAULT_GH_TIMEOUT_MS, defaultRun, ghRestJson, isCliEntry, resolveRepository } from './lib/github-rest.mjs';

const POSITIVE_INT = /^[1-9]\d*$/;
const API_VERSION_HEADER = 'X-GitHub-Api-Version: 2022-11-28';

export class IssueDependencyError extends Error {
  constructor(reasonCode, message, evidence = {}) {
    super(message);
    this.name = 'IssueDependencyError';
    this.reasonCode = reasonCode;
    Object.assign(this, evidence);
  }
}

function positiveInt(value) {
  const num = typeof value === 'number' ? value : POSITIVE_INT.test(String(value ?? '').trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function flattenPages(value) {
  if (!Array.isArray(value)) throw new IssueDependencyError('dependency_unreadable', 'Expected array response');
  if (value.every(Array.isArray)) return value.flat();
  if (value.some(Array.isArray)) throw new IssueDependencyError('dependency_unreadable', 'Malformed paginated array');
  return value;
}

/**
 * Create a pure-REST GitHub dependency client resolved from `git remote get-url origin`.
 */
export function createDependencyClient({
  cwd = process.cwd(),
  run = defaultRun,
  env = process.env,
  timeoutMs = DEFAULT_GH_TIMEOUT_MS,
} = {}) {
  const repo = resolveRepository(cwd, run, { timeoutMs, env });
  if (!repo) {
    throw new IssueDependencyError('dependency_unreadable', 'origin is not a GitHub repository');
  }
  return {
    cwd,
    run,
    env,
    timeoutMs,
    repository: repo.fullName,
    issueCache: new Map(),
    blockedByCache: new Map(),
  };
}

export function readIssue(client, issueNumber) {
  const number = positiveInt(issueNumber);
  if (!number) throw new IssueDependencyError('dependency_unreadable', `Invalid issue number: ${issueNumber}`);
  if (client.issueCache.has(number)) return client.issueCache.get(number);

  let raw;
  try {
    raw = ghRestJson(client.cwd, [`repos/${client.repository}/issues/${number}`], {
      run: client.run,
      description: `Issue #${number}`,
      timeoutMs: client.timeoutMs,
      env: client.env,
    });
  } catch (error) {
    throw new IssueDependencyError('dependency_dangling', error.message, { issue: number });
  }

  const id = positiveInt(raw?.id);
  const actualNumber = positiveInt(raw?.number);
  const state = String(raw?.state ?? '').toUpperCase();
  if (!id || actualNumber !== number || (state !== 'OPEN' && state !== 'CLOSED')) {
    throw new IssueDependencyError('dependency_dangling', `Invalid metadata for #${number}`, { issue: number });
  }

  const issue = Object.freeze({ id, number, state, title: typeof raw.title === 'string' ? raw.title : '' });
  client.issueCache.set(number, issue);
  return issue;
}

export function readBlockedBy(client, issueNumber) {
  const issue = readIssue(client, issueNumber);
  if (client.blockedByCache.has(issue.number)) return client.blockedByCache.get(issue.number);

  let pages;
  try {
    pages = ghRestJson(
      client.cwd,
      [
        '--method',
        'GET',
        '--paginate',
        '--slurp',
        '-H',
        API_VERSION_HEADER,
        `repos/${client.repository}/issues/${issue.number}/dependencies/blocked_by`,
        '-f',
        'per_page=100',
      ],
      { run: client.run, description: `Blocked-by list for #${issue.number}`, timeoutMs: client.timeoutMs, env: client.env },
    );
  } catch (error) {
    throw new IssueDependencyError('dependency_unreadable', error.message);
  }

  const blockers = [];
  const seen = new Set();
  for (const row of flattenPages(pages)) {
    const id = positiveInt(row?.id);
    const number = positiveInt(row?.number);
    const state = String(row?.state ?? '').toUpperCase();
    if (!id || !number || (state !== 'OPEN' && state !== 'CLOSED')) {
      throw new IssueDependencyError('dependency_unreadable', `Invalid blocker metadata for #${issue.number}`);
    }
    if (seen.has(number)) continue;
    seen.add(number);
    const blocker = Object.freeze({ id, number, state, title: typeof row.title === 'string' ? row.title : '' });
    client.issueCache.set(number, blocker);
    blockers.push(blocker);
  }

  blockers.sort((a, b) => a.number - b.number);
  const frozen = Object.freeze(blockers);
  client.blockedByCache.set(issue.number, frozen);
  return frozen;
}

function canonicalCycle(cycle) {
  const loop = cycle.slice(0, -1);
  const minIndex = loop.indexOf(Math.min(...loop));
  const rotated = [...loop.slice(minIndex), ...loop.slice(0, minIndex)];
  return [...rotated, rotated[0]];
}

/**
 * Validate open dependency edges for self-loops, dangling nodes, and cycles.
 */
export function validateEdges(nodes, edges) {
  const open = new Set([...nodes.values()].filter((n) => n.state === 'OPEN').map((n) => n.number));
  const adjacency = new Map([...open].map((n) => [n, []]));

  for (const edge of edges) {
    if (!nodes.has(edge.issue) || !nodes.has(edge.blockedBy)) {
      throw new IssueDependencyError('dependency_dangling', `Dangling edge #${edge.issue} -> #${edge.blockedBy}`);
    }
    if (edge.issue === edge.blockedBy) {
      throw new IssueDependencyError('dependency_cycle', `Dependency cycle: #${edge.issue} -> #${edge.issue}`, {
        cycle: [edge.issue, edge.issue],
      });
    }
    if (open.has(edge.issue) && open.has(edge.blockedBy)) {
      adjacency.get(edge.issue).push(edge.blockedBy);
    }
  }

  for (const list of adjacency.values()) list.sort((a, b) => a - b);
  const visiting = new Set();
  const visited = new Set();
  const stack = [];

  const visit = (node) => {
    if (visiting.has(node)) {
      const cycle = canonicalCycle([...stack.slice(stack.indexOf(node)), node]);
      throw new IssueDependencyError('dependency_cycle', `Dependency cycle: ${cycle.map((n) => `#${n}`).join(' -> ')}`, {
        cycle,
      });
    }
    if (visited.has(node)) return;
    visiting.add(node);
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) visit(next);
    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };

  for (const node of [...open].sort((a, b) => a - b)) visit(node);
}

/**
 * Preflight proposed `{ issue, blockedBy }` edges against live GitHub REST state and apply atomically (with rollback).
 */
export function applyDependencies(client, proposedEdges) {
  const edges = (proposedEdges ?? []).map((edge) => ({
    issue: positiveInt(edge?.issue),
    blockedBy: positiveInt(edge?.blockedBy),
  }));
  if (edges.some((e) => !e.issue || !e.blockedBy)) {
    throw new IssueDependencyError('dependency_dangling', 'Every edge requires positive integer issue and blockedBy');
  }

  const nodes = new Map();
  const expanded = new Set();
  const combined = new Map();
  const queue = [];
  for (const edge of edges) {
    queue.push(edge.issue, edge.blockedBy);
  }

  for (let i = 0; i < queue.length; i += 1) {
    const number = queue[i];
    if (expanded.has(number)) continue;
    expanded.add(number);
    const issue = nodes.get(number) ?? readIssue(client, number);
    nodes.set(number, issue);
    for (const blocker of readBlockedBy(client, number)) {
      if (!nodes.has(blocker.number)) nodes.set(blocker.number, blocker);
      combined.set(`${number}:${blocker.number}`, { issue: number, blockedBy: blocker.number });
      if (blocker.state === 'OPEN' && !expanded.has(blocker.number)) {
        queue.push(blocker.number);
      }
    }
  }

  const additions = [];
  for (const edge of edges) {
    const key = `${edge.issue}:${edge.blockedBy}`;
    if (!combined.has(key)) {
      combined.set(key, edge);
      additions.push(edge);
    }
  }

  validateEdges(nodes, [...combined.values()]);

  const writeEdge = (method, edge) => {
    const blocker = readIssue(client, edge.blockedBy);
    const endpoint = `repos/${client.repository}/issues/${edge.issue}/dependencies/blocked_by`;
    const args =
      method === 'DELETE'
        ? ['api', '--method', 'DELETE', '-H', API_VERSION_HEADER, `${endpoint}/${blocker.id}`]
        : ['api', '--method', 'POST', '-H', API_VERSION_HEADER, endpoint, '-F', `issue_id=${blocker.id}`];
    const result = client.run('gh', args, { cwd: client.cwd, env: client.env, timeout: client.timeoutMs });
    if (result?.status !== 0) return false;
    client.blockedByCache.delete(edge.issue);
    return true;
  };

  const applied = [];
  for (const edge of additions) {
    if (writeEdge('POST', edge)) {
      applied.push(edge);
      continue;
    }
    const rollbackFailed = [];
    for (const prev of [...applied].reverse()) {
      if (!writeEdge('DELETE', prev)) rollbackFailed.push(prev);
    }
    const reasonCode = rollbackFailed.length ? 'dependency_apply_partial' : 'dependency_apply_failed';
    throw new IssueDependencyError(reasonCode, `Failed applying #${edge.issue} -> #${edge.blockedBy}`, {
      failedEdge: edge,
      rollbackFailed,
    });
  }

  return { ok: true, repository: client.repository, applied };
}

function usage() {
  return (
    'Usage:\n' +
    '  gh-issue-deps.mjs read --project <dir> --issue <N>\n' +
    '  gh-issue-deps.mjs apply --project <dir> --plan <json-path-or-inline>\n'
  );
}

export function runCli(
  argv,
  { stdout = process.stdout, stderr = process.stderr, run = defaultRun, stdinText = null } = {},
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
        project: { type: 'string' },
        issue: { type: 'string' },
        plan: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    stderr.write(`Argument error: ${error.message}\n${usage()}`);
    return 2;
  }

  if (!values.project) {
    stderr.write(`Argument error: --project is required\n${usage()}`);
    return 2;
  }

  try {
    const client = createDependencyClient({ cwd: values.project, run });
    if (command === 'read') {
      const blockedBy = readBlockedBy(client, values.issue);
      stdout.write(`${JSON.stringify({ ok: true, repository: client.repository, issue: Number(values.issue), blockedBy }, null, 2)}\n`);
      return 0;
    }
    if (command === 'apply') {
      const raw =
        values.plan && values.plan !== '-'
          ? existsSync(values.plan)
            ? readFileSync(values.plan, 'utf8')
            : values.plan
          : stdinText ?? readFileSync(0, 'utf8');
      const parsed = JSON.parse(raw);
      const edges = Array.isArray(parsed) ? parsed : parsed?.edges;
      if (!Array.isArray(edges)) {
        throw new IssueDependencyError('dependency_unreadable', 'Plan JSON must be an edges array or { edges: [...] }');
      }
      const result = applyDependencies(client, edges);
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    stderr.write(`Unknown subcommand: ${command}\n${usage()}`);
    return 2;
  } catch (error) {
    const reasonCode = error instanceof IssueDependencyError ? error.reasonCode : 'dependency_unreadable';
    stdout.write(`${JSON.stringify({ ok: false, reasonCode, message: String(error.message ?? error) })}\n`);
    return 1;
  }
}

if (isCliEntry(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
