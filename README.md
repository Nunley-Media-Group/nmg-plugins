# nmg-plugins

Claude Code plugin marketplace by Nunley Media Group.

## Plugins

| Plugin | Description | Source |
|--------|-------------|--------|
| `nmg-sdlc` | Spec-driven delivery for Claude Code: groomed issues, approved BDD specs, and automated implement/verify/deliver workers, in the terminal and in Projects threads. | [Nunley-Media-Group/nmg-sdlc](https://github.com/Nunley-Media-Group/nmg-sdlc) |
| `nmg-router` | Puts non-Claude models into Claude Code's /model picker through the user's own provider logins, with an Anthropic guard on every routed request. | [Nunley-Media-Group/nmg-router](https://github.com/Nunley-Media-Group/nmg-router) |
| `nmg-game-dev` | Blender-first, Godot-shipped content pipeline for NMG games: skills, MCP servers, a Blender add-on and a Godot add-on, through export, signing and shipping. | [Nunley-Media-Group/nmg-game-dev](https://github.com/Nunley-Media-Group/nmg-game-dev) |

## Installation

**From your claude.ai account (recommended).** Add the `Nunley-Media-Group/nmg-plugins` marketplace at claude.ai/customize/plugins, enable the plugins you want, and turn on **Sync automatically**. Claude Code CLI and Desktop sessions signed in to that account, cloud sessions and Projects threads then load the account's copy, and each release reaches it within seconds (see [Releases](#releases)). Cloud sessions and Projects threads load plugins only this way.

**Locally.** Add the marketplace, then install the plugins you want. In Claude Code:

```text
/plugin marketplace add Nunley-Media-Group/nmg-plugins
/plugin install nmg-sdlc@nmg-plugins
/plugin install nmg-router@nmg-plugins
/plugin install nmg-game-dev@nmg-plugins
```

Or from a shell:

```bash
claude plugin marketplace add Nunley-Media-Group/nmg-plugins
claude plugin install nmg-sdlc@nmg-plugins
claude plugin install nmg-router@nmg-plugins
claude plugin install nmg-game-dev@nmg-plugins
```

Each entry tracks its plugin repository's `main` branch. For private repositories, make sure your Git credentials can read both this repository and the plugin repositories. Enable a plugin either from the account or locally, not both, so a session loads one version.

## Updating

An account install updates itself. For a local install:

```bash
claude plugin marketplace update nmg-plugins
claude plugin update nmg-sdlc@nmg-plugins
claude plugin update nmg-router@nmg-plugins
claude plugin update nmg-game-dev@nmg-plugins
```

A session loads its plugins when it starts, so open a new session after an update.

## Releases

A plugin's version is the one in its own `.claude-plugin/plugin.json` on `main`, so a release needs no manual change here. Each entry tracks its plugin repository's `main`, and CI pins the commit of the plugin's latest release:

1. Every push to a plugin repository's `main` dispatches `<plugin>-main-updated` with its version and commit.
2. When the version changed, `record-plugin-release.yml` records it in `releases.json` and pins the commit on the plugin's entry.
3. The record lands as a `release-record/*` pull request that the owner of the `NMG_PLUGINS_PUSH_TOKEN` secret opens and merges at once. claude.ai's automatic sync reacts to that merged pull request (it did not react to direct pushes), so accounts sync the release within seconds.

Without that secret, or if the pull request cannot be opened or merged, the record is pushed directly and an account picks it up only on a manual resync.

## Documentation

Each plugin's full docs live in its own repository. This repository stays thin and only publishes the Claude Code marketplace index.
