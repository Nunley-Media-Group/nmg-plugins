#!/usr/bin/env node
// Records a plugin release in catalog.json & releases.json, optionally syncs a runtime
// snapshot under plugins/<name>/, and regenerates all three harness marketplace manifests:
// .claude-plugin/marketplace.json (claude.ai auto-sync), .agents/plugins/marketplace.json (Codex),
// and plugins.json (Antigravity).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const RELEASES_FILE = "releases.json";
const CATALOG_FILE = "catalog.json";
const CLAUDE_MARKETPLACE = ".claude-plugin/marketplace.json";
const CODEX_MARKETPLACE = ".agents/plugins/marketplace.json";
const ANTIGRAVITY_MANIFEST = "plugins.json";
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[0-9a-f]{40}$/;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function capitalize(value) {
  if (!value) return "Productivity";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function pluginFor({ eventType, pluginInput }) {
  if (pluginInput) return pluginInput;
  const match = /^(.+)-main-updated$/.exec(eventType ?? "");
  return match ? match[1] : "";
}

function knownPluginsFromDisk(cwd) {
  const catalogPath = path.join(cwd, CATALOG_FILE);
  if (fs.existsSync(catalogPath)) {
    return readJson(catalogPath).plugins.map(({ name }) => name);
  }
  return readJson(path.join(cwd, CLAUDE_MARKETPLACE)).plugins.map(({ name }) => name);
}

/**
 * `{ changed, releases }`: `releases` with `plugin` at `version` (and updated `sha`),
 * or unchanged when both `version` and `sha` already match.
 */
export function record(releases, { plugin, version, sha, at, cwd = process.cwd() }) {
  const known = knownPluginsFromDisk(cwd);
  if (!known.includes(plugin)) throw new Error(`unknown plugin: ${plugin}`);
  if (!SEMVER.test(version ?? "")) throw new Error(`invalid version for ${plugin}: ${version}`);
  const prev = releases[plugin];
  const versionSame = prev?.version === version;
  const shaSame = !sha || prev?.sha === sha;
  if (versionSame && shaSame) return { changed: false, releases };
  const entry = { version, recordedAt: at, ...(sha ? { sha } : {}) };
  const sorted = Object.fromEntries(
    Object.entries({ ...releases, [plugin]: entry }).sort(([a], [b]) => a.localeCompare(b))
  );
  return { changed: true, releases: sorted };
}

/**
 * Pins the release commit on the plugin's Claude marketplace entry.
 * Version stays omitted so claude.ai continues reading it from the plugin repo.
 */
export function pinSha(file, plugin, sha) {
  if (!SHA_RE.test(sha)) throw new Error(`invalid sha for ${plugin}: ${sha}`);
  const marketplace = readJson(file);
  const entry = marketplace.plugins.find(({ name }) => name === plugin);
  if (!entry?.source || !["url", "git-subdir"].includes(entry.source.source)) return false;
  entry.source.sha = sha;
  writeJson(file, marketplace);
  return true;
}

function matchesExclude(relPosix, excludePatterns) {
  const parts = relPosix.split("/");
  if (
    parts.some(
      (p) =>
        p === ".DS_Store" ||
        p === "__pycache__" ||
        p === ".pytest_cache" ||
        p === ".venv" ||
        p === "node_modules" ||
        p.endsWith(".egg-info")
    )
  ) {
    return true;
  }
  for (const raw of excludePatterns) {
    const pattern = raw.replace(/\/+$/, "");
    if (pattern.startsWith("**/")) {
      const target = pattern.slice(3);
      if (parts.includes(target)) return true;
    } else if (relPosix === pattern || relPosix.startsWith(`${pattern}/`)) {
      return true;
    }
  }
  return false;
}

function copyFiltered(srcRoot, dstRoot, relPosix, excludePatterns) {
  if (matchesExclude(relPosix, excludePatterns)) return;
  const srcPath = path.join(srcRoot, relPosix);
  const dstPath = path.join(dstRoot, relPosix);
  const stat = fs.lstatSync(srcPath);
  if (stat.isDirectory()) {
    fs.mkdirSync(dstPath, { recursive: true });
    for (const child of fs.readdirSync(srcPath)) {
      const childRel = relPosix ? `${relPosix}/${child}` : child;
      copyFiltered(srcRoot, dstRoot, childRel, excludePatterns);
    }
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(srcPath, dstPath);
    fs.chmodSync(dstPath, stat.mode & 0o777);
  }
}

/** Copy allowed runtime paths from `sourceDir` into `targetDir` atomically. */
export function syncSnapshot({ sourceDir, targetDir, include = [], exclude = [] }) {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`local source directory does not exist: ${sourceDir}`);
  }
  const stageDir = `${targetDir}.tmp-sync-${process.pid}`;
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    for (const item of include) {
      const relPosix = item.replace(/\\/g, "/").replace(/\/+$/, "");
      if (!fs.existsSync(path.join(sourceDir, relPosix))) {
        throw new Error(`included path missing in ${sourceDir}: ${relPosix}`);
      }
      copyFiltered(sourceDir, stageDir, relPosix, exclude);
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    fs.renameSync(stageDir, targetDir);
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
}

export function buildClaudeMarketplace(catalog) {
  return {
    name: catalog.name,
    description: catalog.description,
    owner: catalog.owner,
    plugins: catalog.plugins
      .filter((entry) => Array.isArray(entry.harnesses) && entry.harnesses.includes("claude"))
      .map((entry) => ({
        name: entry.name,
        description: entry.description,
        source: {
          source: "url",
          url: entry.upstream.url,
          ref: entry.upstream.ref || "main",
          ...(entry.upstream.sha ? { sha: entry.upstream.sha } : {}),
        },
        category: entry.category,
        keywords: entry.keywords || [],
      })),
  };
}

