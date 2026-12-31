"""BVH/SDF vertex-level penetration and receiving-cavity measurements (#394).

Pure numerical helpers live at module scope with no ``bpy`` import so unit and BDD tests
can exercise them directly under plain CPython. Blender scene loading and BVH queries
import ``bpy`` / ``mathutils`` lazily inside the entry points.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from typing import Any, Final

import numpy as np

_DECIMALS_M: Final = 6
_DECIMALS_MM: Final = 4
# Irrational non-coplanar directions reduce edge/vertex grazing during ray-parity tests.
_PARITY_DIRS: Final[tuple[tuple[float, float, float], ...]] = (
    (0.91321, 0.27841, 0.29713),
    (-0.31415, 0.89123, 0.32711),
    (0.19731, -0.34157, 0.91891),
)
# Tiny floor (1 micron) suppresses float32 noise on flush-coplanar surfaces while catching
# sub-millimetre penetrations down to ~0.002 mm.
_FLOAT_EPS_M: Final = 1e-6


def _normalize(vec: Sequence[float]) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float64)
    if arr.shape != (3,):
        raise ValueError(f"Expected a 3D vector, got shape {arr.shape}.")
    length = float(np.linalg.norm(arr))
    if not math.isfinite(length) or length <= 1e-12:
        raise ValueError("Axis direction vector must be finite and non-zero.")
    return arr / length


def build_orthonormal_frame(
    axis_dir: Sequence[float],
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return a right-handed orthonormal frame ``(u, v, w)`` with ``w`` along ``axis_dir``."""
    w = _normalize(axis_dir)
    ref = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    if abs(float(np.dot(w, ref))) > 0.9:
        ref = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    u = np.cross(ref, w)
    u /= float(np.linalg.norm(u))
    v = np.cross(w, u)
    v /= float(np.linalg.norm(v))
    return u, v, w


def summarize_penetration(
    hits: Sequence[dict[str, Any]],
    total_verts: int,
    *,
    tolerance_mm: float = 0.0,
    max_samples: int = 16,
) -> dict[str, Any]:
    """Build the structured penetration report from raw penetrating-vertex records.

    Each item in ``hits`` carries ``object``, ``target``, ``vertex_index``, ``point``,
    and ``depth_mm``. Records at or below ``tolerance_mm`` are excluded.
    """
    if tolerance_mm < 0.0:
        raise ValueError("tolerance_mm must be >= 0.")
    filtered = [hit for hit in hits if float(hit["depth_mm"]) > tolerance_mm]
    filtered.sort(
        key=lambda item: (
            -float(item["depth_mm"]),
            str(item["object"]),
            str(item["target"]),
            int(item["vertex_index"]),
        )
    )
    penetrating_unique = {(str(item["object"]), int(item["vertex_index"])) for item in filtered}
    max_depth_mm = max((float(item["depth_mm"]) for item in filtered), default=0.0)
    pair_stats: dict[tuple[str, str], list[float]] = {}
    for item in filtered:
        key = (str(item["object"]), str(item["target"]))
        pair_stats.setdefault(key, []).append(float(item["depth_mm"]))

    samples = [
        {
            "object": str(item["object"]),
            "target": str(item["target"]),
            "vertex_index": int(item["vertex_index"]),
            "point": [round(float(coord), _DECIMALS_M) for coord in item["point"]],
            "depth_mm": round(float(item["depth_mm"]), _DECIMALS_MM),
        }
        for item in filtered[: max(0, max_samples)]
    ]
    pairs = [
        {
            "source": source,
            "target": target,
            "penetrating_verts": len(depths),
            "max_penetration_mm": round(max(depths), _DECIMALS_MM),
        }
        for (source, target), depths in sorted(pair_stats.items())
    ]
    return {
        "kind": "penetration",
        "passed": len(penetrating_unique) == 0,
        "penetrating_verts": len(penetrating_unique),
        "total_verts": int(total_verts),
        "max_penetration_mm": round(max_depth_mm, _DECIMALS_MM),
        "max_penetration_m": round(max_depth_mm / 1000.0, _DECIMALS_M),
        "tolerance_mm": round(float(tolerance_mm), _DECIMALS_MM),
        "sample_points": samples,
        "pairs": pairs,
    }


