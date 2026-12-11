# AGENTS.md

## Project Overview

Multi-harness plugin marketplace repository for Nunley Media Group (Claude Code, Google Antigravity, and OpenAI Codex). `catalog.json` is the canonical source of truth that generates `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, and `plugins.json`.

## Repository Structure

```
catalog.json                               — Canonical multi-harness plugin catalog
plugins.json                               — Generated Antigravity local plugin index
.claude-plugin/marketplace.json            — Generated Claude Code marketplace catalog (url + pinned sha, no versions)
.agents/plugins/marketplace.json           — Generated Codex marketplace catalog (local ./plugins/<name>)
plugins/<name>/                            — Synced runtime snapshots for multi-harness plugins (Codex + Antigravity)
releases.json                              — Last recorded version + sha of each plugin (CI + release script)
scripts/validate-marketplace.mjs           — Cross-harness marketplace validator (run in CI)
scripts/record-plugin-release.mjs          — Records releases, syncs snapshots, regenerates all 3 harness manifests
scripts/__tests__/                         — Zero-dependency Node ESM unit tests
.github/workflows/record-plugin-release.yml
.github/workflows/validate-marketplace.yml
README.md                                  — Public docs for Claude Code, Antigravity, and Codex
```

## Maintaining the Marketplace

1. Edit `catalog.json` when adding/removing a plugin or changing its `harnesses`, `include`, `exclude`, or metadata.
2. Run `node scripts/record-plugin-release.mjs --regenerate-only` (or `--plugin <name> --local-source <dir>` to sync a local checkout into `plugins/<name>/`).
   - `.claude-plugin/marketplace.json` entries keep `"source": { "source": "url", ..., "sha": "<sha>" }` and never declare `"version"` (the validator rejects `"version"` there so `claude.ai` continues reading plugin versions from each upstream `.claude-plugin/plugin.json`).
   - Multi-harness plugins (`harnesses` including `codex` or `antigravity`) use `"syncMode": "snapshot"` into `plugins/<name>/`.
   - Claude-only plugins (`nmg-router`) stay `"syncMode": "pointer"` and are excluded from Codex and Antigravity manifests.
3. Verify: `node scripts/validate-marketplace.mjs && node --test scripts/__tests__/*.test.mjs`.

## Auto-Sync Note (`claude.ai`)

`record-plugin-release.yml` preserves the `NMG_PLUGINS_PUSH_TOKEN` `release-record/*` squash-merged PR flow so `claude.ai` picks up releases within ~13 seconds while simultaneously updating `plugins/<name>/` and all 3 harness catalogs. Never hand-edit `releases.json` or a pinned `sha` in `.claude-plugin/marketplace.json`.
