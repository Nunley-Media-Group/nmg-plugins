# Rigging and animation

The agent rigs a humanoid it modeled and bakes clips from a local animation
library onto it, all inside Blender. No paid or rate-limited service is
involved. The rig uses the 26 Mannequin-style bone names of the `manny` skeleton, so
every finalized character shares one bone layout. The exported `.glb` imports into Godot
as a scene with a `Skeleton3D`, and its clips import as animation libraries.

## Agent flow

1. **Declare the body type.** Work it out from the request and your own model.
   Only `humanoid` is auto-rigged.
2. **Propose landmarks.** Call `estimate_landmarks(collection)`. It reads the
   collection's mesh and proposes the 19 joints listed below. See
   [Estimating landmarks](#estimating-landmarks).
3. **Review and correct.** Compare the proposal with the mesh, and always do
   this when `confidence` is `low`. Correct every landmark that is wrong, and
   check each pair named in `warnings`. If the estimate fails, supply all 19
   joints yourself, as world-space points in meters.
4. **Rig.** Call `rig_humanoid(collection, body_type, landmarks)`. It builds
   `SK_<Name>` and skins `SM_<Name>` on it.
5. **Import animations.** Call `import_animations(collection, library_dir)`.
   Omit `clips` to bake every clip the library lists.
6. **Export.** Call `export_rigged(collection, out_dir)`.
7. **Finalize.** `finalize_asset` exports every clip on `SK_<Name>` as its own `.glb` under
   `Animations/`, and `import_anims` imports each one into Godot, headless, as an
   `AnimationLibrary` beside the character's Desktop and Mobile variants. Pass `compatible_with` to let the clips play on another
   character's skeleton. The clip steps are cached per clip, so changing one clip re-imports only
   that clip. See `docs/mcp/finalize.md`, "Animation clips".

The functions live in the add-on's `rig_core` package. Call them through
`execute_blender_code`:

```python
from nmg_game_dev_blender_addon.rig_core import (
    estimate_landmarks,
    export_rigged,
    import_animations,
    rig_humanoid,
)

proposal = estimate_landmarks("Hero")
if proposal["status"] == "ok":
    landmarks = proposal["landmarks"]  # review and correct before rigging
    result = rig_humanoid("Hero", "humanoid", landmarks)
    if result["status"] == "ok":
        import_animations("Hero", "/path/to/library")
        export_rigged("Hero", "/path/to/out")
```

Every function returns a dict with `status`. A failure adds `code`, `message`,
and `remediation`. Check `status` before you go on to the next step.

## Estimating landmarks

`estimate_landmarks(collection)` proposes the 19 landmarks from the mesh. It
reads the world-space vertices of every mesh in the collection, the root
`SM_<Name>` and any accessories, and it changes nothing in the scene. The
mesh needs vertices spread over its full height. A coarse remesh can leave
horizontal slices empty, and then the estimate fails with
`rig.crotch_not_found`.

A successful result carries:

- `landmarks`: all 19 keys from the table below, each `[x, y, z]` in meters,
  world space.
- `confidence`: `high` or `low`.
- `warnings`: a list of strings. It is empty when confidence is `high`.

`high` means every left/right pair mirrors across X to within 5% of the
character's height. Pass the landmarks to `rig_humanoid` unchanged. `low` means
at least one pair does not mirror. Each such pair is named in `warnings`, for
example `shoulder_l/shoulder_r are not mirrored across X within 5% of the
height`. Each landmark is the measured position on its own side, never an
average of the two sides. Review and correct the named pairs before rigging.

The estimate needs an A-pose: arms held out and down from the torso, with a
visible gap under each armpit, and legs apart. Stylized proportions work, with a
large head and shoulders near 60% of the height. Accessories that stick out
sideways above the shoulders, such as a hat brim, earrings, or glasses, are
ignored. A T-pose, or arms fused to the torso, fails with `rig.arms_not_found`.
A mesh whose legs never split fails with `rig.crotch_not_found`. A collection
without a root `SM_<Name>` fails with `rig.asset_not_found`. A failure has no
`landmarks` key.

## Landmarks

Each value is `[x, y, z]` in meters, in world space. The character faces −Y, so
its left side is +X.

| Key | Meaning |
| --- | --- |
| `pelvis` | Centre of the pelvis |
| `neck` | Base of the neck |
| `head_top` | Top of the head |
| `shoulder_l`, `shoulder_r` | Shoulder joints |
| `elbow_l`, `elbow_r` | Elbow joints |
| `wrist_l`, `wrist_r` | Wrist joints |
| `hand_tip_l`, `hand_tip_r` | Tip of the hand |
| `hip_l`, `hip_r` | Hip joints |
| `knee_l`, `knee_r` | Knee joints |
| `ankle_l`, `ankle_r` | Ankle joints |
| `toe_l`, `toe_r` | Toe tips |

Side convention: an `_l` landmark has x > 0, and an `_r` landmark has x < 0.
Each `_l` landmark mirrors its `_r` partner across the X axis to within 5% of
the character's height.

The checks run in this order, and the first failure is returned:

1. The body type must be `humanoid`.
2. The collection must hold a root mesh `SM_<Name>`.
3. Every landmark key must be present and finite.
4. Every landmark must sit inside the mesh's bounding box, grown by 2% of the
   height.
5. Sides, mirroring, and vertical order must be correct. The vertical order is
   `head_top > neck > pelvis > knee > ankle`, with the hip between the pelvis
   and the knee.
6. The pose must be neutral. Each shoulder-to-wrist line may be at most 5°
   above horizontal and at most 50° below it. Elbows and knees may bend at most
   15°. Each hip-to-ankle line may lean at most 15° from vertical.

Height is `head_top.z` minus the lower of the two ankle heights. Validation runs
before anything in the scene changes.

## Animation library

A library is a folder with a `library.json` and the clip files it lists:

```json
{"name": "fixture-lib", "skeleton": "mixamo",
 "clips": [{"name": "Idle", "file": "idle.fbx", "frame_start": 1, "frame_end": 30},
           {"name": "Walk", "file": "walk.bvh"}]}
```

- `name` is a non-empty string. It is recorded in the provenance.
- `skeleton` is `mixamo`, `manny`, or `custom`.
- `custom` needs a `bone_map` object that maps each source bone name to a Manny
  bone name.
- Each clip needs a `name` that matches `^[A-Za-z][A-Za-z0-9_]*$` and is unique
  within the library. Its `file` is a relative path ending in `.fbx` or `.bvh`,
  inside the library folder.
- `frame_start` and `frame_end` are optional. They default to the source
  action's range.

Bone maps are applied to the source file's bone names. A `prefix:` such as
`mixamorig:` is ignored when matching.

Built-in bone maps:

- `mixamo`: `Hips` → `pelvis`, `Spine` → `spine_01`, `Spine1` → `spine_03`,
  `Spine2` → `spine_05`, `Neck` → `neck_01`, `Head` → `head`. For each side,
  `Shoulder` → `clavicle`, `Arm` → `upperarm`, `ForeArm` → `lowerarm`,
  `Hand` → `hand`, `UpLeg` → `thigh`, `Leg` → `calf`, `Foot` → `foot`, and
  `ToeBase` → `ball`.
- `manny`: identity over the 26 Manny bones.
- `custom`: the library's `bone_map`.

Whatever the map, the source must reach `pelvis`, `thigh_l`, `thigh_r`,
`calf_l`, `calf_r`, `upperarm_l`, `upperarm_r`, `lowerarm_l`, `lowerarm_r`, and
`head`. A map that misses any of them fails with `anim.bone_map_incomplete`.

Each clip is retargeted from rest. Each mapped bone's world rotation relative to
its rest pose is copied onto the same bone of the rig. The pelvis also gets its
translation, scaled by the ratio of the two pelvis heights. Unmapped bones stay
at rest. Each clip is stored as an action named `<Clip>@SK_<Name>`, for example
`Idle@SK_StreetThug`. Re-importing a clip replaces only that rig's action, and no
`.001` copy is left behind. The rig's `nmg_animations` provenance is keyed by the bare
clip name, `Idle`. So one .blend can hold several rigged characters that each have an
`Idle`: each rig's clip exports as its own `A_<Name>_Idle.glb` (see
`docs/asset-contract.md`, section 7).

