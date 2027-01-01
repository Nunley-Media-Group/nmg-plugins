# Model asset

`/model-asset` models an asset freeform in the open Blender session, through the Blender MCP, and
checks its own work before `/finalize-asset` bakes and imports it. The agent plans the asset in
metres, blocks it out, inspects it numerically and from rendered views, and fixes each blocking
finding with a small edit. It repeats until the inspection passes. Nothing waits for approval along
the way.

The skill is asset-type agnostic. It has no per-asset recipe, and the rules that apply to every asset
live in `docs/asset-contract.md`.

## When it runs

`/model-asset` runs for any request to create or change an asset's geometry or materials in Blender,
whether or not the request names the skill. Three things route that work to it:

- The skill's `description` in `skills/model-asset/SKILL.md` says it is used for that work.
- The nmg-game-dev block that `/onboard-consumer` writes to `CLAUDE.md` (and `AGENTS.md` when present)
  tells the agent to run `/model-asset` for Blender asset authoring and editing. A re-run replaces an
  older block in place and reports `refreshed`.
- The plugin's `PreToolUse` hook (`hooks/hooks.json`, `hooks/model_asset_reminder.py`) adds a reminder
  the first time a session calls `execute_blender_code`, and stays silent for later calls in that
  session. It only adds context. It never denies or blocks a call.

Scene inspection and `/finalize-asset` runs are exempt. They do not need `/model-asset`, and the
routing above does not apply to them.

## The loop

1. Inspect the scene: `get_addon_status`, then `get_scene_info`.
2. Plan & capture references: fetch real-world reference photos (`search_web` / browser tools) and
   inspect the actual captured images via `read_file` (never prose-only summaries). Record real-world
   dimensions in metres, the collection `<Name>`, `asset_class`, and parts. For character-to-object
   interactions, measure the receiving cavity (`measure_receiving_cavity`) and inspect bone-local
   mesh slices (`inspect_bone_local_slices`) before writing orientation math, and build orthogonal
   basis frames (`X × Y == Z`, `build_orthonormal_frame`) instead of stacking Euler deltas.
3. Write one generating script for the asset and change it with localized edits.
4. Block out the parts inside collection `<Name>`.
5. Inspect with `inspect_asset`, run hard-fail biomechanical/contact assertions before rendering
   (`measure_penetration`), capture clay orthos (`render_clay_orthos`), and render review views
   (`render_review`, adding `macro`, `end_on`, and `render_cross_section_slice` 2D `Y-Z` / `X-Z`
   plots for every contact point). Read every render with `look`.
6. Fix every blocking finding (zero-tolerance clipping: any unwhitelisted `interpenetration` is
   blocking and may never be rationalized), then repeat step 5 until `passed` is true and every
   assertion holds (`max_penetration_mm == 0`, `wrist_bend_deg < 22°`, `elbow_angle ∈ [100°, 145°]`,
   clearance `> 5 mm`, contact `gap <= 2 mm`).
7. Add detail and materials. Run fast `render_clay_orthos` + `render_comparison_sheet` against the
   pre-edit baseline and sibling in-game assets *before* starting any 4K Cycles bake. Re-run the
   inspection after each pass. On an `environment_piece`, set `nmg_trim_atlas` to `True` on each
   trim-atlas material, so its slots are exempt from the per-slot texel density check
   (`docs/asset-contract.md` §6).
8. Run an isolated adversarial visual critic pass comparing orthographic, macro, end-on, and 2D
   slice renders side-by-side against captured reference photos (silhouette match, wrist
   straightness, zero interpenetration, zero floating parts/gaps). Present the final renders and
   the inspection summary, then run `/finalize-asset`.

Static assets without character interactions skip biomechanical/arm-IK checks while still obeying
zero-tolerance clipping, visual reference capture, and pre-bake clay ortho gates.

Skill definition: `skills/model-asset/SKILL.md`. Blender API reference for the loop's calls:
`skills/model-asset/references/blender-api.md`.

## Entry points

All of them call one implementation, `inspect_core.inspect_asset`.

