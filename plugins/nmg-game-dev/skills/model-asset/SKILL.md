---
name: model-asset
description: Use whenever you create or change an asset's geometry or materials in Blender, edit an existing .blend headlessly (blender --background), modify gen/*.py procedural generator scripts, or fix visual/geometry bugs. Models freeform through the Blender MCP with a plan, blockout, spatial inspection, multi-view review, and fix loop
required_mcp: [blender]
required_env: []
unattended_safe: true
---

# Model Asset

Models one asset freeform in the open Blender session, through `execute_blender_code` and `look`,
or updates an existing asset via headless `.blend` edits (`blender --background`), `gen/*.py`
procedural generator scripts, and visual/geometry bug fixes.
It runs an autonomous loop: plan, block out, inspect the geometry numerically and from rendered
views, fix each blocking finding with a small edit, and repeat until the checks pass. Use it when a
developer models or repairs an asset in Blender, before `/finalize-asset` bakes and imports it.

Procedural object-space shader detail passes baked onto an existing multi-part UV atlas (such as
directional tire tread) belong in this skill and `docs/skills/bake-materials.md`, not standalone
`/generate-texture`.

This skill is asset-type agnostic. The plan comes from the developer's description and the asset's
real-world size; no per-asset recipe applies. Rules that hold for every asset live in
`docs/asset-contract.md`.

## Flow

Before creating a **new** 3D asset, resolve the project's `models_3d` provider via
`get_provider_config` or `python -m nmg_game_dev.providers resolve --role models_3d` (passing
`--override blender` or `--override meshy` when the developer's prompt explicitly asks for a
different provider). Never modify `nmg-providers.json` for a per-request override.

- When creating a **new** 3D asset and `models_3d` resolves to `"meshy"` (not overridden to
  Blender), generate the initial collection with the `meshy` MCP (`generate_model`, failing cleanly
  with `meshy.api_key_missing` remediation if `MESHY_API_KEY` is unset), then continue with steps
  5–8 (spatial inspection, multi-view render review, and the fix/refinement loop in Blender).
- When the developer's prompt explicitly overrides `"meshy"` to Blender, or `"blender"` to Meshy,
  honor that substitution for this request only without modifying `nmg-providers.json`.
- When editing an **existing** asset's geometry or materials in Blender, continue editing directly
  in Blender unless the developer explicitly asks to retexture via Meshy (`retexture_model`).
- For generated PBR material textures or 2D UI artwork used with the asset, route through
  `/generate-texture` or `/generate-art` so `nmg-providers.json` defaults and per-request overrides
  are honored.

Run these steps in order. No step waits for approval: when a check fails, fix it and continue on
your own judgment. Stop only when the final presentation is written.

1. Inspect the scene. Call `get_addon_status` for the Blender version and the loaded add-ons, then
   `get_scene_info` for the existing objects and collections. Note any collection that already uses
   the name you plan to use.
2. Plan the asset and capture visual references. Use `search_web` / browser tools to fetch real-world
   reference photos of the asset proportions, ergonomics, and contact posture, then inspect the
   actual captured images with `read_file` (never rely on prose-only summaries). Write the real-world
   dimensions of every part in metres, the target collection `<Name>`, the `asset_class`
   (`small_prop`, `standard_prop`, `hero_prop`, `character`, `environment_piece`, or `terrain`), and
   the list of parts with their placement. For character-to-object interactions or pose contact,
   first measure the receiving cavity with `measure_receiving_cavity` and inspect bone-local mesh
   cross-sections with `inspect_bone_local_slices` before writing orientation math. Construct
   orientation frames directly from orthogonal target vectors (`X × Y == Z`, orthonormalized and
   sign-checked) via `build_orthonormal_frame` — never stack incremental Euler deltas on unknown or
   misposed animation frames.
3. Write one generating script for the asset with `execute_blender_code`. Keep that one script for
   the whole session. Change it with localized edits to a single part or value; never regenerate the
   whole script from the start.
4. Block out. Build every part at its planned dimensions as a mesh object inside collection `<Name>`,
   using the plan's metres as the scale.
