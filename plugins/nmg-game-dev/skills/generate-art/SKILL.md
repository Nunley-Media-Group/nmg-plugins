---
name: generate-art
description: "Generate untiled 2D game art (icons, UI panels, paintings) routed via nmg-providers.json (Nano Banana via Antigravity image-generator or Gemini API, or local mflux) with native alpha support and deterministic finishing."
required_mcp: [texture-gen]
required_env: []
unattended_safe: true
---

# Generate Art

Produces untiled 2D game art takes under `SourceArt/Art/raw/<kind>/` and finishes the picked take
into `game/assets/UI/{Icons,Panels,Paintings}/`, routed through the project's `art_2d` provider in
`nmg-providers.json` (`nano-banana` or `local-mflux`). Explicit per-request overrides never modify
`nmg-providers.json`.

## Flow

1. **Resolve the `art_2d` provider and options.** Run
   `python -m nmg_game_dev.providers resolve --role art_2d` (or consult `get_provider_config`),
   passing `--override <provider>` when the developer explicitly names `nano-banana` or
   `local-mflux` for this request. Never modify `nmg-providers.json` for a single request.
2. **Load project style.** Read `SourceArt/Art/style.json` when present and include its `style`
   sentence in the generation prompt.
3. **Generate raw takes according to the resolved provider.**
   - **`nano-banana`** (check `options.nano-banana.mode`, default `"auto"`):
     - **In Antigravity (`mode: "auto"` or `"antigravity"`):** Delegate raw image creation to
       Antigravity's built-in `image-generator` subagent (zero AI Studio credit spend):
       - For `icon` and `ui`: ask for a **native transparent background** (RGBA PNG, single centered
         subject fully inside the frame with clear margin, no text, no border).
       - For `painting`: ask for a full painterly composition filling the frame (`16:9`, `3:2`, or
         `1:1`, no text, no border).
       Stage the saved file(s) with `import_art` (MCP) or
       `python -m nmg_game_dev.texture art-import --kind <kind> --name <PascalCase> --prompt "<prompt>" --files <p1> [p2 ...] --provider nano-banana`.
     - **In non-Antigravity harnesses (Claude Code / Codex) or `mode: "gemini-api"`:** Call
       `generate_art_gemini` (MCP) or
       `python -m nmg_game_dev.texture gemini-art --kind <kind> --name <PascalCase> --prompt "<prompt>" [--count N] [--aspect A]`.
       It calls `gemini-nano-banana-3` via the `google-genai` SDK on `v1beta` using
       `GEMINI_API_KEY` (Prepay-capped Google AI Ultra credits, Auto-Reload OFF, no auto-retry),
       requests a native transparent background for `icon`/`ui`, and pipes outputs directly through
       `import_art`.
     - **If `mode: "antigravity"` is set in a non-Antigravity harness:** Explain that
       `antigravity` mode requires Antigravity's built-in `image-generator` subagent, and offer to
       override this request to `gemini-api` or `local-mflux` (or update `options.nano-banana.mode`
       to `"auto"` or `"gemini-api"`).
     - `import_art` assigns sequential takes (`1, 2, 3...`), preserves native RGBA alpha, appends
       to `<Name>.json`, and rebuilds `<Name>_sheet.png`.
   - **`local-mflux`:** Call `generate_art` (MCP) with `backend` from `options.local-mflux.model`
     (`flux2-klein-4b` or `z-image-turbo`), then poll `get_texture_job`.
4. **Finish the picked take.** Run `finish_art` (MCP) or
   `python -m nmg_game_dev.texture art-finish --kind <kind> --name <PascalCase> --pick <take>`.
   For `icon` and `ui`, takes with transparent RGBA corners (`8x8` mean alpha `<= 16`) are cropped
   and placed directly from native alpha; opaque takes use the 4-corner flat-background flood-fill
   fallback. `painting` writes RGB with no alpha.
5. **Report outputs.** Share the contact sheet, staged take numbers, and finished game asset paths
   under `game/assets/UI/`.

## Failure modes and remediation

- `gemini.api_key_missing` → Claim monthly Google AI Ultra credits in Google AI Studio, enable
  Prepay with Auto-Reload OFF, add `GEMINI_API_KEY=<key>` to git-ignored `.env`, and retry.
- `gemini.credits_depleted` → HTTP `429` / depleted Prepay credits; stopped immediately with no
  auto-retry ($0 overage). Check your Prepay balance or override to `local-mflux` / `antigravity`.
- `gemini.dependency_missing` → Install the optional SDK with `uv sync --extra gemini`.
- `texture.input_missing` → A file passed to `import_art` is missing or unreadable. Pass a valid
  `.png`, `.jpg`, `.jpeg`, or `.webp` image and rerun.
- `texture.invalid_request` → Invalid `kind`, non-PascalCase `name`, empty prompt, or unsupported
  image format. Fix the named argument.
- `art.take_not_found` → No staged take matches `--pick`. Check `<Name>.json` or rerun staging.
- `art.background_not_flat` → An opaque take's four corners differ in color. Regenerate on a flat
  background or with a native transparent background.
- `art.subject_cropped` → The subject touches the frame border or is empty. Regenerate with margin
  around the subject and rerun `finish_art`.
