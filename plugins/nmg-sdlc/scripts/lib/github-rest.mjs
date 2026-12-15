import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Default synchronous process runner injected by CLI entrypoints.
 */
export function defaultRun(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
}

/**
 * Parse owner and repo name from an HTTPS or SSH GitHub remote URL.
 */
export function parseGitHubRemote(remoteUrl) {
  const raw = String(remoteUrl ?? '').trim();
  if (!raw) return null;
  const match = raw.match(
    /^(?:https?:\/\/[^/]+\/|ssh:\/\/git@[^/]+\/|git@[^:]+:)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/,
  );
  if (!match) return null;
  return { owner: match[1], repo: match[2], fullName: `${match[1]}/${match[2]}` };
}

/**
 * Resolve `owner/repo` strictly from `git remote get-url origin` (never `gh repo view`).
 */
export function resolveRepository(cwd, run = defaultRun) {
  const result = run('git', ['remote', 'get-url', 'origin'], { cwd });
  if (result?.status !== 0) return null;
  return parseGitHubRemote(result.stdout);
}

/**
 * Execute a `gh api` REST command and parse its JSON response.
 */
export function ghRestJson(cwd, args, { run = defaultRun, description = 'GitHub REST call' } = {}) {
  const result = run('gh', ['api', ...args], { cwd });
  if (!result || result.status !== 0) {
    const detail = String(result?.stderr ?? '').trim();
    throw new Error(`${description} failed${detail ? `: ${detail}` : ''}`);
  }
  try {
    return JSON.parse(String(result.stdout ?? 'null'));
  } catch (error) {
    throw new Error(`${description} returned malformed JSON: ${error.message}`);
  }
}

/**
 * Check if the current module URL corresponds to the Node CLI entrypoint.
 */
export function isCliEntry(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return metaUrl === pathToFileURL(path.resolve(argv1)).href;
}
