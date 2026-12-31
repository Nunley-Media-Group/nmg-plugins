"""Material inspection: reject what the bake cannot represent (contract AC6 reasons) and guard
already-baked PBR materials whose image datablocks do not follow contract naming (#387).

The shader walk follows only shader-typed links from the active Material Output. Texture, vector,
and math nodes that feed non-shader inputs are allowed for authored materials, because the bake
removes them. For already-baked PBR materials (upstream strictly within ``ALLOWED_UPSTREAM`` with
multiple PBR texture roles wired), non-contract image datablock names fail fast before Cycles runs.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

import bpy

from ..utils.materials import ALLOWED_UPSTREAM, contract_texture_name
from .errors import BakeError

_SHADER_NODES = frozenset({"BSDF_PRINCIPLED", "MIX_SHADER", "ADD_SHADER"})
_CHANNEL_ROLE_BY_SOCKET: dict[str, str] = {
    "Base Color": "BC",
    "Normal": "N",
    "Roughness": "ORM",
    "Metallic": "ORM",
}
_SEPARATE_CHANNEL_INDEX: dict[str, int] = {"Red": 0, "Green": 1, "Blue": 2}


@dataclass(frozen=True)
class AlreadyBakedInfo:
    """An already-baked PBR material's mapped channel images and any misnamed datablocks."""

    material: bpy.types.Material
    part: str
    channel_images: dict[str, bpy.types.Image]
    misnamed: list[tuple[str, str]]


def inspect_materials(meshes: list[bpy.types.Object]) -> list[bpy.types.Material]:
    """Return the distinct materials of meshes in first-use order, after checking each one."""
    distinct: list[bpy.types.Material] = []
    for obj in meshes:
        if not obj.material_slots:
            raise BakeError(
                "no_material",
                f"Mesh '{obj.name}' has no material slots.",
                target=obj.name,
            )
        for slot in obj.material_slots:
            material = slot.material
            if material is None:
                raise BakeError(
                    "no_material",
                    f"Mesh '{obj.name}' has an empty material slot.",
                    target=obj.name,
                )
            if material not in distinct:
                inspect_material(material)
                distinct.append(material)
    return distinct


def inspect_material(material: bpy.types.Material) -> None:
    """Raise BakeError naming material when its node tree has an unrepresentable feature."""
    tree = material.node_tree
    output = _active_output(tree)
    if output is None:
        raise BakeError(
            "unsupported_shader",
            f"Material '{material.name}' has no active Material Output node.",
            target=material.name,
        )
    for name in ("Volume", "Displacement"):
        if output.inputs[name].is_linked:
            raise BakeError(
                "volume_or_displacement",
                f"Material '{material.name}' links its {name} output.",
                target=material.name,
            )

    seen: set[str] = set()
    stack = [link.from_node for link in output.inputs["Surface"].links]
    while stack:
        node = stack.pop()
        if node.name in seen:
            continue
        seen.add(node.name)
        if node.type not in _SHADER_NODES:
            raise BakeError(
                "unsupported_shader",
                f"Material '{material.name}' feeds the surface from the {node.type} node "
                f"'{node.name}'.",
                target=material.name,
            )
        if node.type == "BSDF_PRINCIPLED":
            _check_principled(material.name, node)
        for socket in node.inputs:
            if socket.type == "SHADER":
                stack.extend(link.from_node for link in socket.links)


def classify_already_baked(
    material: bpy.types.Material,
    asset: str,
    part: str,
    *,
    allow_body_name: bool = False,
) -> AlreadyBakedInfo | None:
    """Classify a material as already-baked PBR when upstream uses only ``ALLOWED_UPSTREAM``.

    Requires at least two distinct PBR roles (among ``BC``, ``N``, ``ORM``) backed by valid image
    datablocks so single-albedo-image authored materials continue baking normally. When
    ``allow_body_name=True`` (merged multi-material assets), ``T_<Asset>_Body_<Role>`` is also
    accepted as a valid contract name.
    """
    tree = material.node_tree
    if tree is None:
        return None
    bsdf = _surface_bsdf(tree)
    if bsdf is None:
        return None

    # Every node reachable upstream of the Principled BSDF must be in ALLOWED_UPSTREAM.
    stack = [link.from_node for socket in bsdf.inputs for link in socket.links]
    seen: set[str] = set()
    while stack:
        node = stack.pop()
        if node.name in seen:
            continue
        seen.add(node.name)
        if node.type not in ALLOWED_UPSTREAM:
            return None
        if node.type == "TEX_IMAGE" and node.image is None:
            return None
        stack.extend(link.from_node for socket in node.inputs for link in socket.links)

    role_images: dict[str, bpy.types.Image] = {}
    for socket_name, role in _CHANNEL_ROLE_BY_SOCKET.items():
        found = _trace_image_input(bsdf.inputs.get(socket_name))
        if found is not None:
            image, _ = found
            role_images.setdefault(role, image)

    if len(role_images) < 2:
        return None

    misnamed: list[tuple[str, str]] = []
    for role in ("BC", "N", "ORM"):
        image = role_images.get(role)
        if image is None:
            continue
        expected = contract_texture_name(asset, part, role)
        valid_names = {expected}
        if allow_body_name:
            valid_names.add(contract_texture_name(asset, "Body", role))
        if image.name not in valid_names:
            misnamed.append((image.name, expected))
    return AlreadyBakedInfo(
        material=material,
        part=part,
        channel_images=role_images,
        misnamed=misnamed,
    )