| Entry point | Use it when |
|-------------|-------------|
| `inspect_core.inspect_asset(...)` from `execute_blender_code` | The agent is authoring. This is what the skill's Flow uses. |
| Panel operator `nmggamedev.inspect_spatial` | You are working in the Blender UI and want a dialog. |

```python
from nmg_game_dev_blender_addon.inspect_core import inspect_asset

report = inspect_asset("<Name>", "standard_prop")
print(report["passed"], report["findings"])
```

## Inputs

| Input | Meaning |
|-------|---------|
| `collection` | The asset collection `<Name>`. Its mesh parts are inspected, including parts in nested collections. |
| `asset_class` | One of `small_prop`, `standard_prop`, `hero_prop`, `character`, `environment_piece`, `terrain`. Sets the Desktop triangle budget (contract section 6). `terrain` has no triangle budget; its rules are in contract section 9. |
| `budgets_path` | Optional `nmg-budgets.json`. A `desktop` object in a class's overrides changes the budget this inspection uses. |
| `gap_tolerance` | Metres within which two parts count as touching. Default `0.001` (1 mm). |

The operator takes the same inputs as `collection_name`, `asset_class`, `budgets_path`, and
`gap_tolerance`. It stores the report as JSON in `bpy.context.scene.nmg_game_dev.last_result`.

## Report fields

The report is plain JSON. `json.dumps(report)` always succeeds.

| Field | Meaning |
|-------|---------|
| `kind` | `"inspect"` |
| `asset` | The collection name |
| `class` | The `asset_class` used |
| `gap_tolerance` | The tolerance used, in metres |
| `passed` | `true` exactly when no finding has `"blocking": true` |
| `parts` | One entry per mesh part, sorted by name (see below) |
| `findings` | Every finding, sorted by rule and then by part names |
| `triangles` | `total` triangles across the parts, the Desktop `budget`, and `headroom` (`budget - total`, negative when over) |

Each entry in `parts` carries:

| Field | Meaning |
|-------|---------|
| `name` | The object name |
| `bounds` | `min` and `max` corners of the part's world-space bounds, in metres, rounded to 6 decimals |
| `tris` | Triangles in the evaluated mesh (modifiers applied) |
| `non_manifold_edges` | Edges that do not have exactly two faces, including boundary and wire edges |
| `geometry` | The contract geometry findings for the part, each with `count` and `samples` (see below) |

Each entry in `findings` carries `rule`, `blocking`, `parts`, `message`, and `remediation`. Some
rules add fields:

- `floating` adds `gap`, the distance in metres to the main body. It is `null` when the part has no
  surface to measure from.
- `non_manifold` adds `edges`, the count of offending edges.
- `over_budget` adds `triangles` and `budget`. Its `parts` list is empty, because the budget is for
  the whole asset.
- `interpenetration` names the two parts in `parts`.

