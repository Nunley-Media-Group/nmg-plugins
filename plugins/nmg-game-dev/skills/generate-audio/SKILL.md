---
name: generate-audio
description: Use whenever you generate game sound effects, music, or speech, even for casual requests like "make a door creak" or "I need a battle theme". It resolves each audio role from nmg-providers.json (Lyria 4 music, Gemini 3.8 Flash TTS speech, or optional ElevenLabs MCP), honors per-request provider substitution, runs strictly one take, keeps music instrumental unless vocals with lyrics are requested, builds prompts only from the request and design docs, and imports results with import_audio.
required_mcp: [finalize]
required_env: []
unattended_safe: true
---

# Generate Audio

Generates one sound effect, music track, or speech clip through the project's configured audio
provider (`nmg-providers.json`) and imports the saved file into Godot with `import_audio`. Supports
native Python Gemini API providers via the `finalize` MCP — **Lyria 4 (`lyria-4`)** for music and
**Gemini 3.8 Flash TTS (`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`)** for speech — and
the optional official **ElevenLabs MCP** for music, SFX, or speech.

There is **no** consumer browser automation, no `gemini.google.com` / Google Flow scraping, and no
browser-wake hook. Native Gemini audio calls use `GEMINI_API_KEY` from the environment or the
git-ignored `<project>/.env` file with Prepay billing (Auto-Reload OFF for a $0 overage cap).

For ElevenLabs calls, the `generate_audio_guard` PreToolUse hook covers `creative_generate_speech`
and every audio node type of `creative_generate_in_flow` (step 6 lists them). It denies any such
call whose `generations_count` is not the integer 1, and it points the agent here once per session.
Reference docs: `docs/mcp/gemini-audio.md` and `docs/mcp/elevenlabs.md`.

## Flow

Run these steps in order. Do not generate until steps 1 to 5 are settled.

1. **Resolve the provider.** Call `get_provider_config` (or run
   `python -m nmg_game_dev.providers resolve --role <music|sfx|speech> [--override <provider>]`)
   to resolve the effective provider from `nmg-providers.json` and optional git-ignored
   `nmg-providers.local.json`:
   - `music`: `lyria` | `elevenlabs` | `none`
   - `sfx`: `elevenlabs` | `none`
   - `speech`: `gemini-tts` | `elevenlabs` | `none`
   Honor explicit per-request substitution in every direction (for example, ElevenLabs for a single
   music or speech request on a Lyria/Gemini-TTS project, or Lyria/Gemini-TTS on an
   ElevenLabs-default project) without modifying `nmg-providers.json`. If the resolved provider is
   `none` without an explicit override, or if `lyria` or `gemini-tts` is requested for discrete
   `sfx`, stop before generating and explain remediation (see Failure modes below).
2. **Read the brief.** Read the developer's request and the matching entry in the project's design
   docs, for example `docs/design/systems/audio.md`. The request and that entry are the only
   sources for the prompt.
3. **Read the model.**
   - **ElevenLabs:** Call `creative_get_model_guide` for the model you will use, and
     `creative_get_model_schema` for its parameters. For speech, take the `voice_id` from
     `creative_list_voices` or from the request. Never invent one.
   - **Lyria (`lyria`):** Read `options.lyria.model` from `nmg-providers.json` (default `lyria-4`).
   - **Gemini TTS (`gemini-tts`):** Read `options.gemini-tts` (`model`: `gemini-3.8-flash-tts`
     default or `gemini-3.8-flash-lite-tts`; optional `voice` and `style`).
4. **Write the prompt.** Build it only from the request and the design-doc entry, in the format the
   provider expects. Add no genre, instrument, mood, or vocal element that neither source names. A
   request for a creaking wooden door does not license a tempo, an orchestra, or a choir: the models
   fill every gap with their own defaults, and those defaults are what the developer did not ask
   for. For Gemini TTS, preserve inline vocal tags such as `<laugh>`, `<sigh>`, or `<short pause>`
   when the request or design doc includes them.
5. **Music: instrumental by default.** Keep music instrumental unless the developer explicitly asked for vocals and supplied lyrics.
   When vocals are requested, pass only the developer's lyrics, unchanged, and add no lyric of your
   own.
   - **ElevenLabs:** Set the instrumental option that `creative_get_model_schema` names before
     generating.
   - **Lyria 4:** Keep `instrumental: true` (the default) unless vocals with user-supplied lyrics
     are requested (`instrumental: false` with `lyrics` verbatim).
