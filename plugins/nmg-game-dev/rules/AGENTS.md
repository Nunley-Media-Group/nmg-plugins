# NMG Game Dev Rules

- **Blender asset authoring**: To create or modify an asset's geometry or materials in Blender, use the `model-asset` skill rather than authoring directly via raw `execute_blender_code`. Scene inspection and `finalize-asset` runs are exempt.
- **Game audio generation**: Generate ElevenLabs speech, SFX, and music through `generate-audio` one take at a time (`generations_count: 1`), instrumental unless vocals/lyrics are requested, and import into Godot via `import_audio`.
- **Headless Godot**: Run Godot exclusively via `godot --headless` (no live editor bridge).
