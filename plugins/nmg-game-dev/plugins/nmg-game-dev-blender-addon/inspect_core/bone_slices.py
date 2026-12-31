"""Bone-local mesh cross-section slicing and surface-tilt inspection (#394).

Pure numerical helpers live at module scope with no ``bpy`` import so unit and BDD tests
can exercise them directly under plain CPython. The Blender entry point
``inspect_bone_local_slices`` evaluates the posed mesh and armature via the depsgraph.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any, Final

import numpy as np

_DECIMALS_M: Final = 6
_DECIMALS_DEG: Final = 3
_AXIS_INDEX: Final[dict[str, int]] = {"X": 0, "Y": 1, "Z": 2}
# For a given slice axis, the cross-section plane uses (u_axis, v_axis) so bone-length slicing
# along Y measures tilt of (X, Z) relative to bone-local X.
_PLANE_AXES: Final[dict[str, tuple[int, int]]] = {
    "X": (1, 2),
    "Y": (0, 2),
    "Z": (0, 1),
}


def compute_tilt_deg(u_coords: np.ndarray, v_coords: np.ndarray) -> float | None:
    """Return the principal-axis tilt angle in degrees relative to the +U axis in ``(-90, 90]``.

    Returns ``None`` when fewer than 2 points exist or the cross-section is isotropic/degenerate.
    """
    if len(u_coords) < 2 or len(u_coords) != len(v_coords):
        return None
    pts = np.column_stack((u_coords, v_coords)).astype(np.float64)
    centered = pts - np.mean(pts, axis=0)
    cov = np.cov(centered, rowvar=False)
    eigvals, eigvecs = np.linalg.eigh(cov)
    major_val = float(eigvals[-1])
    minor_val = float(eigvals[0])
    if major_val <= 1e-12 or abs(major_val - minor_val) <= 1e-9 * major_val:
        return None
    vec = eigvecs[:, -1]
    u_val, v_val = float(vec[0]), float(vec[1])
    if u_val < 0.0 or (u_val == 0.0 and v_val < 0.0):
        u_val, v_val = -u_val, -v_val
    angle = math.degrees(math.atan2(v_val, u_val))
    if angle <= -90.0:
        angle += 180.0
    elif angle > 90.0:
        angle -= 180.0
    return angle


def compute_bone_local_slices(
    local_points: Sequence[Sequence[float]] | np.ndarray,
    *,
    slice_axis: str = "Y",
    num_slices: int = 4,
    slice_bands: Sequence[tuple[float, float]] | None = None,
    min_points: int = 2,
) -> dict[str, Any]:
    """Slice bone-local vertices along ``slice_axis`` and measure bounds and cross-section tilt."""
    axis_key = slice_axis.upper()
    if axis_key not in _AXIS_INDEX:
        raise ValueError(f"slice_axis must be one of X, Y, Z; got '{slice_axis}'.")
    if num_slices < 1:
        raise ValueError("num_slices must be >= 1.")

    pts = np.asarray(local_points, dtype=np.float64)
    if pts.ndim != 2 or pts.shape[1] != 3 or len(pts) == 0:
        raise ValueError("local_points must be a non-empty (N, 3) array.")

    axis_idx = _AXIS_INDEX[axis_key]
    u_idx, v_idx = _PLANE_AXES[axis_key]
    axis_vals = pts[:, axis_idx]

    overall_min = np.min(pts, axis=0)
    overall_max = np.max(pts, axis=0)
    overall_extents = overall_max - overall_min
    overall_tilt = compute_tilt_deg(pts[:, u_idx], pts[:, v_idx])

    if slice_bands is not None:
        bands = [(float(lo), float(hi)) for lo, hi in slice_bands]
    else:
        lo_val = float(np.min(axis_vals))
        hi_val = float(np.max(axis_vals))
        span = hi_val - lo_val
        if span <= 1e-12:
            bands = [(lo_val, hi_val)]
        else:
            step = span / num_slices
            bands = [(lo_val + i * step, lo_val + (i + 1) * step) for i in range(num_slices)]

    slices: list[dict[str, Any]] = []
    for idx, (band_lo, band_hi) in enumerate(bands):
        if idx == len(bands) - 1:
            mask = (axis_vals >= band_lo) & (axis_vals <= band_hi)
        else:
            mask = (axis_vals >= band_lo) & (axis_vals < band_hi)
        band_pts = pts[mask]
        if len(band_pts) == 0:
            slices.append(
                {
                    "index": idx,
                    "band": [round(band_lo, _DECIMALS_M), round(band_hi, _DECIMALS_M)],
                    "vertex_count": 0,
                    "bounds_min": None,
                    "bounds_max": None,
                    "extents_m": None,
                    "centroid": None,
                    "tilt_deg": None,
                }
            )
            continue

        b_min = np.min(band_pts, axis=0)
        b_max = np.max(band_pts, axis=0)
        b_ext = b_max - b_min
        b_center = np.mean(band_pts, axis=0)
        tilt = (
            compute_tilt_deg(band_pts[:, u_idx], band_pts[:, v_idx])
            if len(band_pts) >= min_points
            else None
        )
        slices.append(
            {
                "index": idx,
                "band": [round(band_lo, _DECIMALS_M), round(band_hi, _DECIMALS_M)],
                "vertex_count": int(len(band_pts)),
                "bounds_min": [round(float(c), _DECIMALS_M) for c in b_min],
                "bounds_max": [round(float(c), _DECIMALS_M) for c in b_max],
                "extents_m": [round(float(c), _DECIMALS_M) for c in b_ext],
                "centroid": [round(float(c), _DECIMALS_M) for c in b_center],
                "tilt_deg": round(tilt, _DECIMALS_DEG) if tilt is not None else None,
            }
        )

    return {
        "kind": "bone_local_slices",
        "slice_axis": axis_key,
        "vertex_count": int(len(pts)),
        "overall_bounds": {
            "min": [round(float(c), _DECIMALS_M) for c in overall_min],
            "max": [round(float(c), _DECIMALS_M) for c in overall_max],
            "extents_m": [round(float(c), _DECIMALS_M) for c in overall_extents],
        },
        "overall_tilt_deg": round(overall_tilt, _DECIMALS_DEG)
        if overall_tilt is not None
        else None,
        "slices": slices,
    }


def inspect_bone_local_slices(
    mesh_obj: Any,
    armature_obj: Any,
    bone_name: str,
    *,
    slice_axis: str = "Y",
    num_slices: int = 4,
    slice_bands: Sequence[tuple[float, float]] | None = None,
    weight_threshold: float = 0.01,
    use_all_vertices: bool = False,
) -> dict[str, Any]:
    """Transform posed mesh vertices into ``bone_name`` local space and slice them.

    Reads evaluated geometry through the depsgraph. When ``use_all_vertices`` is False,
    filters vertices by the matching vertex group (or uses all vertices when the mesh is
    bone-parented directly to ``bone_name``).
    """
    import bpy

    from ..contract_core.report import ContractError

    if isinstance(mesh_obj, str):
        resolved_mesh = bpy.data.objects.get(mesh_obj)
        if resolved_mesh is None or resolved_mesh.type != "MESH":
            raise ContractError(
                "inspect.invalid_mesh_object",
                f"No mesh object named '{mesh_obj}' in the open file.",
                "Pass an existing mesh object or its exact name.",
            )
        mesh_obj = resolved_mesh
    if isinstance(armature_obj, str):
        resolved_arm = bpy.data.objects.get(armature_obj)
        if resolved_arm is None or resolved_arm.type != "ARMATURE":
            raise ContractError(
                "inspect.invalid_armature",
                f"No armature object named '{armature_obj}' in the open file.",
                "Pass an existing armature object or its exact name.",
            )
        armature_obj = resolved_arm

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_arm = armature_obj.evaluated_get(depsgraph)
    pose_bone = eval_arm.pose.bones.get(bone_name)
    if pose_bone is None:
        raise ContractError(
            "inspect.bone_missing",
            f"Armature '{armature_obj.name}' has no bone named '{bone_name}'.",
            "Pass an exact bone name present in the armature's pose bones.",
        )

    bone_world = eval_arm.matrix_world @ pose_bone.matrix
    bone_inv = bone_world.inverted()

    eval_mesh = mesh_obj.evaluated_get(depsgraph)
    copy = bpy.data.meshes.new_from_object(
        eval_mesh, preserve_all_data_layers=True, depsgraph=depsgraph
    )
    try:
        if len(copy.vertices) == 0:
            raise ContractError(
                "inspect.empty_mesh",
                f"Mesh '{mesh_obj.name}' has no vertices.",
                "Add geometry before running inspect_bone_local_slices.",
            )
        mesh_world = eval_mesh.matrix_world
        vgroup = eval_mesh.vertex_groups.get(bone_name)
        is_bone_parented = mesh_obj.parent == armature_obj and mesh_obj.parent_bone == bone_name

        if use_all_vertices or (vgroup is None and is_bone_parented):
            selected = copy.vertices
        elif vgroup is not None:
            group_idx = vgroup.index
            selected = [
                vert
                for vert in copy.vertices
                if any(g.group == group_idx and g.weight >= weight_threshold for g in vert.groups)
            ]
        else:
            raise ContractError(
                "inspect.vertex_group_missing",
                f"Mesh '{mesh_obj.name}' has no vertex group named '{bone_name}'.",
                "Pass a bone with matching vertex weights, parent the mesh to the bone, "
                "or set use_all_vertices=True.",
            )

        if not selected:
            raise ContractError(
                "inspect.empty_bone_selection",
                f"No vertices of '{mesh_obj.name}' have weight >= {weight_threshold} "
                f"in vertex group '{bone_name}'.",
                "Lower weight_threshold or verify the mesh is weighted to this bone.",
            )

        local_pts = [
            (pos.x, pos.y, pos.z)
            for vert in selected
            for pos in (bone_inv @ (mesh_world @ vert.co),)
        ]
    finally:
        bpy.data.meshes.remove(copy)

    try:
        report = compute_bone_local_slices(
            local_pts,
            slice_axis=slice_axis,
            num_slices=num_slices,
            slice_bands=slice_bands,
        )
    except ValueError as error:
        raise ContractError(
            "inspect.invalid_slice_params",
            str(error),
            "Use slice_axis in ('X', 'Y', 'Z') and num_slices >= 1.",
        ) from error

    report["mesh"] = mesh_obj.name
    report["armature"] = armature_obj.name
    report["bone"] = bone_name
    report["bone_length_m"] = round(float(pose_bone.length), _DECIMALS_M)
    report["weight_threshold"] = round(float(weight_threshold), 4)
    return report
