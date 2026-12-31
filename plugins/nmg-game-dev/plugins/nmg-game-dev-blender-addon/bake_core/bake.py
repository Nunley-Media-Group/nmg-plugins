"""Cycles bake of each channel into float images, from temporary per-channel material copies.

Base color, roughness, and metallic are baked as EMIT of an Emission substitute for each
Principled BSDF, so Mix and Add Shader trees and any coordinates are handled. Normal uses
NORMAL in tangent space (OpenGL swizzle) and AO uses AO on the authored materials' copies.
The authored materials are never changed: every pass runs on a copy that is removed afterward.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager, nullcontext

import bpy
import numpy as np

from .channel_proof import is_flat_ao
from .errors import BakeError

CHANNELS: tuple[str, ...] = ("BC", "ROUGH", "METAL", "N", "AO")
MIN_AO_DISTANCE = 0.5
DEFAULT_AO_DISTANCE = 10.0
AO_EMIT_MIN_SAMPLES = 8
BAKE_TYPES: dict[str, str] = {
    "BC": "EMIT",
    "ROUGH": "EMIT",
    "METAL": "EMIT",
    "N": "NORMAL",
    "AO": "AO",
}
# Principled input whose value each EMIT channel reads.
_EMIT_SOCKET: dict[str, str] = {"BC": "Base Color", "ROUGH": "Roughness", "METAL": "Metallic"}
_NORMAL_KWARGS: dict[str, str] = {
    "normal_space": "TANGENT",
    "normal_r": "POS_X",
    "normal_g": "POS_Y",
    "normal_b": "POS_Z",
}
TARGET_NODE = "__nmg_bake_target"


def bake_margin(size: int) -> int:
    """Island margin in pixels: four pixels, or size/128 when larger (design § Baking)."""
    return max(4, size // 128)


def select_device(requested: str) -> str:
    """Set the context scene to Cycles and return the device used: GPU only when available."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    if requested == "GPU" and _gpu_available():
        scene.cycles.device = "GPU"
        return "GPU"
    scene.cycles.device = "CPU"
    return "CPU"


def configure(samples: int) -> None:
    bpy.context.scene.cycles.samples = samples