def compute_receiving_cavity(
    points: Sequence[Sequence[float]] | np.ndarray,
    axis_origin: Sequence[float],
    axis_dir: Sequence[float],
    *,
    min_along: float | None = None,
    max_along: float | None = None,
    angular_bins: int = 36,
) -> dict[str, Any]:
    """Compute the clear cylindrical pocket radius around ``(axis_origin, axis_dir)``.

    Bins vertices in the axial slab by azimuth around the axis and takes the minimum inner
    radius across populated bins so thick outer geometry (e.g., the back of a hand) never
    masks the tight inner cavity wall.
    """
    if angular_bins < 4:
        raise ValueError("angular_bins must be >= 4.")
    pts = np.asarray(points, dtype=np.float64)
    if pts.ndim != 2 or pts.shape[1] != 3 or len(pts) == 0:
        raise ValueError("points must be a non-empty (N, 3) array.")
    origin = np.asarray(axis_origin, dtype=np.float64)
    if origin.shape != (3,) or not bool(np.all(np.isfinite(origin))):
        raise ValueError(f"Expected a finite 3D origin, got shape {origin.shape}.")
    u, v, w = build_orthonormal_frame(axis_dir)

    rel = pts - origin
    along = rel @ w
    mask = np.ones(len(pts), dtype=bool)
    if min_along is not None:
        mask &= along >= float(min_along)
    if max_along is not None:
        mask &= along <= float(max_along)
    slab_pts = pts[mask]
    slab_rel = rel[mask]
    slab_along = along[mask]
    if len(slab_pts) == 0:
        raise ValueError("No vertices fall inside the requested axial cavity slab.")

    coord_u = slab_rel @ u
    coord_v = slab_rel @ v
    radii = np.hypot(coord_u, coord_v)
    angles = (np.arctan2(coord_v, coord_u) + 2.0 * math.pi) % (2.0 * math.pi)
    bin_indices = (
        np.floor((angles / (2.0 * math.pi) * angular_bins) + 1e-12).astype(int) % angular_bins
    )

    bin_min_r: dict[int, tuple[float, int]] = {}
    for idx, (b_idx, radius) in enumerate(zip(bin_indices.tolist(), radii.tolist(), strict=True)):
        existing = bin_min_r.get(b_idx)
        if existing is None or radius < existing[0]:
            bin_min_r[b_idx] = (radius, idx)

    best_bin, (min_radius_m, best_local_idx) = min(bin_min_r.items(), key=lambda kv: kv[1][0])
    tightest_angle_deg = (best_bin + 0.5) * (360.0 / angular_bins)
    populated = len(bin_min_r)
    open_angle_deg = (angular_bins - populated) * (360.0 / angular_bins)
    radius_mm = min_radius_m * 1000.0
    return {
        "kind": "receiving_cavity",
        "method": "vertex_bins",
        "radius_m": round(min_radius_m, _DECIMALS_M),
        "radius_mm": round(radius_mm, _DECIMALS_MM),
        "diameter_m": round(2.0 * min_radius_m, _DECIMALS_M),
        "diameter_mm": round(2.0 * radius_mm, _DECIMALS_MM),
        "min_hit_point": [round(float(c), _DECIMALS_M) for c in slab_pts[best_local_idx]],
        "tightest_angle_deg": round(tightest_angle_deg, 2),
        "min_along_m": round(float(np.min(slab_along)), _DECIMALS_M),
        "max_along_m": round(float(np.max(slab_along)), _DECIMALS_M),
        "angular_bins": int(angular_bins),
        "populated_bins": populated,
        "open_angle_deg": round(open_angle_deg, 2),
        "axis_blocked": False,
    }


def point_in_aabb(point: Any, lo: Any, hi: Any) -> bool:
    return lo.x <= point.x <= hi.x and lo.y <= point.y <= hi.y and lo.z <= point.z <= hi.z


def point_inside_bvh(
    point: Any,
    tree: Any,
    lo: Any,
    hi: Any,
    *,
    max_hits: int = 64,
) -> bool:
    """Return True when ``point`` lies inside a closed BVH surface via 3-ray parity majority."""
    from mathutils import Vector

    if not point_in_aabb(point, lo, hi):
        return False

    inside_votes = 0
    for raw_dir in _PARITY_DIRS:
        direction = Vector(raw_dir).normalized()
        origin = point.copy()
        hits = 0
        prev_idx = -1
        for _ in range(max_hits):
            loc, _normal, idx, dist = tree.ray_cast(origin, direction)
            if loc is None or dist is None:
                break
            if idx == prev_idx and dist < 1e-5:
                origin = loc + direction * 1e-5
                continue
            hits += 1
            prev_idx = int(idx)
            origin = loc + direction * _FLOAT_EPS_M
        if hits % 2 == 1:
            inside_votes += 1
    return inside_votes >= 2


