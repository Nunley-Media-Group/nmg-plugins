"""Pure NumPy per-channel bake statistics and delta regression gates (#387).

Kept free of ``bpy`` so unit tests can exercise every threshold and error message offline under
plain CPython, mirroring ``bake_core/seam_metric.py``.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

import numpy as np

# Maximum allowed shift in channel mean between image-backed pre-bake input and baked output.
CHANNEL_TOLERANCES: Final[dict[str, float]] = {
    "BC": 0.08,
    "R": 0.12,
    "M": 0.08,
}
AO_FLAT_MEAN: Final = 0.995
AO_FLAT_STD: Final = 0.01


def _select_values(values: np.ndarray, mask: np.ndarray | None = None) -> np.ndarray:
    """Return a 1D/2D float64 view of the active samples, respecting RGBA alpha when unmasked."""
    arr = np.asarray(values, dtype=np.float64)
    if mask is not None:
        selected = np.asarray(mask, dtype=bool)
        if selected.any():
            return arr[selected]
        return np.empty(0, dtype=np.float64)
    if arr.ndim == 3 and arr.shape[-1] >= 4:
        alpha = arr[..., 3] > 0.5
        if alpha.any():
            return arr[alpha, :3]
        return np.empty((0, 3), dtype=np.float64)
    return arr


def channel_stats(values: np.ndarray, mask: np.ndarray | None = None) -> dict[str, float]:
    """Return ``mean`` and ``std`` over the selected samples (scalar mean across RGB if 3-ch)."""
    selected = _select_values(values, mask)
    if selected.size == 0:
        return {"mean": 0.0, "std": 0.0}
    return {
        "mean": float(selected.mean()),
        "std": float(selected.std()),
    }


def is_flat_ao(ao: np.ndarray, mask: np.ndarray | None = None) -> bool:
    """True when AO over the covered pixels is uniformly bright (mean >= 0.995, std < 0.01)."""
    selected = _select_values(ao, mask)
    if selected.size == 0:
        return False
    # For RGB/RGBA arrays, measure the red/AO channel.
    if selected.ndim >= 2 and selected.shape[-1] >= 1:
        selected = selected[..., 0]
    return float(selected.mean()) >= AO_FLAT_MEAN and float(selected.std()) < AO_FLAT_STD


def evaluate_channel_metrics(
    pre_means: Mapping[str, float],
    post_arrays: Mapping[str, np.ndarray],
    *,
    post_mask: np.ndarray | None = None,
    check_ao_flat: bool = False,
) -> dict[str, Any]:
    """Compute per-channel stats and compare against ``pre_means`` and AO flatness thresholds.

    ``post_arrays`` maps channel names (``BC``, ``R``, ``M``, ``AO``) to NumPy arrays (2D scalar
    or HxWx3 RGB). ``pre_means`` supplies the expected mean for any image-backed input channel.
    """
    report: dict[str, Any] = {}
    for channel in ("BC", "R", "M", "AO"):
        if channel not in post_arrays:
            continue
        arr = post_arrays[channel]
        stats = channel_stats(arr, mask=post_mask)
        entry: dict[str, Any] = {
            "mean": round(stats["mean"], 6),
            "std": round(stats["std"], 6),
        }
        if channel == "AO":
            flat = is_flat_ao(arr, mask=post_mask)
            entry["flat"] = flat
            entry["passed"] = not (check_ao_flat and flat)
        elif channel in pre_means and channel in CHANNEL_TOLERANCES:
            pre_mean = float(pre_means[channel])
            delta = stats["mean"] - pre_mean
            abs_delta = abs(delta)
            tolerance = CHANNEL_TOLERANCES[channel]
            entry.update(
                {
                    "pre_mean": round(pre_mean, 6),
                    "delta": round(delta, 6),
                    "abs_delta": round(abs_delta, 6),
                    "tolerance": tolerance,
                    "passed": abs_delta <= tolerance,
                }
            )
        report[channel] = entry
    return report


def compare_channels(
    pre: Mapping[str, np.ndarray],
    post: Mapping[str, np.ndarray],
    *,
    pre_mask: np.ndarray | None = None,
    post_mask: np.ndarray | None = None,
    check_ao_flat: bool = False,
) -> dict[str, Any]:
    """Compare raw pre-bake and post-bake NumPy arrays per channel."""
    pre_means = {
        channel: channel_stats(arr, mask=pre_mask)["mean"]
        for channel, arr in pre.items()
        if channel in CHANNEL_TOLERANCES
    }
    return evaluate_channel_metrics(
        pre_means,
        post,
        post_mask=post_mask,
        check_ao_flat=check_ao_flat,
    )


def failing_deltas(report: Mapping[str, Any]) -> list[str]:
    """Return the channel names (among ``BC``, ``R``, ``M``) that exceeded delta tolerance."""
    return [
        channel
        for channel in ("BC", "R", "M")
        if channel in report
        and "tolerance" in report[channel]
        and not bool(report[channel].get("passed", True))
    ]


def format_delta_failure(material_name: str, report: Mapping[str, Any]) -> str:
    """Format a structured error message reporting exact pre/post means and deltas."""
    details: list[str] = []
    for channel in failing_deltas(report):
        entry = report[channel]
        details.append(
            f"{channel} pre={entry['pre_mean']:.4f} post={entry['mean']:.4f} "
            f"delta={entry['delta']:+.4f} (limit ±{entry['tolerance']:.2f})"
        )
    return f"Baked channels for '{material_name}' shifted beyond tolerance: {', '.join(details)}."


def format_flat_ao_failure(material_name: str, ao_entry: Mapping[str, Any]) -> str:
    """Format the flat-AO failure message with mean, std, and thresholds."""
    return (
        f"Baked AO for '{material_name}' is flat on a non-flat mesh "
        f"(mean={ao_entry['mean']:.4f} >= {AO_FLAT_MEAN:.3f}, "
        f"std={ao_entry['std']:.4f} < {AO_FLAT_STD:.2f})."
    )
