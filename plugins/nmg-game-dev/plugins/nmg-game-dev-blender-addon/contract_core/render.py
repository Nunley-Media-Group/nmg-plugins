"""Review renders, fast pre-bake clay orthos, comparison sheets, and the texture proof sheet.

Every render runs in a temporary scene that links the asset collections and adds one camera and
one lighting rig. The rig and camera framing are parameterized across EEVEE/WORKBENCH and
PERSP/ORTHO modes without duplicating render loops, and the temporary scene is removed afterward
so the user's open file is unchanged.
"""

from __future__ import annotations

import math
import re
import shutil
import tempfile
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import bpy
from mathutils import Vector

from ..utils.materials import (
    GLTF_OCCLUSION_SOCKET,
    ensure_gltf_output_group,
    is_gltf_output_group,
)
from .report import ContractError
from .sheet import compose_sheet as _compose

REVIEW_SCENE = "__nmg_review"
DEFAULT_RESOLUTION = 1024
SAMPLES = 16
FOCAL_MM = 50.0
SENSOR_MM = 36.0
ELEVATION = math.radians(20.0)
MARGIN = 1.10
DEFAULT_VIEWS: tuple[str, ...] = ("front", "back", "side", "three_quarter")
ORTHO_VIEWS: tuple[str, ...] = ("ortho_front", "ortho_side", "ortho_top")
VIEWS: dict[str, Vector] = {
    "front": Vector((0.0, -1.0, 0.0)),
    "back": Vector((0.0, 1.0, 0.0)),
    "side": Vector((1.0, 0.0, 0.0)),
    "three_quarter": Vector((1.0, -1.0, 0.0)).normalized(),
}
_SUN_ROTATIONS = (
    (math.radians(50.0), 0.0, math.radians(35.0)),
    (math.radians(60.0), 0.0, math.radians(-120.0)),
    (math.radians(30.0), 0.0, math.radians(160.0)),
)
_DATA_KINDS = (
    "objects",
    "collections",
    "meshes",
    "materials",
    "node_groups",
    "images",
    "lights",
    "cameras",
    "worlds",
)
_CLAY_COLOR = (0.72, 0.72, 0.75)


@dataclass(frozen=True)
class _ViewSpec:
    direction: Vector
    elevation: float
    ortho: bool
    macro: bool = False


def _resolve_view_spec(
    view: str,
    end_on_axis: Sequence[float] | None = None,
) -> _ViewSpec:
    if view in VIEWS:
        return _ViewSpec(direction=VIEWS[view], elevation=ELEVATION, ortho=False)
    if view == "ortho_front":
        return _ViewSpec(direction=Vector((0.0, -1.0, 0.0)), elevation=0.0, ortho=True)
    if view == "ortho_side":
        return _ViewSpec(direction=Vector((1.0, 0.0, 0.0)), elevation=0.0, ortho=True)
    if view == "ortho_top":
        return _ViewSpec(direction=Vector((0.0, 0.0, 1.0)), elevation=0.0, ortho=True)
    if view == "end_on":
        axis = _normalize_axis(end_on_axis, default=Vector((0.0, -1.0, 0.0)))
        return _ViewSpec(direction=axis, elevation=0.0, ortho=True)
    if view == "macro":
        if end_on_axis is not None:
            axis = _normalize_axis(end_on_axis, default=VIEWS["three_quarter"])
            return _ViewSpec(direction=axis, elevation=0.0, ortho=False, macro=True)
        return _ViewSpec(
            direction=VIEWS["three_quarter"], elevation=ELEVATION, ortho=False, macro=True
        )
    raise ContractError(
        "render.unknown_view",
        f"Unknown review view '{view}'.",
        "Use front, back, side, three_quarter, ortho_front, ortho_side, ortho_top, end_on, "
        "or macro.",
    )