export function buildCodexMarketplace(catalog) {
  return {
    name: catalog.name,
    interface: {
      displayName: catalog.displayName,
    },
    plugins: catalog.plugins
      .filter((entry) => Array.isArray(entry.harnesses) && entry.harnesses.includes("codex"))
      .map((entry) => ({
        name: entry.name,
        source: {
          source: "local",
          path: `./plugins/${entry.name}`,
        },
        policy: {
          installation: "AVAILABLE",
          authentication: "ON_INSTALL",
        },
        category: capitalize(entry.category),
      })),
  };
}

export function buildAntigravityManifest() {
  return {
    entries: [{ path: "plugins" }],
  };
}

/** Regenerate `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, and `plugins.json` from `catalog.json`. */
export function regenerateManifests(cwd = process.cwd()) {
  const catalog = readJson(path.join(cwd, CATALOG_FILE));
  writeJson(path.join(cwd, CLAUDE_MARKETPLACE), buildClaudeMarketplace(catalog));
  writeJson(path.join(cwd, CODEX_MARKETPLACE), buildCodexMarketplace(catalog));
  writeJson(path.join(cwd, ANTIGRAVITY_MANIFEST), buildAntigravityManifest());
  return catalog;
}

function readUpstreamMetadata(localSource) {
  let version = "";
  const versionPath = path.join(localSource, "VERSION");
  const claudeManifest = path.join(localSource, ".claude-plugin", "plugin.json");
  if (fs.existsSync(versionPath)) {
    version = fs.readFileSync(versionPath, "utf8").trim();
  } else if (fs.existsSync(claudeManifest)) {
    version = readJson(claudeManifest).version ?? "";
  }
  let sha = "";
  try {
    sha = execFileSync("git", ["-C", localSource, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    sha = "";
  }
  return { version, sha };
}

function parseArgs(argv) {
  const opts = {
    plugin: "",
    version: "",
    sha: "",
    localSource: "",
    regenerateOnly: false,
    cwd: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plugin") opts.plugin = argv[++i] ?? "";
    else if (arg === "--version") opts.version = argv[++i] ?? "";
    else if (arg === "--sha") opts.sha = argv[++i] ?? "";
    else if (arg === "--local-source") opts.localSource = argv[++i] ?? "";
    else if (arg === "--cwd") opts.cwd = argv[++i] ?? "";
    else if (arg === "--regenerate-only") opts.regenerateOnly = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  cwd = process.cwd(),
  now = () => new Date().toISOString(),
  stdout = process.stdout,
} = {}) {
  const opts = parseArgs(argv);
  const root = path.resolve(opts.cwd || cwd);

  if (opts.regenerateOnly) {
    regenerateManifests(root);
    stdout.write("regenerated=true\n");
    return { changed: true, regenerated: true };
  }

  const plugin = pluginFor({
    eventType: env.EVENT_TYPE,
    pluginInput: opts.plugin || env.PLUGIN_INPUT,
  });
  const catalogPath = path.join(root, CATALOG_FILE);
  const catalog = readJson(catalogPath);
  const catalogEntry = catalog.plugins.find((entry) => entry.name === plugin);
  if (!catalogEntry) throw new Error(`unknown plugin: ${plugin}`);

  const localSource = opts.localSource || env.PLUGIN_SOURCE_DIR || "";
  const detected = localSource ? readUpstreamMetadata(path.resolve(root, localSource)) : {};
  const version = opts.version || env.VERSION || detected.version || catalogEntry.version;
  const sha = opts.sha || env.SHA || detected.sha || "";

  if (!SEMVER.test(version ?? "")) throw new Error(`invalid version for ${plugin}: ${version}`);
  if (sha && !SHA_RE.test(sha)) throw new Error(`invalid sha for ${plugin}: ${sha}`);

  let catalogChanged = false;
  if (catalogEntry.version !== version) {
    catalogEntry.version = version;
    catalogChanged = true;
  }
  if (sha && catalogEntry.upstream?.sha !== sha) {
    catalogEntry.upstream = { ...(catalogEntry.upstream ?? {}), sha };
    catalogChanged = true;
  }
  if (catalogChanged) writeJson(catalogPath, catalog);

  let snapshotSynced = false;
  if (localSource && catalogEntry.syncMode === "snapshot") {
    syncSnapshot({
      sourceDir: path.resolve(root, localSource),
      targetDir: path.join(root, "plugins", plugin),
      include: catalogEntry.include ?? [],
      exclude: catalogEntry.exclude ?? [],
    });
    snapshotSynced = true;
  }

  const releasesPath = path.join(root, RELEASES_FILE);
  const currentReleases = fs.existsSync(releasesPath) ? readJson(releasesPath) : {};
  const { changed: releaseChanged, releases } = record(currentReleases, {
    plugin,
    version,
    sha,
    at: now(),
    cwd: root,
  });

  if (releaseChanged) writeJson(releasesPath, releases);
  regenerateManifests(root);

  const changed = releaseChanged || snapshotSynced || catalogChanged;
  const output = `changed=${changed}\nplugin=${plugin}\nversion=${version}\nsnapshotSynced=${snapshotSynced}\n`;
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, output);
  else stdout.write(output);

  return { changed, plugin, version, sha, snapshotSynced };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
