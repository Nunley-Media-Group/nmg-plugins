"""Inspect core: spatial rules, BVH/SDF penetration, cavities, bone slices, and 2D slice plots.

Shared by the nmggamedev.inspect_spatial operator and the model-asset skill's
execute_blender_code snippets. Failures raise ContractError with inspect.* codes.
"""

from __future__ import annotations

from .bone_slices import inspect_bone_local_slices
from .penetration import measure_penetration, measure_receiving_cavity
from .slices import render_cross_section_slice
from .spatial import (
    DEFAULT_GAP_TOLERANCE,
    INSPECT_RULES,
    OVERLAP_ALLOW_PROPERTY,
    inspect_asset,
)

__all__ = [
    "DEFAULT_GAP_TOLERANCE",
    "INSPECT_RULES",
    "OVERLAP_ALLOW_PROPERTY",
    "inspect_asset",
    "inspect_bone_local_slices",
    "measure_penetration",
    "measure_receiving_cavity",
    "render_cross_section_slice",
]
