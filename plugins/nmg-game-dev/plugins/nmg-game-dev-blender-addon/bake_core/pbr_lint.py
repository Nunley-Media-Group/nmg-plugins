"""Pure NumPy advisory PBR lint checks for Godot 4 Forward+ readiness (#393).

Kept free of ``bpy`` so unit and BDD tests can verify coverage boundaries offline under plain
CPython, mirroring ``bake_core/seam_metric.py`` and ``bake_core/channel_proof.py``.

All checks here are strictly advisory (non-blocking warnings): they never fail valid bakes or
contract gates.
"""

from __future__ import annotations

from typing import Any, Final

import numpy as np

MIRROR_METALLIC_RULE: Final = "pbr.mirror_metallic_washout"
MIRROR_METALLIC_MIN: Final = 0.8
MIRROR_BC_MIN: Final = 0.90
MIRROR_ROUGH_MAX: Final = 0.15
MIRROR_COVERAGE_WARN_PCT: Final = 15.0
MIRROR_METALLIC_REMEDIATION: Final = (
    "Lower Base Color (BC) to 0.75-0.85, raise Roughness (R) to >= 0.18, or add a local "
    "ReflectionProbe or SSR in Godot Forward+ to avoid flat chalky white sky reflections."
)


def mirror_metallic_coverage(
    bc: np.ndarray,
    metallic: np.ndarray,
    roughness: np.ndarray,
    *,
    mask: np.ndarray | None = None,
) -> float:
    """Return the percentage (0-100) of active UV texels that are mirror-white metallic.

    A texel matches when ``M > 0.8``, ``BC`` luminance (or ``min(R,G,B)``) ``> 0.90``, and
    ``R < 0.15``. Returns ``0.0`` when no active texels are selected.
    """
    bc_arr = np.asarray(bc, dtype=np.float64)
    metal_arr = np.asarray(metallic, dtype=np.float64)
    rough_arr = np.asarray(roughness, dtype=np.float64)
    if metal_arr.ndim == 3:
        metal_arr = metal_arr[..., 0]
    if rough_arr.ndim == 3:
        rough_arr = rough_arr[..., 0]
    if bc_arr.ndim == metal_arr.ndim + 1 and bc_arr.shape[-1] >= 3:
        rgb = bc_arr[..., :3]
        lum = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
        bright = (lum > MIRROR_BC_MIN) | (rgb.min(axis=-1) > MIRROR_BC_MIN)
    elif bc_arr.ndim == metal_arr.ndim + 1 and bc_arr.shape[-1] == 1:
        bright = bc_arr[..., 0] > MIRROR_BC_MIN
    else:
        bright = bc_arr > MIRROR_BC_MIN

    hits = (metal_arr > MIRROR_METALLIC_MIN) & bright & (rough_arr < MIRROR_ROUGH_MAX)
    if mask is not None:
        active = np.asarray(mask, dtype=bool)
        total = int(active.sum())
        if total == 0:
            return 0.0
        return float(hits[active].sum()) * 100.0 / float(total)
    total = int(hits.size)
    if total == 0:
        return 0.0
    return float(hits.sum()) * 100.0 / float(total)


def check_mirror_metallic_washout(
    material_name: str,
    bc: np.ndarray,
    metallic: np.ndarray,
    roughness: np.ndarray,
    *,
    mask: np.ndarray | None = None,
) -> dict[str, Any] | None:
    """Return an advisory warning dict when mirror-white metallic exceeds 15%, else ``None``."""
    coverage_pct = mirror_metallic_coverage(bc, metallic, roughness, mask=mask)
    if coverage_pct <= MIRROR_COVERAGE_WARN_PCT:
        return None
    return {
        "rule": MIRROR_METALLIC_RULE,
        "target": material_name,
        "coverage_pct": round(coverage_pct, 2),
        "message": (
            f"Material '{material_name}' has {coverage_pct:.1f}% mirror-white metallic texels "
            f"(M > {MIRROR_METALLIC_MIN}, BC > {MIRROR_BC_MIN:.2f}, R < {MIRROR_ROUGH_MAX:.2f}), "
            "which can wash out flat chalky white under Godot Forward+ sky reflections "
            f"(advisory threshold > {MIRROR_COVERAGE_WARN_PCT:.1f}%)."
        ),
        "remediation": MIRROR_METALLIC_REMEDIATION,
    }
