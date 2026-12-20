"""Per-class collision settings and verification for finalized mesh assets (#314).

Mesh assets get collision through their ``<Variant>/<Name>.glb.import`` ``_subresources`` entries
written before ``godot --headless --import`` runs, so source Blender mesh names and
``nmg-asset.json`` stay untouched:

- ``environment_piece`` -> ``StaticBody3D`` + ``ConcavePolygonShape3D`` (trimesh, ``shape_type=2``)
- ``small_prop``, ``standard_prop``, ``hero_prop`` -> ``StaticBody3D`` +
  ``ConvexPolygonShape3D`` (simple convex hull, ``shape_type=1``)
- ``character`` -> none (any stale ``generate/physics`` keys are stripped)
"""

from __future__ import annotations

import json
import re
import struct
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, cast

from nmg_game_dev.pipeline.errors import PipelineError

COLLISION_VERSION: Final = "1"
STATIC_BODY_TYPE: Final = 0
SIMPLE_CONVEX_SHAPE_TYPE: Final = 1
TRIMESH_SHAPE_TYPE: Final = 2
STATIC_BODY_CLASS: Final = "StaticBody3D"

_IMPORTER: Final = '"scene"'
_STAGE: Final = "import_godot"
_PHYSICS_KEYS: Final = ("generate/physics", "physics/body_type", "physics/shape_type")
_COLLISION_REMEDIATION: Final = (
    "Rerun import_godot with force so the .glb.import settings are rewritten and Godot "
    "regenerates collision."
)
_SECTION = re.compile(r"^\[(?P<name>[^\]]+)\]\s*$")
_INVALID_NODE_CHARS: Final = '.:@/"%'

_GLB_MAGIC: Final = b"glTF"
_GLB_VERSION: Final = 2
_GLB_JSON_CHUNK: Final = b"JSON"


@dataclass(frozen=True)
class CollisionRule:
    """Expected Godot collision body and shape for one mesh asset class."""

    shape_class: str
    shape_type: int
    body_type: int = STATIC_BODY_TYPE


COLLISION_RULES: Final[dict[str, CollisionRule | None]] = {
    "environment_piece": CollisionRule("ConcavePolygonShape3D", TRIMESH_SHAPE_TYPE),
    "small_prop": CollisionRule("ConvexPolygonShape3D", SIMPLE_CONVEX_SHAPE_TYPE),
    "standard_prop": CollisionRule("ConvexPolygonShape3D", SIMPLE_CONVEX_SHAPE_TYPE),
    "hero_prop": CollisionRule("ConvexPolygonShape3D", SIMPLE_CONVEX_SHAPE_TYPE),
    "character": None,
}


def godot_node_name(name: str) -> str:
    """Return ``name`` as Godot's glTF importer names the node (invalid characters become ``_``)."""
    for char in _INVALID_NODE_CHARS:
        name = name.replace(char, "_")
    return name


def collision_rule_for(asset_class: str) -> CollisionRule | None:
    """Return the ``CollisionRule`` for a mesh ``asset_class``, or ``None`` for ``character``."""
    if asset_class not in COLLISION_RULES:
        raise PipelineError(
            code="import_godot.mismatch",
            message=f"Unsupported mesh asset class for collision rules: {asset_class!r}.",
            remediation="Use one of small_prop, standard_prop, hero_prop, environment_piece, "
            "or character (terrain uses the heightmap importer).",
            stage=_STAGE,
        )
    return COLLISION_RULES[asset_class]


def import_settings_path(glb: Path) -> Path:
    """Return the ``.import`` file Godot keeps beside ``glb``."""
    return glb.with_name(glb.name + ".import")


def glb_mesh_paths(glb: Path, fallback_names: Sequence[str]) -> list[str]:
    """Return Godot ``PATH:`` mesh node paths from a ``.glb`` binary, or ``fallback_names``.

    Parsing the glTF JSON chunk captures parent/child hierarchies (e.g.
    ``SM_House/SM_House_Door``) that flat ``nmg-asset.json`` mesh lists do not carry. Non-glTF
    stubs (such as unit-test fakes) fall back to ``fallback_names``.
    """
    doc = _read_glb_json(glb)
    if doc is None:
        return sorted({godot_node_name(name) for name in fallback_names if name})
    paths: set[str] = set()
    try:
        nodes = cast(list[dict[str, Any]], doc["nodes"])
        meshes = cast(list[dict[str, Any]], doc.get("meshes", []))
        scene_index = int(doc.get("scene", 0))
        scenes = cast(list[dict[str, Any]], doc["scenes"])
        roots = cast(list[int], scenes[scene_index].get("nodes", []))
        for root in roots:
            _walk_gltf_node(nodes, meshes, int(root), [], paths)
    except (KeyError, IndexError, TypeError, ValueError):
        return sorted({godot_node_name(name) for name in fallback_names if name})
    return (
        sorted(paths)
        if paths
        else sorted({godot_node_name(name) for name in fallback_names if name})
    )


