"""The finalize ``import_godot`` step for a mesh asset (#249 FR1, AC1, AC2; #314 collision).

``import_variants`` lands both exported variants in the Godot project:

1. Checks both variants (sidecar, ``.glb``, and every declared material variant) before writing
   anything, then writes each variant's material-variant ``.tres`` files
   (``material_variants.py``) and per-class collision ``.glb.import`` settings (``collision.py``).
2. Runs ``godot --headless --import`` once for the project.
3. Runs ``probe_asset.gd`` once per variant on ``<Variant>/<Name>.glb``.
4. Compares the probe with that variant's ``nmg-asset.json`` ``meshes``: the same mesh names,
   equal ``tris``, equal ``material_slots``, and bounds within 0.001 m. Any difference raises
   ``import_godot.mismatch`` naming the mesh and the field.
5. Verifies the probe's ``collision`` entries against the asset class rule. Any missing, extra,
   duplicated, or wrong-type shape raises ``import_godot.collision_mismatch``.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final, NoReturn, cast

from nmg_game_dev.pipeline.errors import PipelineError

from .collision import (
    glb_mesh_paths,
    godot_node_name,
    parse_collision_policy,
    resolve_collision_rule,
    resolve_effective_collision_policy,
    verify_collision,
    write_collision_settings,
)
from .material_variants import plan_variant_materials, sidecar_entries, write_planned
from .project import res_path
from .runner import GodotRunner, import_project, run_probe
from .textures import (
    apply_variant_textures,
    check_expected_textures,
    ensure_vram_format_keys,
    remove_extracted_copies,
    verify_mesh_textures,
)

VARIANTS: Final = ("Desktop", "Mobile")
ASSET_SIDECAR: Final = "nmg-asset.json"
PROBE: Final = "probe_asset.gd"
BOUNDS_TOLERANCE_M: Final = 0.001
_STAGE: Final = "import_godot"
_MISMATCH_REMEDIATION: Final = (
    "Re-export the asset so the .glb and nmg-asset.json come from the same run, then rerun "
    "import_godot. If it persists, open the .glb in Godot and compare its meshes with the sidecar."
)


def import_variants(
    runner: GodotRunner,
    project: Path,
    *,
    name: str,
    variant_dirs: Mapping[str, Path],
    sidecar: Mapping[str, Any] | None = None,
    asset_class: str | None = None,
    collision_override: object | None = None,
    budgets_path: Path | None = None,
    asset_key: str | None = None,
    timeout: float | None = None,
) -> dict[str, dict[str, Any]]:
    """Import and verify both variants.

    Returns ``{Desktop|Mobile: {resource_path, meshes, material_variants, collision,
    textures, removed_files}}``.

    ``variant_dirs`` maps ``Desktop`` and ``Mobile`` to their export folders inside ``project``.
    ``sidecar`` is the parsed ``nmg-variants.json`` (its ``material_variants`` lists are used).
    ``asset_class`` selects the per-class collision rule; when omitted, it is read from
    ``sidecar["class"]`` or the variant ``nmg-asset.json``.
    ``collision_override`` (``"none"``, ``"convex"``, or ``"trimesh"``) overrides the collision
    policy with precedence: ``collision_override`` > ``sidecar`` / ``nmg-asset.json`` >
    ``budgets_path`` ``assets`` map > class default.
    """
    expected: dict[str, list[dict[str, Any]]] = {}
    planned: dict[str, list[tuple[Path, str]]] = {}
    classes: dict[str, str | None] = {}
    variant_collisions: dict[str, str | None] = {}
    expected_textures: dict[str, dict[str, dict[str, str]]] = {}
    for variant in VARIANTS:
        folder = variant_dirs[variant]
        expected[variant], classes[variant], variant_collisions[variant] = _expected_variant(
            folder / ASSET_SIDECAR, variant
        )
        glb = folder / f"{name}.glb"
        if not glb.is_file():
            raise PipelineError(
                code="import_godot.mismatch",
                message=f"{variant} has no exported {glb.name} in {folder}.",
                remediation="Rerun the export step so both variants hold <Name>.glb.",
                stage=_STAGE,
            )
        expected_textures[variant] = check_expected_textures(variant, folder, glb)
        planned[variant] = plan_variant_materials(
            project, folder, name, sidecar_entries(sidecar or {}, variant)
        )
    resolved_class = _resolve_asset_class(asset_class, sidecar, classes)
    effective_collision = resolve_effective_collision_policy(
        explicit=collision_override,
        sidecar=sidecar,
        desktop_policy=variant_collisions.get("Desktop"),
        mobile_policy=variant_collisions.get("Mobile"),
        budgets_path=budgets_path,
        asset_key=asset_key or _infer_asset_key(name, sidecar, variant_dirs),
        stage=_STAGE,
    )
    rule = resolve_collision_rule(resolved_class, effective_collision)
    # Both variants are valid: only now does anything in the project change.
    removed = {
        variant: remove_extracted_copies(project, variant_dirs[variant], f"{name}.glb")
        for variant in VARIANTS
    }
    materials = {
        variant: [
            res_path(project, path)
            for path in write_planned(variant_dirs[variant], planned[variant])
        ]
        for variant in VARIANTS
    }
    ensure_vram_format_keys(project)
    for variant in VARIANTS:
        glb = variant_dirs[variant] / f"{name}.glb"
        fallback_names = [str(mesh["name"]) for mesh in expected[variant]]
        write_collision_settings(glb, glb_mesh_paths(glb, fallback_names), rule)
        apply_variant_textures(variant_dirs[variant], is_terrain=False)

    import_project(runner, project, timeout=timeout)

    # Embedded .glb image copies exist only after the first import; compress them if any appeared.
    extracted_changed = False
    for variant in VARIANTS:
        if apply_variant_textures(variant_dirs[variant], is_terrain=False):
            extracted_changed = True
    if extracted_changed:
        import_project(runner, project, timeout=timeout)

    results: dict[str, dict[str, Any]] = {}
    for variant in VARIANTS:
        resource = res_path(project, variant_dirs[variant] / f"{name}.glb")
        probe = run_probe(
            runner,
            project,
            PROBE,
            {"glb": resource},
            error_code="import_godot.import_failed",
            timeout=timeout,
        )
        measured = _measured_meshes(probe, variant)
        compare_meshes(variant, expected[variant], measured)
        measured_materials = _measured_materials(probe, variant)
        textures_summary = verify_mesh_textures(
            variant,
            variant_dirs[variant],
            expected_textures[variant],
            measured_materials,
            project,
        )
        collision = _measured_collision(probe, variant)
        collision_summary = verify_collision(variant, expected[variant], collision, rule)
        results[variant] = {
            "resource_path": resource,
            "meshes": measured,
            "material_variants": materials[variant],
            "collision": collision_summary,
            "textures": textures_summary,
            "removed_files": removed[variant],
        }
    return results


def node_name(name: str) -> str:
    """Return ``name`` as Godot's glTF importer names the node (invalid characters become ``_``)."""
    return godot_node_name(name)


