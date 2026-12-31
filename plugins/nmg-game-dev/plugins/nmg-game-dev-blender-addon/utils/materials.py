"""Shared material node-type and texture-naming constants for bake and variants.

Pure Python with no ``bpy`` import so plain-CPython tests can load it directly.
"""

from __future__ import annotations

import re
from typing import Final

# Nodes allowed upstream of the Principled BSDF: sampled images, the normal map and
# channel split that feed ORM, the UV Map node that drives image sampling, and reroutes.
ALLOWED_UPSTREAM: Final[frozenset[str]] = frozenset(
    {"TEX_IMAGE", "NORMAL_MAP", "SEPARATE_COLOR", "UVMAP", "REROUTE"}
)

# Contract texture datablock pattern: T_<Name>_<Part>_{BC,N,ORM}
CONTRACT_TEXTURE_RE: Final = re.compile(r"T_[A-Za-z0-9]+_[A-Za-z0-9]+_(?:BC|N|ORM)")


def contract_texture_name(asset: str, part: str, channel: str) -> str:
    """Return the canonical contract image datablock name for an asset part channel."""
    return f"T_{asset}_{part}_{channel}"
