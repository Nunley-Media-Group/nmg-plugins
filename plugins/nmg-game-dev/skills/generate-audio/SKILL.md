---
name: generate-audio
description: Use whenever you generate game sound effects, music, or speech, even for casual requests like "make a door creak" or "I need a battle theme". It resolves each audio role from nmg-providers.json (optional ElevenLabs MCP or none), honors per-request provider substitution, runs strictly one take, keeps music instrumental unless vocals with lyrics are requested, builds prompts only from the request and design docs, and imports results with import_audio.
required_mcp: [finalize]
required_env: []
unattended_safe: true
---

# Generate Audio

Generates one sound effect, music track, or speech clip through the optional official **ElevenLabs
MCP** (when enabled for the role in `nmg-providers.json`) and imports the saved file into Godot
with `import_audio`.

There is **no** consumer browser automation, no `gemini.google.com` / Google Flow scraping, and no
browser-wake hook.

For ElevenLabs calls, the `generate_audio_guard` PreToolUse hook covers `creative_generate_speech`
and every audio node type of `creative_generate_in_flow` (step 6 lists them). It denies any such
call whose `generations_count` is not the integer 1, and it points the agent here once per session.
Reference doc: `docs/mcp/elevenlabs.md`.

## Flow

Run these steps in order. Do not generate until steps 1 to 5 are settled.

1. **Resolve the provider.** Call `get_provider_config` (or run
   `python -m nmg_game_dev.providers resolve --role <music|sfx|speech> [--override <provider>]`)
   to resolve the effective provider from `nmg-providers.json` and optional git-ignored
   `nmg-providers.local.json`:
   - `music`: `elevenlabs` | `none`
   - `sfx`: `elevenlabs` | `none`
   - `speech`: `elevenlabs` | `none`
   Honor explicit per-request substitution (for example, overriding a role configured as `none` to
   `elevenlabs` for a single request) without modifying `nmg-providers.json`. If the resolved
   provider is `none` without an explicit override, stop before generating and explain remediation
   (see Failure modes below).
2. **Read the brief.** Read the developer's request and the matching entry in the project's design
   docs, for example `docs/design/systems/audio.md`. The request and that entry are the only
   sources for the prompt.
3. **Read the model.** Call `creative_get_model_guide` for the model you will use, and
   `creative_get_model_schema` for its parameters. For speech, take the `voice_id` from
   `creative_list_voices` or from the request. Never invent one.
4. **Write the prompt.** Build it only from the request and the design-doc entry, in the format the
   provider expects. Add no genre, instrument, mood, or vocal element that neither source names. A
   request for a creaking wooden door does not license a tempo, an orchestra, or a choir: the models
   fill every gap with their own defaults, and those defaults are what the developer did not ask
   for.
5. **Music: instrumental by default.** Keep music instrumental unless the developer explicitly asked for vocals and supplied lyrics.
   When vocals are requested, pass only the developer's lyrics, unchanged, and add no lyric of your
   own. Set the instrumental option that `creative_get_model_schema` names before generating.
6. **One take.** Enforce strictly one take per audio generation request. Pass `generations_count: 1`
   on every audio generation call. Never generate several takes to choose from. The generation tools
   default to several takes per call, and the hook denies every other value. The
   `creative_generate_in_flow` node types that produce audio are `tts`, `sfx`, `music`,
   `dubbing-audio`, `voice-changer`, `voice-isolator`, `audio-effects`, `video-to-music`, and
   `composition`. Pass `generations_count: 1` on the call for each of them, the same as on
   `creative_generate_speech`. Each take is a paid generation, so a call left at the default take
   count spends several takes' credits.
7. **Generate and wait.** Never auto-retry a failed paid generation call. Call the ElevenLabs MCP
   generation tool, then poll `creative_get_flow_run_status` with the returned `flow_id` and session
   ids. Wait the `poll_after_seconds` the call returns between polls, until the run reports
   `all_completed` or `has_failures`.
8. **Save and import.** Save or keep the generated output path, then call `import_audio` with a
   PascalCase `name`, `kind` set to `music` for music or `sfx` for sound effects, and `loop: true`
   when the brief asks for a looping sound or track or when the chosen PascalCase name ends in
   `Loop`. Give continuous or ambient looping sounds a name ending in `Loop` (for example
   `EngineLoop` or `RainLoop`). `import_audio` has no speech kind, so import a speech clip as
   `sfx`. Report the returned `godot_asset` path. If the result also has a `refresh_warning`, report
   its `message` and `remediation` to the developer, and say the sound is still imported: only the
   Audio name tables were not refreshed.

## Failure modes and remediation

- A role resolves to `none` without an explicit override: stop before generating. Tell the
  developer how to enable `elevenlabs` in `nmg-providers.json` (or pass an explicit per-request
  override).
- The ElevenLabs hook denies a call because `generations_count` is missing or is not 1: set
  `generations_count: 1` on that call and retry it once. If the retry is denied too, stop and
  report the denial text. Do not try other values.
- The design docs have no entry for the sound: use the request alone and add nothing beyond it.
  Say in the reply that no design-doc entry exists, so the developer can add one. Do not invent a
  design entry to fill the gap.
- `creative_get_flow_run_status` reports `has_failures`: report the failed run. Do not start
  another generation to retry it. Each generation spends the developer's credits, so a retry needs
  their go-ahead.
- `import_audio` returns `audio.invalid_request`: the name is not PascalCase, the kind is not `sfx`
  or `music`, or the file does not exist. Fix the input and call it again.
- `import_audio` returns the `godot.not_found` warning: the WAV is stored but Godot did not import
  it. Report the warning. Once Godot is installed, call `import_audio` again with the same file,
  name, and kind: the bytes match the stored WAV, so the call re-finishes the sound with its stored
  settings and imports it. A different file under that name stops at `audio.asset_exists`.
- `import_audio` returns a `refresh_warning` (`audio.backlog_invalid`, `audio.table_unreadable`,
  `audio.table_unwritable`, or `audio.duplicate_sound`): the sound was imported, but the Audio name
  tables were not refreshed. Report the `refresh_warning` remediation to the developer and say the
  sound is still imported. After they fix the cause, call `refresh_audio_table`. Do not import the
  sound again.

## Test fixtures

The contract tests are `tests/unit/test_generate_audio_skill.py`, which checks the frontmatter and
the Flow rules, and `tests/bdd/test_generate_audio_bdd.py` (hook and skill scenarios in
`tests/bdd/features/generate_audio.feature`). The guarded ElevenLabs node types are covered by
`tests/bdd/features/generate_audio_node_types.feature`, run by
`tests/bdd/test_generate_audio_node_types_bdd.py`. The hook is `hooks/generate_audio_guard.py`.