def _normalize_axis(axis: Sequence[float] | None, *, default: Vector) -> Vector:
    if axis is None:
        return default.copy()
    vec = Vector(tuple(float(c) for c in axis))
    if len(vec) != 3 or vec.length <= 1e-9 or not all(math.isfinite(c) for c in vec):
        raise ContractError(
            "render.invalid_axis",
            f"Axis direction {axis!r} must be a finite non-zero 3D vector.",
            "Pass a non-zero (x, y, z) direction vector.",
        )
    return vec.normalized()


def render_review(
    collection_name: str,
    out_dir: str | Path,
    resolution: int = DEFAULT_RESOLUTION,
    *,
    views: Iterable[str] | None = None,
    engine: str = "EEVEE",
    wireframe: bool = False,
    focus_point: Sequence[float] | None = None,
    focus_radius: float | None = None,
    end_on_axis: Sequence[float] | None = None,
) -> dict[str, Any]:
    """Write ``<out>/<variant>/<Name>_<view>.png`` for each variant and requested view.

    Default ``views`` preserves the canonical four EEVEE perspective renders. Additional view
    presets ``ortho_front``, ``ortho_side``, ``ortho_top``, ``end_on``, and ``macro`` and
    ``engine="WORKBENCH"`` (with optional ``wireframe=True``) share the same render loop.
    """
    asset = bpy.data.collections.get(collection_name)
    if asset is None:
        raise ContractError(
            "render.asset_missing",
            f"No collection named {collection_name} is in the open file.",
            "Open the file that holds the asset, or create its collection, then rerun.",
        )
    requested_views = tuple(views) if views is not None else DEFAULT_VIEWS
    view_specs = {view: _resolve_view_spec(view, end_on_axis) for view in requested_views}
    _resolve_engine_identifier(engine)

    variants: list[tuple[str, bpy.types.Collection]] = [("desktop", asset)]
    mobile = bpy.data.collections.get(f"{collection_name}_Mobile")
    if mobile is not None:
        variants.append(("mobile", mobile))

    files: list[str] = []
    for variant, collection in variants:
        folder = Path(out_dir) / variant
        folder.mkdir(parents=True, exist_ok=True)
        outputs = {view: folder / f"{collection_name}_{view}.png" for view in requested_views}
        _render_views(
            [collection],
            outputs,
            resolution,
            view_specs=view_specs,
            engine=engine,
            wireframe=wireframe,
            focus_point=focus_point,
            focus_radius=focus_radius,
        )
        files += [str(path) for path in outputs.values()]
    return {"files": files}


def render_clay_orthos(
    collection_name: str,
    out_dir: str | Path,
    resolution: int = DEFAULT_RESOLUTION,
    *,
    views: Iterable[str] = ORTHO_VIEWS,
    wireframe: bool = False,
    baseline_collection: str | None = None,
    sibling_collection: str | None = None,
) -> dict[str, Any]:
    """Render fast ``BLENDER_WORKBENCH`` pure-orthographic clay/wireframe views (0° elevation).

    Writes individual ``<out_dir>/<Name>_<view>.png`` renders and, when ``baseline_collection``
    and/or ``sibling_collection`` are provided, writes labeled side-by-side comparison sheets
    without ever invoking Cycles.
    """
    for role, name in (
        ("target", collection_name),
        ("baseline", baseline_collection),
        ("sibling", sibling_collection),
    ):
        if name is None:
            continue
        if bpy.data.collections.get(name) is None:
            raise ContractError(
                "render.asset_missing",
                f"No collection named {name} is in the open file.",
                f"Verify the {role} collection name before running render_clay_orthos.",
            )
    target = bpy.data.collections[collection_name]
    view_tuple = tuple(views)
    view_specs = {view: _resolve_view_spec(view) for view in view_tuple}
    folder = Path(out_dir)
    folder.mkdir(parents=True, exist_ok=True)
    outputs = {view: folder / f"{collection_name}_{view}.png" for view in view_tuple}
    _render_views(
        [target],
        outputs,
        resolution,
        view_specs=view_specs,
        engine="WORKBENCH",
        wireframe=wireframe,
    )
    sheets: list[str] = []
    if baseline_collection is not None or sibling_collection is not None:
        for view in view_tuple:
            sheet_path = folder / f"{collection_name}_{view}_compare.png"
            render_comparison_sheet(
                collection_name,
                sheet_path,
                baseline_collection=baseline_collection,
                sibling_collection=sibling_collection,
                view=view,
                resolution=resolution,
                engine="WORKBENCH",
                wireframe=wireframe,
            )
            sheets.append(str(sheet_path))
    return {
        "files": [str(path) for path in outputs.values()],
        "comparison_sheets": sheets,
        "engine": _resolve_engine_identifier("WORKBENCH"),
        "wireframe": bool(wireframe),
    }


