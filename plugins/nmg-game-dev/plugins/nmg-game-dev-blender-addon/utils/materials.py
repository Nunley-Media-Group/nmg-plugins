"""Shared material node-type and texture-naming constants for bake, contract, and variants.

Pure Python at module scope with no top-level ``bpy`` import so plain-CPython tests can load
it directly.
"""

from __future__ import annotations

import re
from typing import Any, Final

# Nodes allowed upstream of the Principled BSDF: sampled images, the normal map and
# channel split that feed ORM, the UV Map node that drives image sampling, and reroutes.
ALLOWED_UPSTREAM: Final[frozenset[str]] = frozenset(
    {"TEX_IMAGE", "NORMAL_MAP", "SEPARATE_COLOR", "UVMAP", "REROUTE"}
)

# Exact ShaderNodeGroup name recognized by Blender's glTF 2.0 exporter for ambient occlusion.
GLTF_OUTPUT_GROUP_NAME: Final = "glTF Material Output"
GLTF_OCCLUSION_SOCKET: Final = "Occlusion"

# Contract texture datablock pattern: T_<Name>_<Part>_{BC,N,ORM}
CONTRACT_TEXTURE_RE: Final = re.compile(r"T_[A-Za-z0-9]+_[A-Za-z0-9]+_(?:BC|N|ORM)")


def contract_texture_name(asset: str, part: str, channel: str) -> str:
    """Return the canonical contract image datablock name for an asset part channel."""
    return f"T_{asset}_{part}_{channel}"


def is_gltf_output_group(node: object) -> bool:
    """Return True only for a ``GROUP`` node backed by the ``glTF Material Output`` tree."""
    if getattr(node, "type", None) != "GROUP":
        return False
    node_tree = getattr(node, "node_tree", None)
    return getattr(node_tree, "name", None) == GLTF_OUTPUT_GROUP_NAME


# Exact socket schema expected by Blender's io_scene_gltf2 importer/exporter
# (material_helpers.create_settings_group). Omitting sibling sockets causes KeyError on re-import
# into any .blend that already defines glTF Material Output.
_GLTF_OUTPUT_SOCKETS: Final[tuple[tuple[str, float | None], ...]] = (
    (GLTF_OCCLUSION_SOCKET, None),
    ("Thickness", 0.0),
    ("Dispersion", 0.0),
    ("Iridescence Factor", 0.0),
    ("Iridescence Thickness Minimum", 100.0),
)


def ensure_gltf_output_group() -> Any:
    """Return the single shared ``glTF Material Output`` node group with full glTF sockets.

    Reuses an existing datablock to prevent ``.001`` duplicates and uses Blender 5.2+
    ``node_tree.interface.new_socket`` (never deprecated ``inputs.new``).
    """
    import bpy

    group = bpy.data.node_groups.get(GLTF_OUTPUT_GROUP_NAME)
    if group is None:
        group = bpy.data.node_groups.new(GLTF_OUTPUT_GROUP_NAME, "ShaderNodeTree")
    existing = {item.name for item in group.interface.items_tree if item.in_out == "INPUT"}
    for socket_name, default_value in _GLTF_OUTPUT_SOCKETS:
        if socket_name in existing:
            continue
        socket = group.interface.new_socket(
            name=socket_name,
            in_out="INPUT",
            socket_type="NodeSocketFloat",
        )
        if default_value is not None:
            socket.default_value = default_value
    return group