def new_channel_image(name: str, size: int) -> bpy.types.Image:
    """A float RGBA image that a bake writes raw values into; the pack step encodes it."""
    image = bpy.data.images.new(name, size, size, alpha=True, float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    return image


def _invoke_bake(**kwargs: object) -> object:
    """Thin wrapper around ``bpy.ops.object.bake`` so tests can intercept Cycles calls cleanly."""
    return bpy.ops.object.bake(**kwargs)


def bake_channel(
    meshes: Sequence[bpy.types.Object],
    sources: Sequence[bpy.types.Material],
    targets: Sequence[bpy.types.Image],
    channel: str,
    size: int,
    *,
    allow_ao_fallback: bool = True,
) -> None:
    """Bake one channel of every source material into targets[i], one source per pass.

    Each pass leaves exactly one image-texture node in the object: the active source's target.
    The other copies carry no image node, so their faces cannot bake into another source's image.
    targets may repeat one image (a merged atlas): the image clears on its first pass only, and
    later passes add their faces to it.

    Probe finding (Blender 5.2.3, headless): one bake call whose two materials target a single
    shared image overwrites the whole image with the last material's value, which is why the
    atlas is baked in sequential passes instead.
    """
    copies = [_channel_copy(source, channel, index, size) for index, source in enumerate(sources)]
    fallback_copies: list[bpy.types.Material] = []
    originals = {mesh.name: list(mesh.data.materials) for mesh in meshes}
    active_slots = {mesh.name: mesh.active_material_index for mesh in meshes}
    index_of = {source.as_pointer(): index for index, source in enumerate(sources)}
    try:
        for mesh in meshes:
            slots = mesh.data.materials
            for slot_index, material in enumerate(list(slots)):
                if material is not None and material.as_pointer() in index_of:
                    slots[slot_index] = copies[index_of[material.as_pointer()]]
        _select(meshes)
        cleared: set[int] = set()
        fallback_targets: set[int] = set()
        ao_guard = (
            _ao_environment(meshes, bpy.context.scene)
            if channel == "AO"
            else nullcontext(DEFAULT_AO_DISTANCE)
        )
        with ao_guard as ao_distance:
            for active, _ in enumerate(copies):
                _prepare_target_pass(copies, targets, active)
                image_key = targets[active].as_pointer()
                clear = image_key not in cleared
                cleared.add(image_key)
                _invoke_bake(
                    type=BAKE_TYPES[channel],
                    margin=bake_margin(size),
                    use_clear=clear,
                    target="IMAGE_TEXTURES",
                    save_mode="INTERNAL",
                    **(_NORMAL_KWARGS if channel == "N" else {}),
                )
                if (
                    channel == "AO"
                    and allow_ao_fallback
                    and (image_key in fallback_targets or _image_is_flat_ao(targets[active]))
                ):
                    fallback_targets.add(image_key)
                    fallback = _ao_emit_fallback(
                        meshes,
                        copies,
                        active,
                        targets[active],
                        size,
                        ao_distance=ao_distance,
                        clear=clear,
                    )
                    fallback_copies.append(fallback)
    except RuntimeError as error:
        raise BakeError(
            "internal_error",
            f"Blender refused the {channel} bake: {error}",
            target=sources[0].name if sources else "",
        ) from error
    finally:
        for mesh in meshes:
            _restore_slots(mesh, originals[mesh.name])
            mesh.active_material_index = active_slots[mesh.name]
        for copy in [*copies, *fallback_copies]:
            bpy.data.materials.remove(copy)


def bake_transfer(
    source: bpy.types.Object,
    copy: bpy.types.Object,
    channel: str,
    target: bpy.types.Image,
    size: int,
    cage_extrusion: float,
    max_ray_distance: float,
    clear: bool,
) -> None:
    """Selected-to-active bake of one channel: source's surface onto copy's target image (#139).

    For the pass, the source's slots hold channel copies of its materials (EMIT for base color,
    roughness, and metallic; tangent-space NORMAL; AO), and the copy's only slot holds a temporary
    material whose image node is the active target. Both are restored afterward, so the source
    keeps its authored materials. clear is True only on the first pass into a shared target.
    """
    channel_copies: dict[int, bpy.types.Material] = {}
    replacements: dict[int, bpy.types.Material] = {}
    target_material = _target_material(target)
    try:
        for index, material in enumerate(source.data.materials):
            if material is None:
                continue
            key = material.as_pointer()
            if key not in channel_copies:
                channel_copies[key] = _channel_copy(material, channel, len(channel_copies), size)
            replacements[index] = channel_copies[key]
        with _slots_replaced(source, replacements):
            _set_slots(copy, target_material)
            select_only([source, copy], copy)
            _run_bake(
                BAKE_TYPES[channel],
                margin=bake_margin(size),
                clear=clear,
                selected=True,
                cage_extrusion=cage_extrusion,
                max_ray_distance=max_ray_distance,
                normal=channel == "N",
            )
    finally:
        copy.data.materials.clear()
        bpy.data.materials.remove(target_material)
        for material in channel_copies.values():
            bpy.data.materials.remove(material)


def bake_coverage(
    source: bpy.types.Object,
    copy: bpy.types.Object,
    target: bpy.types.Image,
    cage_extrusion: float,
    max_ray_distance: float,
    clear: bool,
) -> None:
    """Constant-white EMIT from source's hits onto copy's target (#139 coverage).

    Uses a 1-px EXTEND margin so conservative-rasterization UV boundary texels (whose extrapolated
    ray origins can fall slightly outside sharp mesh edges on Blender 5.3+) match bake_channels,
    which bakes with margin >= 4. Texels the copy's rays reached come out white; the rest stay
    black.
    """
    constant = _constant_material()
    target_material = _target_material(target)
    try:
        replacements = {index: constant for index in range(len(source.data.materials))}
        with _slots_replaced(source, replacements):
            _set_slots(copy, target_material)
            select_only([source, copy], copy)
            _run_bake(
                "EMIT",
                margin=1,
                margin_type="EXTEND",
                clear=clear,
                selected=True,
                cage_extrusion=cage_extrusion,
                max_ray_distance=max_ray_distance,
                normal=False,
            )
    finally:
        copy.data.materials.clear()
        bpy.data.materials.remove(target_material)
        bpy.data.materials.remove(constant)


def bake_island(
    copy: bpy.types.Object,
    target: bpy.types.Image,
    clear: bool,
) -> None:
    """Constant-white EMIT of copy onto its own UV islands, with no margin (#139 coverage)."""
    island = _target_material(target, emit_white=True)
    try:
        _set_slots(copy, island)
        select_only([copy], copy)
        _run_bake(
            "EMIT",
            margin=0,
            clear=clear,
            selected=False,
            cage_extrusion=0.0,
            max_ray_distance=0.0,
            normal=False,
        )
    finally:
        copy.data.materials.clear()
        bpy.data.materials.remove(island)


def select_only(objects: Sequence[bpy.types.Object], active: bpy.types.Object) -> None:
    """Select exactly objects (in object mode) and make active the active one."""
    view_layer = bpy.context.view_layer
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for obj in view_layer.objects:
        obj.select_set(False)
    for obj in objects:
        obj.select_set(True)
    view_layer.objects.active = active


@contextmanager
def _ao_environment(meshes: Sequence[bpy.types.Object], scene: bpy.types.Scene) -> Iterator[float]:
    """Normalize ray visibility and world AO distance for AO baking, restoring them on exit."""
    saved_vis = {obj.name: (obj.visible_diffuse, obj.visible_shadow) for obj in meshes}
    world = scene.world
    saved_distance = world.light_settings.distance if world is not None else None
    effective_distance = (
        max(saved_distance, DEFAULT_AO_DISTANCE)
        if saved_distance is not None and saved_distance < MIN_AO_DISTANCE
        else (saved_distance if saved_distance is not None else DEFAULT_AO_DISTANCE)
    )
    try:
        for obj in meshes:
            obj.visible_diffuse = True
            obj.visible_shadow = True
        if world is not None and saved_distance is not None and saved_distance < MIN_AO_DISTANCE:
            world.light_settings.distance = effective_distance
        yield effective_distance
    finally:
        for name, (diffuse, shadow) in saved_vis.items():
            obj = bpy.data.objects.get(name)
            if obj is not None:
                obj.visible_diffuse = diffuse
                obj.visible_shadow = shadow
        if world is not None and saved_distance is not None:
            world.light_settings.distance = saved_distance


def _prepare_target_pass(
    copies: Sequence[bpy.types.Material],
    targets: Sequence[bpy.types.Image],
    active: int,
) -> None:
    """Leave only the active copy carrying an active image-texture bake target node."""
    for other, copy in enumerate(copies):
        tree = copy.node_tree
        for node in tree.nodes:
            node.select = False
        target = _set_target(copy, targets[other] if other == active else None)
        if target is not None:
            tree.nodes.active = target
            target.select = True
        else:
            tree.nodes.active = _output(copy)


def _image_is_flat_ao(image: bpy.types.Image) -> bool:
    width, height = image.size
    flat = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(flat)
    rgba = flat.reshape(height, width, 4)
    return is_flat_ao(rgba[..., 0], mask=rgba[..., 3] > 0.5)


def _ao_emit_fallback(
    meshes: Sequence[bpy.types.Object],
    copies: Sequence[bpy.types.Material],
    active: int,
    target: bpy.types.Image,
    size: int,
    *,
    ao_distance: float,
    clear: bool,
) -> bpy.types.Material:
    """Re-bake AO via ``ShaderNodeAmbientOcclusion -> Emission`` when Cycles AO returns 1.0."""
    samples = max(AO_EMIT_MIN_SAMPLES, int(bpy.context.scene.cycles.samples))
    fallback = bpy.data.materials.new(f"__nmg_bake_AO_emit_{active}")
    fallback.use_nodes = True
    tree = fallback.node_tree
    output = _output(fallback)
    for node in [n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"]:
        tree.nodes.remove(node)
    ao_node = tree.nodes.new("ShaderNodeAmbientOcclusion")
    ao_node.samples = samples
    ao_node.inputs["Distance"].default_value = ao_distance
    emission = tree.nodes.new("ShaderNodeEmission")
    tree.links.new(ao_node.outputs["AO"], emission.inputs["Color"])
    tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
    previous = copies[active]
    saved_slots: list[tuple[bpy.types.Object, int]] = []
    for mesh in meshes:
        for slot_index, mat in enumerate(mesh.data.materials):
            if mat is previous:
                mesh.data.materials[slot_index] = fallback
                saved_slots.append((mesh, slot_index))
    try:
        for other, copy in enumerate(copies):
            if other == active:
                continue
            other_tree = copy.node_tree
            for node in other_tree.nodes:
                node.select = False
            _set_target(copy, None)
            other_tree.nodes.active = _output(copy)
        for node in tree.nodes:
            node.select = False
        target_node = _set_target(fallback, target)
        assert target_node is not None
        tree.nodes.active = target_node
        target_node.select = True
        _invoke_bake(
            type="EMIT",
            margin=bake_margin(size),
            use_clear=clear,
            target="IMAGE_TEXTURES",
            save_mode="INTERNAL",
        )
    finally:
        for mesh, slot_index in saved_slots:
            mesh.data.materials[slot_index] = previous
    return fallback


@contextmanager
def _slots_replaced(
    obj: bpy.types.Object, replacements: dict[int, bpy.types.Material]
) -> Iterator[None]:
    """Swap the given slot materials for the duration of the block, then restore every slot."""
    originals = list(obj.data.materials)
    try:
        for index, material in replacements.items():
            obj.data.materials[index] = material
        yield
    finally:
        _restore_slots(obj, originals)


def _set_slots(obj: bpy.types.Object, material: bpy.types.Material) -> None:
    """Give obj one slot holding material, with every face on it."""
    obj.data.materials.clear()
    obj.data.materials.append(material)
    obj.data.polygons.foreach_set("material_index", [0] * len(obj.data.polygons))


def _target_material(image: bpy.types.Image, *, emit_white: bool = False) -> bpy.types.Material:
    """A temporary material whose image node is the active bake target (and white EMIT if asked)."""
    material = bpy.data.materials.new("__nmg_bake_target")
    material.use_nodes = True
    if emit_white:
        _make_emission(material)
    node = _set_target(material, image)
    material.node_tree.nodes.active = node
    return material


def _constant_material() -> bpy.types.Material:
    material = bpy.data.materials.new("__nmg_bake_constant")
    material.use_nodes = True
    _make_emission(material)
    return material


def _make_emission(material: bpy.types.Material) -> None:
    """Replace the Principled BSDF with a white Emission feeding the output."""
    tree = material.node_tree
    output = _output(material)
    for node in [node for node in tree.nodes if node.type == "BSDF_PRINCIPLED"]:
        tree.nodes.remove(node)
    emission = tree.nodes.new("ShaderNodeEmission")
    emission.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])


