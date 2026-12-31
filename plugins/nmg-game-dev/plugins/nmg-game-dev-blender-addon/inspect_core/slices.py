"""2D cross-section slice extraction and NumPy RGBA rasterization (#394).

Pure slicing and plotting helpers live at module scope with no ``bpy`` dependency and
zero third-party plotting libraries (no matplotlib / Pillow). The Blender entry point
``render_cross_section_slice`` lazily imports ``bpy`` to evaluate posed meshes and save
the PNG through ``bpy.data.images``.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Final

import numpy as np

_PLANE_PRESETS: Final[dict[str, tuple[float, float, float]]] = {
    "YZ": (1.0, 0.0, 0.0),
    "XZ": (0.0, 1.0, 0.0),
    "XY": (0.0, 0.0, 1.0),
}
_BG_COLOR: Final = (0.10, 0.11, 0.13, 1.0)
_GRID_COLOR: Final = (0.20, 0.22, 0.26, 1.0)
_AXIS_COLOR: Final = (0.45, 0.48, 0.54, 1.0)
_OVERLAP_FILL: Final = (0.95, 0.14, 0.28, 1.0)
_CROSSING_MARKER: Final = (1.0, 0.92, 0.20, 1.0)
_PALETTE: Final[tuple[tuple[float, float, float], ...]] = (
    (0.14, 0.78, 0.92),  # cyan
    (0.96, 0.62, 0.16),  # amber
    (0.45, 0.88, 0.42),  # green
    (0.76, 0.48, 0.96),  # violet
    (0.92, 0.88, 0.32),  # yellow
)
_PLANE_EPS: Final = 1e-9
_DECIMALS: Final = 6


def build_plane_basis(
    plane_normal: Sequence[float] | str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return right-handed orthonormal ``(u, v, n)`` axes for a slice plane."""
    if isinstance(plane_normal, str):
        preset = _PLANE_PRESETS.get(plane_normal.upper())
        if preset is None:
            raise ValueError(
                f"Unknown plane preset '{plane_normal}'; use YZ, XZ, XY, or a 3D normal."
            )
        normal = np.asarray(preset, dtype=np.float64)
    else:
        normal = np.asarray(plane_normal, dtype=np.float64)
        if normal.shape != (3,):
            raise ValueError(f"Expected a 3D normal vector, got shape {normal.shape}.")
        length = float(np.linalg.norm(normal))
        if not math.isfinite(length) or length <= 1e-12:
            raise ValueError("plane_normal must be finite and non-zero.")
        normal = normal / length

    # Canonical world axes for standard orthogonal slices keep plot orientation intuitive.
    if abs(float(normal[0])) > 1.0 - 1e-6:
        u = np.array([0.0, 1.0, 0.0], dtype=np.float64)
        v = np.array([0.0, 0.0, 1.0], dtype=np.float64)
        return u, v, normal
    if abs(float(normal[1])) > 1.0 - 1e-6:
        u = np.array([1.0, 0.0, 0.0], dtype=np.float64)
        v = np.array([0.0, 0.0, 1.0], dtype=np.float64)
        return u, v, normal
    if abs(float(normal[2])) > 1.0 - 1e-6:
        u = np.array([1.0, 0.0, 0.0], dtype=np.float64)
        v = np.array([0.0, 1.0, 0.0], dtype=np.float64)
        return u, v, normal

    ref = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    if abs(float(np.dot(normal, ref))) > 0.9:
        ref = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    u = np.cross(ref, normal)
    u /= float(np.linalg.norm(u))
    v = np.cross(normal, u)
    v /= float(np.linalg.norm(v))
    return u, v, normal


