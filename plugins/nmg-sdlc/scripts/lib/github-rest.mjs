import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_GH_TIMEOUT_MS = 30_000;
export const DEFAULT_PAGE_SIZE = 100;
export const DEFAULT_MAX_PAGES = 50;

/**
 * Default synchronous process runner injected by CLI entrypoints.
 */
export function defaultRun(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: DEFAULT_GH_TIMEOUT_MS,
    ...options,
  });
}

function isTimedOut(result) {
  return Boolean(result?.error?.code === 'ETIMEDOUT' || result?.signal === 'SIGTERM');
}

function isGitHubHost(hostname, ghHost = '') {
  const host = String(hostname ?? '').trim().toLowerCase();
  if (!host) return false;
  if (host === 'github.com' || host.endsWith('.github.com') || /^github[.-]/.test(host)) {
    return true;
  }
  const configured = String(ghHost ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  return Boolean(configured && host === configured);
}

/**
 * Parse owner and repo name from an HTTPS or SSH GitHub remote URL.
 */
export function parseGitHubRemote(remoteUrl, { ghHost = '' } = {}) {
  const raw = String(remoteUrl ?? '').trim();
  if (!raw) return null;
  const match = raw.match(
    /^(?:(?:https?|ssh):\/\/(?:[^/@\s]+@)?([^/:\s]+)(?::\d+)?\/|[^@\s:]+@([^:\s]+):)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/,
  );
  if (!match) return null;
  const host = match[1] ?? match[2];
  if (!isGitHubHost(host, ghHost)) return null;
  return { owner: match[3], repo: match[4], fullName: `${match[3]}/${match[4]}`, host: host.toLowerCase() };
}

/**
 * Resolve `owner/repo` strictly from `git remote get-url origin` (never `gh repo view`).
 */
export function resolveRepository(cwd, run = defaultRun, { timeoutMs = DEFAULT_GH_TIMEOUT_MS, env = process.env } = {}) {
  const result = run('git', ['remote', 'get-url', 'origin'], { cwd, timeout: timeoutMs });
  if (isTimedOut(result) || result?.status !== 0) return null;
  return parseGitHubRemote(result.stdout, { ghHost: env?.GH_HOST ?? '' });
}

/**
 * Execute a `gh api` REST command and parse its JSON response.
 */
export function ghRestJson(
  cwd,
  args,
  { run = defaultRun, description = 'GitHub REST call', timeoutMs = DEFAULT_GH_TIMEOUT_MS, env = process.env } = {},
) {
  const result = run('gh', ['api', ...args], { cwd, timeout: timeoutMs, env });
  if (isTimedOut(result)) {
    throw new Error(`${description} timed out after ${Math.round(timeoutMs / 1000)}s`);
  }
  if (!result || result.status !== 0) {
    const detail = String(result?.stderr ?? '').trim() || String(result?.error?.message ?? '').trim();
    throw new Error(`${description} failed${detail ? `: ${detail}` : ''}`);
  }
  try {
    return JSON.parse(String(result.stdout ?? 'null'));
  } catch (error) {
    throw new Error(`${description} returned malformed JSON: ${error.message}`);
  }
}

/**
 * Paginate a GitHub REST list endpoint (`--method GET`) without query-string mutation.
 */
export function paginateGitHubRest({
  cwd,
  run = defaultRun,
  pathWithoutQuery,
  description = 'GitHub REST list',
  state = 'open',
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  timeoutMs = DEFAULT_GH_TIMEOUT_MS,
  env = process.env,
} = {}) {
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const chunk = ghRestJson(
      cwd,
      ['--method', 'GET', pathWithoutQuery, '-f', `state=${state}`, '-f', `per_page=${pageSize}`, '-f', `page=${page}`],
      { run, description: `${description} (page ${page})`, timeoutMs, env },
    );
    if (!Array.isArray(chunk)) throw new Error(`${description} returned non-array`);
    rows.push(...chunk);
    if (chunk.length < pageSize) return rows;
  }
  throw new Error(`${description} exceeded ${maxPages} pages`);
}

/**
 * Fetch all open GitHub issues (excluding pull requests) via paginated REST `gh api`.
 */
export function fetchOpenIssues({
  cwd,
  repository,
  run = defaultRun,
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  timeoutMs = DEFAULT_GH_TIMEOUT_MS,
  env = process.env,
} = {}) {
  const rows = paginateGitHubRest({
    cwd,
    run,
    pathWithoutQuery: `repos/${repository}/issues`,
    description: 'Open issues',
    state: 'open',
    pageSize,
    maxPages,
    timeoutMs,
    env,
  });
  const issues = [];
  const seen = new Set();
  for (const row of rows) {
    if (row?.pull_request) continue;
    if (!Number.isSafeInteger(row?.number) || row.number <= 0 || typeof row?.title !== 'string') {
      throw new Error('Open issues response contained an invalid issue row');
    }
    if (seen.has(row.number)) continue;
    seen.add(row.number);
    const labels = Array.isArray(row.labels)
      ? row.labels.map((label) => (typeof label === 'string' ? label : label?.name)).filter(Boolean)
      : [];
    issues.push({
      number: row.number,
      title: row.title,
      body: typeof row.body === 'string' ? row.body : '',
      labels,
      milestone: typeof row.milestone?.title === 'string' ? row.milestone.title : null,
    });
  }
  return issues.sort((a, b) => a.number - b.number);
}

/**
 * Check if the current module URL corresponds to the Node CLI entrypoint.
 */
export function isCliEntry(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return metaUrl === pathToFileURL(path.resolve(argv1)).href;
}
