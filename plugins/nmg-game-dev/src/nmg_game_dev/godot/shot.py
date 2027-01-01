"""The on-demand game screenshot (#251 FR4, AC5, AC6).

``take_shot`` runs the consumer game in a window with ``--nmg-shot=<path>``, which makes NmgLaunch
save the root viewport to that PNG and quit. It then reads the PNG header for the size. The
``shot`` CLI and the finalize MCP tool ``game_screenshot`` both call it.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from nmg_game_dev.pipeline.errors import PipelineError

from .binary import resolve_godot
from .runner import GodotRunner, SubprocessGodotRunner

SHOT_GRACE_S: Final = 60.0
"""Seconds past ``after`` that a windowed run may take before it is stopped."""
NO_IMAGE_TAIL: Final = 20
PNG_SIGNATURE: Final = b"\x89PNG\r\n\x1a\n"
SHOT_NAME_RE: Final = re.compile(r"^[A-Za-z0-9_-]+$")
EXIT_WARNING_MARKERS: Final = ("leaked at exit", "still in use at exit")
NO_IMAGE_REMEDIATION: Final = (
    "Check that the game starts in a window and that NmgLaunch is registered as an autoload, then "
    "rerun."
)

__all__ = [
    "EXIT_WARNING_MARKERS",
    "SHOT_GRACE_S",
    "SHOT_NAME_RE",
    "VisualShotSpec",
    "extract_exit_warnings",
    "load_visual_manifest",
    "png_size",
    "shot_args",
    "shot_output_path",
    "take_shot",
    "validate_shot_names",
    "verify_visuals",
]


@dataclass(frozen=True)
class VisualShotSpec:
    """One labeled capture entry for ``verify_visuals`` (cutscene camera or hero region shot)."""

    name: str
    path: Path
    after: float = 3.0
    options: tuple[str, ...] = ()
    on: tuple[str, ...] = ()


def validate_shot_names(on: Sequence[str] | None) -> list[str]:
    """Validate and deduplicate event shot names for ``--nmg-shot-on``.

    Names must contain only ASCII letters, digits, ``_``, or ``-``. ``"any"`` must stand alone.
    """
    if not on:
        return []
    deduped: list[str] = []
    for raw in on:
        if not raw or not SHOT_NAME_RE.match(raw):
            raise PipelineError(
                code="shot.invalid_on",
                message=(
                    f"Invalid shot name {raw!r}. Names must be non-empty and contain only "
                    "letters, digits, '_', or '-'."
                ),
                remediation=(
                    "Pass shot names matching [A-Za-z0-9_-]+, or 'any' alone, for --on / on."
                ),
                stage="shot",
            )
        if raw not in deduped:
            deduped.append(raw)
    if "any" in deduped and len(deduped) > 1:
        raise PipelineError(
            code="shot.invalid_on",
            message="'any' cannot be combined with other shot names.",
            remediation="Pass 'any' alone, or pass an explicit list of shot names.",
            stage="shot",
        )
    return deduped


def shot_output_path(base: Path, name: str, count: int) -> Path:
    """Derive the output PNG path for one selected shot name, matching ``NmgLaunch``."""
    if count <= 1 or not name:
        return base
    return base.with_name(f"{base.stem}-{name}{base.suffix}")


def extract_exit_warnings(stdout: str, stderr: str) -> list[str]:
    """Return Godot output lines reporting ObjectDB or resource leaks at exit."""
    return [
        line
        for line in f"{stdout}\n{stderr}".splitlines()
        if any(marker in line for marker in EXIT_WARNING_MARKERS)
    ]


def shot_args(
    path: Path,
    after: float,
    options: Sequence[str],
    *,
    on: Sequence[str] | None = None,
) -> list[str]:
    """The Godot arguments for a screenshot: the game's launch options, then the shot flags."""
    args = [
        "--",
        *options,
        "--nmg-test-saves",
        f"--nmg-shot={path}",
        f"--nmg-shot-after={after:g}",
    ]
    names = validate_shot_names(on)
    if names:
        args.append(f"--nmg-shot-on={','.join(names)}")
    return args


def png_size(path: Path) -> tuple[int, int] | None:
    """Return ``(width, height)`` from a PNG's IHDR chunk, or ``None`` when ``path`` is not one."""
    try:
        with path.open("rb") as handle:
            head = handle.read(24)
    except OSError:
        return None
    if len(head) < 24 or not head.startswith(PNG_SIGNATURE) or head[12:16] != b"IHDR":
        return None
    return int.from_bytes(head[16:20], "big"), int.from_bytes(head[20:24], "big")


