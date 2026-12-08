#!/usr/bin/env node
// Polls every plugin in the catalog for a new release (see .github/workflows/record-plugin-release.yml). Each entry's
// repository is public on github.com, so this reads `.claude-plugin/plugin.json` and the commit at `ref` with the
// workflow's own token: no plugin repo needs a secret that can write here. A changed version is recorded in
// releases.json and its commit pinned in marketplace.json, as a dispatch would. Writes `changed` and `summary` to
// $GITHUB_OUTPUT.
import fs from 'node:fs';
import { pinSha, record } from './record-plugin-release.mjs';

const FILE = 'releases.json';
const MARKETPLACE = '.claude-plugin/marketplace.json';

/** `{ owner, repo, ref, path }` for a github.com url or git-subdir source, else null. */
export function githubSource(source) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\.git$/.exec(source?.url ?? '');
  if (!match || !['url', 'git-subdir'].includes(source.source)) return null;
  return { owner: match[1], repo: match[2], ref: source.ref ?? 'main', path: source.source === 'git-subdir' ? source.path : '' };
}

async function github(route, token) {
  const response = await fetch(`https://api.github.com/${route}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'nmg-plugins-release-poll', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) throw new Error(`GET ${route}: HTTP ${response.status}`);
  return response.json();
}

/** The plugin's `{ version, sha }` at its source ref. */
export async function latest(source, token) {
  const { owner, repo, ref, path } = githubSource(source);
  const commit = await github(`repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`, token);
  const manifestPath = [path, '.claude-plugin/plugin.json'].filter(Boolean).join('/');
  const file = await github(`repos/${owner}/${repo}/contents/${manifestPath}?ref=${commit.sha}`, token);
  const manifest = JSON.parse(Buffer.from(file.content, file.encoding ?? 'base64').toString('utf8'));
  return { version: manifest.version, sha: commit.sha };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const token = process.env.GITHUB_TOKEN;
  const marketplace = JSON.parse(fs.readFileSync(MARKETPLACE, 'utf8'));
  let releases = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {};
  const recorded = [];
  let failed = false;
  for (const entry of marketplace.plugins) {
    if (!githubSource(entry.source)) continue;
    try {
      const { version, sha } = await latest(entry.source, token);
      const result = record(releases, { plugin: entry.name, version, sha, at: new Date().toISOString() });
      if (!result.changed) continue;
      releases = result.releases;
      pinSha(MARKETPLACE, entry.name, sha);
      recorded.push(`${entry.name} ${version}`);
    } catch (error) {
      failed = true;
      console.error(`::warning::${entry.name}: ${error.message}`);
    }
  }
  if (recorded.length) fs.writeFileSync(FILE, `${JSON.stringify(releases, null, 2)}\n`);
  const output = `changed=${recorded.length > 0}\nsummary=${recorded.join(', ')}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output); else process.stdout.write(output);
  if (failed && !recorded.length) process.exitCode = 1;
}
