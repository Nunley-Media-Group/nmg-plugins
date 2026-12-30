"""Re-import check: compare an exported variant with the report written before export.

reimport_check imports the variant's GLB into the calling process, so that process must be fresh (no
meshes in the scene). Sessions call run_isolated, which spawns a fresh headless Blender with
scripts/blender/contract_entry.py and reads back the report it writes.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import bpy
from mathutils import Vector

from .report import ContractError, build_report, finding
from .validate import export_name, object_snapshot, triangle_count

CHECKOUT_ENTRY_SCRIPT = (
    Path(__file__).resolve().parents[3] / "scripts" / "blender" / "contract_entry.py"
)
DIMENSION_TOLERANCE = 1e-3
PIVOT_TOLERANCE = 1e-4
_DIMENSION_FLOOR = 1e-6
_VARIANTS = ("desktop", "mobile")


def reimport_check(
    variant_dir: str | Path, pre_report: str | Path | Mapping[str, Any]
) -> dict[str, Any]:
    """Import <Name>.glb from variant_dir and compare it with pre_report. Fresh process only."""
    folder = Path(variant_dir)
    variant = folder.name.lower()
    if variant not in _VARIANTS:
        raise ContractError(
            "reimport.variant_unknown",
            f"{folder.name} is not a Desktop or Mobile folder.",
            "Point variant_dir at <Category>/<Name>/Desktop or <Category>/<Name>/Mobile.",
        )
    pre = _load_pre_report(pre_report)
    asset = pre["asset"]
    glb = folder / f"{asset}.glb"
    if not glb.is_file():
        raise ContractError(
            "reimport.glb_missing",
            f"{glb} does not exist.",
            "Export the variant before running the re-import check.",
        )
    if any(obj.type == "MESH" for obj in bpy.data.objects):
        raise ContractError(
            "reimport.session_not_fresh",
            "The scene already holds meshes, so the imported GLB would mix with them.",
            "Run the check with run_isolated(), which spawns a fresh headless Blender process.",
        )

    expected = {
        export_name(name): entry
        for name, entry in pre["snapshot"].items()
        if entry["variant"] == variant
    }
    rigged = _is_rigged(pre, asset)
    findings = _texture_findings(asset, folder, expected)

    bpy.ops.import_scene.gltf(filepath=str(glb), disable_bone_shape=True)
    actual_objects = list(bpy.context.scene.objects)
    actual_meshes = {obj.name: obj for obj in actual_objects if obj.type == "MESH"}
    actual_snapshot = {
        obj.name: object_snapshot(
            obj, variant, triangle_count(obj.data) if obj.type == "MESH" else 0
        )
        for obj in actual_objects
    }

    expected_meshes = {name: entry for name, entry in expected.items() if entry["type"] == "MESH"}
    findings += _name_findings(expected_meshes, actual_meshes, expected)
    findings += _mesh_findings(expected_meshes, actual_meshes)
    findings += _pivot_findings(asset, expected_meshes, actual_meshes)
    if rigged:
        findings += _skin_findings(expected_meshes, actual_meshes)
    return build_report("reimport", asset, pre["class"], findings, actual_snapshot)


def entry_script() -> Path:
    """Return the headless entry script: PLUGIN_ROOT / CLAUDE_PLUGIN_ROOT first, then checkout.

    A copied or zip-installed add-on sits outside a framework checkout, so PLUGIN_ROOT or
    CLAUDE_PLUGIN_ROOT names the framework root that supplies scripts/blender/contract_entry.py.
    """
    plugin_root = os.environ.get("PLUGIN_ROOT") or os.environ.get("CLAUDE_PLUGIN_ROOT") or ""
    plugin_entry = Path(plugin_root) / "scripts" / "blender" / "contract_entry.py"
    if plugin_root and plugin_entry.is_file():
        return plugin_entry
    if CHECKOUT_ENTRY_SCRIPT.is_file():
        return CHECKOUT_ENTRY_SCRIPT
    tried = plugin_entry if plugin_root else "PLUGIN_ROOT / CLAUDE_PLUGIN_ROOT (unset)"
    raise ContractError(
        "reimport.entry_missing",
        f"Neither {tried} nor {CHECKOUT_ENTRY_SCRIPT} exists.",
        "Set PLUGIN_ROOT or CLAUDE_PLUGIN_ROOT to the framework root that contains "
        "scripts/blender/contract_entry.py, or run the re-import check from a framework checkout.",
    )


def _blender_env() -> dict[str, str]:
    """Return a clean environment for spawning Blender (strips venv overrides on Linux)."""
    env = dict(os.environ)
    if sys.platform != "linux":
        return env
    for key in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH"):
        env.pop(key, None)
    raw_path = env.get("PATH", "")
    if raw_path:
        entries = [
            entry
            for entry in raw_path.split(os.pathsep)
            if entry and not (Path(entry).parent / "pyvenv.cfg").is_file()
        ]
        env["PATH"] = os.pathsep.join(entries)
    return env


def run_isolated(
    variant_dir: str | Path,
    pre_report: str | Path | Mapping[str, Any],
    report_path: str | Path | None = None,
) -> dict[str, Any]:
    """Run reimport_check in a fresh headless Blender process and return the report it writes."""
    entry = entry_script()
    workdir = Path(tempfile.mkdtemp(prefix="nmg_reimport_"))
    pre_path = _pre_report_file(pre_report, workdir)
    out = Path(report_path) if report_path is not None else workdir / "reimport-report.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.unlink(missing_ok=True)
    command = [
        bpy.app.binary_path,
        "--background",
        "--factory-startup",
        "--python",
        str(entry),
        "--",
        "reimport",
        "--variant-dir",
        str(variant_dir),
        "--pre-report",
        str(pre_path),
        "--report",
        str(out),
    ]
    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        check=False,
        env=_blender_env(),
    )
    if not out.is_file():
        tail = "\n".join((completed.stderr or completed.stdout).strip().splitlines()[-6:])
        raise ContractError(
            "reimport.isolated_failed",
            f"The fresh Blender process exited {completed.returncode} without writing a report.",
            f"Fix this error, then rerun the check: {tail}",
        )
    data: dict[str, Any] = json.loads(out.read_text(encoding="utf-8"))
    return data


def _load_pre_report(pre_report: str | Path | Mapping[str, Any]) -> dict[str, Any]:
    if isinstance(pre_report, Mapping):
        return dict(pre_report)
    try:
        data: dict[str, Any] = json.loads(Path(pre_report).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ContractError(
            "reimport.report_unreadable",
            f"The pre-export report {pre_report} cannot be read: {error}",
            "Run validate_asset before export and pass the report it writes.",
        ) from error
    return data


def _pre_report_file(pre_report: str | Path | Mapping[str, Any], workdir: Path) -> Path:
    if isinstance(pre_report, Mapping):
        path = workdir / "pre-report.json"
        path.write_text(json.dumps(dict(pre_report), indent=2, sort_keys=True), encoding="utf-8")
        return path
    return Path(pre_report)


def _texture_findings(
    asset: str, folder: Path, expected: dict[str, dict[str, Any]]
) -> list[dict[str, str]]:
    findings: list[dict[str, str]] = []
    images = sorted(
        {export_name(image) for entry in expected.values() for image in entry["images"]}
    )
    if not any(name.endswith("_ORM") for name in images):
        findings.append(
            finding(
                "reimport.orm_missing",
                asset,
                f"The pre-export report lists no ORM texture for the {folder.name} variant.",
            )
        )
    for name in images:
        path = folder / f"{name}.png"
        if path.is_file():
            continue
        rule = "reimport.orm_missing" if name.endswith("_ORM") else "reimport.texture_missing"
        findings.append(
            finding(
                rule,
                path.name,
                f"{path.name} is missing from {folder}; the GLB needs it beside the file.",
            )
        )
    return findings


def _name_findings(
    expected_meshes: dict[str, dict[str, Any]],
    actual_meshes: dict[str, bpy.types.Object],
    expected: dict[str, dict[str, Any]],
) -> list[dict[str, str]]:
    findings: list[dict[str, str]] = []
    for name in sorted(set(expected_meshes) - set(actual_meshes)):
        findings.append(
            finding(
                "reimport.name_mismatch",
                name,
                f"The pre-export report lists mesh {name}, which the GLB does not contain.",
            )
        )
    for name in sorted(set(actual_meshes) - set(expected_meshes)):
        findings.append(
            finding(
                "reimport.name_mismatch",
                name,
                f"The GLB contains mesh {name}, which the pre-export report does not list.",
            )
        )
    materials = sorted(
        {export_name(material) for entry in expected.values() for material in entry["materials"]}
    )
    imported = {material.name for material in bpy.data.materials}
    for name in materials:
        if name not in imported:
            findings.append(
                finding(
                    "reimport.name_mismatch",
                    name,
                    f"Material {name} from the pre-export report is missing from the GLB.",
                )
            )
    return findings


def _mesh_findings(
    expected_meshes: dict[str, dict[str, Any]], actual_meshes: dict[str, bpy.types.Object]
) -> list[dict[str, str]]:
    findings: list[dict[str, str]] = []
    for name in sorted(set(expected_meshes) & set(actual_meshes)):
        entry = expected_meshes[name]
        obj = actual_meshes[name]
        if "UVMap" not in [layer.name for layer in obj.data.uv_layers]:
            findings.append(
                finding("reimport.uv_missing", name, f"{name} has no UVMap after import.")
            )
        if not _dimensions_match(entry["dimensions"], obj.dimensions):
            findings.append(
                finding(
                    "reimport.dimensions",
                    name,
                    f"{name} dimensions are {_format(obj.dimensions)} after import; the report "
                    f"has {_format(entry['dimensions'])}.",
                )
            )
        imported_tris = triangle_count(obj.data)
        if imported_tris != entry["tris"]:
            findings.append(
                finding(
                    "reimport.tris",
                    name,
                    f"{name} has {imported_tris} triangles after import; the report has "
                    f"{entry['tris']}.",
                )
            )
    return findings


def _pivot_findings(
    asset: str,
    expected_meshes: dict[str, dict[str, Any]],
    actual_meshes: dict[str, bpy.types.Object],
) -> list[dict[str, str]]:
    root_name = f"SM_{asset}"
    root_entry = expected_meshes.get(root_name)
    actual_root = actual_meshes.get(root_name)
    if root_entry is None or actual_root is None:
        return []
    pre_root = Vector(root_entry["origin"])
    post_root = actual_root.matrix_world.translation
    findings: list[dict[str, str]] = []
    for name, entry in sorted(expected_meshes.items()):
        parent = entry["parent"]
        if name == root_name or parent is None or export_name(parent) != root_name:
            continue
        if name not in actual_meshes:
            continue
        pre_offset = Vector(entry["origin"]) - pre_root
        post_offset = actual_meshes[name].matrix_world.translation - post_root
        moved = (pre_offset - post_offset).length
        if moved > PIVOT_TOLERANCE:
            findings.append(
                finding(
                    "reimport.pivot",
                    name,
                    f"{name} pivot moved {moved * 1000:.3f} mm relative to {root_name}; the "
                    "limit is 0.1 mm.",
                )
            )
    return findings


def _is_rigged(pre: Mapping[str, Any], asset: str) -> bool:
    """True when the pre-export report holds the armature SK_<Name> (a rigged character)."""
    entry = pre["snapshot"].get(f"SK_{asset}")
    return isinstance(entry, dict) and entry.get("type") == "ARMATURE"


def _skin_findings(
    expected_meshes: dict[str, dict[str, Any]], actual_meshes: dict[str, bpy.types.Object]
) -> list[dict[str, str]]:
    """Each expected mesh of a rigged asset must come back deformed by an armature, with groups."""
    findings: list[dict[str, str]] = []
    for name in sorted(set(expected_meshes) & set(actual_meshes)):
        obj = actual_meshes[name]
        parented = obj.parent is not None and obj.parent.type == "ARMATURE"
        modified = any(
            modifier.type == "ARMATURE" and modifier.object is not None
            for modifier in obj.modifiers
        )
        if not (parented or modified) or len(obj.vertex_groups) == 0:
            findings.append(
                finding(
                    "reimport.skin_missing",
                    name,
                    f"{name} has no armature deform or no vertex groups after import; the rig "
                    "was lost on export.",
                )
            )
    return findings


def _dimensions_match(expected: list[float], actual: Vector) -> bool:
    for before, after in zip(expected, actual, strict=True):
        allowed = max(DIMENSION_TOLERANCE * abs(before), _DIMENSION_FLOOR)
        if abs(before - after) > allowed:
            return False
    return True


def _format(values: Any) -> str:
    return "(" + ", ".join(f"{float(value):.4f}" for value in values) + ")"