def take_shot(
    project_dir: Path,
    path: Path,
    after: float,
    options: Sequence[str],
    *,
    on: Sequence[str] | None = None,
    runner: GodotRunner | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Save one or more PNGs of the running game and return their size(s) and ``exit_warnings``.

    Without ``on``, waits ``after`` seconds and returns ``{path, width, height, exit_warnings}``.
    With ``on``, waits up to ``after`` seconds for ``NmgLaunch.request_shot(name)``: one selected
    name (or ``"any"``) writes to ``path`` and returns ``{path, width, height, exit_warnings}``;
    several names write to ``<dir>/<stem>-<name>.png`` and return
    ``{shots: [{name, path, width, height}, ...], exit_warnings}``.

    Invalid names raise ``shot.invalid_on`` before launch. Missing event captures raise
    ``shot.not_requested``; missing timed captures raise ``shot.no_image``.
    """
    if not 0 <= after:
        raise PipelineError(
            code="shot.invalid_after",
            message=f"after must be 0 seconds or more, got {after:g}.",
            remediation="Pass a non-negative number of seconds for after.",
            stage="shot",
        )
    names = validate_shot_names(on)
    target = path.absolute()
    expected: list[tuple[str, Path]] = (
        [(name, shot_output_path(target, name, len(names))) for name in names]
        if names
        else [("", target)]
    )
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        for _name, out_path in expected:
            out_path.unlink(missing_ok=True)
    except OSError as exc:
        raise PipelineError(
            code="shot.invalid_path",
            message=f"Cannot write the screenshot to {target}: {exc.strerror or exc}.",
            remediation="Pass a .png file path in a folder you can write to.",
            stage="shot",
        ) from exc
    active: GodotRunner = (
        runner if runner is not None else SubprocessGodotRunner(resolve_godot(env), headless=False)
    )
    result = active.run(
        shot_args(target, after, options, on=names),
        project=project_dir,
        timeout=after + SHOT_GRACE_S,
    )
    exit_warnings = extract_exit_warnings(result.stdout, result.stderr)
    sizes: list[tuple[str, Path, tuple[int, int] | None]] = [
        (name, out_path, png_size(out_path)) for name, out_path in expected
    ]
    missing = [name for name, _out_path, size in sizes if size is None]
    if missing:
        lines = [line for line in f"{result.stdout}\n{result.stderr}".splitlines() if line.strip()]
        tail = "\n".join(lines[-NO_IMAGE_TAIL:]) or "(Godot printed no output)"
        if names:
            joined = ", ".join(missing)
            first = missing[0]
            raise PipelineError(
                code="shot.not_requested",
                message=(
                    f"Missing requested screenshot(s): {joined} "
                    f"(Godot exited {result.returncode}). Last output:\n{tail}"
                ),
                remediation=(
                    f'Check that the game calls NmgLaunch.request_shot("{first}") with that exact '
                    "name, or raise after."
                ),
                stage="shot",
            )
        raise PipelineError(
            code="shot.no_image",
            message=(
                f"The game did not save a PNG to {target} (Godot exited {result.returncode}). "
                f"Last output:\n{tail}"
            ),
            remediation=NO_IMAGE_REMEDIATION,
            stage="shot",
        )
    if len(names) > 1:
        shots = [
            {"name": name, "path": str(out_path), "width": size[0], "height": size[1]}
            for name, out_path, size in sizes
            if size is not None
        ]
        return {"shots": shots, "exit_warnings": exit_warnings}
    _name, out_path, single_size = sizes[0]
    assert single_size is not None
    width, height = single_size
    return {
        "path": str(out_path),
        "width": width,
        "height": height,
        "exit_warnings": exit_warnings,
    }


def load_visual_manifest(manifest_path: Path) -> list[VisualShotSpec]:
    """Load and validate a JSON manifest of shots for ``verify_visuals`` (#393).

    Accepts either a top-level JSON array of shot objects or ``{"shots": [...]}``. Each entry
    requires non-empty ``name`` (matching ``SHOT_NAME_RE``) and ``path``, with optional ``after``
    (default 3.0), ``options`` (string list), and ``on`` (event shot name list).
    """
    try:
        raw: Any = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise PipelineError(
            code="shot.invalid_spec",
            message=f"Could not read verify_visuals manifest {manifest_path}: {exc}",
            remediation="Pass a valid JSON array or {'shots': [...]} manifest file.",
            stage="shot",
        ) from exc
    entries = raw.get("shots") if isinstance(raw, dict) else raw
    if not isinstance(entries, list) or not entries:
        raise PipelineError(
            code="shot.invalid_spec",
            message=f"Manifest {manifest_path} must contain a non-empty list of shots.",
            remediation="Add at least one {name, path} entry to the manifest.",
            stage="shot",
        )
    base_dir = manifest_path.resolve().parent
    specs: list[VisualShotSpec] = []
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry at index {index} must be a JSON object.",
                remediation="Replace each entry with an object holding name and path.",
                stage="shot",
            )
        name = entry.get("name")
        path = entry.get("path")
        if not isinstance(name, str) or not name or not SHOT_NAME_RE.match(name):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry at index {index} has invalid name {name!r}.",
                remediation="Use shot names matching [A-Za-z0-9_-]+.",
                stage="shot",
            )
        if not isinstance(path, str) or not path:
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry '{name}' must define a non-empty string path.",
                remediation="Set path to a .png output path.",
                stage="shot",
            )
        raw_after = entry.get("after", 3.0)
        if (
            isinstance(raw_after, bool)
            or not isinstance(raw_after, int | float)
            or not math.isfinite(raw_after)
            or raw_after < 0
        ):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry '{name}' has invalid after value {raw_after!r}.",
                remediation="Set after to a finite non-negative number of seconds.",
                stage="shot",
            )
        after = float(raw_after)
        options = entry.get("options", ())
        on = entry.get("on", ())
        if isinstance(options, str) or not isinstance(options, Sequence):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry '{name}' options must be a list of strings.",
                remediation="Pass options as a JSON array such as ['--scene=cutscene'].",
                stage="shot",
            )
        if isinstance(on, str) or not isinstance(on, Sequence):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Shot entry '{name}' on must be a list of shot names.",
                remediation="Pass on as a JSON array such as ['cam_garage_settled'].",
                stage="shot",
            )
        shot_path = Path(path)
        if not shot_path.is_absolute():
            shot_path = base_dir / shot_path
        specs.append(
            VisualShotSpec(
                name=name,
                path=shot_path,
                after=after,
                options=tuple(str(item) for item in options),
                on=tuple(str(item) for item in on),
            )
        )
    return specs


def verify_visuals(
    project_dir: Path,
    shots: Sequence[VisualShotSpec],
    *,
    runner: GodotRunner | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Capture a labeled set of settled cutscene and hero-asset shots via ``take_shot`` (#393).

    Runs each shot sequentially through ``NmgLaunch`` (no live Godot editor bridge), checks that
    names are unique and valid, and aggregates ``shots`` and ``exit_warnings``. When an entry
    specifies multiple ``on`` names, its item carries ``take_shot``'s ``{"shots": [...]}`` shape.
    """
    if not shots:
        raise PipelineError(
            code="shot.invalid_spec",
            message="verify_visuals requires at least one VisualShotSpec.",
            remediation="Pass one or more cutscene or hero-asset shot specs.",
            stage="shot",
        )
    seen_names: set[str] = set()
    for spec in shots:
        if not spec.name or not SHOT_NAME_RE.match(spec.name):
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Invalid verify_visuals shot name {spec.name!r}.",
                remediation="Use names matching [A-Za-z0-9_-]+.",
                stage="shot",
            )
        if spec.name in seen_names:
            raise PipelineError(
                code="shot.invalid_spec",
                message=f"Duplicate verify_visuals shot name {spec.name!r}.",
                remediation="Give each shot entry a unique name.",
                stage="shot",
            )
        seen_names.add(spec.name)

    captured: list[dict[str, Any]] = []
    all_warnings: list[str] = []
    for spec in shots:
        result = take_shot(
            project_dir,
            spec.path,
            spec.after,
            spec.options,
            on=spec.on or None,
            runner=runner,
            env=env,
        )
        captured.append({"name": spec.name, **result})
        all_warnings.extend(result.get("exit_warnings", []))
    return {
        "ok": True,
        "shots": captured,
        "exit_warnings": all_warnings,
    }
