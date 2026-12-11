import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  pinSha,
  pluginFor,
  record,
  regenerateManifests,
  runCli,
  syncSnapshot,
} from "../record-plugin-release.mjs";

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nmg-plugins-rec-"));
  const catalog = {
    name: "nmg-plugins",
    displayName: "NMG",
    description: "Test marketplace",
    owner: { name: "NMG" },
    plugins: [
      {
        name: "nmg-sdlc",
        displayName: "NMG SDLC",
        description: "SDLC",
        version: "5.0.0",
        category: "productivity",
        keywords: ["sdlc"],
        harnesses: ["claude", "antigravity", "codex"],
        syncMode: "snapshot",
        upstream: {
          url: "https://github.com/Nunley-Media-Group/nmg-sdlc.git",
          ref: "main",
          sha: "0".repeat(40),
        },
        include: ["VERSION", "plugin.json", ".codex-plugin/plugin.json", "scripts"],
        exclude: ["scripts/__tests__"],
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
          sha: "f".repeat(40),
        },
      },
    ],
  };
  fs.writeFileSync(path.join(dir, "catalog.json"), JSON.stringify(catalog, null, 2));
  fs.writeFileSync(path.join(dir, "releases.json"), JSON.stringify({}, null, 2));
  regenerateManifests(dir);
  return dir;
}

test("pluginFor extracts name from eventType or pluginInput", () => {
  assert.equal(pluginFor({ eventType: "nmg-sdlc-main-updated" }), "nmg-sdlc");
  assert.equal(pluginFor({ pluginInput: "nmg-game-dev", eventType: "x" }), "nmg-game-dev");
  assert.equal(pluginFor({}), "");
});

test("record updates releases.json sorted and detects no-op", () => {
  const dir = makeTempWorkspace();
  const sha = "a".repeat(40);
  const first = record({}, { plugin: "nmg-sdlc", version: "6.0.0", sha, at: "2026-12-11T00:00:00Z", cwd: dir });
  assert.equal(first.changed, true);
  assert.equal(first.releases["nmg-sdlc"].version, "6.0.0");

  const second = record(first.releases, { plugin: "nmg-sdlc", version: "6.0.0", sha, at: "2026-12-11T01:00:00Z", cwd: dir });
  assert.equal(second.changed, false);

  const third = record(first.releases, { plugin: "nmg-sdlc", version: "6.0.0", sha: "b".repeat(40), at: "2026-12-11T02:00:00Z", cwd: dir });
  assert.equal(third.changed, true);
});

test("syncSnapshot copies include paths, drops excluded paths and DS_Store", () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "nmg-src-"));
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), "nmg-dst-"));
  fs.writeFileSync(path.join(src, "VERSION"), "6.0.0\n");
  fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify({ name: "nmg-sdlc", version: "6.0.0" }));
  fs.mkdirSync(path.join(src, ".codex-plugin"), { recursive: true });
  fs.writeFileSync(path.join(src, ".codex-plugin/plugin.json"), JSON.stringify({ name: "nmg-sdlc" }));
  fs.mkdirSync(path.join(src, "scripts/__tests__"), { recursive: true });
  fs.writeFileSync(path.join(src, "scripts/ok.mjs"), "// ok\n");
  fs.writeFileSync(path.join(src, "scripts/.DS_Store"), "junk");
  fs.writeFileSync(path.join(src, "scripts/__tests__/bad.test.mjs"), "// skip\n");

  const target = path.join(dst, "plugins/nmg-sdlc");
  syncSnapshot({
    sourceDir: src,
    targetDir: target,
    include: ["VERSION", "plugin.json", ".codex-plugin/plugin.json", "scripts"],
    exclude: ["scripts/__tests__"],
  });

  assert.equal(fs.existsSync(path.join(target, "scripts/ok.mjs")), true);
  assert.equal(fs.existsSync(path.join(target, "scripts/.DS_Store")), false);
  assert.equal(fs.existsSync(path.join(target, "scripts/__tests__")), false);
});

test("runCli updates catalog, snapshot, releases, and all three harness manifests", () => {
  const dir = makeTempWorkspace();
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "nmg-up-"));
  fs.writeFileSync(path.join(src, "VERSION"), "6.0.0\n");
  fs.writeFileSync(path.join(src, "plugin.json"), JSON.stringify({ name: "nmg-sdlc", version: "6.0.0" }));
  fs.mkdirSync(path.join(src, ".codex-plugin"), { recursive: true });
  fs.writeFileSync(path.join(src, ".codex-plugin/plugin.json"), JSON.stringify({ name: "nmg-sdlc" }));
  fs.mkdirSync(path.join(src, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(src, "scripts/run.mjs"), "// run\n");

  const sha = "1".repeat(40);
  let captured = "";
  const res = runCli({
    argv: ["--plugin", "nmg-sdlc", "--version", "6.0.0", "--sha", sha, "--local-source", src],
    env: {},
    cwd: dir,
    now: () => "2026-12-11T00:00:00Z",
    stdout: { write: (s) => { captured += s; } },
  });

  assert.equal(res.changed, true);
  assert.match(captured, /snapshotSynced=true/);

  const claude = JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin/marketplace.json"), "utf8"));
  assert.equal(claude.plugins.length, 2);
  assert.equal("version" in claude.plugins[0], false);
  assert.equal(claude.plugins[0].source.sha, sha);

  const codex = JSON.parse(fs.readFileSync(path.join(dir, ".agents/plugins/marketplace.json"), "utf8"));
  assert.deepEqual(codex.plugins.map((p) => p.name), ["nmg-sdlc"]);

  const ag = JSON.parse(fs.readFileSync(path.join(dir, "plugins.json"), "utf8"));
  assert.deepEqual(ag, { entries: [{ path: "plugins" }] });

  assert.equal(pinSha(path.join(dir, ".claude-plugin/marketplace.json"), "nmg-router", "e".repeat(40)), true);
});