def _read_glb_json(glb: Path) -> dict[str, Any] | None:
    try:
        data = glb.read_bytes()
    except OSError:
        return None
    if len(data) < 20 or data[:4] != _GLB_MAGIC:
        return None
    try:
        version, _total = struct.unpack_from("<II", data, 4)
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    except struct.error:
        return None
    if version != _GLB_VERSION or chunk_type != _GLB_JSON_CHUNK:
        return None
    end = 20 + chunk_len
    if end > len(data):
        return None
    try:
        parsed: Any = json.loads(data[20:end].decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    return cast(dict[str, Any], parsed) if isinstance(parsed, dict) else None


def _walk_gltf_node(
    nodes: Sequence[Mapping[str, Any]],
    meshes: Sequence[Mapping[str, Any]],
    index: int,
    prefix: list[str],
    out: set[str],
) -> None:
    node = nodes[index]
    raw_name = node.get("name")
    if not isinstance(raw_name, str) or not raw_name:
        mesh_index = node.get("mesh")
        if isinstance(mesh_index, int) and 0 <= mesh_index < len(meshes):
            mesh_name = meshes[mesh_index].get("name")
            raw_name = mesh_name if isinstance(mesh_name, str) else ""
        else:
            raw_name = ""
    segment = godot_node_name(raw_name)
    current = [*prefix, segment] if segment else list(prefix)
    if "mesh" in node and current:
        out.add("/".join(current))
    children = node.get("children")
    if isinstance(children, list):
        for child in children:
            _walk_gltf_node(nodes, meshes, int(child), current, out)


def write_collision_settings(
    glb: Path,
    mesh_paths: Sequence[str],
    rule: CollisionRule | None,
) -> bool:
    """Ensure ``glb``'s ``.import`` matches ``rule`` for ``mesh_paths``. Returns whether it wrote.

    Preserves unrelated sections, keys (such as ``uid``), and non-collision subresource entries.
    A matching ``.glb.import`` is left untouched so reruns count as a clean no-op.
    """
    settings = import_settings_path(glb)
    if not settings.is_file():
        if rule is None:
            return False
        subresources = {"nodes": _expected_nodes_map(mesh_paths, rule)}
        settings.write_text(_render_minimal_import(subresources), encoding="utf-8")
        return True

    text = settings.read_text(encoding="utf-8")
    existing, span = _extract_subresources(text)
    has_scene_importer = _has_scene_importer(text)
    if rule is None:
        if existing is None and span is None:
            return False
        if existing is not None and not _has_any_physics(existing):
            return False
    elif existing is not None and has_scene_importer and _matches_rule(existing, mesh_paths, rule):
        return False

    updated_sub = _merge_subresources(existing, mesh_paths, rule)
    new_text = _apply_subresources(text, updated_sub, span, ensure_importer=rule is not None)
    if new_text == text:
        return False
    settings.write_text(new_text, encoding="utf-8")
    return True


def verify_collision(
    variant: str,
    expected_meshes: Sequence[Mapping[str, Any]],
    collision: Sequence[Mapping[str, Any]],
    rule: CollisionRule | None,
) -> dict[str, Any]:
    """Verify probed ``collision`` entries against ``rule``. Returns ``{shape_type, count}``.

    Raises ``import_godot.collision_mismatch`` naming the variant, mesh, expected shape type, and
    what was imported whenever a shape is missing, duplicated, extra, or the wrong type.
    """
    if rule is None:
        if collision:
            first = collision[0]
            mesh = str(first["mesh"]) or "<root>"
            imported = f"{first['body_type']}/{first['shape_type']}"
            raise PipelineError(
                code="import_godot.collision_mismatch",
                message=f"{variant} mesh {mesh} collision: expected none, imported {imported}.",
                remediation=_COLLISION_REMEDIATION,
                stage=_STAGE,
            )
        return {"shape_type": None, "count": 0}

    wanted = {godot_node_name(str(mesh["name"])) for mesh in expected_meshes}
    by_mesh: dict[str, list[Mapping[str, Any]]] = {}
    for entry in collision:
        owner = godot_node_name(str(entry["mesh"])) if entry["mesh"] else ""
        if not owner or owner not in wanted:
            mesh_label = owner or "<root>"
            imported = f"{entry['body_type']}/{entry['shape_type']}"
            raise PipelineError(
                code="import_godot.collision_mismatch",
                message=f"{variant} mesh {mesh_label} collision: expected none, "
                f"imported {imported}.",
                remediation=_COLLISION_REMEDIATION,
                stage=_STAGE,
            )
        by_mesh.setdefault(owner, []).append(entry)

    expected_label = f"{STATIC_BODY_CLASS}/{rule.shape_class}"
    for mesh_name in sorted(wanted):
        entries = by_mesh.get(mesh_name, [])
        if not entries:
            raise PipelineError(
                code="import_godot.collision_mismatch",
                message=f"{variant} mesh {mesh_name} collision: expected {expected_label}, "
                "imported none.",
                remediation=_COLLISION_REMEDIATION,
                stage=_STAGE,
            )
        if len(entries) != 1:
            imported = ", ".join(f"{item['body_type']}/{item['shape_type']}" for item in entries)
            raise PipelineError(
                code="import_godot.collision_mismatch",
                message=f"{variant} mesh {mesh_name} collision: expected {expected_label}, "
                f"imported {imported}.",
                remediation=_COLLISION_REMEDIATION,
                stage=_STAGE,
            )
        entry = entries[0]
        if entry["body_type"] != STATIC_BODY_CLASS or entry["shape_type"] != rule.shape_class:
            imported = f"{entry['body_type']}/{entry['shape_type']}"
            raise PipelineError(
                code="import_godot.collision_mismatch",
                message=f"{variant} mesh {mesh_name} collision: expected {expected_label}, "
                f"imported {imported}.",
                remediation=_COLLISION_REMEDIATION,
                stage=_STAGE,
            )
    return {"shape_type": rule.shape_class, "count": len(collision)}


def _expected_nodes_map(
    mesh_paths: Sequence[str], rule: CollisionRule
) -> dict[str, dict[str, Any]]:
    return {
        f"PATH:{path}": {
            "generate/physics": True,
            "physics/body_type": rule.body_type,
            "physics/shape_type": rule.shape_type,
        }
        for path in sorted(mesh_paths)
    }


def _has_scene_importer(text: str) -> bool:
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            continue
        if section == "remap" and stripped.startswith("importer"):
            key, _, value = stripped.partition("=")
            if key.strip() == "importer":
                return value.strip() == _IMPORTER
    return False


def _has_any_physics(subresources: Mapping[str, Any]) -> bool:
    nodes = subresources.get("nodes")
    if not isinstance(nodes, dict):
        return False
    for entry in nodes.values():
        if isinstance(entry, dict) and any(key in entry for key in _PHYSICS_KEYS):
            return True
    return False


def _matches_rule(
    subresources: Mapping[str, Any], mesh_paths: Sequence[str], rule: CollisionRule
) -> bool:
    nodes = subresources.get("nodes")
    if not isinstance(nodes, dict):
        return False
    expected_keys = {f"PATH:{path}" for path in mesh_paths}
    for key, value in nodes.items():
        if not isinstance(value, dict):
            return False
        if key in expected_keys:
            if (
                value.get("generate/physics") is not True
                or value.get("physics/body_type") != rule.body_type
                or value.get("physics/shape_type") != rule.shape_type
            ):
                return False
        elif any(physics_key in value for physics_key in _PHYSICS_KEYS):
            return False
    return expected_keys.issubset(nodes.keys())


def _merge_subresources(
    existing: Mapping[str, Any] | None,
    mesh_paths: Sequence[str],
    rule: CollisionRule | None,
) -> dict[str, Any]:
    result: dict[str, Any] = dict(existing) if existing is not None else {}
    raw_nodes = result.get("nodes")
    nodes: dict[str, Any] = (
        {k: dict(v) if isinstance(v, dict) else v for k, v in raw_nodes.items()}
        if isinstance(raw_nodes, dict)
        else {}
    )
    target_keys = {f"PATH:{path}" for path in mesh_paths} if rule is not None else set()
    for key in list(nodes):
        entry = nodes[key]
        if not isinstance(entry, dict):
            continue
        if key not in target_keys:
            for physics_key in _PHYSICS_KEYS:
                entry.pop(physics_key, None)
            if not entry:
                del nodes[key]
    if rule is not None:
        for path in sorted(mesh_paths):
            key = f"PATH:{path}"
            entry = nodes.get(key)
            merged = dict(entry) if isinstance(entry, dict) else {}
            merged["generate/physics"] = True
            merged["physics/body_type"] = rule.body_type
            merged["physics/shape_type"] = rule.shape_type
            nodes[key] = merged
    if nodes:
        result["nodes"] = nodes
    else:
        result.pop("nodes", None)
    return result


def _extract_subresources(text: str) -> tuple[dict[str, Any] | None, tuple[int, int] | None]:
    """Locate ``_subresources={...}`` inside ``[params]`` and parse it if valid JSON.

    Only consumes braces when the value on the ``_subresources=`` line itself starts with ``{``,
    so an empty or non-object value cannot swallow braces from a later key. Non-JSON Variant
    literals inside ``_subresources`` return ``(None, span)`` so the caller rewrites that block.
    """
    section = ""
    offset = 0
    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
        elif section == "params" and stripped.startswith("_subresources"):
            eq = line.find("=")
            if eq != -1 and line[:eq].strip() == "_subresources":
                rhs = line[eq + 1 :].rstrip("\r\n")
                trimmed = rhs.lstrip()
                value_start = offset + eq + 1
                value_end = value_start + len(rhs)
                if not trimmed.startswith("{"):
                    return None, (value_start, value_end)
                brace = value_start + (len(rhs) - len(trimmed))
                end = _matching_brace(text, brace)
                if end is None:
                    return None, None
                raw = text[brace : end + 1]
                try:
                    parsed: Any = json.loads(raw)
                except ValueError:
                    return None, (brace, end + 1)
                if isinstance(parsed, dict):
                    return cast(dict[str, Any], parsed), (brace, end + 1)
                return None, (brace, end + 1)
        offset += len(line)
    return None, None


def _matching_brace(text: str, start: int) -> int | None:
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index
    return None


def _apply_subresources(
    text: str,
    subresources: Mapping[str, Any],
    span: tuple[int, int] | None,
    *,
    ensure_importer: bool,
) -> str:
    rendered = json.dumps(subresources, indent=2, sort_keys=True) if subresources else "{}"
    if span is not None:
        updated = text[: span[0]] + rendered + text[span[1] :]
    else:
        lines = text.splitlines()
        insert_at = _params_insert_index(lines)
        if insert_at is None:
            if lines and lines[-1].strip():
                lines.append("")
            lines.extend(["[params]", "", f"_subresources={rendered}"])
        else:
            lines.insert(insert_at, f"_subresources={rendered}")
        updated = "\n".join(lines) + "\n"
    if ensure_importer and not _has_scene_importer(updated):
        updated = _ensure_scene_importer(updated)
    return updated


def _params_insert_index(lines: Sequence[str]) -> int | None:
    section = ""
    found = False
    insert: int | None = None
    for index, line in enumerate(lines):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            if section == "params":
                found = True
                insert = index + 1
            continue
        if section == "params" and stripped:
            insert = index + 1
    return insert if found else None


def _ensure_scene_importer(text: str) -> str:
    lines = text.splitlines()
    remap_index: int | None = None
    in_remap = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            in_remap = header.group("name") == "remap"
            if in_remap:
                remap_index = index
            continue
        if in_remap and stripped.startswith("importer"):
            key, sep, _ = stripped.partition("=")
            if sep and key.strip() == "importer":
                lines[index] = f"importer={_IMPORTER}"
                return "\n".join(lines) + "\n"
    if remap_index is not None:
        lines.insert(remap_index + 1, f"importer={_IMPORTER}")
        return "\n".join(lines) + "\n"
    return f"[remap]\n\nimporter={_IMPORTER}\n\n{text.lstrip()}"


def _render_minimal_import(subresources: Mapping[str, Any]) -> str:
    rendered = json.dumps(subresources, indent=2, sort_keys=True)
    return f"[remap]\n\nimporter={_IMPORTER}\n\n[params]\n\n_subresources={rendered}\n"


__all__ = [
    "COLLISION_RULES",
    "COLLISION_VERSION",
    "SIMPLE_CONVEX_SHAPE_TYPE",
    "STATIC_BODY_CLASS",
    "STATIC_BODY_TYPE",
    "TRIMESH_SHAPE_TYPE",
    "CollisionRule",
    "collision_rule_for",
    "glb_mesh_paths",
    "godot_node_name",
    "import_settings_path",
    "verify_collision",
    "write_collision_settings",
]