def _resolve_mesh_objects(ref: Any) -> list[Any]:
    """Resolve an object, collection, name, or iterable of those into mesh objects."""
    import bpy

    from ..contract_core.report import ContractError

    if isinstance(ref, str):
        collection = bpy.data.collections.get(ref)
        if collection is not None:
            return [
                obj
                for obj in sorted(collection.all_objects, key=lambda o: o.name)
                if obj.type == "MESH"
            ]
        obj = bpy.data.objects.get(ref)
        if obj is not None:
            if obj.type != "MESH":
                raise ContractError(
                    "inspect.invalid_mesh_object",
                    f"Object '{ref}' is of type '{obj.type}', expected 'MESH'.",
                    "Pass a mesh object or a collection containing mesh objects.",
                )
            return [obj]
        raise ContractError(
            "inspect.target_missing",
            f"No collection or object named '{ref}' in the open file.",
            "Pass an existing mesh object, collection, or name.",
        )
    if isinstance(ref, bpy.types.Collection):
        return [obj for obj in sorted(ref.all_objects, key=lambda o: o.name) if obj.type == "MESH"]
    if isinstance(ref, bpy.types.Object):
        if ref.type != "MESH":
            raise ContractError(
                "inspect.invalid_mesh_object",
                f"Object '{ref.name}' is of type '{ref.type}', expected 'MESH'.",
                "Pass a mesh object or a collection containing mesh objects.",
            )
        return [ref]
    if isinstance(ref, Iterable):
        resolved: list[Any] = []
        seen: set[int] = set()
        for item in ref:
            for mesh_obj in _resolve_mesh_objects(item):
                ptr = mesh_obj.as_pointer()
                if ptr not in seen:
                    seen.add(ptr)
                    resolved.append(mesh_obj)
        return resolved
    raise ContractError(
        "inspect.target_missing",
        f"Unsupported object reference: {type(ref).__name__}.",
        "Pass a mesh object, collection, name, or iterable of them.",
    )


def _eval_mesh_data(
    obj: Any, depsgraph: Any
) -> tuple[list[Any], list[tuple[int, int, int]], Any, Any, Any] | None:
    """Return ``(world_verts, tris, bvh_tree, lo, hi)`` for an evaluated mesh object."""
    import bpy
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree

    eval_obj = obj.evaluated_get(depsgraph)
    copy = bpy.data.meshes.new_from_object(
        eval_obj, preserve_all_data_layers=True, depsgraph=depsgraph
    )
    try:
        if len(copy.vertices) == 0:
            return None
        copy.calc_loop_triangles()
        matrix = eval_obj.matrix_world
        world = [matrix @ vert.co for vert in copy.vertices]
        tris = [tuple(tri.vertices) for tri in copy.loop_triangles]
        lo = Vector(tuple(min(v[axis] for v in world) for axis in range(3)))
        hi = Vector(tuple(max(v[axis] for v in world) for axis in range(3)))
        tree = BVHTree.FromPolygons(world, tris)
        return world, tris, tree, lo, hi
    finally:
        bpy.data.meshes.remove(copy)