def _run_bake(
    bake_type: str,
    *,
    margin: int,
    clear: bool,
    selected: bool,
    cage_extrusion: float,
    max_ray_distance: float,
    normal: bool,
    margin_type: str | None = None,
) -> None:
    extra = dict(_NORMAL_KWARGS) if normal else {}
    if margin_type is not None:
        extra["margin_type"] = margin_type
    try:
        bpy.ops.object.bake(
            type=bake_type,
            margin=margin,
            use_clear=clear,
            target="IMAGE_TEXTURES",
            save_mode="INTERNAL",
            use_selected_to_active=selected,
            use_cage=False,
            cage_extrusion=cage_extrusion,
            max_ray_distance=max_ray_distance,
            **extra,
        )
    except RuntimeError as error:
        raise BakeError(
            "internal_error",
            f"Blender refused the {bake_type} bake: {error}",
        ) from error


def _channel_copy(
    source: bpy.types.Material, channel: str, index: int, size: int
) -> bpy.types.Material:
    copy = source.copy()
    copy.name = f"__nmg_bake_{channel}_{index}"
    if channel in _EMIT_SOCKET:
        tree = copy.node_tree
        for node in [node for node in tree.nodes if node.type == "BSDF_PRINCIPLED"]:
            _emit_in_place(tree, node, _EMIT_SOCKET[channel])
    return copy


