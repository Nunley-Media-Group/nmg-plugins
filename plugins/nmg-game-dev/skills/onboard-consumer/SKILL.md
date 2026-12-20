---
name: onboard-consumer
description: "Onboard a game project to nmg-game-dev: the Godot project in game/ with the nmg_game_dev add-on and export presets, the Blender start script and hook, the Blender add-on, local texture models, and the contracts. Idempotent; re-runs report drift."
required_mcp: []
required_env: ["PLUGIN_ROOT?", "CLAUDE_PLUGIN_ROOT?", "PROJECT_DIR?", "CLAUDE_PROJECT_DIR?", "TEXTURE_GEN_MODELS_DIR?", "BLENDER_EXTENSIONS_DIR?", "GODOT_BIN?", "FFMPEG_BIN?", "NMG_SDLC_AUTOPILOT?"]
unattended_safe: true
---

# Onboard consumer

Installs everything a consumer game project needs from nmg-game-dev in one run: the Blender start
script and its SessionStart hook, the asset and design contracts, the Godot project in `game/`
(`game/project.godot`, the `nmg_game_dev` add-on, and `game/export_presets.cfg`), the Blender add-on
link, Git LFS tracking for binary assets, and the two local texture models. It also reports whether
Godot 4 and ffmpeg are installed. Every write is idempotent. A re-run reports what has drifted from
the framework and changes nothing unless it is given `--refresh`.

Use it when the developer starts a new consumer project, upgrades nmg-game-dev, or asks to set up or
repair the project. Never edit the installed copies by hand. Run this instead. To move a project
from the previous engine target to Godot, use `/convert-to-godot`, which runs this install itself.

## Flow

1. **Choose default providers per creative role.** Unless `NMG_SDLC_AUTOPILOT=1`:
   - Run `uv run --project "${PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:-<plugin-root>}}" python -m nmg_game_dev.providers show --project "${PROJECT_DIR:-${CLAUDE_PROJECT_DIR:-.}}"`.
   - If `nmg-providers.json` does **not** exist yet, interview the developer for the default provider
     for each of the six creative roles:
     - `textures`: `nano-banana` | `local-mflux` | `procedural`
     - `art_2d`: `nano-banana` | `local-mflux`
     - `music`: `lyria` | `elevenlabs` | `none`
     - `sfx`: `elevenlabs` | `none`
     - `speech`: `gemini-tts` | `elevenlabs` | `none`
     - `models_3d`: `blender` | `meshy`
   - Ask for any relevant provider options:
     - When `nano-banana` is chosen: `options.nano-banana.mode` (`auto` | `antigravity` | `gemini-api`).
     - When `lyria` is chosen: `options.lyria.model` (`lyria-4`).
     - When `gemini-tts` is chosen: `options.gemini-tts.model` (`gemini-3.8-flash-tts` | `gemini-3.8-flash-lite-tts`), plus optional `voice` and `style` strings.
     - When `local-mflux` is chosen: `options.local-mflux.model` (`flux2-klein-4b` | `z-image-turbo`).
   - Pass the selected object as `--providers '<json>'` to the install command below so it writes
     `nmg-providers.json` (`providers_config: installed`).
   - If `nmg-providers.json` **already exists**, display the current effective defaults and ask
     whether to keep them or change any role. Pass `--providers '<json>'` only when the developer
     chooses changes; otherwise omit `--providers` so the existing file is preserved
     (`providers_config: unchanged`).
   - Developers may also keep personal overrides in git-ignored `nmg-providers.local.json` (added
     to `.gitignore` by onboarding). Never store API keys or billing credentials in either file.
   - When using native Gemini API providers (`nano-banana` in `gemini-api` mode, `lyria`, or
     `gemini-tts`), point the developer to the Prepay-capped Google AI Ultra monthly credits setup:
     Google AI Studio → Claim monthly Ultra credits → Prepay with Auto-Reload OFF (Paid-Tier
     privacy, no model training, hard stop at `429` with $0 overage). Store `GEMINI_API_KEY` only in
     git-ignored `.env` (never commit keys; never use `GEMINI_API_KEY` for coding-agent LLM chat).

   Under `NMG_SDLC_AUTOPILOT=1`, do not prompt. Omit `--providers` unless explicitly supplied, so
   onboarding writes default `nmg-providers.json` on a fresh consumer or preserves an existing one.