def measure_penetration(
    source_objs: Any,
    target_objs: Any,
    *,
    tolerance_mm: float = 0.0,
    max_samples: int = 16,
) -> dict[str, Any]:
    """Measure vertex-level penetration of ``source_objs`` inside ``target_objs``.

    Evaluates posed/modified meshes through the depsgraph and uses 3-ray BVH parity
    majority combined with ``find_nearest`` distance so concave closed pockets report
    accurate penetration depths. Returns ``passed: True`` only when zero source vertices
    penetrate any target beyond ``tolerance_mm``.
    """
    import bpy

    from ..contract_core.report import ContractError

    if tolerance_mm < 0.0:
        raise ContractError(
            "inspect.invalid_tolerance",
            f"tolerance_mm must be >= 0, got {tolerance_mm}.",
            "Pass a non-negative tolerance in millimetres.",
        )

    sources = _resolve_mesh_objects(source_objs)
    targets = _resolve_mesh_objects(target_objs)
    if not sources or not targets:
        return summarize_penetration([], 0, tolerance_mm=tolerance_mm, max_samples=max_samples)

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    effective_tol_m = max(tolerance_mm / 1000.0, _FLOAT_EPS_M)

    target_cache: list[tuple[str, int, Any, Any, Any]] = []
    for target in targets:
        data = _eval_mesh_data(target, depsgraph)
        if data is not None:
            _world, _tris, tree, lo, hi = data
            target_cache.append((target.name, target.as_pointer(), tree, lo, hi))

    hits: list[dict[str, Any]] = []
    total_verts = 0
    for source in sources:
        data = _eval_mesh_data(source, depsgraph)
        if data is None:
            continue
        world, _tris, _src_tree, src_lo, src_hi = data
        total_verts += len(world)
        src_ptr = source.as_pointer()
        for tgt_name, tgt_ptr, tgt_tree, tgt_lo, tgt_hi in target_cache:
            if tgt_ptr == src_ptr:
                continue
            if (
                src_hi.x < tgt_lo.x
                or src_lo.x > tgt_hi.x
                or src_hi.y < tgt_lo.y
                or src_lo.y > tgt_hi.y
                or src_hi.z < tgt_lo.z
                or src_lo.z > tgt_hi.z
            ):
                continue
            for v_idx, pt in enumerate(world):
                if not point_in_aabb(pt, tgt_lo, tgt_hi):
                    continue
                nearest, _normal, _f_idx, distance = tgt_tree.find_nearest(pt)
                if nearest is None or distance is None or distance <= effective_tol_m:
                    continue
                if point_inside_bvh(pt, tgt_tree, tgt_lo, tgt_hi):
                    hits.append(
                        {
                            "object": source.name,
                            "target": tgt_name,
                            "vertex_index": v_idx,
                            "point": (pt.x, pt.y, pt.z),
                            "depth_mm": distance * 1000.0,
                        }
                    )

    return summarize_penetration(
        hits, total_verts, tolerance_mm=tolerance_mm, max_samples=max_samples
    )