The per-part `geometry` entries are the contract checks: `geometry.loose` (loose vertices),
`geometry.zero_area` (zero-area faces), `geometry.duplicates` (duplicate vertices),
`geometry.normals`, `geometry.twist_seam`, and `geometry.shredded_mesh` (plus
`geometry.unexpected_color_attribute` during contract validation). `geometry.normals` judges each
connected island on its own. A closed part must have every face pointing outward. An open sheet (an
island with boundary edges, such as a floor, roof plane, or decal) is checked only for consistent
winding between neighbouring faces, so it passes wherever it sits. `geometry.twist_seam` reports a
seam where a closed part joins itself with reversed winding, so no outward direction is consistent:
it counts the seam edges, and that part adds no `geometry.normals` faces. Finalize cleanup deletes
the faces at those edges. `geometry.shredded_mesh` measures the open boundary-edge ratio after
temporary welding (`1e-5` m) on closed-solid asset classes (`terrain` is exempt): above `2%` it
emits a non-blocking warning and above `5%` it fails, reporting boundary/total edge counts, ratio,
and edge-midpoint samples. Set `obj["nmg_open_sheet"] = True` (or `mat["nmg_open_sheet"] = True` on
all assigned faces' materials) to opt out of `geometry.shredded_mesh` while keeping
`geometry.normals` active. `geometry.unexpected_color_attribute` flags unreferenced
`color_attributes` on non-terrain meshes during validation, and Desktop cleanup strips them before
glTF export. They are reported for reference and never block here. `docs/asset-contract.md` and
`/finalize-asset` own them.

For an `environment_piece` built from many primitives, follow the rules in `docs/asset-contract.md`
section 3: open sheets are wound consistently and face the viewer, closed parts face outward, and
touching primitives either merge by distance so they share vertices or stay about 0.6 mm apart.
Vertices that coincide without merging raise `geometry.duplicates`.

Each geometry entry carries `count`, the total number of offending elements, and `samples`, a list
of up to 5 located elements. The samples are the lowest element indices, so the same asset always
gives the same samples. Each sample has:

- `index`: the vertex index (`geometry.loose`, `geometry.duplicates`), the face index
  (`geometry.zero_area`, `geometry.normals`), or the edge index (`geometry.twist_seam`), or the
  welded edge index (`geometry.shredded_mesh`).
- `position`: the world-space position as three floats rounded to 6 decimals. It is the vertex
  position, the face center for a face, or the edge midpoint for a `geometry.twist_seam` edge (and
  likewise edge midpoints for `geometry.shredded_mesh`).
- `vertex_groups`: the sorted names of the vertex groups the element belongs to. A face lists the
  groups of its vertices, and a duplicate lists the groups of both vertices in the pair. The list is
  empty when the object has no vertex groups.
- `coincides_with`: duplicates only. The index of the vertex the duplicate coincides with.

The entry's `message` keeps the count and names the first sample's position.

## Blocking rules

| Rule | Blocking | Triggers when | Fix |
|------|----------|---------------|-----|
| `floating` | Yes | A part's surface is farther than `gap_tolerance` from every part of the main body | Move or extend the part until it touches the body, or join it to its neighbour |
| `non_manifold` | Yes | A part has edges that do not have exactly two faces | Close the open edges |
| `over_budget` | Yes | The total triangles exceed the Desktop `tris` for the `asset_class` | Remove triangles, or raise the class's Desktop `tris` in `nmg-budgets.json` |
| `interpenetration` | Yes | Two parts' surfaces cross, or a vertex of one part lies deeper than `gap_tolerance` inside the other (unless explicitly whitelisted) | Separate the parts so they only touch, or whitelist intentional joins via `allowed_overlaps` / `nmg_allow_overlap` |

The main body is the connected group of parts with the largest summed bounds volume. Ties go to the
group with more parts, then to the group whose first part name sorts first. Every part outside that
group is floating.

## How the measurements work

- The inspection reads evaluated meshes, so a part that reaches the body only through an Array or a
  Mirror modifier is connected through its evaluated geometry.
- Two parts are connected when their surfaces are within `gap_tolerance` of each other, or when they
  interpenetrate.
- A gap is the smallest distance from a vertex of one part to the surface of the other, in either
  direction. Where the closest points lie in the middle of two edges, the gap can be slightly larger
  than the true minimum.
- Interpenetration counts only when a triangle of one part crosses a triangle of the other. Faces
  that only touch, such as a cap resting flush on the body, are not interpenetration. Coplanar faces
  that overlap on the same plane are not reported.
- Mesh objects with no vertices are skipped. Non-mesh objects, such as empties, lights, and cameras,
  are not parts.
- The inspection is read-only. Each evaluated copy is removed before the call returns, so objects,
  transforms, and datablocks do not change.

## Failure codes

Each failure raises `ContractError` with a `code`, a `message`, and a `remediation`. The operator
reports it as an ERROR, so under `bpy.ops` it raises `RuntimeError` with the code at the start of the
message.

| Code | Meaning | Remediation |
|------|---------|-------------|
| `inspect.collection_missing` | The open file has no collection with the given name | Pass the exact name of `<Name>`, or create the collection |
| `inspect.unknown_asset_class` | The `asset_class` is not in the contract budgets | Use one of the six classes listed above |
| `variants.budget_override_invalid` | `nmg-budgets.json` is unreadable or has an invalid value | Fix the file named in the message, or pass no budget path |

## Related

- `docs/asset-contract.md`: what "done" means for a generated asset, including the budgets in
  section 6.
- `docs/skills/bake-materials.md`: the bake step that `/finalize-asset` runs after the authoring loop.