def compare_meshes(
    variant: str,
    expected: Sequence[Mapping[str, Any]],
    measured: Sequence[Mapping[str, Any]],
) -> None:
    """Raise ``import_godot.mismatch`` naming the mesh and field at the first difference.

    Names are compared as Godot node names: Godot's glTF importer replaces the characters a node
    name cannot hold (``. : @ / " %``) with ``_``, while the sidecar keeps the Blender names, so
    ``Crate.001`` in ``nmg-asset.json`` matches the imported ``Crate_001``.
    """
    wanted = {node_name(str(mesh["name"])): mesh for mesh in expected}
    found = {node_name(str(mesh["name"])): mesh for mesh in measured}
    missing = sorted(set(wanted) - set(found))
    if missing:
        _mismatch(variant, missing[0], "name", "present in the import", "missing")
    extra = sorted(set(found) - set(wanted))
    if extra:
        _mismatch(variant, extra[0], "name", "absent (not in nmg-asset.json)", "imported")
    for mesh_name in sorted(wanted):
        want, got = wanted[mesh_name], found[mesh_name]
        for field in ("tris", "material_slots"):
            if int(want[field]) != int(got[field]):
                _mismatch(variant, mesh_name, field, want[field], got[field])
        for corner in ("min", "max"):
            want_corner = _vector(want, corner)
            got_corner = _vector(got, corner)
            pairs = zip(want_corner, got_corner, strict=True)
            if any(abs(a - b) > BOUNDS_TOLERANCE_M for a, b in pairs):
                _mismatch(variant, mesh_name, f"bounds.{corner}", want_corner, got_corner)