def slice_triangles_with_plane(
    vertices: Sequence[Sequence[float]] | np.ndarray,
    triangles: Sequence[tuple[int, int, int]],
    plane_origin: Sequence[float],
    plane_normal: Sequence[float] | str,
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """Intersect mesh triangles with a plane and return 2D ``(u, v)`` line segments."""
    verts = np.asarray(vertices, dtype=np.float64)
    origin = np.asarray(plane_origin, dtype=np.float64)
    if verts.ndim != 2 or verts.shape[1] != 3 or len(verts) == 0:
        return []
    if origin.shape != (3,):
        raise ValueError(f"Expected a 3D plane_origin, got shape {origin.shape}.")
    u_axis, v_axis, n_axis = build_plane_basis(plane_normal)

    rel = verts - origin
    dists = rel @ n_axis
    coords_u = rel @ u_axis
    coords_v = rel @ v_axis

    segments: list[tuple[tuple[float, float], tuple[float, float]]] = []
    for i0, i1, i2 in triangles:
        tri = (i0, i1, i2)
        d = (float(dists[i0]), float(dists[i1]), float(dists[i2]))
        if (d[0] > _PLANE_EPS and d[1] > _PLANE_EPS and d[2] > _PLANE_EPS) or (
            d[0] < -_PLANE_EPS and d[1] < -_PLANE_EPS and d[2] < -_PLANE_EPS
        ):
            continue
        if abs(d[0]) <= _PLANE_EPS and abs(d[1]) <= _PLANE_EPS and abs(d[2]) <= _PLANE_EPS:
            # Skip coplanar triangles so filled caps don't clutter perimeter slices.
            continue

        pts: list[tuple[float, float]] = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            da, db = d[a], d[b]
            ia, ib = tri[a], tri[b]
            if abs(da) <= _PLANE_EPS:
                pts.append((float(coords_u[ia]), float(coords_v[ia])))
            elif (da < -_PLANE_EPS and db > _PLANE_EPS) or (da > _PLANE_EPS and db < -_PLANE_EPS):
                t = da / (da - db)
                pu = float(coords_u[ia] + t * (coords_u[ib] - coords_u[ia]))
                pv = float(coords_v[ia] + t * (coords_v[ib] - coords_v[ia]))
                pts.append((pu, pv))

        if len(pts) < 2:
            continue
        # Deduplicate near-identical endpoints caused by a vertex sitting on the plane.
        unique: list[tuple[float, float]] = []
        for pt in pts:
            if not any(math.hypot(pt[0] - q[0], pt[1] - q[1]) <= 1e-8 for q in unique):
                unique.append(pt)
        if len(unique) >= 2:
            segments.append((unique[0], unique[1]))
    return segments


def _segment_intersection(
    s1: tuple[tuple[float, float], tuple[float, float]],
    s2: tuple[tuple[float, float], tuple[float, float]],
) -> tuple[float, float] | None:
    """Return the intersection point of two 2D segments, or None when disjoint/parallel."""
    (x1, y1), (x2, y2) = s1
    (x3, y3), (x4, y4) = s2
    dx1, dy1 = x2 - x1, y2 - y1
    dx2, dy2 = x4 - x3, y4 - y3
    denom = dx1 * dy2 - dy1 * dx2
    if abs(denom) <= 1e-12:
        return None
    t = ((x3 - x1) * dy2 - (y3 - y1) * dx2) / denom
    u = ((x3 - x1) * dy1 - (y3 - y1) * dx1) / denom
    if 0.0 <= t <= 1.0 and 0.0 <= u <= 1.0:
        return (x1 + t * dx1, y1 + t * dy1)
    return None


def find_cross_mesh_intersections(
    mesh_slices: Sequence[tuple[str, Sequence[tuple[tuple[float, float], tuple[float, float]]]]],
) -> list[tuple[float, float]]:
    """Return deduplicated 2D crossing points between segments of different meshes."""
    crossings: list[tuple[float, float]] = []
    for i in range(len(mesh_slices)):
        segs_a = mesh_slices[i][1]
        for j in range(i + 1, len(mesh_slices)):
            segs_b = mesh_slices[j][1]
            for sa in segs_a:
                for sb in segs_b:
                    hit = _segment_intersection(sa, sb)
                    if hit is None:
                        continue
                    if not any(math.hypot(hit[0] - c[0], hit[1] - c[1]) <= 1e-7 for c in crossings):
                        crossings.append(hit)
    return crossings


def _rasterize_fill_mask(
    segments: Sequence[tuple[tuple[float, float], tuple[float, float]]],
    width: int,
    height: int,
    u_min: float,
    v_min: float,
    scale: float,
) -> np.ndarray:
    """Scanline even-odd interior fill mask (H, W) bool for a closed 2D segment loop."""
    mask = np.zeros((height, width), dtype=bool)
    if not segments:
        return mask
    for py in range(height):
        vy = v_min + (py + 0.5) / scale
        xs: list[float] = []
        for (u0, v0), (u1, v1) in segments:
            if (v0 <= vy < v1) or (v1 <= vy < v0):
                t = (vy - v0) / (v1 - v0)
                xs.append(u0 + t * (u1 - u0))
        if len(xs) < 2:
            continue
        xs.sort()
        for k in range(0, len(xs) - 1, 2):
            px0 = max(0, int(math.floor((xs[k] - u_min) * scale)))
            px1 = min(width, int(math.ceil((xs[k + 1] - u_min) * scale)))
            if px1 > px0:
                mask[py, px0:px1] = True
    return mask


def _draw_segment(
    canvas: np.ndarray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    color: tuple[float, float, float],
    thickness: int = 2,
) -> None:
    """Rasterize an anti-aliased-free thick line segment onto an (H, W, 4) float32 buffer."""
    height, width, _ = canvas.shape
    dx = x1 - x0
    dy = y1 - y0
    steps = max(1, int(math.ceil(max(abs(dx), abs(dy)))))
    ts = np.linspace(0.0, 1.0, steps + 1)
    pxs = np.rint(x0 + dx * ts).astype(np.int32)
    pys = np.rint(y0 + dy * ts).astype(np.int32)
    radius = max(0, thickness // 2)
    for oy in range(-radius, radius + 1):
        for ox in range(-radius, radius + 1):
            xs = pxs + ox
            ys = pys + oy
            valid = (xs >= 0) & (xs < width) & (ys >= 0) & (ys < height)
            canvas[ys[valid], xs[valid], 0] = color[0]
            canvas[ys[valid], xs[valid], 1] = color[1]
            canvas[ys[valid], xs[valid], 2] = color[2]
            canvas[ys[valid], xs[valid], 3] = 1.0


def _draw_marker(
    canvas: np.ndarray,
    cx: int,
    cy: int,
    color: tuple[float, float, float, float],
    radius: int = 5,
) -> None:
    height, width, _ = canvas.shape
    y_lo, y_hi = max(0, cy - radius), min(height, cy + radius + 1)
    x_lo, x_hi = max(0, cx - radius), min(width, cx + radius + 1)
    for py in range(y_lo, y_hi):
        for px in range(x_lo, x_hi):
            if (px - cx) ** 2 + (py - cy) ** 2 <= radius * radius:
                canvas[py, px] = color


def rasterize_slice_plot(
    mesh_slices: Sequence[tuple[str, Sequence[tuple[tuple[float, float], tuple[float, float]]]]],
    *,
    width: int = 1024,
    height: int = 1024,
    margin: float = 0.12,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Rasterize 2D per-mesh cross-section contours and overlap highlights to RGBA float32."""
    if width < 16 or height < 16:
        raise ValueError("width and height must be >= 16.")
    all_pts = [pt for _, segs in mesh_slices for seg in segs for pt in seg]
    if not all_pts:
        raise ValueError("No cross-section segments to rasterize.")

    us = [pt[0] for pt in all_pts]
    vs = [pt[1] for pt in all_pts]
    raw_u_min, raw_u_max = min(us), max(us)
    raw_v_min, raw_v_max = min(vs), max(vs)
    span_u = max(raw_u_max - raw_u_min, 1e-4)
    span_v = max(raw_v_max - raw_v_min, 1e-4)
    pad = max(span_u, span_v) * max(0.02, float(margin))
    u_lo = raw_u_min - pad
    u_hi = raw_u_max + pad
    v_lo = raw_v_min - pad
    v_hi = raw_v_max + pad
    scale = min(width / (u_hi - u_lo), height / (v_hi - v_lo))
    # Center the slice plot inside the canvas while keeping equal U/V aspect ratio.
    u_origin = 0.5 * (u_lo + u_hi) - 0.5 * width / scale
    v_origin = 0.5 * (v_lo + v_hi) - 0.5 * height / scale

    canvas = np.empty((height, width, 4), dtype=np.float32)
    canvas[:, :] = _BG_COLOR

    # Subtle background grid at 8 divisions.
    grid_step = (max(span_u, span_v) + 2.0 * pad) / 8.0
    if grid_step > 1e-9:
        g_u = math.floor(u_origin / grid_step) * grid_step
        while g_u <= u_origin + width / scale:
            px = round((g_u - u_origin) * scale)
            if 0 <= px < width:
                canvas[:, px] = _AXIS_COLOR if abs(g_u) < grid_step * 0.05 else _GRID_COLOR
            g_u += grid_step
        g_v = math.floor(v_origin / grid_step) * grid_step
        while g_v <= v_origin + height / scale:
            py = round((g_v - v_origin) * scale)
            if 0 <= py < height:
                canvas[py, :] = _AXIS_COLOR if abs(g_v) < grid_step * 0.05 else _GRID_COLOR
            g_v += grid_step

    fill_counts = np.zeros((height, width), dtype=np.int32)
    for idx, (_name, segs) in enumerate(mesh_slices):
        color = _PALETTE[idx % len(_PALETTE)]
        mask = _rasterize_fill_mask(segs, width, height, u_origin, v_origin, scale)
        fill_counts += mask.astype(np.int32)
        # Soft translucent interior tint per mesh.
        alpha = 0.24
        for c in range(3):
            canvas[mask, c] = (1.0 - alpha) * canvas[mask, c] + alpha * color[c]

    overlap_mask = fill_counts >= 2
    overlap_pixels = int(np.count_nonzero(overlap_mask))
    if overlap_pixels > 0:
        ov_alpha = 0.80
        for c in range(3):
            canvas[overlap_mask, c] = (1.0 - ov_alpha) * canvas[
                overlap_mask, c
            ] + ov_alpha * _OVERLAP_FILL[c]

    # Draw crisp contours on top of translucent fills so edges stay legible.
    line_thickness = max(2, min(4, width // 256))
    for idx, (_name, segs) in enumerate(mesh_slices):
        color = _PALETTE[idx % len(_PALETTE)]
        for (u0, v0), (u1, v1) in segs:
            _draw_segment(
                canvas,
                (u0 - u_origin) * scale,
                (v0 - v_origin) * scale,
                (u1 - u_origin) * scale,
                (v1 - v_origin) * scale,
                color,
                thickness=line_thickness,
            )

    crossings = find_cross_mesh_intersections(mesh_slices)
    marker_radius = max(3, min(7, width // 160))
    for cu, cv in crossings:
        _draw_marker(
            canvas,
            round((cu - u_origin) * scale),
            round((cv - v_origin) * scale),
            _CROSSING_MARKER,
            radius=marker_radius,
        )

    stats: dict[str, Any] = {
        "width": int(width),
        "height": int(height),
        "bounds_2d": {
            "u_min": round(raw_u_min, _DECIMALS),
            "u_max": round(raw_u_max, _DECIMALS),
            "v_min": round(raw_v_min, _DECIMALS),
            "v_max": round(raw_v_max, _DECIMALS),
        },
        "mesh_segment_counts": {name: len(segs) for name, segs in mesh_slices},
        "crossing_count": len(crossings),
        "overlap_pixels": overlap_pixels,
        "has_overlap": len(crossings) > 0 or overlap_pixels > 0,
        "crossings": [[round(c[0], _DECIMALS), round(c[1], _DECIMALS)] for c in crossings[:32]],
    }
    return canvas, stats


def render_cross_section_slice(
    objects: Any,
    plane_origin: Sequence[float],
    plane_normal: Sequence[float] | str,
    out_path: str | Path,
    *,
    resolution: int = 1024,
    margin: float = 0.12,
) -> dict[str, Any]:
    """Slice evaluated meshes on a plane and write a 2D cross-section PNG via Blender.

    Supports ``plane_normal`` presets ``"YZ"``, ``"XZ"``, ``"XY"`` or an arbitrary 3D vector.
    Intersecting interior regions are highlighted in crimson and crossing vertices in yellow.
    """
    import bpy

    from ..contract_core.report import ContractError
    from .penetration import _resolve_mesh_objects

    try:
        build_plane_basis(plane_normal)
    except ValueError as error:
        raise ContractError(
            "inspect.invalid_slice_plane",
            str(error),
            "Pass 'YZ', 'XZ', 'XY', or a finite non-zero 3D normal vector.",
        ) from error

    mesh_objs = _resolve_mesh_objects(objects)
    if not mesh_objs:
        raise ContractError(
            "inspect.empty_mesh",
            "No mesh objects provided to render_cross_section_slice.",
            "Pass mesh objects, a collection, or names with geometry.",
        )

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    mesh_slices: list[tuple[str, list[tuple[tuple[float, float], tuple[float, float]]]]] = []
    for obj in mesh_objs:
        eval_obj = obj.evaluated_get(depsgraph)
        copy = bpy.data.meshes.new_from_object(
            eval_obj, preserve_all_data_layers=True, depsgraph=depsgraph
        )
        try:
            if len(copy.vertices) == 0:
                continue
            copy.calc_loop_triangles()
            matrix = eval_obj.matrix_world
            verts = [(pos.x, pos.y, pos.z) for vert in copy.vertices for pos in (matrix @ vert.co,)]
            tris = [tuple(tri.vertices) for tri in copy.loop_triangles]
        finally:
            bpy.data.meshes.remove(copy)

        segs = slice_triangles_with_plane(verts, tris, plane_origin, plane_normal)
        if segs:
            mesh_slices.append((obj.name, segs))

    if not mesh_slices:
        raise ContractError(
            "inspect.empty_slice",
            "The slice plane did not intersect any mesh geometry.",
            "Move plane_origin through the contacting meshes or check plane_normal.",
        )

    try:
        rgba, stats = rasterize_slice_plot(
            mesh_slices, width=int(resolution), height=int(resolution), margin=margin
        )
    except ValueError as error:
        raise ContractError(
            "inspect.invalid_slice_params",
            str(error),
            "Pass resolution >= 16 and non-empty slice segments.",
        ) from error

    destination = Path(out_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    image = bpy.data.images.new("__nmg_slice_plot", int(resolution), int(resolution), alpha=True)
    try:
        image.pixels.foreach_set(rgba.ravel())
        image.filepath_raw = str(destination)
        image.file_format = "PNG"
        image.save()
    finally:
        bpy.data.images.remove(image)

    if not destination.is_file():
        raise ContractError(
            "inspect.slice_write_failed",
            f"Blender did not write {destination}.",
            "Check output path permissions and Blender logs, then rerun.",
        )

    return {
        "kind": "cross_section_slice",
        "path": str(destination),
        "plane_origin": [round(float(c), _DECIMALS) for c in plane_origin],
        "plane_normal": (
            plane_normal.upper()
            if isinstance(plane_normal, str)
            else [round(float(c), _DECIMALS) for c in plane_normal]
        ),
        **stats,
    }
