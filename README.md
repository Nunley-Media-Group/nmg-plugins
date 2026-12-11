# nmg-plugins

Multi-harness plugin marketplace by Nunley Media Group for **Claude Code**, **Google Antigravity**, and **OpenAI Codex**.

## Plugins

| Plugin | Description | Harnesses | Source |
|--------|-------------|-----------|--------|
| `nmg-sdlc` | Harness-agnostic freeflow software delivery: well-defined GitHub issues, tiered runtime verification, inspected visual/log evidence, fresh-context review, and label-driven versioning. | Claude Code, Antigravity, Codex | [Nunley-Media-Group/nmg-sdlc](https://github.com/Nunley-Media-Group/nmg-sdlc) |
| `nmg-game-dev` | Blender-first, Godot-shipped content pipeline for NMG games: skills, MCP servers, a Blender add-on and a Godot add-on, through export, signing and shipping. | Claude Code, Antigravity, Codex | [Nunley-Media-Group/nmg-game-dev](https://github.com/Nunley-Media-Group/nmg-game-dev) |
| `nmg-router` | Puts non-Claude models into Claude Code's /model picker through the user's own provider logins, with an Anthropic guard on every routed request. | Claude Code | [Nunley-Media-Group/nmg-router](https://github.com/Nunley-Media-Group/nmg-router) |

## Installation

### Claude Code

**From your claude.ai account (recommended).** Add `Nunley-Media-Group/nmg-plugins` at claude.ai/customize/plugins, enable the plugins you want, and turn on **Sync automatically**. Cloud sessions, Projects threads, Desktop, and CLI sessions load plugins automatically and sync within ~13 seconds on each release.

**Locally:**

```bash
claude plugin marketplace add Nunley-Media-Group/nmg-plugins
claude plugin install nmg-sdlc@nmg-plugins
claude plugin install nmg-game-dev@nmg-plugins
claude plugin install nmg-router@nmg-plugins
```

### OpenAI Codex

```bash
codex plugin marketplace add Nunley-Media-Group/nmg-plugins
codex plugin add nmg-sdlc@nmg-plugins
codex plugin add nmg-game-dev@nmg-plugins
```

### Google Antigravity

Antigravity's built-in Marketplace does not take third-party catalog URLs, so register a local clone of `nmg-plugins` via `plugins.json` or install individual plugins directly:

**Option 1 — Load the marketplace via `plugins.json` (global or per-workspace):**

Add `~/.gemini/config/plugins.json` (global) or `<project>/.agents/plugins.json` (workspace):

```json
{
  "entries": [
    {
      "path": "/path/to/nmg-plugins/plugins"
    }
  ]
}
```

Use `"include_only": ["nmg-sdlc"]` or `"exclude": ["nmg-game-dev"]` if you only want specific plugins active in non-game workspaces, or toggle plugins in **Customizations > Installed**. Updating is then just `git pull` inside `nmg-plugins`.

**Option 2 — Install individual plugins via Antigravity CLI / TUI:**

```bash
agy plugin install https://github.com/Nunley-Media-Group/nmg-sdlc
agy plugin install https://github.com/Nunley-Media-Group/nmg-game-dev
```

Or in a session TUI from a local clone: `/plugin install /path/to/nmg-plugins/plugins/nmg-sdlc`.

## Releases & Validation

`catalog.json` drives all three harness manifests (`plugins.json`, `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`) and local snapshots under `plugins/<name>/`.

```bash
node scripts/validate-marketplace.mjs
node --test scripts/__tests__/*.test.mjs
```

When an upstream plugin releases to `main`, `record-plugin-release.yml` updates its snapshot in `plugins/<name>/` (when `syncMode` is `snapshot`), regenerates all catalogs, updates `releases.json` + pinned commit SHAs, and lands the change via a `release-record/*` PR squash-merged with `NMG_PLUGINS_PUSH_TOKEN` so `claude.ai` auto-syncs within seconds.