An action whose `@` suffix names another rig, such as `Idle@SK_Cop` on `SK_StreetThug`, and two
actions that give one clip name, such as `Idle` and `Idle@SK_StreetThug`, both stop the finalize
export before any file is written. They fail with `finalize.clip_rig_mismatch` and
`finalize.clip_name_duplicate`. Their remediations are in `docs/mcp/finalize.md`, "Errors".

## Built-in library

`import_animations` also bakes a library shipped inside the add-on. It needs no
animation files and reads none. Call it with `library="builtin"` and no folder:

```python
rig_core.import_animations("Hero", library="builtin")
rig_core.import_animations("Hero", library="builtin", clips=["Idle", "Walk"])
```

The built-in clips are `Idle`, `FightIdle`, `Walk`, `Run`, `Punch1`, `Punch2`,
`Punch3`, `Kick`, `Jump`, `JumpKick`, `Hit`, `Knockdown`, `Down`, `GetUp`, `Grab`,
`GrabKnee`, `Throw`, `Held`, `Roar`, `Special`, `Talk`, `Ride`, `RideKickL`, and
`RideKickR`.

- Each clip is a stick-figure pose sequence in character space. The solver turns
  each pose into bone rotations from the rig's own rest pose, so one clip fits any
  `rig_humanoid` character, whatever its proportions or rest arm angle.
