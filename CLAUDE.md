# CLAUDE.md

## Project Overview

Claude Code plugin marketplace repository for Nunley Media Group. Each listed plugin lives in its own GitHub repository and is referenced from `.claude-plugin/marketplace.json`.

## Repository Structure

```
.claude-plugin/marketplace.json           — Claude Code marketplace catalog
scripts/validate-marketplace.mjs          — Catalog validator (run in CI)
scripts/record-plugin-release.mjs         — Records a plugin release in releases.json
scripts/poll-plugin-releases.mjs         — Polls each plugin for a new release (scheduled)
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

A plugin release needs no manual change here: its version comes from its own repo's `main`. claude.ai organization sync, however, re-reads this marketplace only when this repo's `main` receives a push, so `record-plugin-release.yml` polls every plugin's `plugin.json` every 10 minutes (the plugin repos are public, so no plugin repo needs a secret; a repo may also dispatch `<plugin>-main-updated` to record a release at once), and when the version changed, `record-plugin-release.yml` records it in `releases.json` and pins that release's commit as the entry's `source.sha`, then pushes. claude.ai's automatic sync reacts to a change in `marketplace.json`, which is why the commit is pinned; a push that only changes other files did not start a sync (2026-12-08). Never hand-edit `releases.json` or a pinned `sha`. A new plugin in a public github.com repo is polled with no further setup. A private plugin repo is not readable by the poll; it needs a dispatch step with a token that can dispatch here.

Plugin development happens entirely in each plugin's own repo. This repo is intentionally thin: it only points users at the plugins that make up the marketplace.