def render_comparison_sheet(
    target_collection: str,
    out_path: str | Path,
    *,
    baseline_collection: str | None = None,
    sibling_collection: str | None = None,
    view: str = "ortho_side",
    resolution: int = DEFAULT_RESOLUTION,
    engine: str = "WORKBENCH",
    wireframe: bool = False,
    shared_scale: bool = True,
) -> dict[str, Any]:
    """Compose a labeled side-by-side comparison PNG for baseline, target, and sibling assets."""
    entries: list[tuple[str, bpy.types.Collection]] = []
    for role, name in (
        ("baseline", baseline_collection),
        ("target", target_collection),
        ("sibling", sibling_collection),
    ):
        if name is None:
            continue
        col = bpy.data.collections.get(name)
        if col is None:
            raise ContractError(
                "render.asset_missing",
                f"No collection named {name} is in the open file.",
                f"Verify the {role} collection name before running render_comparison_sheet.",
            )
        entries.append((f"{role}:{name.lower()}", col))

    spec = _resolve_view_spec(view)
    _resolve_engine_identifier(engine)
    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    workdir = Path(tempfile.mkdtemp(prefix="nmg_compare_"))
    try:
        # Compute a shared framing extent across all compared collections so size drift shows up.
        shared_extent: float | None = None
        if shared_scale and len(entries) > 1:
            extents = [_collection_bounds_span([col])[2] for _, col in entries]
            shared_extent = max(extents)

        panels: list[tuple[str, Path]] = []
        for idx, (label, col) in enumerate(entries):
            panel_path = workdir / f"panel_{idx}.png"
            center, _radius, span = _collection_bounds_span([col])
            radius = (shared_extent if shared_extent is not None else span) / 2.0
            half_fov = math.atan((SENSOR_MM / 2) / FOCAL_MM)
            distance = max(radius, 1e-4) * MARGIN / math.sin(half_fov)
            _render_views(
                [col],
                {view: panel_path},
                resolution,
                frame=(center, distance),
                view_specs={view: spec},
                engine=engine,
                wireframe=wireframe,
                ortho_scale_override=(
                    shared_extent * MARGIN if shared_extent is not None else None
                ),
            )
            panels.append((label, panel_path))
        _compose(panels, destination)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    return {
        "sheet": str(destination),
        "view": view,
        "panels": [label for label, _ in panels],
        "engine": _resolve_engine_identifier(engine),
    }