- With no `clips`, every built-in clip is baked. `clips=["Idle", "Walk"]` bakes
  only those. An unknown name fails with `anim.clip_not_found`, lists the built-in
  names, and bakes nothing.
- Each clip is an action named `<Clip>@SK_<Name>`. Baking a clip again replaces that
  rig's action with identical keys and provenance, and leaves other rigs' actions alone.
- Clips play in place, with no root motion. `Idle`, `FightIdle`, `Walk`, `Run`,
  `Down`, `Held`, `Talk`, and `Ride` loop (`loop=True`); the remaining built-in clips
  default to `loop=False`. `Walk` and `Run` are authored as half cycles, and the second
  half is the left/right mirror of the first.
- Every Manny bone is keyed in every built-in clip, so a clip never inherits a
  rotation left by the clip played before it. The rig is left in its rest pose.
- Provenance is recorded like a file clip, with `library` `"builtin"`, `file`
  `null`, `skeleton` `"manny"`, `loop`, and a `sha256` of the clip's pose definition.
- Finalize resolves each clip's boolean `loop` flag in order: an explicit boolean
  `nmg_loop` custom property on the Blender action, an explicit boolean `loop` field
  on the library clip (`library.json` or provenance), the built-in clip definition's
  `loop` (recorded in provenance), the looping-name default set (`Idle`, `FightIdle`,
  `Walk`, `Run`, `Down`, `Held`, `Talk`, `Ride`), else `false`. A non-boolean explicit
  `nmg_loop` or `loop` value stops the export with `finalize.clip_loop_invalid` before
  any file is written.

Choose one library source: a `library_dir` folder, or `library="builtin"`.
Passing both, neither, or any other `library` value fails with
`anim.library_invalid` before the scene changes. A `motion_prompt` still reports
`anim.text_motion_unsupported`.

## Result statuses

| Status | Meaning |
| --- | --- |
| `ok` | The step completed. |
| `fallback required` | Fix the input or the library and rerun. |
| `follow-up spike required` | The request is outside the current tooling. |

Codes:

- `rig.unsupported_body` (spike): the body type is `quadruped` or `non_biped`.
- `rig.asset_not_found` (fallback): the collection has no root mesh `SM_<Name>`.
  Both `estimate_landmarks` and `rig_humanoid` return it, naming the real mesh.
- `rig.arms_not_found` (fallback, estimate only): no arm on each side can be
  followed down from an armpit. The pose is a T-pose, or the arms are fused to
  the torso.
- `rig.crotch_not_found` (fallback, estimate only): no crotch is found, or the
  legs do not split below it.
- `rig.landmarks_missing` (fallback): a landmark is missing, not finite, or not
  `[x, y, z]`, or the operator cannot read the landmarks file.
- `rig.landmarks_outside_mesh` (fallback): a landmark is outside the mesh's
  bounding box.
- `rig.unclear_humanoid` (fallback): landmarks are asymmetric, on the wrong
  side, or out of vertical order.
- `rig.pose_not_neutral` (fallback): an arm, elbow, knee, or leg is outside the
  pose limits.
- `rig.weights_failed` (fallback): some vertices get no deform-bone weight.
- `anim.text_motion_unsupported` (spike): a `motion_prompt` was given.
- `anim.rig_missing` (fallback): `SK_<Name>` does not exist yet.
- `anim.library_invalid` (fallback): `library.json` or a clip file breaks the
  rules above, or the library selection is invalid (both a folder and
  `library="builtin"`, neither, or an unknown `library` value).
- `anim.bone_map_incomplete` (fallback): the bone map or the clip file lacks a
  required bone.
- `anim.clip_not_found` (fallback): a requested clip is not in the library, or
  in the built-in library when `library="builtin"`.
