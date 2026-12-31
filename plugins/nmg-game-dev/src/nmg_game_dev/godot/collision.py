"""Per-class collision settings and verification for finalized mesh assets (#314, #391).

Mesh assets get collision through their ``<Variant>/<Name>.glb.import`` ``_subresources`` entries
written before ``godot --headless --import`` runs, so source Blender mesh names stay untouched.
An explicit per-asset policy override (``"none"``, ``"convex"``, or ``"trimesh"``) overrides the
class default:

- ``environment_piece`` -> ``StaticBody3D`` + ``ConcavePolygonShape3D`` (trimesh, ``shape_type=2``)
- ``small_prop``, ``standard_prop``, ``hero_prop`` -> ``StaticBody3D`` +
  ``ConvexPolygonShape3D`` (simple convex hull, ``shape_type=1``)
- ``character`` -> none (any stale ``generate/physics`` / ``physics/*`` keys are stripped)
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, cast

from nmg_game_dev.pipeline._budgets import COLLISION_POLICIES, resolve_asset_collision
from nmg_game_dev.pipeline.errors import PipelineError

from .project import (
    apply_subresources,
    extract_subresources,
    godot_node_name,
    has_importer,
    read_glb_json,
)

COLLISION_VERSION: Final = "1"
STATIC_BODY_TYPE: Final = 0
SIMPLE_CONVEX_SHAPE_TYPE: Final = 1
TRIMESH_SHAPE_TYPE: Final = 2
STATIC_BODY_CLASS: Final = "StaticBody3D"

_IMPORTER: Final = '"scene"'
_STAGE: Final = "import_godot"
_PHYSICS_KEYS: Final = ("generate/physics", "physics/body_type", "physics/shape_type")
_POLICY_REMEDIATION: Final = "Use one of: none, convex, trimesh."
_COLLISION_REMEDIATION: Final = (
    "Rerun import_godot with force so the .glb.import settings are rewritten and Godot "
    "regenerates collision."
)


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


POLICY_RULES: Final[dict[str, CollisionRule | None]] = {
    "none": None,
    "convex": CollisionRule("ConvexPolygonShape3D", SIMPLE_CONVEX_SHAPE_TYPE),
    "trimesh": CollisionRule("ConcavePolygonShape3D", TRIMESH_SHAPE_TYPE),
}


def parse_collision_policy(value: object, *, source: str = "collision") -> str:
    """Validate an explicit collision policy value (``none``, ``convex``, or ``trimesh``)."""
    if isinstance(value, bool) or not isinstance(value, str) or value not in POLICY_RULES:
        allowed = ", ".join(COLLISION_POLICIES)
        raise PipelineError(
            code="import_godot.mismatch",
            message=f"Invalid collision policy {value!r} in {source}. Allowed values: {allowed}.",
            remediation=_POLICY_REMEDIATION,
            stage=_STAGE,
        )
    return value


def resolve_collision_rule(
    asset_class: str,
    override: object | None = None,
    *,
    source: str = "collision",
) -> CollisionRule | None:
    """Return the effective ``CollisionRule`` for ``asset_class`` and optional policy override."""
    if override is not None:
        return POLICY_RULES[parse_collision_policy(override, source=source)]
    return collision_rule_for(asset_class)


def read_sidecar_collision_policy(path: Path) -> str | None:
    """Read and validate an optional ``collision`` field from a JSON sidecar file."""
    if not path.is_file():
        return None
    try:
        data: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if isinstance(data, dict) and "collision" in data:
        return parse_collision_policy(data["collision"], source=str(path))
    return None


def resolve_effective_collision_policy(
    *,
    explicit: object | None = None,
    sidecar: Mapping[str, Any] | None = None,
    desktop_policy: str | None = None,
    mobile_policy: str | None = None,
    budgets_path: Path | None = None,
    asset_key: str,
    stage: str = _STAGE,
) -> str | None:
    """Validate all supplied collision sources and resolve the winning policy by precedence.

    Precedence: ``explicit`` (request/CLI/MCP) > ``sidecar`` (``nmg-variants.json``) >
    variant ``nmg-asset.json`` > ``budgets_path`` ``assets`` map > ``None`` (class default).
    """
    parsed_explicit = (
        parse_collision_policy(explicit, source="request") if explicit is not None else None
    )
    sidecar_policy: str | None = None
    if sidecar is not None and "collision" in sidecar:
        sidecar_policy = parse_collision_policy(sidecar["collision"], source="nmg-variants.json")
    if desktop_policy is not None and mobile_policy is not None and desktop_policy != mobile_policy:
        raise PipelineError(
            code="import_godot.mismatch",
            message=(
                f"Conflicting collision policies between Desktop ({desktop_policy!r}) and "
                f"Mobile ({mobile_policy!r}) nmg-asset.json files."
            ),
            remediation="Set the same collision policy (none, convex, or trimesh) for both "
            "variants, or remove the override from nmg-asset.json.",
            stage=stage,
        )
    variant_policy = desktop_policy if desktop_policy is not None else mobile_policy
    budget_policy = resolve_asset_collision(asset_key, budgets_path, stage=stage)
    if parsed_explicit is not None:
        return parsed_explicit
    if sidecar_policy is not None:
        return sidecar_policy
    if variant_policy is not None:
        return variant_policy
    return budget_policy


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
    doc = read_glb_json(glb)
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
    if paths:
        return sorted(paths)
    return sorted({godot_node_name(name) for name in fallback_names if name})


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
        rendered = json.dumps(subresources, indent=2, sort_keys=True)
        settings.write_text(
            f"[remap]\n\nimporter={_IMPORTER}\n\n[params]\n\n_subresources={rendered}\n",
            encoding="utf-8",
        )
        return True

    text = settings.read_text(encoding="utf-8")
    existing, span = extract_subresources(text)
    has_scene = has_importer(text, _IMPORTER)
    if rule is None:
        if existing is None and span is None:
            return False
        if existing is not None and not _has_any_physics(existing):
            return False
    elif existing is not None and has_scene and _matches_rule(existing, mesh_paths, rule):
        return False

    updated_sub = _merge_subresources(existing, mesh_paths, rule)
    new_text = apply_subresources(
        text, updated_sub, span, importer_literal=_IMPORTER if rule is not None else None
    )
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


def _is_physics_key(key: str) -> bool:
    return key in _PHYSICS_KEYS or key.startswith("physics/")


def _has_any_physics(subresources: Mapping[str, Any]) -> bool:
    nodes = subresources.get("nodes")
    if not isinstance(nodes, dict):
        return False
    for entry in nodes.values():
        if isinstance(entry, dict) and any(_is_physics_key(key) for key in entry):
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
        elif any(_is_physics_key(sub_key) for sub_key in value):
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
            for sub_key in list(entry):
                if _is_physics_key(sub_key):
                    del entry[sub_key]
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


__all__ = [
    "COLLISION_POLICIES",
    "COLLISION_RULES",
    "COLLISION_VERSION",
    "POLICY_RULES",
    "SIMPLE_CONVEX_SHAPE_TYPE",
    "STATIC_BODY_CLASS",
    "STATIC_BODY_TYPE",
    "TRIMESH_SHAPE_TYPE",
    "CollisionRule",
    "collision_rule_for",
    "glb_mesh_paths",
    "godot_node_name",
    "import_settings_path",
    "parse_collision_policy",
    "read_sidecar_collision_policy",
    "resolve_collision_rule",
    "resolve_effective_collision_policy",
    "verify_collision",
    "write_collision_settings",
]
