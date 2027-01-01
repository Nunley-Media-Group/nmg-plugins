"""Material and image contract checks extracted from ``contract_core.validate``."""

from __future__ import annotations

import re
from collections.abc import Callable

import bpy

from ..utils.materials import (
    GLTF_OCCLUSION_SOCKET,
    GLTF_OUTPUT_GROUP_NAME,
    is_gltf_output_group,
)
from .report import finding

_UV_MAP = "UVMap"
ALLOWED_NODE_TYPES = frozenset(
    {
        "TEX_IMAGE",
        "NORMAL_MAP",
        "SEPARATE_COLOR",
        "BSDF_PRINCIPLED",
        "OUTPUT_MATERIAL",
        # UV Map sources the Image Texture vector, and reroutes are plumbing; the variants
        # bake check (variants_core/textures.py) allows the same two nodes.
        "UVMAP",
        "REROUTE",
    }
)


def material_findings(
    collection: str,
    material: bpy.types.Material,
    export_name: Callable[[str], str],
) -> list[dict[str, str]]:
    """Validate one material's export name, allowed node types, and image UV coordinates."""
    findings: list[dict[str, str]] = []
    if not re.fullmatch(rf"M_{re.escape(collection)}_[A-Za-z0-9]+", export_name(material.name)):
        findings.append(
            finding(
                "naming.material",
                material.name,
                f"Material {material.name} is not named M_{collection}_<Part>.",
            )
        )
    tree = material.node_tree
    if tree is None:
        findings.append(
            finding(
                "material.node_types",
                material.name,
                f"Material {material.name} has no node tree, so it cannot export a surface.",
            )
        )
        return findings
    for node in tree.nodes:
        if node.type == "GROUP" and is_gltf_output_group(node):
            occ_socket = node.inputs.get(GLTF_OCCLUSION_SOCKET)
            if occ_socket is None or not occ_socket.is_linked:
                findings.append(
                    finding(
                        "material.node_types",
                        material.name,
                        f"{material.name}: '{GLTF_OUTPUT_GROUP_NAME}' node '{node.name}' must "
                        f"have its '{GLTF_OCCLUSION_SOCKET}' input linked to Separate Color.Red.",
                    )
                )
            continue
        if node.type not in ALLOWED_NODE_TYPES:
            findings.append(
                finding(
                    "material.node_types",
                    material.name,
                    f"{material.name} uses the {node.bl_idname} node '{node.name}'; export "
                    "materials allow only Image Texture, Normal Map, Separate Color, Principled "
                    "BSDF, Material Output, the UV Map node that feeds image vectors, and the "
                    f"'{GLTF_OUTPUT_GROUP_NAME}' group node for ambient occlusion.",
                )
            )
        if node.type == "TEX_IMAGE":
            problem = _coordinate_problem(node)
            if problem is not None:
                findings.append(
                    finding(
                        "material.uv_coordinates",
                        material.name,
                        f"{material.name}: Image Texture '{node.name}' {problem}.",
                    )
                )
    return findings


def _coordinate_problem(node: bpy.types.Node) -> str | None:
    socket = node.inputs.get("Vector")
    if socket is None or not socket.is_linked:
        return "has no UV input, so Blender samples Generated coordinates"
    link = socket.links[0]
    source = link.from_node
    while source.type == "REROUTE" and source.inputs[0].is_linked:
        source = source.inputs[0].links[0].from_node
    if source.type == "UVMAP":
        if source.uv_map == _UV_MAP:
            return None
        return f"samples UV map '{source.uv_map}', not UVMap"
    return f"takes coordinates from '{source.name}' ({link.from_socket.name}), not a UV Map node"


def image_findings(
    collection: str,
    image: bpy.types.Image,
    export_name: Callable[[str], str],
) -> list[dict[str, str]]:
    """Validate one texture image's export name and power-of-two square dimensions."""
    findings: list[dict[str, str]] = []
    if not re.fullmatch(
        rf"T_{re.escape(collection)}_[A-Za-z0-9]+_(BC|N|ORM)", export_name(image.name)
    ):
        findings.append(
            finding(
                "naming.texture",
                image.name,
                f"Image {image.name} is not named T_{collection}_<Part>_BC, _N, or _ORM.",
            )
        )
    width, height = image.size
    if width != height or width <= 0 or width & (width - 1):
        findings.append(
            finding(
                "texture.power_of_two",
                image.name,
                f"{image.name} is {width}x{height}; textures must be power-of-two squares.",
            )
        )
    return findings
