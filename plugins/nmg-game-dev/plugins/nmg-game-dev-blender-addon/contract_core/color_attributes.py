"""Color-attribute reference inspection shared by contract validation and Desktop cleanup.

Only duck-typed mesh/material/node-tree attributes are touched here (no ``bpy`` import), so the
unit suite can exercise every branch directly under plain CPython.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any


def referenced_color_attributes(materials: Iterable[Any]) -> tuple[set[str], bool]:
    """Return ``(named_attributes, uses_active_color)`` referenced by ``materials``.

    Walks each material's node tree and any nested shader node groups (with cycle protection).
    ``VERTEX_COLOR`` nodes with an empty ``layer_name`` sample the mesh's active render color
    attribute. ``ATTRIBUTE`` nodes count only when ``attribute_type`` is ``"GEOMETRY"`` (the
    default when absent on duck-typed test doubles).
    """
    named: set[str] = set()
    uses_active = False
    visited: set[int] = set()

    def walk(tree: Any) -> None:
        nonlocal uses_active
        if tree is None:
            return
        tree_id = id(tree)
        if tree_id in visited:
            return
        visited.add(tree_id)
        for node in getattr(tree, "nodes", ()):
            node_type = getattr(node, "type", "")
            if node_type == "VERTEX_COLOR":
                layer_name = str(getattr(node, "layer_name", "") or "")
                if layer_name:
                    named.add(layer_name)
                else:
                    uses_active = True
            elif node_type == "ATTRIBUTE":
                attr_type = getattr(node, "attribute_type", "GEOMETRY")
                attr_name = str(getattr(node, "attribute_name", "") or "")
                if attr_type == "GEOMETRY" and attr_name:
                    named.add(attr_name)
            elif node_type == "GROUP":
                walk(getattr(node, "node_tree", None))

    for material in materials:
        if material is None:
            continue
        walk(getattr(material, "node_tree", None))

    return named, uses_active


def unreferenced_color_attributes(mesh: Any, materials: Iterable[Any]) -> list[str]:
    """Return sorted ``mesh.color_attributes`` names not sampled by any shader in ``materials``."""
    color_attrs = getattr(mesh, "color_attributes", None)
    if not color_attrs:
        return []
    attr_list = list(color_attrs)
    if not attr_list:
        return []
    named, uses_active = referenced_color_attributes(materials)
    referenced = set(named)
    if uses_active:
        active_name = _active_render_color_name(color_attrs, attr_list)
        if active_name:
            referenced.add(active_name)
    return sorted(attr.name for attr in attr_list if getattr(attr, "name", "") not in referenced)


def _active_render_color_name(color_attrs: Any, attr_list: list[Any]) -> str | None:
    """Resolve the color attribute sampled by a ``ShaderNodeVertexColor`` with no layer name."""
    render_index = getattr(color_attrs, "render_color_index", None)
    if isinstance(render_index, int) and 0 <= render_index < len(attr_list):
        return str(attr_list[render_index].name)
    active_name = getattr(color_attrs, "active_color_name", None)
    if isinstance(active_name, str) and active_name:
        return active_name
    active_attr = getattr(color_attrs, "active_color", None)
    if active_attr is not None:
        name = getattr(active_attr, "name", "")
        if isinstance(name, str) and name:
            return name
    return None
