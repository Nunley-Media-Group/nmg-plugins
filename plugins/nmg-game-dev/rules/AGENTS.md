# NMG Game Dev Rules

- **Blender asset authoring**: To create or modify an asset's geometry or materials in Blender, use the `model-asset` skill rather than authoring directly via raw `execute_blender_code`. Scene inspection and `finalize-asset` runs are exempt.
- **Game audio generation**: Generate game music, SFX, and speech through `generate-audio`, routing each role from `nmg-providers.json` (native Gemini API `lyria-4` music and `gemini-3.8-flash-tts` speech, or optional ElevenLabs MCP for SFX/music/speech) with strictly one take at a time (`generations_count: 1`), instrumental music unless vocals with user-supplied lyrics are requested, zero browser automation, and import into Godot via `import_audio`.
- **Headless Godot**: Run Godot exclusively via `godot --headless` (no live editor bridge).
