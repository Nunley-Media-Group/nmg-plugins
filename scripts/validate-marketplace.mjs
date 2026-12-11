#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildAntigravityManifest,
  buildClaudeMarketplace,
  buildCodexMarketplace,
} from "./record-plugin-release.mjs";

const CATALOG_PATH = "catalog.json";
const CLAUDE_PATH = ".claude-plugin/marketplace.json";
const CODEX_PATH = ".agents/plugins/marketplace.json";
const ANTIGRAVITY_PATH = "plugins.json";
const NAME_SEGMENT = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const SOURCE_TYPES = new Set(["github", "url", "git-subdir", "npm"]);
const VALID_HARNESSES = new Set(["claude", "antigravity", "codex"]);
const VALID_SYNC_MODES = new Set(["snapshot", "pointer"]);
const ANTIGRAVITY_PLUGIN_KEYS = new Set([
  "name",
  "displayName",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "logo",
  "suggestedPrompts",
  "disabled",
]);
const FORBIDDEN_SNAPSHOT_NAMES = new Set([
  "node_modules",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".DS_Store",
  ".nmg-sdlc",
]);

function readJson(filePath, label = filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`${label} is missing (${filePath})`);
  }
  try {
    const value = JSON.parse(readFileSync(filePath, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${label} must contain a JSON object`);
    }
    return value;
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
}

function assertNameSegment(value, label) {
  if (typeof value !== "string" || !NAME_SEGMENT.test(value)) {
    throw new Error(`${label} must be a lowercase name segment (max 64 chars)`);
  }
}

function scanSnapshotForbidden(dir, rel = "") {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (FORBIDDEN_SNAPSHOT_NAMES.has(entry.name) || childRel === "scripts/__tests__") {
      throw new Error(`snapshot contains forbidden entry ${childRel}`);
    }
    if (entry.isDirectory()) {
      scanSnapshotForbidden(path.join(dir, entry.name), childRel);
    }
  }
}

function validateClaudeSource(source, name) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error(`${CLAUDE_PATH} plugin ${name} requires an object source`);
  }
  if (!SOURCE_TYPES.has(source.source)) {
    throw new Error(`${CLAUDE_PATH} plugin ${name} has unsupported source type ${source.source}`);
  }
  if (source.source === "url" || source.source === "git-subdir") {
    if (
      typeof source.url !== "string" ||
      !/^https:\/\/github\.com\/[^/]+\/[^/]+\.git$/.test(source.url)
    ) {
      throw new Error(`${CLAUDE_PATH} plugin ${name} requires an https GitHub .git url`);
    }
    if (source.ref !== "main") {
      throw new Error(`${CLAUDE_PATH} plugin ${name} must track ref main`);
    }
    if ("sha" in source && (typeof source.sha !== "string" || !/^[0-9a-f]{40}$/.test(source.sha))) {
      throw new Error(`${CLAUDE_PATH} plugin ${name} sha must be a full 40-character commit SHA`);
    }
  }
}

function validateCatalog(cwd) {
  const catalog = readJson(path.join(cwd, CATALOG_PATH), CATALOG_PATH);
  assertNameSegment(catalog.name, `${CATALOG_PATH} name`);
  if (typeof catalog.displayName !== "string" || !catalog.displayName.trim()) {
    throw new Error(`${CATALOG_PATH} requires displayName`);
  }
  if (!catalog.owner || typeof catalog.owner.name !== "string") {
    throw new Error(`${CATALOG_PATH} requires owner.name`);
  }
  if (!Array.isArray(catalog.plugins) || catalog.plugins.length === 0) {
    throw new Error(`${CATALOG_PATH} requires a non-empty plugins array`);
  }
  const seen = new Set();
  for (const entry of catalog.plugins) {
    assertNameSegment(entry.name, `${CATALOG_PATH} plugin name`);
    if (seen.has(entry.name)) {
      throw new Error(`${CATALOG_PATH} contains duplicate plugin ${entry.name}`);
    }
    seen.add(entry.name);
    if (!Array.isArray(entry.harnesses) || entry.harnesses.length === 0) {
      throw new Error(`${CATALOG_PATH} plugin ${entry.name} requires non-empty harnesses`);
    }
    for (const h of entry.harnesses) {
      if (!VALID_HARNESSES.has(h)) {
        throw new Error(`${CATALOG_PATH} plugin ${entry.name} has unknown harness ${h}`);
      }
    }
    if (!VALID_SYNC_MODES.has(entry.syncMode)) {
      throw new Error(`${CATALOG_PATH} plugin ${entry.name} has invalid syncMode ${entry.syncMode}`);
    }
    if (
      (entry.harnesses.includes("codex") || entry.harnesses.includes("antigravity")) &&
      entry.syncMode !== "snapshot"
    ) {
      throw new Error(
        `${CATALOG_PATH} plugin ${entry.name} targets codex/antigravity so syncMode must be snapshot`
      );
    }
    validateClaudeSource({ source: "url", ...(entry.upstream ?? {}) }, entry.name);
  }
  return catalog;
}

function validateClaudeMarketplace(cwd, catalog) {
  const manifest = readJson(path.join(cwd, CLAUDE_PATH), CLAUDE_PATH);
  assertNameSegment(manifest.name, `${CLAUDE_PATH} name`);
  if (!manifest.owner || typeof manifest.owner.name !== "string") {
    throw new Error(`${CLAUDE_PATH} requires owner.name`);
  }
  if (!Array.isArray(manifest.plugins)) {
    throw new Error(`${CLAUDE_PATH} requires plugins array`);
  }
  const seen = new Set();
  for (const entry of manifest.plugins) {
    assertNameSegment(entry.name, `${CLAUDE_PATH} plugin name`);
    if (seen.has(entry.name)) throw new Error(`${CLAUDE_PATH} duplicate plugin ${entry.name}`);
    seen.add(entry.name);
    if (typeof entry.description !== "string" || !entry.description.trim()) {
      throw new Error(`${CLAUDE_PATH} plugin ${entry.name} requires description`);
    }
    if ("version" in entry) {
      throw new Error(
        `${CLAUDE_PATH} plugin ${entry.name} must not set a version; it comes from the plugin repo`
      );
    }
    validateClaudeSource(entry.source, entry.name);
  }
  const expected = buildClaudeMarketplace(catalog);
  if (JSON.stringify(manifest) !== JSON.stringify(expected)) {
    throw new Error(`${CLAUDE_PATH} does not match catalog.json; run record-plugin-release.mjs --regenerate-only`);
  }
  return manifest.plugins.length;
}

function validateCodexMarketplace(cwd, catalog, { requireSnapshots }) {
  const manifest = readJson(path.join(cwd, CODEX_PATH), CODEX_PATH);
  const expected = buildCodexMarketplace(catalog);
  if (JSON.stringify(manifest) !== JSON.stringify(expected)) {
    throw new Error(`${CODEX_PATH} does not match catalog.json; run record-plugin-release.mjs --regenerate-only`);
  }
  for (const entry of manifest.plugins) {
    if (entry.source?.source !== "local" || entry.source?.path !== `./plugins/${entry.name}`) {
      throw new Error(`${CODEX_PATH} plugin ${entry.name} must use local ./plugins/${entry.name}`);
    }
    const snapDir = path.join(cwd, "plugins", entry.name);
    if (requireSnapshots || existsSync(snapDir)) {
      if (!existsSync(snapDir)) {
        throw new Error(`snapshot missing for Codex plugin ${entry.name} at plugins/${entry.name}`);
      }
      scanSnapshotForbidden(snapDir);
      const codexManifestPath = path.join(snapDir, ".codex-plugin", "plugin.json");
      const codexMeta = readJson(codexManifestPath, `plugins/${entry.name}/.codex-plugin/plugin.json`);
      if (codexMeta.name !== entry.name) {
        throw new Error(`${codexManifestPath} name mismatch: ${codexMeta.name} !== ${entry.name}`);
      }
      for (const field of ["skills", "mcpServers"]) {
        if (typeof codexMeta[field] === "string") {
          const target = path.resolve(snapDir, codexMeta[field]);
          if (!existsSync(target)) {
            throw new Error(`${codexManifestPath} ${field} target missing: ${codexMeta[field]}`);
          }
        }
      }
    }
  }
  return manifest.plugins.length;
}

function validateAntigravity(cwd, catalog, { requireSnapshots }) {
  const manifest = readJson(path.join(cwd, ANTIGRAVITY_PATH), ANTIGRAVITY_PATH);
  const expected = buildAntigravityManifest();
  if (JSON.stringify(manifest) !== JSON.stringify(expected)) {
    throw new Error(`${ANTIGRAVITY_PATH} must match ${JSON.stringify(expected)}`);
  }
  const antigravityEntries = catalog.plugins.filter((entry) =>
    entry.harnesses.includes("antigravity")
  );
  for (const entry of antigravityEntries) {
    const snapDir = path.join(cwd, "plugins", entry.name);
    if (requireSnapshots || existsSync(snapDir)) {
      if (!existsSync(snapDir)) {
        throw new Error(
          `snapshot missing for Antigravity plugin ${entry.name} at plugins/${entry.name}`
        );
      }
      scanSnapshotForbidden(snapDir);
      const agManifestPath = path.join(snapDir, "plugin.json");
      const agMeta = readJson(agManifestPath, `plugins/${entry.name}/plugin.json`);
      const extraKeys = Object.keys(agMeta).filter((k) => !ANTIGRAVITY_PLUGIN_KEYS.has(k));
      if (extraKeys.length > 0) {
        throw new Error(
          `plugins/${entry.name}/plugin.json contains disallowed keys: ${extraKeys.join(", ")}`
        );
      }
      if (agMeta.version !== entry.version) {
        throw new Error(
          `plugins/${entry.name}/plugin.json version ${agMeta.version} !== catalog version ${entry.version}`
        );
      }
    }
  }
  return antigravityEntries.length;
}

export function validateMarketplace({ cwd = process.cwd(), requireSnapshots = true } = {}) {
  const root = path.resolve(cwd);
  const catalog = validateCatalog(root);
  const claudeCount = validateClaudeMarketplace(root, catalog);
  const codexCount = validateCodexMarketplace(root, catalog, { requireSnapshots });
  const antigravityCount = validateAntigravity(root, catalog, { requireSnapshots });
  return { claudeCount, codexCount, antigravityCount };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { claudeCount, codexCount, antigravityCount } = validateMarketplace();
  console.log(
    `Validated marketplace: ${claudeCount} Claude, ${codexCount} Codex, ${antigravityCount} Antigravity plugin(s).`
  );
}
