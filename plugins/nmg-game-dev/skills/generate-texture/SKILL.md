---
name: generate-texture
description: "Generate standalone seamless/tileable PBR textures routed via nmg-providers.json (Nano Banana via Antigravity image-generator or Gemini API, local mflux, or procedural Blender materials) with deterministic seam repair and map derivation. For procedural object-space shader maps baked onto an existing multi-part UV atlas, use model-asset and bake-materials instead."
required_mcp: [texture-gen]
required_env: []
unattended_safe: true
---

# Generate Texture

Produces contract-ready standalone seamless/tileable albedo textures and optional PBR maps
(`_N`, `_R`, `_M`, `_AO`) under `SourceArt/Textures/Generated/<name>/`, routed through the project's
`textures` provider in `nmg-providers.json` (`nano-banana`, `local-mflux`, or `procedural`). Every
available provider stays callable on demand via explicit per-request prompt overrides without
modifying `nmg-providers.json`.

**Scope boundary:** Use `/generate-texture` for standalone tileable material textures. For
procedural object-space shader detail passes baked onto an existing multi-part UV atlas (for
example, directional tire tread on a vehicle wheel atlas), use `/model-asset` and
`docs/skills/bake-materials.md` instead.

## Flow

1. **Resolve the `textures` provider and options.** Run
   `python -m nmg_game_dev.providers resolve --role textures` (or consult `get_provider_config`),
   passing `--override <provider>` when the developer explicitly names `nano-banana`, `local-mflux`,
   or `procedural` for this request. Never modify `nmg-providers.json` for a single request.
2. **Generate the raw image according to the resolved provider.**
   - **`nano-banana`** (check `options.nano-banana.mode`, default `"auto"`):
     - **In Antigravity (`mode: "auto"` or `"antigravity"`):** Delegate image generation to
       Antigravity's built-in `image-generator` subagent (zero AI Studio credit spend) with a
       seamless, flat top-down orthographic PBR albedo framing prompt (uniform diffuse lighting, no
       shadows, no perspective, edge-to-edge fill, no text or watermark), then pass the saved file
       to `import_texture` (MCP) or
       `python -m nmg_game_dev.texture import-texture --file <path> --name <name> --prompt "<prompt>" --provider nano-banana [--resolution 1024] [--maps <preset>] [--ao]`.
     - **In non-Antigravity harnesses (Claude Code / Codex) or `mode: "gemini-api"`:** Call
       `generate_texture_gemini` (MCP) or
       `python -m nmg_game_dev.texture gemini-texture --prompt "<prompt>" [--name <name>] [--resolution 1024] [--maps <preset>] [--ao]`.
       It calls `gemini-nano-banana-3` via the `google-genai` SDK on `v1beta` using
       `GEMINI_API_KEY` (Prepay-capped Google AI Ultra credits, Auto-Reload OFF, no auto-retry)
       and pipes the output directly through `import_texture`.
     - **If `mode: "antigravity"` is set in a non-Antigravity harness:** Explain that
       `antigravity` mode requires Antigravity's built-in `image-generator` subagent, and offer to
       override this request to `gemini-api` or `local-mflux` (or update `options.nano-banana.mode`
       to `"auto"` or `"gemini-api"`).
     - `import_texture` validates input, resizes to a power-of-two square (256–2048), runs
       `fix_seam()`, assigns sequential takes (`1, 2, 3...`), derives optional PBR maps + AO,
       appends to `textures.json`, and rebuilds `contact_sheet_NNN.png`.
   - **`local-mflux`:** Call `generate_textures` (MCP) with `backend` from
     `options.local-mflux.model` (`flux2-klein-4b` or `z-image-turbo`, or `both`), then poll
     `get_texture_job`.
   - **`procedural`:** Author procedural Blender material nodes in `/model-asset` instead of
     generating an image file.
3. **Report the output.** Share the generated albedo path, derived maps, seam status (`seamless`),
   take number, manifest path, and contact sheet path.

## Failure modes and remediation

- `gemini.api_key_missing` → Claim monthly Google AI Ultra credits in Google AI Studio, enable
  Prepay with Auto-Reload OFF, add `GEMINI_API_KEY=<key>` to git-ignored `.env`, and retry.
- `gemini.credits_depleted` → HTTP `429` / depleted Prepay credits; stopped immediately with no
  auto-retry ($0 overage). Check your Prepay balance or override to `local-mflux` / `antigravity`.
- `gemini.dependency_missing` → Install the optional SDK with `uv sync --extra gemini`.
- `texture.input_missing` → The image file passed to `import_texture` does not exist or cannot be
  read. Pass a readable `.png`, `.jpg`, `.jpeg`, or `.webp` image and rerun.
- `texture.invalid_request` → Resolution is not a power of two in 256–2048, prompt is empty, format
  is unsupported, `--ao` lacks `--maps`, or the material preset is invalid. Fix the named argument.
- `texture.dependencies_missing` / `not_installed` (for `local-mflux`) → Install local models via
  `/onboard-consumer`, or override this request to `nano-banana` or `procedural`.