def check_misnamed_datablocks(
    sources: Sequence[bpy.types.Material],
    asset: str,
    parts: Sequence[str],
    *,
    allow_body_name: bool = False,
) -> list[AlreadyBakedInfo]:
    """Raise ``bake.misnamed_image_datablocks`` if any already-baked material is misnamed."""
    detected: list[AlreadyBakedInfo] = []
    entries: list[str] = []
    for source, part in zip(sources, parts, strict=True):
        info = classify_already_baked(source, asset, part, allow_body_name=allow_body_name)
        if info is None:
            continue
        detected.append(info)
        for current, expected in info.misnamed:
            entries.append(f"{source.name}: {current} -> {expected}")
    if entries:
        raise BakeError(
            "misnamed_image_datablocks",
            f"Collection '{asset}' has already-baked PBR materials with misnamed image datablocks "
            f"({'; '.join(entries)}). Refusing to silently re-bake.",
            target=asset,
            code="bake.misnamed_image_datablocks",
        )
    return detected


def extract_prebake_channel_images(
    material: bpy.types.Material,
) -> dict[str, tuple[bpy.types.Image, int | None]]:
    """Return ``{channel: (image, component_index)}`` for image-backed PBR inputs on ``material``.

    ``BC`` maps to ``component_index=None`` (RGB). ``R``, ``M``, and ``AO`` map to a scalar channel
    index (0, 1, or 2) when routed through ``ShaderNodeSeparateColor``, or 0 when linked directly.
    Only inputs connected purely through ``ALLOWED_UPSTREAM`` nodes are included.
    """
    tree = material.node_tree
    if tree is None:
        return {}
    bsdf = _surface_bsdf(tree)
    if bsdf is None:
        return {}
    result: dict[str, tuple[bpy.types.Image, int | None]] = {}
    bc = _trace_image_input(bsdf.inputs.get("Base Color"))
    if bc is not None:
        result["BC"] = (bc[0], None)
    for out_key, socket_name in (("R", "Roughness"), ("M", "Metallic")):
        found = _trace_image_input(bsdf.inputs.get(socket_name))
        if found is not None:
            image, comp = found
            result[out_key] = (image, comp if comp is not None else 0)
            # If Roughness/Metallic comes from an ORM Separate Color node, capture R as pre-bake AO.
            if comp in (1, 2):
                result.setdefault("AO", (image, 0))
    return result


def _surface_bsdf(tree: bpy.types.NodeTree) -> bpy.types.Node | None:
    output = _active_output(tree)
    if output is not None:
        for link in output.inputs["Surface"].links:
            if link.from_node.type == "BSDF_PRINCIPLED":
                return link.from_node
    return None


def _trace_image_input(
    socket: bpy.types.NodeSocket | None,
) -> tuple[bpy.types.Image, int | None] | None:
    """Follow ``REROUTE`` and ``NORMAL_MAP`` / ``SEPARATE_COLOR`` links to a ``TEX_IMAGE``."""
    if socket is None or not socket.is_linked:
        return None
    component: int | None = None
    link = socket.links[0]
    seen: set[str] = set()
    while True:
        node = link.from_node
        if node.name in seen:
            return None
        seen.add(node.name)
        if node.type == "TEX_IMAGE":
            if node.image is None:
                return None
            return node.image, component
        if node.type == "REROUTE":
            if not node.inputs[0].is_linked:
                return None
            link = node.inputs[0].links[0]
            continue
        if node.type == "SEPARATE_COLOR":
            component = _SEPARATE_CHANNEL_INDEX.get(link.from_socket.name, 0)
            color_in = node.inputs.get("Color")
            if color_in is None or not color_in.is_linked:
                return None
            link = color_in.links[0]
            continue
        if node.type == "NORMAL_MAP":
            color_in = node.inputs.get("Color")
            if color_in is None or not color_in.is_linked:
                return None
            link = color_in.links[0]
            continue
        return None


def _active_output(tree: bpy.types.NodeTree | None) -> bpy.types.Node | None:
    if tree is None:
        return None
    return next(
        (node for node in tree.nodes if node.type == "OUTPUT_MATERIAL" and node.is_active_output),
        None,
    )


def _check_principled(material_name: str, node: bpy.types.Node) -> None:
    alpha = node.inputs["Alpha"]
    transmission = node.inputs["Transmission Weight"]
    if alpha.is_linked or alpha.default_value < 1.0:
        raise BakeError(
            "transparency",
            f"Material '{material_name}' has Alpha below 1 or linked on '{node.name}'.",
            target=material_name,
        )
    if transmission.is_linked or transmission.default_value > 0.0:
        raise BakeError(
            "transparency",
            f"Material '{material_name}' has Transmission Weight above 0 or linked on "
            f"'{node.name}'.",
            target=material_name,
        )
    strength = node.inputs["Emission Strength"]
    color = node.inputs["Emission Color"]
    color_is_black = tuple(color.default_value[:3]) == (0.0, 0.0, 0.0)
    if strength.is_linked or (
        strength.default_value > 0.0 and (color.is_linked or not color_is_black)
    ):
        raise BakeError(
            "emission",
            f"Material '{material_name}' emits light on '{node.name}' (Emission Strength above 0 "
            "with a non-black or linked Emission Color).",
            target=material_name,
        )