5. Inspect and review. Run `inspect_asset` through `execute_blender_code` with the snippet below,
   run hard-fail biomechanical/clearance assertions *before* rendering, render fast clay
   orthographics with `render_clay_orthos`, and run `render_review("<Name>", "<out_dir>", 512)`
   through `execute_blender_code` for front, back, side, three-quarter, and contact close-up views.
   For every character-to-object interaction (hands on grips/levers, feet on floor/pegs, seated hip
   contact), also capture `macro` and `end_on` axis views plus 2D cross-section slice plots
   (`Y-Z` / `X-Z`) via `render_cross_section_slice`. Read each PNG with `look`, and read the
   report's `findings` and `triangles` fields.
6. Fix the blocking findings. Every unwhitelisted finding with `"blocking": true` (`floating`,
   `non_manifold`, `over_budget`, and `interpenetration`) is a **zero-tolerance blocking defect**
   — never treat clipping or interpenetration as advisory. Hard-fail assertions must pass verbatim
   before rendering (`max_penetration_mm == 0`, `wrist_bend_deg < 22°`,
   `elbow_angle ∈ [100°, 145°]`, palm-normal sign check, mesh-to-mesh clearance `> 5 mm`, contact
   `gap <= 2 mm`, and real-world parametric dimension bounds). Never rationalize a failed assertion
   because a perspective render looks "good enough"; fix the mesh, rig, or pose with localized edits
   to the generating script and repeat step 5 until `passed` is true and every assertion holds.
7. Add detail and materials. Run fast workbench clay/wireframe pure-orthographic renders
   (`render_clay_orthos` with `side`, `front`, `top`, and contact close-ups) compared against the
   pre-edit baseline and sibling in-game assets (`render_comparison_sheet`) *before* starting any
   4K Cycles bake. Look up shader nodes by type, never by name:
   `next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")`. Set Principled inputs
   by their current names, and read enum identifiers at runtime rather than hardcoding them. After
   each detail or material pass, run the inspection again and fix any new blocking finding. For an
   `environment_piece`, set the custom property `nmg_trim_atlas` to `True` on each trim-atlas
   material (`material["nmg_trim_atlas"] = True`), so its slots are exempt from the per-slot texel
   density check.
8. Present the result. Before presenting, run an isolated adversarial visual critique pass comparing
   the pure orthographic, macro contact, end-on axis, and 2D cross-section slice renders side-by-side
   against the captured reference photos against an explicit defect checklist: silhouette match, wrist
   straightness, zero interpenetration, and zero floating parts or gaps. Fix any defect it flags
   before concluding. Show the final multi-view renders with `look`, and summarize the inspection:
   `passed`, the count of blocking and non-blocking findings, `triangles.total` against
   `triangles.budget`, and the `headroom`. Then point the developer to `/finalize-asset` to bake and
   import the asset.

### Spatial, contact & visual-review helpers

For multi-part interactions, posed characters, and pre-bake verification, call these add-on helpers
directly through `execute_blender_code` (skip biomechanical/arm-IK checks on static assets that have
no character interaction, while keeping zero-tolerance clipping, captured references, and pre-bake
clay orthos active for every asset):

- `inspect_core.measure_penetration(source_objs, target_objs, tolerance_mm=0.0)` — depsgraph-evaluated
  vertex-level penetration check (`max_penetration_mm == 0` required for unwhitelisted pairs).
- `inspect_core.measure_receiving_cavity(mesh_obj, axis_origin, axis_dir)` — measures the real cavity
  radius/clearance before fitting a grip, limb, or mating part.
- `inspect_core.inspect_bone_local_slices(mesh_obj, armature_obj, bone_name)` — detects baked mesh
  tilt or asymmetry in bone-local coordinates before computing pose rotations.
- `inspect_core.build_orthonormal_frame(...)` — builds orthonormal `X × Y == Z` basis frames from
  target vectors instead of stacking incremental Euler rotations.
- `inspect_core.render_cross_section_slice(objects, plane_origin, plane_normal, out_path)` — writes
  2D `Y-Z` / `X-Z` cross-section slice PNGs proving zero clipping and contact gap bounds.
- `contract_core.render.render_clay_orthos(name, out_dir, baseline_collection=..., sibling_collection=...)`
  and `render_comparison_sheet(...)` — fast ~2 s `BLENDER_WORKBENCH` pure-orthographic clay/wireframe
  renders compared against pre-edit baseline and sibling assets *before* any 4K Cycles bake.

