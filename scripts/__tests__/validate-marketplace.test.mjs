import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { regenerateManifests } from "../record-plugin-release.mjs";
import { validateMarketplace } from "../validate-marketplace.mjs";

function makeValidMarketplace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nmg-val-"));
  const catalog = {
    name: "nmg-plugins",
    displayName: "NMG",
    description: "Market",
    owner: { name: "NMG" },
    plugins: [
      {
        name: "nmg-sdlc",
        displayName: "NMG SDLC",
        description: "Desc",
        version: "6.0.0",
        category: "productivity",
        keywords: ["sdlc"],
        harnesses: ["claude", "antigravity", "codex"],
        syncMode: "snapshot",
        upstream: {
          url: "https://github.com/Nunley-Media-Group/nmg-sdlc.git",
          ref: "main",
          sha: "a".repeat(40),
        },
      },
      {
        name: "nmg-router",
        displayName: "NMG Router",
        description: "Router",
        version: "0.14.3",
        category: "productivity",
        keywords: ["router"],
        harnesses: ["claude"],
        syncMode: "pointer",
        upstream: {
          url: "https://github.com/Nunley-Media-Group/nmg-router.git",
          ref: "main",
          sha: "b".repeat(40),
        },
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "catalog.json"), JSON.stringify(catalog, null, 2));
  regenerateManifests(dir);

  const snap = path.join(dir, "plugins/nmg-sdlc");
  fs.mkdirSync(path.join(snap, ".codex-plugin"), { recursive: true });
  fs.mkdirSync(path.join(snap, "skills"), { recursive: true });
  fs.writeFileSync(path.join(snap, "plugin.json"), JSON.stringify({ name: "nmg-sdlc", version: "6.0.0" }));
  fs.writeFileSync(
    path.join(snap, ".codex-plugin/plugin.json"),
    JSON.stringify({ name: "nmg-sdlc", version: "6.0.0", skills: "./skills/" })
  );
  return dir;
}

test("validateMarketplace passes on valid multi-harness catalog", () => {
  const dir = makeValidMarketplace();
  const result = validateMarketplace({ cwd: dir });
  assert.deepEqual(result, { claudeCount: 2, codexCount: 1, antigravityCount: 1 });
});

test("validateMarketplace rejects disallowed key in Antigravity plugin.json", () => {
  const dir = makeValidMarketplace();
  fs.writeFileSync(
    path.join(dir, "plugins/nmg-sdlc/plugin.json"),
    JSON.stringify({ name: "nmg-sdlc", version: "6.0.0", skills: "./skills/" })
  );
  assert.throws(() => validateMarketplace({ cwd: dir }), /disallowed keys: skills/);
});

test("validateMarketplace rejects pointer plugin leaked into Codex marketplace", () => {
  const dir = makeValidMarketplace();
  const codexPath = path.join(dir, ".agents/plugins/marketplace.json");
  const codex = JSON.parse(fs.readFileSync(codexPath, "utf8"));
  codex.plugins.push({ name: "nmg-router", source: { source: "local", path: "./plugins/nmg-router" } });
  fs.writeFileSync(codexPath, JSON.stringify(codex, null, 2));
  assert.throws(() => validateMarketplace({ cwd: dir }), /does not match catalog\.json/);
});

test("validateMarketplace rejects forbidden node_modules or __tests__ inside snapshot", () => {
  const dir = makeValidMarketplace();
  fs.mkdirSync(path.join(dir, "plugins/nmg-sdlc/scripts/__tests__"), { recursive: true });
  assert.throws(() => validateMarketplace({ cwd: dir }), /forbidden entry scripts\/__tests__/);
});