2. **Choose whether to install local `mflux` models and select the disk.**
   - If neither `textures` nor `art_2d` defaults to `local-mflux` (and `NMG_SDLC_AUTOPILOT` is
     unset), ask the developer whether to skip the 60 GiB local `mflux` model install (passing
     `--skip-local-models`) or still install local models as an on-demand fallback.
   - When skipping local models, pass `--skip-local-models` to `onboard install`. Preflight then
     skips `--models-dir`, Apple Silicon, and 60 GiB free-space checks, and `texture_models`,
     `texture_env`, and `texture_env_local` report `skipped`.
   - When installing local models (unless `NMG_SDLC_AUTOPILOT=1`):
     - Run `uv run --project "${PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:-<plugin-root>}}" python -m nmg_game_dev.onboard volumes`.
     - Keep the volumes with `fits_models: true` (at least 60 GiB free). If none qualify, say so and stop.
     - Ask the developer directly (or with your question tool if available) which qualifying volume should hold the models. Put the
       one with the most free space first and mark it recommended.
     - The models directory is `<chosen mount>/nmg-texture-models`.

   Under `NMG_SDLC_AUTOPILOT=1` without `--skip-local-models`, use `TEXTURE_GEN_MODELS_DIR` without
   asking. If it is unset, the install stops with `onboard.models_dir_missing`. Show that remediation
   and stop.

3. **Run the install.** From the consumer root:
   `uv run --project "${PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT:-<plugin-root>}}" python -m nmg_game_dev.onboard install --consumer "${PROJECT_DIR:-${CLAUDE_PROJECT_DIR:-.}}" [--providers '<json>' | --providers <path>] [--skip-local-models | --models-dir <models dir>] [--no-autostart-hooks | --autostart-hooks]`
   The Godot project lives in `game/` (`game/project.godot`). Add `--game-dir <folder>` only when the
   project keeps it somewhere else. Pass `--no-autostart-hooks` to opt out of the Blender
   SessionStart autostart hook (saves `"autostart_hooks": false` in version-controlled
   `nmg-onboard.json`, removes only the framework's exact `start-blender-mcp.sh` hook from
   `.claude/settings.json` and `.agents/hooks.json`, and keeps it off on later onboard and
   `/convert-to-godot` runs; run `scripts/start-blender-mcp.sh` manually before the first Blender
   MCP use). Pass `--autostart-hooks` to clear the opt-out and restore the hook. The detailed copy,
   link, and merge rules are in `references/install-steps.md`.