The inspection snippet for step 5 runs in the live session. Replace `<Name>` and `<asset_class>`
before running it:

```python
import json
from nmg_game_dev_blender_addon.inspect_core import inspect_asset

report = inspect_asset("<Name>", "<asset_class>")
print(json.dumps(report, indent=2))
```

Its report has `kind`, `asset`, `class`, `gap_tolerance`, `passed`, `parts` (each with `name`,
`bounds`, `tris`, `non_manifold_edges`, and `geometry`), `findings`, and `triangles`
(`total`, `budget`, `headroom`). `docs/skills/model-asset.md` describes every field and blocking rule.

### Geometry rules for `environment_piece`

An `environment_piece` is often built from many primitives, and the validator's normals and duplicate
checks decide what passes. Build to these rules, which match what `geometry.normals` and
`geometry.duplicates` accept:

- Open sheets (floors, roof planes, decals, ground sheets) are allowed where nothing sees underneath.
  Wind every face of a sheet consistently and make it face the viewer. The check compares neighbouring
  faces only, so a consistently wound sheet passes wherever it sits. Mark intentional open sheets
  with `obj["nmg_open_sheet"] = True` (or assign every face to a material with
  `mat["nmg_open_sheet"] = True`) so `geometry.shredded_mesh` skips them while `geometry.normals`
  still checks winding.
- Closed parts must face outward and stay watertight: after temporary welding (`1e-5` m),
  `geometry.shredded_mesh` warns when open boundary edges exceed `2%` of total edges and fails above
  `5%`, reporting located edge-midpoint samples (`terrain` is exempt). The check also recalculates
  each closed part on its own and reports faces that point inward.
- Non-terrain meshes must not keep unreferenced `color_attributes` layers (such as authoring masks
  like `Dirt`); `geometry.unexpected_color_attribute` fails validation and Desktop cleanup strips
  unreferenced layers before glTF export.
- A closed part must not join itself back with reversed winding through a narrow seam. The check
  reports such a seam as `geometry.twist_seam`, with the seam edges' midpoints; delete the faces at
  those edges and rebuild the join.
- Touching primitives must either merge by distance so they share vertices, or stay about 0.6 mm
  apart. Vertices that coincide without merging raise `geometry.duplicates`.

### Operator alternative

When the add-on's panel is the only path available, run the same inspection from the operator:
`bpy.ops.nmggamedev.inspect_spatial(collection_name="<Name>", asset_class="<asset_class>")`. It stores
the report in `bpy.context.scene.nmg_game_dev.last_result` as JSON. A failure raises `RuntimeError`
that starts with the `inspect.*` code.

### Blender API reference

For the bmesh, modifier, Geometry Nodes, and shader-node calls the loop needs, and for the changes
since Blender 4.x that affect them, read `references/blender-api.md`. Each snippet there runs as
written in headless Blender.

## Failure modes and remediation

- `inspect.collection_missing` → No collection `<Name>` exists in the open file. Create it, or fix the
  name in the inspection call, then rerun step 5.
- `inspect.unknown_asset_class` → The `asset_class` is not one of `small_prop`, `standard_prop`,
  `hero_prop`, `character`, `environment_piece`, or `terrain`. Use one of them, then rerun step 5.
- `variants.budget_override_invalid` → `nmg-budgets.json` cannot be read or has an invalid value. Fix
  the file named in the message, or pass no budget path to use the contract defaults.
- `render.asset_missing` → The collection `<Name>` is not in the open file. Create it, then rerun
  `render_review`.
- `render.empty_asset` → Collection `<Name>` has no geometry to render. Block out the parts, then rerun
  `render_review`.
- `mcp.blender.unreachable` → The Blender MCP cannot be reached. Run `scripts/start-blender-mcp.sh`,
  then rerun the step that failed.
- `meshy.api_key_missing` → `models_3d` resolved to `"meshy"` (or was overridden to Meshy), but
  `MESHY_API_KEY` is not set. Add `MESHY_API_KEY=<key>` to the project's git-ignored `.env`, or
  rerun with an explicit Blender override for this asset.
