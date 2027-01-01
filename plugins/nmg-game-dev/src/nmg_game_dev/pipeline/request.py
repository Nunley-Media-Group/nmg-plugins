"""FinalizeRequest — the single input to ``pipeline.finalize`` and ``pipeline.run_step``.

A request names one authored collection in the open Blender session (or in a saved ``.blend``),
the category and asset class that decide the contract and budgets, and the export root that the
Desktop and Mobile folders are written under.  Validation happens at construction, so an invalid
request never reaches Blender or Godot.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ._budgets import COLLISION_POLICIES

AssetClass = Literal[
    "small_prop", "standard_prop", "hero_prop", "character", "environment_piece", "terrain"
]
CollisionPolicy = Literal["none", "convex", "trimesh"]
Device = Literal["GPU", "CPU"]

_PASCAL_CASE = r"^[A-Z][A-Za-z0-9]*$"
_COMPATIBLE_WITH = re.compile(r"^[A-Z][A-Za-z0-9]*/[A-Z][A-Za-z0-9]*$")


class FinalizeRequest(BaseModel):
    """Immutable, validated description of one asset to finalize.

    Attributes:
        collection: Blender collection name, e.g. ``Crate``.  Mobile output lives in
            ``<collection>_Mobile``.
        category: Asset category, e.g. ``Props``.  Used in ``<export_root>/<Category>/<Name>/``.
        asset_class: Contract class; selects the budgets and the contract rules.
        export_root: Directory the ``.glb`` variants and sidecars are written under, as
            ``<export_root>/<Category>/<Name>/{Desktop,Mobile}``.  It lies inside the Godot
            project (normally ``<project>/game/assets``), whose ``project.godot`` ``import_godot``
            finds by walking up from here.
        blend: Optional saved ``.blend`` to finalize headlessly instead of the open session.
        budgets_path: Optional budget overrides file.  ``None`` uses the add-on defaults.
        device: Bake device.  ``GPU`` falls back to ``CPU`` inside Blender when unavailable.
        backlog_path: The design backlog (``docs/design/backlog.json``) when it holds an asset
            entry for ``collection``.  A successful ``finalize_asset`` job marks that entry
            ``finalized``.  It never enters the cache settings.
        compatible_with: ``<Category>/<Name>`` characters whose Desktop skeleton this character's
            clips may play on (#138).  ``import_anims`` checks that every bone track of each clip
            exists in each one's Desktop skeleton.  Duplicates are dropped, keeping the first
            occurrence.
        material_variants_path: The ``<collection>.material-variants.json`` declaration, given
            explicitly or found beside ``blend``.  ``None`` means the asset declares no material
            variants.  Validate and export key their cache on its bytes (#148).
        rename_only: When ``True``, rename and pack already-baked PBR image datablocks to contract
            names without launching Cycles baking (#387).
        collision: Optional per-asset collision policy override for mesh assets (``"none"``,
            ``"convex"``, or ``"trimesh"``).  ``None`` falls back to sidecars,
            ``nmg-budgets.json``, and the asset class default (#391).
        skip_rebake: When ``True``, skip ``bake`` after confirming materials are already
            contract-baked (#392). Mutually exclusive with ``export_only``.
        export_only: When ``True``, skip ``bake`` and ``variants``, validate contract and
            existing Desktop/Mobile variants, then export, reimport, and import into Godot (#392).
            Mutually exclusive with ``skip_rebake``.
    """

    model_config = ConfigDict(frozen=True)

    collection: str = Field(pattern=_PASCAL_CASE)
    category: str = Field(pattern=_PASCAL_CASE)
    asset_class: AssetClass
    export_root: Path
    blend: Path | None = None
    budgets_path: Path | None = None
    device: Device = "GPU"
    backlog_path: Path | None = None
    material_variants_path: Path | None = None
    collision: CollisionPolicy | None = None
    compatible_with: tuple[str, ...] = ()
    rename_only: bool = False
    skip_rebake: bool = False
    export_only: bool = False

    @field_validator("collision", mode="before")
    @classmethod
    def _valid_collision(cls, value: object) -> object:
        if value is None:
            return None
        if isinstance(value, bool) or not isinstance(value, str) or value not in COLLISION_POLICIES:
            allowed = ", ".join(COLLISION_POLICIES)
            raise ValueError(f"collision must be one of: {allowed} (got {value!r})")
        return value

    @field_validator("compatible_with")
    @classmethod
    def _valid_compatible_with(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        for item in value:
            if not _COMPATIBLE_WITH.match(item):
                raise ValueError(
                    f"compatible_with item {item!r} must be <Category>/<Name> in PascalCase"
                )
        return tuple(dict.fromkeys(value))

    @model_validator(mode="after")
    def _not_itself(self) -> FinalizeRequest:
        if f"{self.category}/{self.collection}" in self.compatible_with:
            raise ValueError("compatible_with must not name the asset being finalized")
        if self.skip_rebake and self.export_only:
            raise ValueError("skip_rebake and export_only are mutually exclusive")
        if self.rename_only and (self.skip_rebake or self.export_only):
            raise ValueError("rename_only cannot be combined with skip_rebake or export_only")
        return self

    def to_json_dict(self) -> dict[str, object]:
        """Return the JSON-serialisable projection written to ``<job_dir>/request.json``."""
        return self.model_dump(mode="json")