def render_texture_proof(
    variant_dir: str | Path,
    out_dir: str | Path,
    pre_bake: str | Path | None = None,
    collection: str | None = None,
    resolution: int = DEFAULT_RESOLUTION,
) -> dict[str, Any]:
    """Write <out>/<variant>/<Name>_proof.png: pre-bake, baked, and re-imported side by side."""
    variant = Path(variant_dir)
    glb_files = sorted(variant.glob("*.glb"))
    if not glb_files:
        raise ContractError(
            "render.proof_glb_missing",
            f"No <Name>.glb is in {variant}.",
            "Export the variant before rendering the texture proof.",
        )
    glb = glb_files[0]
    asset = glb.stem
    baked = bpy.data.collections.get(collection or asset)
    if baked is None:
        raise ContractError(
            "render.proof_collection_missing",
            f"No collection named {collection or asset} is in the open file.",
            "Open the file that holds the baked asset, or pass its collection name.",
        )
    if pre_bake is not None and not Path(pre_bake).is_file():
        raise ContractError(
            "render.pre_bake_missing",
            f"The pre-bake render {pre_bake} does not exist.",
            "Render the asset before baking, or omit pre_bake for a two-panel proof.",
        )

    folder = Path(out_dir) / variant.name.lower()
    folder.mkdir(parents=True, exist_ok=True)
    proof = folder / f"{asset}_proof.png"
    workdir = Path(tempfile.mkdtemp(prefix="nmg_proof_"))
    before = _datablock_pointers()
    try:
        baked_png = workdir / "baked.png"
        reimported_png = workdir / "re-imported.png"
        frame = _render_views([baked], {"three_quarter": baked_png}, resolution)
        reimported = _import_reimported(glb, variant)
        _render_views([reimported], {"three_quarter": reimported_png}, resolution, frame)
        panels: list[tuple[str, Path]] = []
        if pre_bake is not None:
            panels.append(("pre-bake", Path(pre_bake)))
        panels += [("baked", baked_png), ("re-imported", reimported_png)]
        _compose(panels, proof)
    finally:
        _remove_new_datablocks(before)
        shutil.rmtree(workdir, ignore_errors=True)
    return {"proof": str(proof)}


def _render_views(
    collections: Iterable[bpy.types.Collection],
    outputs: Mapping[str, Path],
    resolution: int,
    frame: tuple[Vector, float] | None = None,
    *,
    view_specs: Mapping[str, _ViewSpec] | None = None,
    engine: str = "EEVEE",
    wireframe: bool = False,
    focus_point: Sequence[float] | None = None,
    focus_radius: float | None = None,
    ortho_scale_override: float | None = None,
) -> tuple[Vector, float]:
    """Render each view into its output path and return the (center, distance) framing used."""
    collection_list = list(collections)
    scene = bpy.data.scenes.new(REVIEW_SCENE)
    helpers: list[bpy.types.Object] = []
    world: bpy.types.World | None = None
    try:
        for collection in collection_list:
            scene.collection.children.link(collection)
        scene.view_layers[0].update()
        corners = _mesh_world_corners(collection_list)
        if not corners:
            raise ContractError(
                "render.empty_asset",
                "The asset has no mesh to frame.",
                "Add geometry to the asset collection, then rerun the render.",
            )
        center, distance = frame if frame is not None else _frame_corners(corners)
        camera, helpers, world = _build_rig(scene)
        _set_render(scene, resolution, engine=engine, wireframe=wireframe)
        specs = (
            view_specs
            if view_specs is not None
            else {view: _resolve_view_spec(view) for view in outputs}
        )
        for view, path in outputs.items():
            spec = specs[view]
            view_center, view_distance, ortho_scale = _compute_view_framing(
                corners,
                center,
                distance,
                spec,
                focus_point=focus_point,
                focus_radius=focus_radius,
                ortho_scale_override=ortho_scale_override,
            )
            _place_camera(camera, view_center, view_distance, spec, ortho_scale=ortho_scale)
            scene.render.filepath = str(path)
            with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
                bpy.ops.render.render(write_still=True)
            if not path.is_file():
                raise ContractError(
                    "render.failed",
                    f"Blender did not write {path}.",
                    "Check the Blender log, then rerun the render.",
                )
        return center, distance
    finally:
        _teardown(scene, helpers, world)


