"""Shared loader for the Blender add-on's pure-Python ``utils/budgets.py`` module.

Imports only ``pipeline.errors`` and the standard library so both ``nmg_game_dev.pipeline`` and
``nmg_game_dev.godot`` can read budget and per-asset collision overrides without circular imports
or duplicating validation rules.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType
from typing import Final

from .errors import PipelineError

COLLISION_POLICIES: Final[tuple[str, ...]] = ("none", "convex", "trimesh")
_REPO_ROOT: Final = Path(__file__).resolve().parents[3]
DEFAULT_BUDGET_TABLE: Final = (
    _REPO_ROOT / "plugins" / "nmg-game-dev-blender-addon" / "utils" / "budgets.py"
)


def load_budgets_module(table_path: Path | None = None) -> ModuleType:
    """Load the add-on's pure-Python budget table without importing ``bpy``."""
    target = DEFAULT_BUDGET_TABLE if table_path is None else table_path
    if not target.is_file():
        raise PipelineError(
            code="variants.budget_override_invalid",
            message=f"Budget table not found: {target}",
            remediation="Restore plugins/nmg-game-dev-blender-addon/utils/budgets.py.",
            stage="finalize",
        )
    spec = importlib.util.spec_from_file_location("nmg_game_dev_addon_budgets", target)
    if spec is None or spec.loader is None:
        raise PipelineError(
            code="variants.budget_override_invalid",
            message=f"Could not load budget table at {target}",
            remediation="Restore plugins/nmg-game-dev-blender-addon/utils/budgets.py.",
            stage="finalize",
        )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def resolve_asset_collision(
    asset_key: str,
    budgets_path: Path | None,
    *,
    table_path: Path | None = None,
    stage: str = "finalize",
) -> str | None:
    """Return the validated per-asset collision policy from ``budgets_path``, or ``None``.

    Validates the full ``nmg-budgets.json`` strictly via the add-on's pure-Python loader, raising
    ``PipelineError`` (``variants.budget_override_invalid``) on any invalid entry.
    """
    if budgets_path is None:
        return None
    budgets = load_budgets_module(table_path)
    try:
        value = budgets.resolve_asset_collision(asset_key, budgets_path)
    except ValueError as error:
        if not isinstance(error, budgets.BudgetOverrideError):
            raise
        raise PipelineError(
            code=str(error.code),
            message=str(error.message),
            remediation=str(error.remediation),
            stage=stage,
        ) from error
    return str(value) if value is not None else None
