"""Desktop and Mobile budgets from contract section 6, with nmg-budgets.json overrides.

Pure Python on purpose: the unit suite loads this file by path under plain CPython,
so it must not import bpy or use relative imports.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Final

BUDGET_ERROR_CODE: Final = "variants.budget_override_invalid"
ASSETS_KEY: Final = "assets"
COLLISION_KEY: Final = "collision"
COLLISION_POLICIES: Final[tuple[str, ...]] = ("none", "convex", "trimesh")
_ASSET_OVERRIDE_KEYS: Final[tuple[str, ...]] = (COLLISION_KEY,)
_ASSET_KEY_PATTERN: Final = re.compile(r"^[A-Z][A-Za-z0-9]*/[A-Z][A-Za-z0-9]*$")
ASSET_CLASSES: Final[tuple[str, ...]] = (
    "small_prop",
    "standard_prop",
    "hero_prop",
    "character",
    "environment_piece",
    "terrain",
)
TERRAIN_CLASS: Final = "terrain"
METRICS: Final[tuple[str, ...]] = ("tris", "max_texture_px", "materials", "heightmap_px", "layers")
# Mirrors terrain_core/heightfield.VALID_SIZES. This file loads by path under plain CPython, so it
# cannot import the heightfield core; the unit suite asserts the two tuples are equal.
VALID_HEIGHTMAP_SIZES: Final[tuple[int, ...]] = (127, 253, 505, 1009, 2017, 4033)
VARIANTS: Final[tuple[str, ...]] = ("desktop", "mobile")
_DESKTOP_KEY: Final = "desktop"
_MESH_METRICS: Final[tuple[str, ...]] = ("tris", "max_texture_px", "materials")
_TERRAIN_METRICS: Final[tuple[str, ...]] = ("heightmap_px", "layers", "max_texture_px", "materials")

CONTRACT_BUDGETS: Final[dict[str, dict[str, dict[str, int]]]] = {
    "small_prop": {
        "desktop": {"tris": 2000, "max_texture_px": 1024, "materials": 1},
        "mobile": {"tris": 500, "max_texture_px": 512, "materials": 1},
    },
    "standard_prop": {
        "desktop": {"tris": 10000, "max_texture_px": 2048, "materials": 3},
        "mobile": {"tris": 3000, "max_texture_px": 1024, "materials": 1},
    },
    "hero_prop": {
        "desktop": {"tris": 40000, "max_texture_px": 4096, "materials": 4},
        "mobile": {"tris": 10000, "max_texture_px": 2048, "materials": 2},
    },
    "character": {
        "desktop": {"tris": 60000, "max_texture_px": 4096, "materials": 4},
        "mobile": {"tris": 15000, "max_texture_px": 2048, "materials": 2},
    },
    "environment_piece": {
        "desktop": {"tris": 40000, "max_texture_px": 2048, "materials": 6},
        "mobile": {"tris": 10000, "max_texture_px": 1024, "materials": 3},
    },
    "terrain": {
        "desktop": {"heightmap_px": 2017, "layers": 4, "max_texture_px": 2048, "materials": 4},
        "mobile": {"heightmap_px": 1009, "layers": 3, "max_texture_px": 1024, "materials": 3},
    },
}


class BudgetOverrideError(ValueError):
    """An nmg-budgets.json file or override that cannot be applied.

    The variants core re-raises this as VariantError so every operator reports the
    same code, message, and remediation shape.
    """

    def __init__(self, message: str, remediation: str) -> None:
        super().__init__(message)
        self.code = BUDGET_ERROR_CODE
        self.message = message
        self.remediation = remediation


def resolve_budget(
    asset_class: str,
    budgets_path: str | Path | None = None,
    variant: str = "mobile",
) -> dict[str, int]:
    """Return the budget for asset_class and variant with nmg-budgets.json overrides merged in.

    Top-level override metrics apply to the Mobile variant (the #33 format). The optional
    ``desktop`` object applies to the Desktop variant. The default variant stays Mobile so the
    variants and contract cores keep their existing behavior. Always returns a fresh dict.
    """
    if asset_class not in CONTRACT_BUDGETS:
        raise BudgetOverrideError(
            f"Unknown asset class '{asset_class}'.",
            f"Use one of: {', '.join(ASSET_CLASSES)}.",
        )
    if variant not in VARIANTS:
        raise ValueError(f"variant must be one of {', '.join(VARIANTS)}, got {variant!r}")
    budget = dict(CONTRACT_BUDGETS[asset_class][variant])
    if not budgets_path:
        return budget
    class_overrides = load_overrides(Path(budgets_path)).get(asset_class, {})
    if variant == "desktop":
        budget.update(class_overrides.get(_DESKTOP_KEY, {}))
    else:
        budget.update({k: v for k, v in class_overrides.items() if k != _DESKTOP_KEY})
    return budget


def load_overrides(path: Path) -> dict[str, dict[str, Any]]:
    """Read and validate an nmg-budgets.json file; every class, metric, and asset entry is checked.

    Returns class-level budget overrides only (excluding the optional ``assets`` section) so
    existing callers keep their existing mapping shape.
    """
    class_overrides, _asset_overrides = _load_file(path)
    return class_overrides


def load_asset_overrides(path: Path) -> dict[str, dict[str, str]]:
    """Read and validate the optional ``assets`` per-asset overrides section of nmg-budgets.json."""
    _class_overrides, asset_overrides = _load_file(path)
    return asset_overrides


def resolve_asset_collision(
    asset_key: str,
    budgets_path: str | Path | None = None,
) -> str | None:
    """Return the per-asset collision policy override for ``<Category>/<Name>``, or ``None``."""
    if not budgets_path:
        return None
    entry = load_asset_overrides(Path(budgets_path)).get(asset_key)
    if entry is None:
        return None
    return entry.get(COLLISION_KEY)


def _load_file(path: Path) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, str]]]:
    try:
        raw: Any = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise BudgetOverrideError(
            f"Budget overrides file not found: {path}",
            "Pass the path to an existing nmg-budgets.json, or leave budgets_path empty "
            "to use the contract defaults.",
        ) from exc
    except (OSError, json.JSONDecodeError) as exc:
        raise BudgetOverrideError(
            f"Budget overrides file is not readable JSON: {path} ({exc})",
            "Fix the JSON in nmg-budgets.json, or leave budgets_path empty.",
        ) from exc

    if not isinstance(raw, dict):
        raise BudgetOverrideError(
            "nmg-budgets.json must be a JSON object keyed by asset class.",
            'Use the form {"standard_prop": {"tris": 5000}}.',
        )

    overrides: dict[str, dict[str, Any]] = {}
    asset_overrides: dict[str, dict[str, str]] = {}
    for key, value in raw.items():
        if key == ASSETS_KEY:
            asset_overrides = _checked_asset_overrides(value, path.name)
            continue
        if key not in CONTRACT_BUDGETS:
            raise BudgetOverrideError(
                f"Unknown asset class '{key}' in {path.name}.",
                f"Use one of: {', '.join(ASSET_CLASSES)} (or '{ASSETS_KEY}' for per-asset "
                "overrides).",
            )
        if not isinstance(value, dict):
            raise BudgetOverrideError(
                f"Overrides for '{key}' must be an object of metric to integer.",
                f'Use the form {{"{key}": {{"tris": 5000}}}}.',
            )
        checked: dict[str, Any] = {}
        for metric, metric_value in value.items():
            if metric == _DESKTOP_KEY:
                if not isinstance(metric_value, dict):
                    raise BudgetOverrideError(
                        f"Overrides for '{key}.desktop' must be an object of metric to integer.",
                        f'Use the form {{"{key}": {{"desktop": {{"tris": 5000}}}}}}.',
                    )
                checked[_DESKTOP_KEY] = _checked_metrics(key, metric_value, _DESKTOP_KEY)
                continue
            checked.update(_checked_metrics(key, {metric: metric_value}, None))
        overrides[key] = checked
    return overrides, asset_overrides


def _checked_asset_overrides(raw_assets: Any, filename: str) -> dict[str, dict[str, str]]:
    if not isinstance(raw_assets, dict):
        raise BudgetOverrideError(
            f"'{ASSETS_KEY}' in {filename} must be an object keyed by <Category>/<Name>.",
            'Use the form {"assets": {"Vehicles/Lowboy": {"collision": "none"}}}.',
        )
    allowed_policies = ", ".join(COLLISION_POLICIES)
    checked: dict[str, dict[str, str]] = {}
    for asset_key, entry in raw_assets.items():
        if not isinstance(asset_key, str) or not _ASSET_KEY_PATTERN.fullmatch(asset_key):
            raise BudgetOverrideError(
                f"Invalid asset key {asset_key!r} under '{ASSETS_KEY}' in {filename}.",
                "Use PascalCase <Category>/<Name>, e.g. Vehicles/Lowboy.",
            )
        if not isinstance(entry, dict):
            raise BudgetOverrideError(
                f"Asset override '{ASSETS_KEY}.{asset_key}' in {filename} must be an object.",
                'Use the form {"collision": "none"}.',
            )
        asset_entry: dict[str, str] = {}
        for field, field_value in entry.items():
            if field not in _ASSET_OVERRIDE_KEYS:
                raise BudgetOverrideError(
                    f"Unknown asset override key '{field}' for '{ASSETS_KEY}.{asset_key}' "
                    f"in {filename}.",
                    f"Use one of: {', '.join(_ASSET_OVERRIDE_KEYS)}.",
                )
            if (
                isinstance(field_value, bool)
                or not isinstance(field_value, str)
                or field_value not in COLLISION_POLICIES
            ):
                raise BudgetOverrideError(
                    f"Invalid collision policy {field_value!r} for "
                    f"'{ASSETS_KEY}.{asset_key}.{COLLISION_KEY}' in {filename}. "
                    f"Allowed values: {allowed_policies}.",
                    f"Use one of: {allowed_policies}.",
                )
            asset_entry[field] = field_value
        checked[asset_key] = asset_entry
    return checked


def metrics_for(asset_class: str) -> tuple[str, ...]:
    """The budget metrics a class may override: terrain takes heightmap_px, never tris."""
    return _TERRAIN_METRICS if asset_class == TERRAIN_CLASS else _MESH_METRICS


def _checked_metrics(
    asset_class: str, metrics: dict[str, Any], scope: str | None
) -> dict[str, int]:
    label = f"{asset_class}.{scope}" if scope else asset_class
    checked: dict[str, int] = {}
    for metric, value in metrics.items():
        if metric not in METRICS:
            raise BudgetOverrideError(
                f"Unknown budget metric '{metric}' for '{label}'.",
                f"Use one of: {', '.join(METRICS)}.",
            )
        if metric not in metrics_for(asset_class):
            raise BudgetOverrideError(
                f"Budget metric '{metric}' does not apply to '{label}'.",
                f"Use one of: {', '.join(metrics_for(asset_class))}.",
            )
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise BudgetOverrideError(
                f"Budget override {label}.{metric} must be a positive integer, got {value!r}.",
                "Set it to a positive whole number.",
            )
        if metric == "heightmap_px" and value not in VALID_HEIGHTMAP_SIZES:
            raise BudgetOverrideError(
                f"Budget override {label}.heightmap_px must be a valid terrain resolution, "
                f"got {value}.",
                f"Use one of: {', '.join(str(size) for size in VALID_HEIGHTMAP_SIZES)}.",
            )
        checked[metric] = value
    return checked