6. **One take.** Enforce strictly one take per audio generation request across every provider.
   - **Lyria 4 and Gemini TTS:** Pass `generations_count: 1` (the tools reject any other value).
   - **ElevenLabs:** Pass `generations_count: 1` on every audio generation call. Never generate
     several takes to choose from. The generation tools default to several takes per call, and the
     hook denies every other value. The `creative_generate_in_flow` node types that produce audio
     are `tts`, `sfx`, `music`, `dubbing-audio`, `voice-changer`, `voice-isolator`,
     `audio-effects`, `video-to-music`, and `composition`. Pass `generations_count: 1` on the call
     for each of them, the same as on `creative_generate_speech`. Each take is a paid generation,
     so a call left at the default take count spends several takes' credits.
7. **Generate and wait.** Never auto-retry a failed paid generation call on any provider.
   - **Lyria 4 (`music`):** Call `generate_gemini_music` (or
     `python -m nmg_game_dev.gemini.audio music`) with `api_version="v1beta"` and a 300 s timeout,
     requesting 48 kHz 16-bit WAV (`output_format: "wav"`) or MP3.
   - **Gemini TTS (`speech`):** Call `generate_gemini_speech` (or
     `python -m nmg_game_dev.gemini.audio speech`) with optional `model`, `voice`, and `style`.
     Outputs `.wav`.
   - **ElevenLabs (`music`, `sfx`, `speech`):** Call the ElevenLabs MCP generation tool, then poll
     `creative_get_flow_run_status` with the returned `flow_id` and session ids. Wait the
     `poll_after_seconds` the call returns between polls, until the run reports `all_completed` or
     `has_failures`.
8. **Save and import.** Save or keep the generated output path, then call `import_audio` with a
   PascalCase `name`, `kind` set to `music` for music or `sfx` for sound effects, and `loop: true`
   when the brief asks for a looping sound or track or when the chosen PascalCase name ends in
   `Loop`. Give continuous or ambient looping sounds a name ending in `Loop` (for example
   `EngineLoop` or `RainLoop`). `import_audio` has no speech kind, so import a
   speech clip (from Gemini TTS or ElevenLabs) as `sfx`. Report the returned `godot_asset` path.
   If the result also has a `refresh_warning`, report its `message` and `remediation` to the
   developer, and say the sound is still imported: only the Audio name tables were not refreshed.

## Failure modes and remediation

- A role resolves to `none` without an explicit override: stop before generating. Tell the
  developer how to configure a provider in `nmg-providers.json` (or pass an explicit per-request
  override).
- `lyria` or `gemini-tts` is requested for discrete `sfx` (`audio.unsupported_provider`): stop
  before generating. Google AI has no standalone text-to-SFX model; suggest overriding to
  `elevenlabs` or importing an existing sound file with `import_audio`.
- `gemini.api_key_missing`: stop and tell the developer to claim their Ultra API credits in Google
  AI Studio, enable Prepay with Auto-Reload OFF, and set `GEMINI_API_KEY` in the git-ignored
  `<project>/.env` or process environment.
- `gemini.credits_depleted` (HTTP `429`): stop immediately with **no auto-retry**. Tell the
  developer to check their Prepay balance in Google AI Studio or override this request to another
  provider (such as `elevenlabs`).
- `gemini.sdk_missing`: stop and instruct the developer to install the optional dependency with
  `uv sync --extra gemini` (or `pip install 'google-genai>=1.0.0'`).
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
the Flow rules, `tests/unit/gemini/test_gemini_audio.py`, which covers Lyria 4 and Gemini TTS
offline with fake clients, `tests/bdd/test_generate_audio_bdd.py` (hook and skill scenarios in
`tests/bdd/features/generate_audio.feature`), and `tests/bdd/test_gemini_audio_bdd.py`
(`tests/bdd/features/gemini_audio.feature`). The guarded ElevenLabs node types are covered by
`tests/bdd/features/generate_audio_node_types.feature`, run by
`tests/bdd/test_generate_audio_node_types_bdd.py`. The hook is `hooks/generate_audio_guard.py`.