def _mesh_world_corners(collections: list[bpy.types.Collection]) -> list[Vector]:
    corners: list[Vector] = []
    for collection in collections:
        for obj in collection.all_objects:
            if obj.type == "MESH":
                corners += [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    return corners


def _collection_bounds_span(collections: list[bpy.types.Collection]) -> tuple[Vector, float, float]:
    corners = _mesh_world_corners(collections)
    if not corners:
        raise ContractError(
            "render.empty_asset",
            "The asset has no mesh to frame.",
            "Add geometry to the asset collection, then rerun the render.",
        )
    low = Vector(tuple(min(corner[axis] for corner in corners) for axis in range(3)))
    high = Vector(tuple(max(corner[axis] for corner in corners) for axis in range(3)))
    span = (high - low).length
    return (low + high) / 2, span / 2.0, span


def _frame_corners(corners: list[Vector]) -> tuple[Vector, float]:
    low = Vector(tuple(min(corner[axis] for corner in corners) for axis in range(3)))
    high = Vector(tuple(max(corner[axis] for corner in corners) for axis in range(3)))
    radius = (high - low).length / 2
    half_fov = math.atan((SENSOR_MM / 2) / FOCAL_MM)
    return (low + high) / 2, max(radius, 1e-4) * MARGIN / math.sin(half_fov)


def _compute_view_framing(
    corners: list[Vector],
    default_center: Vector,
    default_distance: float,
    spec: _ViewSpec,
    *,
    focus_point: Sequence[float] | None,
    focus_radius: float | None,
    ortho_scale_override: float | None,
) -> tuple[Vector, float, float]:
    center = default_center
    distance = default_distance
    if focus_point is not None:
        focus_vals = tuple(float(c) for c in focus_point)
        if len(focus_vals) != 3 or not all(math.isfinite(c) for c in focus_vals):
            raise ContractError(
                "render.invalid_focus_point",
                f"focus_point {focus_point!r} must be a finite 3D coordinate.",
                "Pass a (x, y, z) world-space coordinate for focus_point.",
            )
        center = Vector(focus_vals)
    half_fov = math.atan((SENSOR_MM / 2) / FOCAL_MM)
    if spec.macro or focus_radius is not None:
        radius = (
            float(focus_radius)
            if focus_radius is not None
            else max(default_distance * math.sin(half_fov) / MARGIN * 0.35, 1e-3)
        )
        distance = max(radius, 1e-4) * MARGIN / math.sin(half_fov)
        ortho_scale = 2.0 * max(radius, 1e-4) * MARGIN
        return center, distance, ortho_scale

    if not spec.ortho:
        return center, distance, 0.0

    if ortho_scale_override is not None:
        return center, distance, max(ortho_scale_override, 1e-4)

    offset = _camera_offset(spec)
    quat = (-offset).to_track_quat("-Z", "Y")
    right = quat @ Vector((1.0, 0.0, 0.0))
    up = quat @ Vector((0.0, 1.0, 0.0))
    proj_x = [c.dot(right) for c in corners]
    proj_y = [c.dot(up) for c in corners]
    extent = max(max(proj_x) - min(proj_x), max(proj_y) - min(proj_y), 1e-4)
    return center, distance, extent * MARGIN


def _camera_offset(spec: _ViewSpec) -> Vector:
    direction = spec.direction.normalized()
    if abs(direction.z) > 0.99 or spec.elevation == 0.0:
        return direction
    return (
        direction * math.cos(spec.elevation) + Vector((0.0, 0.0, math.sin(spec.elevation)))
    ).normalized()


def _build_rig(
    scene: bpy.types.Scene,
) -> tuple[bpy.types.Object, list[bpy.types.Object], bpy.types.World]:
    world = bpy.data.worlds.new("__nmg_review_world")
    world.use_nodes = True
    background = next(node for node in world.node_tree.nodes if node.type == "BACKGROUND")
    background.inputs["Color"].default_value = (0.5, 0.5, 0.5, 1.0)
    background.inputs["Strength"].default_value = 1.0
    scene.world = world

    helpers: list[bpy.types.Object] = []
    for index, rotation in enumerate(_SUN_ROTATIONS):
        light_data = bpy.data.lights.new(f"__nmg_review_sun_{index}", type="SUN")
        light_data.energy = 3.0
        light = bpy.data.objects.new(light_data.name, light_data)
        light.rotation_euler = rotation
        scene.collection.objects.link(light)
        helpers.append(light)

    camera_data = bpy.data.cameras.new("__nmg_review_camera")
    camera_data.lens = FOCAL_MM
    camera_data.sensor_width = SENSOR_MM
    camera = bpy.data.objects.new("__nmg_review_camera", camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    helpers.append(camera)
    return camera, helpers, world


def _place_camera(
    camera: bpy.types.Object,
    center: Vector,
    distance: float,
    spec: _ViewSpec,
    *,
    ortho_scale: float = 0.0,
) -> None:
    offset = _camera_offset(spec)
    camera.location = center + offset * distance
    camera.rotation_mode = "QUATERNION"
    camera.rotation_quaternion = (center - camera.location).to_track_quat("-Z", "Y")
    if spec.ortho:
        camera.data.type = "ORTHO"
        camera.data.ortho_scale = max(ortho_scale, 1e-4)
    else:
        camera.data.type = "PERSP"
        camera.data.lens = FOCAL_MM
        camera.data.sensor_width = SENSOR_MM
    camera.data.clip_start = min(0.01, max(1e-4, distance * 0.02))
    camera.data.clip_end = max(100.0, distance * 4.0)


def _set_render(
    scene: bpy.types.Scene,
    resolution: int,
    *,
    engine: str = "EEVEE",
    wireframe: bool = False,
) -> None:
    engine_id = _resolve_engine_identifier(engine)
    try:
        scene.render.engine = engine_id
    except TypeError as error:
        raise ContractError(
            "render.engine_missing",
            f"This Blender build does not support render engine '{engine_id}'.",
            "Use a Blender 5.2+ build with EEVEE and Workbench enabled.",
        ) from error
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if engine_id == "BLENDER_WORKBENCH":
        shading = scene.display.shading
        shading.type = "WIREFRAME" if wireframe else "SOLID"
        shading.light = "STUDIO"
        shading.color_type = "SINGLE"
        shading.single_color = _CLAY_COLOR
        shading.show_cavity = True
        shading.show_object_outline = True
        shading.object_outline_color = (0.05, 0.05, 0.06)
        shading.background_type = "VIEWPORT"
        shading.background_color = (0.18, 0.19, 0.22)
        scene.display.render_aa = "8"
    else:
        scene.eevee.taa_render_samples = SAMPLES


def _resolve_engine_identifier(engine: str) -> str:
    normalized = engine.strip().upper()
    if normalized == "EEVEE":
        return _eevee_identifier()
    if normalized in {"WORKBENCH", "BLENDER_WORKBENCH"}:
        # Blender 5.x omits built-in dynamic engines like BLENDER_WORKBENCH from static RNA
        # enum_items; assignment validity is checked in _set_render().
        return "BLENDER_WORKBENCH"
    raise ContractError(
        "render.unknown_engine",
        f"Unsupported render engine '{engine}'.",
        "Use 'EEVEE' or 'WORKBENCH' (Cycles is intentionally excluded from fast review passes).",
    )


def _eevee_identifier() -> str:
    items = bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items
    matches = [item.identifier for item in items if item.identifier.startswith("BLENDER_EEVEE")]
    if not matches:
        raise ContractError(
            "render.engine_missing",
            "This Blender build has no EEVEE render engine.",
            "Run the review renders in Blender 5.2 or newer.",
        )
    return matches[-1]


def _teardown(
    scene: bpy.types.Scene,
    helpers: list[bpy.types.Object],
    world: bpy.types.World | None,
) -> None:
    scene.camera = None
    for obj in helpers:
        data = obj.data
        bpy.data.objects.remove(obj)
        if isinstance(data, bpy.types.Light):
            bpy.data.lights.remove(data)
        elif isinstance(data, bpy.types.Camera):
            bpy.data.cameras.remove(data)
    scene.world = None
    bpy.data.scenes.remove(scene)
    if world is not None:
        bpy.data.worlds.remove(world)


def _import_reimported(glb: Path, variant: Path) -> bpy.types.Collection:
    """Import the GLB into a scratch scene, wire ORM from the exported PNG, and return it."""
    scratch = bpy.data.scenes.new("__nmg_proof_import")
    try:
        with bpy.context.temp_override(scene=scratch, view_layer=scratch.view_layers[0]):
            bpy.ops.import_scene.gltf(filepath=str(glb), disable_bone_shape=True)
        target = bpy.data.collections.new("__nmg_reimported")
        for obj in list(scratch.objects):
            for owner in list(obj.users_collection):
                owner.objects.unlink(obj)
            target.objects.link(obj)
    finally:
        bpy.data.scenes.remove(scratch)
    materials = {
        slot.material
        for obj in target.objects
        for slot in obj.material_slots
        if slot.material is not None
    }
    for material in materials:
        _wire_orm(material, variant)
    return target


def _wire_orm(material: bpy.types.Material, variant: Path) -> None:
    """Route T_<Name>_<Part>_ORM through Separate Color: R to AO, G to Roughness, B to Metallic."""
    tree = material.node_tree
    if tree is None:
        return
    bsdf = next((node for node in tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return
    stem = re.sub(r"\.\d+$", "", material.name).removeprefix("M_")
    orm = variant / f"T_{stem}_ORM.png"
    if not orm.is_file():
        raise ContractError(
            "render.proof_orm_missing",
            f"{orm.name} is missing from {variant}.",
            "Export the variant so its ORM texture sits beside the GLB, then rerun the proof.",
        )
    for link in list(tree.links):
        if link.to_node == bsdf and link.to_socket.name in {"Roughness", "Metallic"}:
            tree.links.remove(link)
        elif is_gltf_output_group(link.to_node) and link.to_socket.name == GLTF_OCCLUSION_SOCKET:
            tree.links.remove(link)
    image = bpy.data.images.load(str(orm), check_existing=False)
    image.colorspace_settings.name = "Non-Color"
    uv = tree.nodes.new("ShaderNodeUVMap")
    uv.uv_map = "UVMap"
    texture = tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    split = tree.nodes.new("ShaderNodeSeparateColor")
    gltf_out = next((node for node in tree.nodes if is_gltf_output_group(node)), None)
    if gltf_out is None:
        gltf_out = tree.nodes.new("ShaderNodeGroup")
        gltf_out.node_tree = ensure_gltf_output_group()
        gltf_out.label = gltf_out.node_tree.name
    tree.links.new(uv.outputs["UV"], texture.inputs["Vector"])
    tree.links.new(texture.outputs["Color"], split.inputs["Color"])
    tree.links.new(split.outputs["Red"], gltf_out.inputs[GLTF_OCCLUSION_SOCKET])
    tree.links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    tree.links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])


def _datablock_pointers() -> dict[str, set[int]]:
    return {kind: {item.as_pointer() for item in getattr(bpy.data, kind)} for kind in _DATA_KINDS}


def _remove_new_datablocks(before: dict[str, set[int]]) -> None:
    """Remove datablocks created since before, so the proof leaves no orphans behind."""
    for kind in _DATA_KINDS:
        collection = getattr(bpy.data, kind)
        created = [
            item for item in collection if item.as_pointer() not in before[kind] and _is_plain(item)
        ]
        for item in created:
            collection.remove(item)


def _is_plain(item: Any) -> bool:
    return not (isinstance(item, bpy.types.Image) and item.type != "IMAGE")