def _emit_in_place(tree: bpy.types.NodeTree, node: bpy.types.Node, socket: str) -> None:
    """Replace a Principled BSDF with an Emission that carries one of its input values."""
    source = node.inputs[socket]
    emission = tree.nodes.new("ShaderNodeEmission")
    if source.is_linked:
        tree.links.new(source.links[0].from_socket, emission.inputs["Color"])
    else:
        value = source.default_value
        if isinstance(value, float):
            emission.inputs["Color"].default_value = (value, value, value, 1.0)
        else:
            emission.inputs["Color"].default_value = (value[0], value[1], value[2], 1.0)
    for link in list(node.outputs["BSDF"].links):
        tree.links.new(emission.outputs["Emission"], link.to_socket)
    tree.nodes.remove(node)


def _set_target(copy: bpy.types.Material, image: bpy.types.Image | None) -> bpy.types.Node | None:
    """Bind the copy's one image-texture target to image, or remove it when image is None."""
    tree = copy.node_tree
    node = tree.nodes.get(TARGET_NODE)
    if image is None:
        if node is not None:
            tree.nodes.remove(node)
        return None
    if node is None:
        node = tree.nodes.new("ShaderNodeTexImage")
        node.name = TARGET_NODE
        node.label = TARGET_NODE
    node.image = image
    return node