def measure_receiving_cavity(
    mesh_obj: Any,
    axis_origin: Sequence[float],
    axis_dir: Sequence[float],
    *,
    min_along: float | None = None,
    max_along: float | None = None,
    angular_bins: int = 36,
    sample_planes: int = 5,
    max_radius: float = 1.0,
) -> dict[str, Any]:
    """Measure the clear pocket radius/diameter of a rigid mesh around a mating axis.

    Uses radial BVH ray-casting from sample points along ``axis_dir`` (catching flat chords
    on coarse meshes and ignoring outer-shell geometry behind the inner cavity wall) and
    checks whether the axis itself lies inside the closed mesh.
    """
    import bpy
    from mathutils import Vector

    from ..contract_core.report import ContractError

    if angular_bins < 4:
        raise ContractError(
            "inspect.invalid_cavity_params",
            f"angular_bins must be >= 4, got {angular_bins}.",
            "Pass at least 4 angular bins.",
        )
    if sample_planes < 1:
        raise ContractError(
            "inspect.invalid_cavity_params",
            f"sample_planes must be >= 1, got {sample_planes}.",
            "Pass at least 1 sample plane.",
        )
    try:
        u_arr, v_arr, w_arr = build_orthonormal_frame(axis_dir)
    except ValueError as error:
        raise ContractError(
            "inspect.invalid_axis",
            str(error),
            "Pass a finite non-zero 3D axis direction vector.",
        ) from error

    objs = _resolve_mesh_objects(mesh_obj)
    if not objs:
        raise ContractError(
            "inspect.empty_mesh",
            "No mesh object provided to measure_receiving_cavity.",
            "Pass a mesh object with geometry.",
        )
    target = objs[0]

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    data = _eval_mesh_data(target, depsgraph)
    if data is None:
        raise ContractError(
            "inspect.empty_mesh",
            f"Mesh '{target.name}' has no vertices.",
            "Add geometry before measuring its receiving cavity.",
        )
    world, _tris, tree, lo, hi = data

    origin = np.asarray(axis_origin, dtype=np.float64)
    if origin.shape != (3,) or not bool(np.all(np.isfinite(origin))):
        raise ContractError(
            "inspect.invalid_axis",
            f"axis_origin must be a finite 3D coordinate, got shape {origin.shape}.",
            "Pass a finite (x, y, z) origin coordinate.",
        )
    pts_np = np.array([(v.x, v.y, v.z) for v in world], dtype=np.float64)
    along_vals = (pts_np - origin) @ w_arr
    slab_lo = float(np.min(along_vals)) if min_along is None else float(min_along)
    slab_hi = float(np.max(along_vals)) if max_along is None else float(max_along)
    if slab_hi < slab_lo:
        raise ContractError(
            "inspect.invalid_cavity_params",
            f"max_along ({slab_hi}) must be >= min_along ({slab_lo}).",
            "Pass min_along <= max_along.",
        )

    u_vec = Vector(u_arr.tolist())
    v_vec = Vector(v_arr.tolist())
    w_vec = Vector(w_arr.tolist())
    origin_vec = Vector(origin.tolist())

    if sample_planes == 1 or abs(slab_hi - slab_lo) < 1e-9:
        ts = [0.5 * (slab_lo + slab_hi)]
    else:
        step = (slab_hi - slab_lo) / sample_planes
        ts = [slab_lo + (idx + 0.5) * step for idx in range(sample_planes)]

    for t in ts:
        sample = origin_vec + w_vec * t
        if point_inside_bvh(sample, tree, lo, hi):
            return {
                "kind": "receiving_cavity",
                "method": "bvh_radial_rays",
                "radius_m": 0.0,
                "radius_mm": 0.0,
                "diameter_m": 0.0,
                "diameter_mm": 0.0,
                "min_hit_point": [
                    round(sample.x, _DECIMALS_M),
                    round(sample.y, _DECIMALS_M),
                    round(sample.z, _DECIMALS_M),
                ],
                "tightest_angle_deg": None,
                "min_along_m": round(slab_lo, _DECIMALS_M),
                "max_along_m": round(slab_hi, _DECIMALS_M),
                "angular_bins": int(angular_bins),
                "populated_bins": 0,
                "open_angle_deg": 0.0,
                "hit_count": 0,
                "sample_planes": int(sample_planes),
                "axis_blocked": True,
            }

    best_dist: float | None = None
    best_point: Vector | None = None
    best_angle_deg: float | None = None
    hit_bins: set[int] = set()
    hit_count = 0

    for t in ts:
        ray_origin = origin_vec + w_vec * t
        for b_idx in range(angular_bins):
            angle = (2.0 * math.pi * b_idx) / angular_bins
            direction = (u_vec * math.cos(angle) + v_vec * math.sin(angle)).normalized()
            loc, _normal, _f_idx, dist = tree.ray_cast(ray_origin, direction, max_radius)
            if loc is None or dist is None:
                continue
            hit_count += 1
            hit_bins.add(b_idx)
            if best_dist is None or dist < best_dist:
                best_dist = float(dist)
                best_point = loc
                best_angle_deg = math.degrees(angle)

    if best_dist is None or best_point is None:
        # Fall back to vertex-bin measurement when the slab contains vertices off the ray planes.
        try:
            fallback = compute_receiving_cavity(
                pts_np,
                origin,
                w_arr,
                min_along=slab_lo,
                max_along=slab_hi,
                angular_bins=angular_bins,
            )
            fallback["hit_count"] = 0
            fallback["sample_planes"] = int(sample_planes)
            return fallback
        except ValueError as error:
            raise ContractError(
                "inspect.empty_cavity_slice",
                f"No geometry of '{target.name}' intersected the cavity slab.",
                "Verify axis_origin, axis_dir, min_along, max_along, and max_radius.",
            ) from error

    radius_mm = best_dist * 1000.0
    populated = len(hit_bins)
    return {
        "kind": "receiving_cavity",
        "method": "bvh_radial_rays",
        "radius_m": round(best_dist, _DECIMALS_M),
        "radius_mm": round(radius_mm, _DECIMALS_MM),
        "diameter_m": round(2.0 * best_dist, _DECIMALS_M),
        "diameter_mm": round(2.0 * radius_mm, _DECIMALS_MM),
        "min_hit_point": [
            round(best_point.x, _DECIMALS_M),
            round(best_point.y, _DECIMALS_M),
            round(best_point.z, _DECIMALS_M),
        ],
        "tightest_angle_deg": round(best_angle_deg, 2) if best_angle_deg is not None else None,
        "min_along_m": round(slab_lo, _DECIMALS_M),
        "max_along_m": round(slab_hi, _DECIMALS_M),
        "angular_bins": int(angular_bins),
        "populated_bins": populated,
        "open_angle_deg": round((angular_bins - populated) * (360.0 / angular_bins), 2),
        "hit_count": hit_count,
        "sample_planes": int(sample_planes),
        "axis_blocked": False,
    }
