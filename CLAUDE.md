# CLAUDE.md

## Project Overview

Claude Code plugin marketplace repository for Nunley Media Group. Each listed plugin lives in its own GitHub repository and is referenced from `.claude-plugin/marketplace.json`.

## Repository Structure

```
.claude-plugin/marketplace.json           — Claude Code marketplace catalog
scripts/validate-marketplace.mjs          — Catalog validator (run in CI)
scripts/record-plugin-release.mjs         — Records a plugin release in releases.json
releases.json                             — Last recorded version of each plugin (written by CI only)
.github/workflows/record-plugin-release.yml — Records a release on a plugin repo's dispatch
.github/workflows/validate-marketplace.yml — Validates the catalog on PRs and pushes
README.md                                 — Public docs: how to add the marketplace, plugin pointers
```

## Maintaining the Marketplace

When adding or removing a plugin:

1. Edit `.claude-plugin/marketplace.json`:
   - Add or remove an entry in the `plugins` array.
   - For a plugin repo whose `.claude-plugin/plugin.json` lives at the repo root, use
     `{"source": {"source": "url", "url": "https://github.com/owner/name.git", "ref": "main"}}`.
   - If the plugin lives in a subdirectory, use `source: "git-subdir"` with a `path`.
   - Include `description` and `category`. Do not set `version`: the version comes from the plugin repo's `.claude-plugin/plugin.json`, and the validator rejects it. Do not hand-set `sha` either: CI pins it to each release's commit (see below).
2. Run `node scripts/validate-marketplace.mjs`.
3. Update `README.md` to list the plugin and its source repo.
4. Open a PR.

A plugin release needs no manual change here: its version comes from its own repo's `main`. claude.ai organization sync, however, re-reads this marketplace only when this repo's `main` receives a push, so each plugin repo dispatches `<plugin>-main-updated` (with `version` and `sha`) on every push to its `main`, using the repository secret `NMG_PLUGINS_DISPATCH_TOKEN`, and when the version changed, `record-plugin-release.yml` records it in `releases.json` and pins that release's commit as the entry's `source.sha`, then pushes. The commit is pinned so that each release changes `marketplace.json` itself. claude.ai's "Sync automatically" did not react to pushes made with the workflow's own `GITHUB_TOKEN` (github-actions[bot]), only to pushes by a person (2026-12-08), and a direct push as a person (22:23:55) did not start one either; every sync seen followed a merged pull request. So, when the repository secret `NMG_PLUGINS_PUSH_TOKEN` (a token of a person with Contents and Pull requests read/write on this repository) is set, the workflow lands the record as a `release-record/*` PR that the token owner opens and squash-merges at once, and falls back to a direct push if that fails. Never hand-edit `releases.json` or a pinned `sha`. A new plugin adds its event type to the workflow, a `sync-marketplace-pointer.yml` dispatch step to its own repo, and that secret to its repo.

Plugin development happens entirely in each plugin's own repo. This repo is intentionally thin: it only points users at the plugins that make up the marketplace.