def _expected_variant(
    path: Path, variant: str
) -> tuple[list[dict[str, Any]], str | None, str | None]:
    try:
        data: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise PipelineError(
            code="import_godot.mismatch",
            message=f"{variant} has no readable {ASSET_SIDECAR} at {path}: {error}",
            remediation="Rerun the export step so each variant folder holds nmg-asset.json.",
            stage=_STAGE,
        ) from error
    meshes = data.get("meshes") if isinstance(data, dict) else None
    if not isinstance(meshes, list) or not meshes:
        raise PipelineError(
            code="import_godot.mismatch",
            message=f"{path} lists no meshes to compare the import with.",
            remediation="Rerun the export step with the current add-on so nmg-asset.json lists "
            "each mesh's name, tris, material_slots and bounds.",
            stage=_STAGE,
        )
    raw_class = data.get("class") if isinstance(data, dict) else None
    asset_class = raw_class if isinstance(raw_class, str) and raw_class else None
    collision: str | None = None
    if isinstance(data, dict) and "collision" in data:
        collision = parse_collision_policy(data["collision"], source=str(path))
    return (
        [_mesh_record(item, f"{path}") for item in cast(list[object], meshes)],
        asset_class,
        collision,
    )


def _infer_asset_key(
    name: str,
    sidecar: Mapping[str, Any] | None,
    variant_dirs: Mapping[str, Path],
) -> str:
    if sidecar is not None:
        raw_category = sidecar.get("category")
        if isinstance(raw_category, str) and raw_category:
            return f"{raw_category}/{name}"
    desktop = variant_dirs["Desktop"]
    category = desktop.parent.parent.name
    return f"{category}/{name}"


def _resolve_asset_class(
    explicit: str | None,
    sidecar: Mapping[str, Any] | None,
    variant_classes: Mapping[str, str | None],
) -> str:
    if explicit:
        return explicit
    if sidecar is not None:
        raw = sidecar.get("class")
        if isinstance(raw, str) and raw:
            return raw
    for variant in VARIANTS:
        value = variant_classes.get(variant)
        if value:
            return value
    raise PipelineError(
        code="import_godot.mismatch",
        message="Cannot determine asset class for collision generation (missing from sidecars).",
        remediation="Rerun the export step so nmg-asset.json and nmg-variants.json record class.",
        stage=_STAGE,
    )


def _measured_meshes(probe: Mapping[str, Any], variant: str) -> list[dict[str, Any]]:
    meshes = probe.get("meshes")
    if not isinstance(meshes, list):
        raise PipelineError(
            code="import_godot.import_failed",
            message=f"The {variant} probe reported no meshes list.",
            remediation="Read the Godot output, confirm probe_asset.gd ran on the .glb, then "
            "rerun.",
            stage=_STAGE,
        )
    return [_mesh_record(item, f"the {variant} probe") for item in cast(list[object], meshes)]