4. **Relay the report.** Each step prints one line: `<status> <step>: <detail>`. Statuses are
   `installed`, `unchanged`, `drift`, `refreshed`, `conflict`, and `skipped`. Show every line. For each
   `drift`, the report gives the remediation `re-run with --refresh`. `conflict` means onboarding left
   a file of the developer's alone instead of overwriting it: for `precommit_hook`
   (`onboard.precommit_hook_conflict`) a foreign `pre-commit` hook already exists, and the report's
   remediation is the secret-scan line to add to that hook. Relay that line exactly; the developer
   adds it and re-runs. `skipped` means the step does not apply here or a tool is missing. It is not
   an error:
   - `settings_hooks` and `antigravity_hooks` are skipped when `nmg-onboard.json` sets
     `"autostart_hooks": false` (and `refreshed` when `--no-autostart-hooks` removes the existing
     hook). Start Blender on demand by running `scripts/start-blender-mcp.sh` before the first
     Blender MCP use.
   - `texture_models`, `texture_env`, and `texture_env_local` are skipped when `--skip-local-models`
     is passed.
   - `git_lfs_hooks` and `precommit_hook` are skipped in a folder that is not a git work tree, so
     that consumer has no commit-time secret scan (`/ship` still scans before every build).
     `precommit_hook` is also skipped when the consumer is a subfolder of a larger repository: the
     hook runs the scanner from the repository root, where it would not be found and would block
     every commit. Relay its remediation.
   - `godot_binary` is skipped when Godot 4 is not found (`GODOT_BIN`, then `godot` on PATH, then
     `/Applications/Godot.app`). Relay its remediation: install Godot 4 or set `GODOT_BIN`. Finalize,
     audio import, and ship need it.
   - `ffmpeg_binary` is skipped when ffmpeg is not found (`FFMPEG_BIN`, then PATH). Relay its
     remediation: install ffmpeg or set `FFMPEG_BIN`. Music import needs it. When ffmpeg is found,
     onboarding checks `ffmpeg -encoders` for `libvorbis` and fails with `audio.encoder_missing` if
     missing (`brew install ffmpeg-full` and set `FFMPEG_BIN=/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg`).

   Offer to re-run with `--refresh` when there is drift, and do so only if the developer agrees.

5. **Refresh when asked.** `--refresh` restores drifted framework copies, the framework keys in
   `game/project.godot`, and `game/export_presets.cfg`, and replaces a wrong Blender link. It never
   touches `nmg-budgets.json`, an existing `nmg-providers.json` (unless `--providers` is explicitly
   passed), or the project's own `project.godot` keys. Run it only when the developer asks to repair
   the install.

6. **Point at the next step.** Once the report is clean, direct the developer to
   `docs/onboarding/index.md`, starting with `first-asset.md`.

## Failure modes and remediation

- `onboard.config_invalid` → `nmg-onboard.json` is unreadable, not a JSON object, or sets
  `autostart_hooks` to a non-boolean value. Set `autostart_hooks` to `true` or `false` (or remove
  the key/file to restore the default `true`), then re-run. `.claude/settings.json` is unchanged.
- `onboard.game_dir_invalid` → `--game-dir` must be a relative folder inside the consumer, such as
  `game`.
- `onboard.models_dir_missing` → choose a volume (flow step 2) and re-run with `--models-dir`, or
  pass `--skip-local-models`.
- `providers.config_invalid` / `providers.unknown_role` / `providers.unknown_provider` → fix the
  `--providers` payload or the named config file (`nmg-providers.json` or `nmg-providers.local.json`)
  using the valid roles and providers listed in the remediation.
- `onboard.insufficient_disk` → the chosen volume has less than 60 GiB free while a model is
  missing. Choose another volume or pass `--skip-local-models`. Nothing in the consumer has changed.
- `onboard.unsupported_platform` → the texture models need Apple Silicon macOS. Install the rest on
  this host by re-running with the models already present, or skip the models.
- `onboard.framework_incomplete` → the framework root is incomplete. Check `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT`
  or reinstall the plugin.
- `onboard.git_missing` → install git, then re-run.
- `onboard.git_lfs_missing` → install Git LFS (`brew install git-lfs`), then re-run. Nothing in the consumer has changed.
- `onboard.git_lfs_hooks_failed` → `git lfs install --local` refused to run, usually because the repository already has a custom `pre-push` hook. Resolve that hook, then re-run. The steps before it have already written their files.
- `onboard.precommit_hook_failed` → git could not report the repository's hooks directory
  (`git rev-parse --git-path hooks`). Fix the repository so that command works, then re-run.
- `onboard.model_install_failed` or `onboard.mflux_install_failed` → check disk space and network
  access. The remediation names the `mflux-save` command to re-run.

The install checks every prerequisite before it writes to the consumer. A failed preflight leaves the
consumer unchanged. A missing Godot or ffmpeg never fails the install.
