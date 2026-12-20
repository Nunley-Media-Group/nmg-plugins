"""The ``finalize`` MCP tools (#69, #148, #149) and ``import_audio`` (#155) as plain functions.

``mcp-servers/finalize`` registers these.  They return plain dicts.  A failure comes back as
``{"error": {"code", "message", "remediation", "stage"}}``, and the same error is logged to stderr
by the server.  Keeping the logic here lets the tests cover it without the MCP SDK.

``finalize_asset`` takes one ``collection`` or a ``requests`` batch, which finalizes its entries one
at a time, in order, under one lock.  The wait options apply to the whole call.  A missing
``export_root`` is ``<project>/game/assets``.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Final

from pydantic import ValidationError

from nmg_game_dev.audio import import_audio as _import_audio
from nmg_game_dev.audio import paths as audio_paths
from nmg_game_dev.audio.tables import refresh_tables
from nmg_game_dev.design.paths import project_root as _project_root
from nmg_game_dev.gemini.audio import ClientFactory
from nmg_game_dev.gemini.audio import generate_music as _generate_gemini_music
from nmg_game_dev.gemini.audio import generate_speech as _generate_gemini_speech
from nmg_game_dev.godot.material_variants import list_material_variants as list_variants
from nmg_game_dev.godot.project import require_project
from nmg_game_dev.godot.runner import GodotRunner
from nmg_game_dev.godot.shot import take_shot
from nmg_game_dev.pipeline import records
from nmg_game_dev.pipeline.errors import PipelineError
from nmg_game_dev.pipeline.request import FinalizeRequest
from nmg_game_dev.pipeline.steps import STEP_ORDER, parse_step
from nmg_game_dev.providers import load_providers

from .service import (
    FinalizeService,
    MissingArgumentError,
    build_batch,
    build_reduce_request,
    build_request,
    clamp_wait,
    default_export_root,
    error_dict,
    skip_needs_batch_error,
)

_JOB_FIELDS = (
    "job_id",
    "state",
    "step",
    "progress",
    "message",
    "result",
    "error",
    "batch",
    "warnings",
)
_PASCAL: Final = re.compile(r"^[A-Z][A-Za-z0-9]*$")
MAX_SHOT_AFTER_S: Final = 60.0


def finalize_asset(
    *,
    collection: str | None = None,
    category: str | None = None,
    asset_class: str | None = None,
    export_root: str | None = None,
    blend: str | None = None,
    budgets_path: str | None = None,
    material_variants_path: str | None = None,
    force: bool = False,
    wait_seconds: float = 0,
    requests: list[dict[str, Any]] | None = None,
    fail_fast: bool = False,
    skip_up_to_date: bool = False,
    wait_for_lock: bool = False,
    lock_wait_seconds: float | None = None,
    compatible_with: list[str] | None = None,
    service: FinalizeService | None = None,
) -> dict[str, Any]:
    """Finalize one collection, or a batch of ``requests`` in order.

    Pass exactly one of ``collection`` or ``requests``.  The batch entries take the finalize
    request keys.  The top-level category, asset class, export root, blend, and budgets fill in any
    key an entry omits.  Without an export root anywhere, ``<project>/game/assets`` is used.
    ``skip_up_to_date`` (#247) applies to a batch only: an item that passes ``check_finalized``
    runs no step and is reported as ``up_to_date``.
    """
    active = service or FinalizeService()
    if requests is not None:
        if collection is not None:
            return {
                "error": _invalid(
                    "Pass collection for one asset, or requests for a batch, not both."
                )
            }
        defaults: dict[str, object] = {
            "category": category,
            "asset_class": asset_class,
            "export_root": export_root,
            "blend": blend,
            "budgets_path": budgets_path,
        }
        try:
            batch = build_batch(requests, defaults=defaults)
        except PipelineError as error:
            return {"error": error_dict(error)}
        return _finish(
            lambda: active.start_batch(
                batch,
                STEP_ORDER,
                force=force,
                fail_fast=fail_fast,
                skip_up_to_date=skip_up_to_date,
                wait_for_lock=wait_for_lock,
                lock_wait_s=lock_wait_seconds,
            ),
            active,
            wait_seconds=wait_seconds,
        )

    if skip_up_to_date:
        return {"error": skip_needs_batch_error()}
    if collection is None:
        return {"error": _invalid("Pass collection for one asset, or requests for a batch.")}
    try:
        request = _request(
            collection,
            category,
            asset_class,
            export_root,
            blend,
            budgets_path,
            material_variants_path,
            compatible_with,
        )
    except _InvalidRequestError as error:
        return {"error": error.payload}
    return _finish(
        lambda: active.start(
            request,
            STEP_ORDER,
            force=force,
            wait_for_lock=wait_for_lock,
            lock_wait_s=lock_wait_seconds,
        ),
        active,
        wait_seconds=wait_seconds,
    )


def run_finalize_step(
    *,
    step: str,
    collection: str,
    category: str | None = None,
    asset_class: str | None = None,
    export_root: str | None = None,
    blend: str | None = None,
    budgets_path: str | None = None,
    material_variants_path: str | None = None,
    force: bool = False,
    wait_seconds: float = 0,
    wait_for_lock: bool = False,
    lock_wait_seconds: float | None = None,
    compatible_with: list[str] | None = None,
    service: FinalizeService | None = None,
) -> dict[str, Any]:
    """Run one step through the same implementation ``finalize_asset`` uses."""
    active = service or FinalizeService()
    try:
        canonical = parse_step(step).name
        request = _request(
            collection,
            category,
            asset_class,
            export_root,
            blend,
            budgets_path,
            material_variants_path,
            compatible_with,
        )
    except PipelineError as error:
        return {"error": error_dict(error)}
    except _InvalidRequestError as error:
        return {"error": error.payload}
    return _finish(
        lambda: active.start(
            request,
            (canonical,),
            force=force,
            wait_for_lock=wait_for_lock,
            lock_wait_s=lock_wait_seconds,
        ),
        active,
        wait_seconds=wait_seconds,
    )


def get_finalize_job(job_id: str, *, service: FinalizeService | None = None) -> dict[str, Any]:
    """Return the job's status.  An unknown id comes back as ``finalize.job_not_found``."""
    try:
        status = (service or FinalizeService()).status(job_id)
    except PipelineError as error:
        return {"error": error_dict(error)}
    return {field: status.get(field) for field in _JOB_FIELDS if field in status}


def check_finalized(
    *,
    category: str | None = None,
    collection: str | None = None,
    assets: list[dict[str, str]] | None = None,
    export_root: str | None = None,
) -> dict[str, Any]:
    """Say whether each asset is up to date, from its finalize record alone (#247 AC6).

    Pass one ``category`` and ``collection``, or an ``assets`` list of ``{category, collection}``
    objects, never both.  Returns ``{"assets": [...]}`` with, per asset, ``category``,
    ``collection``, ``up_to_date``, ``reason``, and ``record`` (``state``, ``ended_at``, and
    ``error_code``, or ``null`` without a record).  ``export_root`` defaults to
    ``<project>/game/assets``.  The check starts no Blender or Godot and takes no lock.
    """
    if assets is not None and (category is not None or collection is not None):
        return {"error": _invalid_check("Pass category and collection, or assets, not both.")}
    if assets is None:
        if category is None or collection is None:
            return {"error": _invalid_check("Pass category and collection, or assets.")}
        pairs = [(category, collection)]
    else:
        if not assets:
            return {"error": _invalid_check("assets must name at least one asset.")}
        pairs = []
        for entry in assets:
            if not isinstance(entry, Mapping) or not {"category", "collection"} <= entry.keys():
                return {"error": _invalid_check("Each assets entry needs category and collection.")}
            pairs.append((str(entry["category"]), str(entry["collection"])))
    if not all(records.valid_asset_names(name, asset) for name, asset in pairs):
        return {"error": _invalid_check("category and collection must be PascalCase names.")}

    root = Path(export_root) if export_root else default_export_root()
    rows: list[dict[str, Any]] = []
    for name, asset in pairs:
        check = records.check(name, asset, root)
        rows.append(
            {
                "category": name,
                "collection": asset,
                "up_to_date": check.up_to_date,
                "reason": check.reason,
                "record": records.summary(check.record),
            }
        )
    return {"assets": rows}


def _invalid_check(message: str) -> dict[str, str]:
    return {
        "code": "finalize.invalid_request",
        "message": message,
        "remediation": "Pass category and collection for one asset, or assets as a list of "
        "{category, collection} objects, with PascalCase names.",
        "stage": "finalize",
    }


def list_material_variants(
    *,
    category: str,
    collection: str,
    export_root: str | Path | None = None,
) -> list[dict[str, Any]] | dict[str, Any]:
    """List a finalized asset's material variants from the files finalize wrote (#148, #249 FR6).

    Reads only ``<export_root>/<Category>/<Name>/nmg-variants.json`` and checks which variant
    ``.tres`` files exist; ``export_root`` defaults to ``$CLAUDE_PROJECT_DIR/game/assets``.  Returns
    rows of ``{name, material, desktop, mobile}`` sorted by material, then name, where
    ``desktop``/``mobile`` is the ``res://`` path of the ``.tres`` or ``None``.  An asset with no
    material variants returns ``[]``.  A missing or invalid sidecar returns ``{"error": ...}`` with
    ``finalize.material_variants_failed``.  The listing never starts Godot.
    """
    if not _PASCAL.fullmatch(category) or not _PASCAL.fullmatch(collection):
        return {
            "error": {
                "code": "finalize.invalid_request",
                "message": "category and collection must be PascalCase names",
                "remediation": "Pass the Props-style category and the Crate-style collection that "
                "finalize used.",
                "stage": "finalize",
            }
        }
    root = Path(export_root) if export_root else default_export_root()
    try:
        return list_variants(root, category, collection)
    except PipelineError as error:
        return {"error": error_dict(error)}


def import_audio(
    file: str,
    name: str,
    kind: str,
    loop: bool | None = None,
    *,
    max_seconds: float | None = None,
    loudness_lufs: float | None = None,
    loop_crossfade_ms: int | None = None,
    finish: bool | None = None,
    project_root: str | Path | None = None,
    godot: GodotRunner | None = None,
) -> dict[str, Any]:
    """Finish and store a saved sound as a WAV, and import it into Godot (#155, #249, #252).

    A sound effect becomes an ``AudioStreamWAV`` and music an ``AudioStreamOggVorbis`` under
    ``game/assets/Audio/``. ``loop`` and the finishing arguments (``max_seconds``,
    ``loudness_lufs``, ``loop_crossfade_ms``, ``finish``) override the sound's stored settings.
    Returns the same result JSON as ``python -m nmg_game_dev.audio import`` (``godot_asset``,
    ``imported_to_godot``, ``finish``, ``settings``, ``refreshed_tables``), or ``{"error"}``.
    """
    try:
        return _import_audio(
            file,
            name,
            kind,
            loop,
            max_seconds=max_seconds,
            loudness_lufs=loudness_lufs,
            loop_crossfade_ms=loop_crossfade_ms,
            finish=finish,
            project_root=Path(project_root) if project_root else None,
            godot=godot,
        )
    except PipelineError as error:
        return {"error": error_dict(error)}


def refresh_audio_table(project: str | None = None) -> dict[str, Any]:
    """Rewrite each Audio component's name table from the imported sounds and the design backlog.

    ``project`` defaults to ``CLAUDE_PROJECT_DIR``, else the working directory. Returns
    ``{"refreshed_tables": [...]}``, the project-relative tables whose text changed, or
    ``{"error": {code, message, remediation, stage}}``. The error codes are
    ``audio.godot_project_missing``, ``audio.backlog_invalid``, ``audio.table_unreadable``,
    ``audio.table_unwritable``, and ``audio.duplicate_sound`` (#237 FR8, #302).
    """
    root = Path(project) if project else audio_paths.project_root()
    try:
        return {"refreshed_tables": refresh_tables(root)}
    except PipelineError as error:
        return {"error": error_dict(error)}


def refresh_texture_imports(
    project: str | None = None,
    assets: list[dict[str, str]] | None = None,
    *,
    export_root: str | None = None,
    godot: GodotRunner | None = None,
) -> dict[str, Any]:
    """Apply VRAM texture import settings to existing finalized assets without Blender (#329).

    ``project`` defaults to ``PROJECT_DIR``, ``CLAUDE_PROJECT_DIR``, else the working directory.
    ``assets`` optionally restricts the refresh to ``[{"category": ..., "collection": ...}, ...]``.
    Returns ``{"changed_textures": [...], "project_updated": bool, "imported": bool}``, or
    ``{"error": {code, message, remediation, stage}}`` with ``import_godot.project_missing``,
    ``godot.not_found``, ``import_godot.import_failed``, or ``finalize.invalid_request``.
    """
    from nmg_game_dev.godot.textures import refresh_texture_imports as _refresh

    try:
        return _refresh(project, assets=assets, export_root=export_root, runner=godot)
    except PipelineError as error:
        return {"error": error_dict(error)}


def get_provider_config(project: str | None = None) -> dict[str, Any]:
    """Return the effective merged provider routing config from ``nmg-providers.json`` (#340).

    Merges committed ``nmg-providers.json`` with optional git-ignored ``nmg-providers.local.json``,
    falling back to built-in defaults when neither file exists. ``project`` defaults to
    ``PROJECT_DIR``, then ``CLAUDE_PROJECT_DIR``, else the working directory. Returns
    ``{"version", "defaults", "options", "allowed", "sources"}``, or
    ``{"error": {code, message, remediation, stage}}`` with ``providers.config_invalid``,
    ``providers.unknown_role``, or ``providers.unknown_provider``.
    """
    try:
        return load_providers(Path(project) if project else None).as_json()
    except PipelineError as error:
        return {"error": error_dict(error)}


def generate_gemini_music(
    prompt: str,
    *,
    model: str | None = None,
    instrumental: bool = True,
    lyrics: str | None = None,
    output_format: str = "wav",
    output: str | None = None,
    name: str | None = None,
    generations_count: int = 1,
    project: str | None = None,
    env: Mapping[str, str] | None = None,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> dict[str, Any]:
    """Generate one Lyria 4 music track via the native Gemini API (``v1beta``, #342)."""
    try:
        return _generate_gemini_music(
            prompt,
            model=model,
            instrumental=instrumental,
            lyrics=lyrics,
            output_format=output_format,
            output=output,
            name=name,
            generations_count=generations_count,
            root=project,
            env=env,
            client=client,
            client_factory=client_factory,
        )
    except PipelineError as error:
        return {"error": error_dict(error)}


def generate_gemini_speech(
    text: str,
    *,
    model: str | None = None,
    voice: str | None = None,
    style: str | None = None,
    output: str | None = None,
    name: str | None = None,
    generations_count: int = 1,
    project: str | None = None,
    env: Mapping[str, str] | None = None,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> dict[str, Any]:
    """Generate one Gemini TTS speech clip (``.wav``) via the native Gemini API (#342)."""
    try:
        return _generate_gemini_speech(
            text,
            model=model,
            voice=voice,
            style=style,
            output=output,
            name=name,
            generations_count=generations_count,
            root=project,
            env=env,
            client=client,
            client_factory=client_factory,
        )
    except PipelineError as error:
        return {"error": error_dict(error)}


def game_screenshot(
    path: str,
    after: float = 3,
    options: list[str] | None = None,
    on: list[str] | None = None,
    *,
    project_root: str | Path | None = None,
    godot: GodotRunner | None = None,
) -> dict[str, Any]:
    """Save one or more PNGs of the running consumer game (#251, #320, #331).

    Runs ``game/project.godot`` windowed with the launch ``options`` and ``--nmg-shot`` (plus
    ``--nmg-shot-on`` when ``on`` is given). A relative ``path`` resolves against the consumer root
    (``CLAUDE_PROJECT_DIR``, else the working directory). Returns
    ``{"path", "width", "height", "exit_warnings"}`` for timed mode, one name, or ``"any"``, or
    ``{"shots": [{"name", "path", "width", "height"}, ...], "exit_warnings"}`` for multiple names.
    Errors: ``shot.invalid_after``, ``shot.invalid_on``, ``shot.invalid_path``,
    ``godot.project_missing``, ``godot.not_found``, ``shot.not_requested``, or ``shot.no_image``.
    """
    try:
        if not 0 <= after <= MAX_SHOT_AFTER_S:
            raise PipelineError(
                code="shot.invalid_after",
                message=f"after must be between 0 and {MAX_SHOT_AFTER_S:g} seconds, got {after:g}.",
                remediation="Pass an after between 0 and 60 seconds.",
                stage="shot",
            )
        root = Path(project_root) if project_root else _project_root()
        game = require_project(root / "game" / "project.godot")
        target = Path(path)
        if not target.is_absolute():
            target = root / target
        return take_shot(game, target, after, options or [], on=on, runner=godot)
    except PipelineError as error:
        return {"error": error_dict(error)}


class _InvalidRequestError(Exception):
    def __init__(self, payload: dict[str, str]) -> None:
        super().__init__(payload["message"])
        self.payload = payload


def _invalid(message: str) -> dict[str, str]:
    return {
        "code": "finalize.invalid_request",
        "message": message,
        "remediation": "Pass exactly one of collection or requests.",
        "stage": "finalize",
    }


def _request(
    collection: str,
    category: str | None,
    asset_class: str | None,
    export_root: str | None,
    blend: str | None,
    budgets_path: str | None,
    material_variants_path: str | None = None,
    compatible_with: list[str] | None = None,
) -> FinalizeRequest:
    try:
        return build_request(
            collection=collection,
            category=category,
            asset_class=asset_class,
            export_root=export_root,
            blend=blend,
            budgets_path=budgets_path,
            material_variants_path=material_variants_path,
            compatible_with=compatible_with or (),
        )
    except MissingArgumentError as error:
        raise _InvalidRequestError(error.payload()) from error
    except PipelineError as error:
        raise _InvalidRequestError(error_dict(error)) from error
    except ValidationError as error:
        raise _InvalidRequestError(
            {
                "code": "finalize.invalid_request",
                "message": f"The finalize arguments are invalid: {error.errors()[0]['msg']}",
                "remediation": "Use a PascalCase collection and category, a valid asset_class "
                "(small_prop, standard_prop, hero_prop, character, environment_piece, "
                "terrain), and an export_root directory.",
                "stage": "finalize",
            }
        ) from error


def reduce_asset(
    *,
    collection: str,
    asset_class: str,
    blend: str | None = None,
    budgets_path: str | None = None,
    device: str = "GPU",
    cage_extrusion: float | None = None,
    max_ray_distance: float | None = None,
    miss_threshold: float | None = None,
    parts: Mapping[str, Mapping[str, Any]] | None = None,
    wait_seconds: float = 0,
    service: FinalizeService | None = None,
) -> dict[str, Any]:
    """Reduce an over-budget generated collection to its Desktop budget (#139).

    The same implementation as the panel operator, ``reduce_core.run_for_mcp``, and the CLI
    ``reduce`` command.  Returns the job id at once, or the result within ``wait_seconds``.
    """
    try:
        request = build_reduce_request(
            collection=collection,
            asset_class=asset_class,
            blend=blend,
            budgets_path=budgets_path,
            device=device,
            cage_extrusion=cage_extrusion,
            max_ray_distance=max_ray_distance,
            miss_threshold=miss_threshold,
            parts=parts,
        )
    except PipelineError as error:
        return {"error": error_dict(error)}
    active = service or FinalizeService()
    return _finish(lambda: active.start_reduce(request), active, wait_seconds=wait_seconds)


def _finish(
    start: Callable[[], str],
    service: FinalizeService,
    *,
    wait_seconds: float,
) -> dict[str, Any]:
    """Start a job, wait up to ``wait_seconds`` for it, and return the job id with its state."""
    try:
        job_id = start()
        status = service.status(job_id)
        if clamp_wait(wait_seconds) > 0:
            status = service.wait(job_id, timeout_s=clamp_wait(wait_seconds))
    except PipelineError as error:
        return {"error": error_dict(error)}
    return _job_response(job_id, status)


def _job_response(job_id: str, status: dict[str, Any]) -> dict[str, Any]:
    response: dict[str, Any] = {"job_id": job_id, "status": status.get("state")}
    if status.get("state") == "succeeded":
        response["result"] = status.get("result")
    elif status.get("state") == "failed":
        response["error"] = status.get("error")
    return response