def _measured_materials(probe: Mapping[str, Any], variant: str) -> dict[str, list[dict[str, Any]]]:
    raw_meshes = probe.get("meshes")
    if not isinstance(raw_meshes, list):
        return {}
    by_mesh: dict[str, list[dict[str, Any]]] = {}
    for item in cast(list[object], raw_meshes):
        if not isinstance(item, dict):
            continue
        entry = cast(dict[str, Any], item)
        mesh_name = str(entry.get("name", ""))
        raw_mats = entry.get("materials")
        if raw_mats is None:
            by_mesh[mesh_name] = []
            continue
        if not isinstance(raw_mats, list):
            raise _malformed(f"the {variant} probe", f"mesh {mesh_name} materials is not a list")
        cleaned: list[dict[str, Any]] = []
        for mat in cast(list[object], raw_mats):
            if not isinstance(mat, dict):
                raise _malformed(
                    f"the {variant} probe", f"mesh {mesh_name} has a non-object material entry"
                )
            mat_dict = cast(dict[str, Any], mat)
            textures = mat_dict.get("textures")
            if not isinstance(textures, dict):
                raise _malformed(
                    f"the {variant} probe", f"mesh {mesh_name} material lacks textures object"
                )
            cleaned.append(
                {
                    "surface": int(mat_dict.get("surface", len(cleaned))),
                    "name": str(mat_dict.get("name", "")),
                    "textures": {
                        str(slot): str(path) if path is not None else ""
                        for slot, path in textures.items()
                    },
                }
            )
        by_mesh[mesh_name] = cleaned
    return by_mesh


def _measured_collision(probe: Mapping[str, Any], variant: str) -> list[dict[str, str]]:
    raw = probe.get("collision")
    if not isinstance(raw, list):
        raise PipelineError(
            code="import_godot.import_failed",
            message=f"The {variant} probe reported no collision list.",
            remediation="Read the Godot output, confirm probe_asset.gd ran on the .glb, then "
            "rerun.",
            stage=_STAGE,
        )
    records: list[dict[str, str]] = []
    for item in cast(list[object], raw):
        if not isinstance(item, dict):
            raise _malformed(f"the {variant} probe", "a collision entry is not an object")
        entry = cast(dict[str, Any], item)
        try:
            mesh_owner = str(entry["mesh"])
            body_type = str(entry["body_type"])
            shape_type = str(entry["shape_type"])
        except (KeyError, TypeError, ValueError) as error:
            raise _malformed(f"the {variant} probe", f"a collision entry lacks {error}") from error
        records.append({"mesh": mesh_owner, "body_type": body_type, "shape_type": shape_type})
    return records


def _mesh_record(item: object, source: str) -> dict[str, Any]:
    if not isinstance(item, dict):
        raise _malformed(source, "a mesh entry is not an object")
    entry = cast(dict[str, Any], item)
    try:
        bounds = entry["bounds"]
        low = [float(value) for value in bounds["min"]]
        high = [float(value) for value in bounds["max"]]
        mesh_name = str(entry["name"])
        tris = int(entry["tris"])
        slots = int(entry["material_slots"])
    except (KeyError, TypeError, ValueError) as error:
        raise _malformed(source, f"a mesh entry lacks {error}") from error
    if len(low) != 3 or len(high) != 3:
        raise _malformed(source, f"mesh {mesh_name} bounds are not [x, y, z]")
    return {
        "name": mesh_name,
        "tris": tris,
        "material_slots": slots,
        "bounds": {"min": low, "max": high},
    }


def _vector(mesh: Mapping[str, Any], corner: str) -> list[float]:
    return [float(value) for value in mesh["bounds"][corner]]


def _malformed(source: str, detail: str) -> PipelineError:
    return PipelineError(
        code="import_godot.mismatch",
        message=f"{source} is malformed: {detail}.",
        remediation=_MISMATCH_REMEDIATION,
        stage=_STAGE,
    )


def _mismatch(variant: str, mesh: str, field: str, expected: object, measured: object) -> NoReturn:
    raise PipelineError(
        code="import_godot.mismatch",
        message=f"{variant} mesh {mesh} {field}: expected {expected}, imported {measured}.",
        remediation=_MISMATCH_REMEDIATION,
        stage=_STAGE,
    )


__all__ = ["BOUNDS_TOLERANCE_M", "compare_meshes", "import_variants"]
