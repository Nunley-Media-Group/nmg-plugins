# Gemini Audio: Lyria 4 music and Gemini 3.8 Flash TTS speech

nmg-game-dev supports native Python audio generation via the official `google-genai` SDK on
`api_version="v1beta"`, using Prepay-capped Google AI Ultra API credits in Google AI Studio. There
is **no** browser automation of `gemini.google.com` or Google Flow and no browser-wake hook.

Install the optional dependency when using Gemini audio providers:

```bash
uv sync --extra gemini
```

## API key and billing safety

- Reads `GEMINI_API_KEY` from the process environment or the git-ignored `<project>/.env` file via
  `nmg_game_dev.gemini.config`.
- Never writes or commits keys, and redacts the key in every error message and log line.
- Recommended setup: claim your monthly Google AI Ultra credits in Google AI Studio and enable
  **Prepay with Auto-Reload OFF** (Paid-Tier privacy, hard stop at HTTP `429`, $0 overage cap).
- Fails fast with `gemini.api_key_missing` when unset, and with `gemini.credits_depleted` on HTTP
  `429` / exhausted quota. **Never auto-retries** any failed generation call.

## Supported roles and models

| Role | Provider ID | Default model | Allowed models | Output | `import_audio` kind |
| --- | --- | --- | --- | --- | --- |
| `music` | `lyria` | `lyria-4` | `lyria-4` | 48 kHz WAV (`audio/wav`) or MP3 (`audio/mpeg`) | `music` |
| `speech` | `gemini-tts` | `gemini-3.8-flash-tts` | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts` | `.wav` | `sfx` |
| `sfx` | — | Not supported by Google AI | — | Use `elevenlabs` or import a saved file | `sfx` |

Both providers enforce strictly **1 take** (`generations_count: 1`). Lyria 4 keeps music
**instrumental by default** (`instrumental: true`); vocals require `instrumental: false` with the
developer's lyrics passed verbatim. Gemini TTS accepts optional `voice` and `style` controls (from
arguments or `nmg-providers.json` `options.gemini-tts`) and preserves inline vocal tags such as
`<laugh>`, `<sigh>`, and `<short pause>`.

## MCP tools (`finalize` server)

- `generate_gemini_music` — runs `lyria-4` with `api_version="v1beta"` and a 300 s timeout, writes
  a WAV or MP3 file to `--output` or a scratch directory, and returns the metadata JSON including
  `output` for `import_audio(file=..., name=<PascalCase>, kind="music", loop=...)`.
- `generate_gemini_speech` — runs `gemini-3.8-flash-tts` or `gemini-3.8-flash-lite-tts` with
  `api_version="v1beta"`, writes a `.wav` file, and returns metadata JSON including `output` for
  `import_audio(file=..., name=<PascalCase>, kind="sfx")`.

## CLI

```bash
python -m nmg_game_dev.gemini.audio music --prompt "Quiet forest ambience, wooden flute" --format wav --name ForestTheme
python -m nmg_game_dev.gemini.audio speech --text "Watch out! <sigh> We are out of time." --voice Kore --style "urgent, hushed" --name GuardWarning
```

Then import the returned `output` path into Godot with `import_audio` (or
`python -m nmg_game_dev.audio import`).

## Error codes

| Code | Meaning | Remediation |
| --- | --- | --- |
| `gemini.api_key_missing` | `GEMINI_API_KEY` is unset in env and `<project>/.env` | Enable Prepay with Auto-Reload OFF in Google AI Studio and set `GEMINI_API_KEY` |
| `gemini.credits_depleted` | HTTP `429` / exhausted Prepay credits (no auto-retry) | Check balance in AI Studio or override to another provider (e.g. `elevenlabs`) |
| `gemini.sdk_missing` | Optional `google-genai` package is not installed | Run `uv sync --extra gemini` |
| `gemini.invalid_request` | Invalid take count, empty prompt/text, unsupported model/format, or missing lyrics for vocals | Fix arguments and call again |
| `gemini.empty_response` | Response contained no audio bytes | Retry only with the developer's go-ahead |
| `gemini.generation_failed` | Non-429 API error (key redacted, no auto-retry) | Inspect error; retry only with go-ahead or switch provider |
| `audio.unsupported_provider` | `lyria` or `gemini-tts` requested for discrete `sfx` | Use `elevenlabs` for `sfx` or import a saved audio file directly |
| `audio.provider_disabled` | Role configured as `none` without an explicit override | Configure a provider in `nmg-providers.json` or pass an override |