def _output(copy: bpy.types.Material) -> bpy.types.Node:
    tree = copy.node_tree
    return next(
        (node for node in tree.nodes if node.type == "OUTPUT_MATERIAL" and node.is_active_output),
        next(node for node in tree.nodes if node.type == "OUTPUT_MATERIAL"),
    )


def _select(meshes: Sequence[bpy.types.Object]) -> None:
    view_layer = bpy.context.view_layer
    if bpy.context.object is not None and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    for obj in view_layer.objects:
        obj.select_set(False)
    for obj in meshes:
        obj.select_set(True)
    view_layer.objects.active = meshes[0]


def _restore_slots(mesh: bpy.types.Object, materials: list[bpy.types.Material | None]) -> None:
    """Put the original materials back in place, slot by slot.

    Popping slots would clamp the face material indices of the removed slots to 0, which silently
    moves every face onto the first material. Assigning in place keeps the slot count, so the
    indices stay as they were.
    """
    slots = mesh.data.materials
    for index, material in enumerate(materials):
        slots[index] = material


def _gpu_available() -> bool:
    """True when Cycles lists a compute device other than the CPU. Headless hosts have none."""
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
    except KeyError:
        return False
    items = prefs.bl_rna.properties["compute_device_type"].enum_items
    for item in items:
        if item.identifier in ("NONE", "CPU"):
            continue
        try:
            prefs.compute_device_type = item.identifier
            prefs.get_devices(item.identifier)
        except (TypeError, RuntimeError, AttributeError):
            continue
        accelerators = [device for device in prefs.devices if device.type != "CPU"]
        if accelerators:
            for device in prefs.devices:
                device.use = device.type != "CPU"
            return True
    return False