- `export.rig_missing` (fallback): `SK_<Name>` does not exist, so there is
  nothing to export.
- `export.name_taken` (fallback): an object named `Armature` already exists and
  would clash with the export rename.

An `ok` rig result carries `asset`, `armature`, `body_type`, `bones`, and
`bone_count`. An `ok` import result carries `asset`, `armature`, and `clips`,
where each clip has its provenance. An `ok` export result carries `asset`,
`armature`, `glb`, `sidecar`, `textures`, and `clips`.

Every `fallback required` remediation ends with an optional note: Mixamo can be
used by hand as a manual fallback. Nothing in nmg-game-dev contacts Mixamo or
any other service.

A rerun of `rig_humanoid` replaces the rig only when the new skinning passes the
weight check. The earlier rig, its Armature modifier, the parenting, and the
vertex weights are set aside while the new attempt is built and checked. A
failed attempt removes the new rig and restores the earlier one exactly. The
scene is left as it was before the call.

## Pose math & forearm-roll arm IK

Before authoring procedural pose math or IK constraints on a rigged character:

1. **Inspect bone-local mesh slices first.** Skinned hand/limb meshes can carry baked tilt relative
   to their bone's local axes. Call `inspect_core.inspect_bone_local_slices(mesh_obj, armature_obj,
   bone_name)` before computing grip or contact rotations so your frame math matches the real
   deformed silhouette rather than guessing from bone roll alone.
2. **Build orthogonal basis frames directly.** Construct target orientations from orthonormalized,
   sign-checked target vectors (`X × Y == Z` via `inspect_core.build_orthonormal_frame(...)`)
   instead of stacking incremental Euler deltas onto unknown or flexed animation frames.
3. **Measure receiving cavities.** Call `inspect_core.measure_receiving_cavity(...)` before fitting
   hands around grips, levers, or props, and assert zero unwhitelisted penetration with
   `inspect_core.measure_penetration(..., tolerance_mm=0.0)`.

### Godot 4 `NmgArmIkModifier`

Two-bone arm IK that overrides the `hand` rotation without rotating `lowerarm` creates an abrupt
candy-wrapper twist at the wrist. The Godot add-on ships `NmgArmIkModifier`
(`plugins/nmg-game-dev-godot-addon/addons/nmg_game_dev/nmg_arm_ik_modifier.gd`), a statically typed
`SkeletonModifier3D` that solves two-bone arm IK and distributes hand twist smoothly along
`lowerarm` via singularity-free swing-twist quaternion decomposition (`q = q_swing * q_twist`) around
`lowerarm`'s longitudinal axis while preserving exact world-space hand position and orientation.

Key exports (defaults match the `manny` layout; override for custom skeletons or the `_r` side):

| Property | Default | Meaning |
| --- | --- | --- |
| `upperarm_bone` | `"upperarm_l"` | Shoulder bone name (use `"upperarm_r"` for right arm) |
| `lowerarm_bone` | `"lowerarm_l"` | Forearm bone name receiving distributed twist |
| `hand_bone` | `"hand_l"` | Wrist/hand bone name preserving exact target pose |
| `twist_ratio` | `0.6` | Fraction (`0.0`–`1.0`) of forearm twist applied to `lowerarm` |
| `target_node_path` | `NodePath("")` | Optional `Node3D` whose global transform drives the hand |
| `target_transform` | `Transform3D.IDENTITY` | Direct global target when `use_target_transform` is `true` |
| `pole_direction` | `Vector3.BACK` | Elbow bend plane hint in skeleton local space |

Pure static helpers `decompose_swing_twist(q, twist_axis)` and
`distribute_forearm_twist(hand_local_delta, twist_axis, twist_ratio)` expose the twist math directly
for deterministic unit testing across both left and right bone orientations.

## Operators

The same functions run from the add-on panel, under the NMG tab:

- `nmggamedev.rig_humanoid` wraps `rig_humanoid`. Inputs: collection, body
  type, and a landmarks JSON file.
- `nmggamedev.import_animations` wraps `import_animations`. Inputs: collection,
  library source (`Animation folder`, the default, or `Built-in library`), library
  folder (for the folder source; leave it empty for the built-in library),
  comma-separated clips, and motion prompt.
- `nmggamedev.export_rigged` wraps `export_rigged`. Inputs: collection and
  output folder.

Each operator stores its result on `scene.nmg_game_dev.last_result` and returns
`FINISHED` when the status is `ok`. Otherwise it returns `CANCELLED` and reports
the code, message, and remediation.
