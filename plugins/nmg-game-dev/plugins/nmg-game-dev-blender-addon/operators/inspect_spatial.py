from __future__ import annotations

import json

import bpy

from ..contract_core import ContractError
from ..inspect_core import DEFAULT_GAP_TOLERANCE, inspect_asset
from ..utils.logging import log_operator_result
from ._common import ASSET_CLASS_ITEMS, store_last_result

_OP_NAME = "nmggamedev.inspect_spatial"


def _parse_allowed_overlaps(raw: str) -> list[tuple[str, str]]:
    text = raw.strip()
    if not text:
        return []
    if text.startswith("["):
        try:
            data = json.loads(text)
        except json.JSONDecodeError as error:
            raise ContractError(
                "inspect.invalid_allowed_overlaps",
                f"Could not parse allowed_overlaps JSON: {error}.",
                'Pass a JSON list like [["PartA", "PartB"]] or "PartA:PartB,PartC:PartD".',
            ) from error
        if not isinstance(data, list) or not all(
            isinstance(pair, list) and len(pair) == 2 for pair in data
        ):
            raise ContractError(
                "inspect.invalid_allowed_overlaps",
                "allowed_overlaps JSON must be a list of 2-element string arrays.",
                'Pass a JSON list like [["PartA", "PartB"]] or "PartA:PartB,PartC:PartD".',
            )
        return [(str(pair[0]), str(pair[1])) for pair in data]

    pairs: list[tuple[str, str]] = []
    for entry in text.split(","):
        token = entry.strip()
        if not token:
            continue
        if ":" not in token:
            raise ContractError(
                "inspect.invalid_allowed_overlaps",
                f"Invalid allowed_overlaps entry '{token}'.",
                'Use "PartA:PartB,PartC:PartD" or a JSON list of 2-element pairs.',
            )
        left, right = token.split(":", 1)
        pairs.append((left.strip(), right.strip()))
    return pairs


class NMGGAMEDEV_OT_inspect_spatial(bpy.types.Operator):
    bl_idname = "nmggamedev.inspect_spatial"
    bl_label = "Inspect spatial rules"
    bl_description = (
        "Report floating parts, interpenetration, non-manifold edges, and triangle headroom"
    )
    bl_options = {"REGISTER"}

    collection_name: bpy.props.StringProperty(  # type: ignore[valid-type]
        name="Asset collection",
        description="Collection <Name> whose mesh parts are inspected",
        default="",
    )
    asset_class: bpy.props.EnumProperty(  # type: ignore[valid-type]
        name="Asset class",
        description="Contract section 6 class whose Desktop budget applies",
        items=ASSET_CLASS_ITEMS,
        default="standard_prop",
    )
    budgets_path: bpy.props.StringProperty(  # type: ignore[valid-type]
        name="Budget overrides",
        description="Optional nmg-budgets.json with class overrides",
        subtype="FILE_PATH",
        default="",
    )
    gap_tolerance: bpy.props.FloatProperty(  # type: ignore[valid-type]
        name="Gap tolerance",
        description="Metres within which two parts count as touching",
        default=DEFAULT_GAP_TOLERANCE,
        min=0.0,
    )
    allowed_overlaps: bpy.props.StringProperty(  # type: ignore[valid-type] -- Blender prop
        name="Allowed overlaps",
        description='Optional intentional overlap pairs ("PartA:PartB,..." or JSON list)',
        default="",
    )

    def execute(self, context: bpy.types.Context) -> set[str]:
        try:
            pairs = _parse_allowed_overlaps(self.allowed_overlaps)
            report = inspect_asset(
                self.collection_name,
                self.asset_class,
                self.budgets_path or None,
                gap_tolerance=self.gap_tolerance,
                allowed_overlaps=pairs,
            )
        except ContractError as error:
            self.report({"ERROR"}, str(error))
            return {"CANCELLED"}
        store_last_result(context, report)
        verdict = "passed" if report["passed"] else "failed"
        log_operator_result(_OP_NAME, f"{verdict} with {len(report['findings'])} finding(s)")
        return {"FINISHED"}
