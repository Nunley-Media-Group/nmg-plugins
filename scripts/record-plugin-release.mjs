#!/usr/bin/env node
// Records a plugin release in releases.json so the push starts claude.ai organization sync (see
// .github/workflows/record-plugin-release.yml). Writes `changed`, `plugin` and `version` to $GITHUB_OUTPUT.
import fs from 'node:fs';

const FILE = 'releases.json';
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function pluginFor({ eventType, pluginInput }) {
  if (pluginInput) return pluginInput;
  const match = /^(.+)-main-updated$/.exec(eventType ?? '');
  return match ? match[1] : '';
}

/** `{ changed, releases }`: `releases` with `plugin` at `version`, or unchanged when it is already recorded. */
export function record(releases, { plugin, version, sha, at }) {
  const known = JSON.parse(fs.readFileSync('.claude-plugin/marketplace.json', 'utf8')).plugins.map(({ name }) => name);
  if (!known.includes(plugin)) throw new Error(`unknown plugin: ${plugin}`);
  if (!SEMVER.test(version ?? '')) throw new Error(`invalid version for ${plugin}: ${version}`);
  if (releases[plugin]?.version === version) return { changed: false, releases };
  const entry = { version, recordedAt: at, ...(sha ? { sha } : {}) };
  return { changed: true, releases: Object.fromEntries(Object.entries({ ...releases, [plugin]: entry }).sort(([a], [b]) => a.localeCompare(b))) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const plugin = pluginFor({ eventType: process.env.EVENT_TYPE, pluginInput: process.env.PLUGIN_INPUT });
  const current = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {};
  const { changed, releases } = record(current, { plugin, version: process.env.VERSION, sha: process.env.SHA, at: new Date().toISOString() });
  if (changed) fs.writeFileSync(FILE, `${JSON.stringify(releases, null, 2)}\n`);
  const output = `changed=${changed}\nplugin=${plugin}\nversion=${process.env.VERSION}\n`;
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output); else process.stdout.write(output);
}
