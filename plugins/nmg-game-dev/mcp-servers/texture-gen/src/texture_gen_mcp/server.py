"""texture-gen MCP server: start texture jobs, poll them, and report backend availability (#7).

Tools return structured results. A ``TextureGenError`` comes back as
``{"error": {"code", "message", "remediation"}}`` rather than an exception. Logs go to stderr only,
because stdout is the MCP channel.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any

from mcp.server.fastmcp import FastMCP

from nmg_game_dev.pipeline.errors import PipelineError
from nmg_game_dev.texture import (
    art,
    art_finish,
    contact_sheet,
    gemini_image,
    generate,
    ingest,
    jobs,
)
from nmg_game_dev.texture.errors import TextureGenError
from nmg_game_dev.texture.generate import TextureRequest, backend_status
from nmg_game_dev.texture.paths import output_root, project_root

log = logging.getLogger("texture-gen")
mcp = FastMCP("texture-gen")


def _error(error: PipelineError) -> dict[str, Any]:
    return {
        "error": {
            "code": error.code,
            "message": error.message,
            "remediation": error.remediation,
        }
    }


@mcp.tool()
def generate_textures(
    prompt: str | None = None,
    backend: str = "flux2-klein-4b",
    seeds: list[int] | None = None,
    resolution: int = 1024,
    name: str | None = None,
    maps: str | None = None,
    ao: bool = False,
    requests: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Start a background texture job and return its job_id at once. A job that starts while another
    runs waits in a queue and runs after it.

    Pass prompt with backend, seeds, resolution, name, maps, and ao for one texture. Or pass
    requests,
    a list of request objects with the same fields, for a batch that runs as one job and loads each
    model once. Pass one or the other, not both. backend is z-image-turbo, flux2-klein-4b, or both.
    Poll get_texture_job(job_id) for progress and the PNG paths. Outputs go to
    SourceArt/Textures/Generated/<name>/ in the project. maps is a material preset (fabric, wood,
    stone, plastic, metal); ao adds an AO map to it.
    """
    try:
        if (prompt is None) == (requests is None):
            raise TextureGenError(
                "texture.invalid_request",
                "Pass either prompt or requests, not both and not neither.",
                "Pass prompt for one texture, or requests (a list of request objects) for a batch.",
            )
        if requests is not None:
            job_id = jobs.start(generate.batch_from_items(requests))
        else:
            kwargs: dict[str, Any] = {
                "prompt": prompt,
                "backend": backend,
                "resolution": resolution,
                "name": name,
                "maps": maps,
                "ao": ao,
            }
            if seeds:
                kwargs["seeds"] = list(seeds)
            job_id = jobs.start(TextureRequest(**kwargs))
    except TextureGenError as error:
        log.warning("generate_textures refused: %s", error.code)
        return _error(error)
    return {"job_id": job_id}


@mcp.tool()
def get_texture_job(job_id: str) -> dict[str, Any]:
    """Return a texture job's state: queued, running (completed/total), succeeded, or failed."""
    try:
        return jobs.status(job_id)
    except TextureGenError as error:
        return _error(error)


@mcp.tool()
def texture_backends() -> dict[str, Any]:
    """Report each backend: available, not_installed, unsupported_platform, insufficient_memory, or
    dependencies_missing (the mflux or mlx module is not installed; run from the plugin root).
    nano-banana (external/quota ingest via import_texture / import_art) is always available."""
    try:
        return {"backends": backend_status()}
    except TextureGenError as error:
        return _error(error)


@mcp.tool()
def texture_contact_sheet() -> dict[str, Any]:
    """Rebuild the contact sheet at the output root from every texture set, with no texture model
    needed. Returns the page paths, the cell count, and any skipped albedos, or the error
    texture.no_texture_sets when the output root holds no texture sets."""
    try:
        sheet = contact_sheet.build(output_root(os.environ, Path.cwd()), require_sets=True)
    except TextureGenError as error:
        return _error(error)
    return sheet.as_json()


@mcp.tool()
def generate_art(
    kind: str,
    name: str,
    prompt: str,
    seeds: list[int] | None = None,
    backend: str = "flux2-klein-4b",
    aspect: str | None = None,
    resolution: int = 1024,
) -> dict[str, Any]:
    """Start a background art job and return its job_id at once. kind is icon, ui, or painting.
    Each take is written to SourceArt/Art/raw/<kind>/<name>-<seed>.png with no tiling. The job runs
    the seeds that have no take yet; poll get_texture_job(job_id) for progress. Icons and UI art are
    square; a painting takes aspect 16:9 (the default), 3:2, or 1:1. The project style in
    SourceArt/Art/style.json is added to the prompt when present."""
    try:
        kwargs: dict[str, Any] = {
            "kind": kind,
            "name": name,
            "prompt": prompt,
            "backend": backend,
            "aspect": aspect,
            "resolution": resolution,
        }
        if seeds is not None:
            kwargs["seeds"] = list(seeds)
        job_id = jobs.start(art.ArtRequest(**kwargs))
    except TextureGenError as error:
        log.warning("generate_art refused: %s", error.code)
        return _error(error)
    return {"job_id": job_id}


@mcp.tool()
def finish_art(kind: str, name: str, pick: int, width: int | None = None) -> dict[str, Any]:
    """Finish the picked take of a generated art image into game files. icon writes
    game/assets/UI/Icons/<name>.png (512 px) and <name>_small.png (64 px); ui writes
    game/assets/UI/Panels/<name>.png (1024 px); painting writes game/assets/UI/Paintings/<name>.png
    at width (default 1920). Transparent RGBA icon/ui takes use native alpha; opaque takes use
    4-corner flood-fill. Returns the files written, or the error art.take_not_found,
    art.background_not_flat, or art.subject_cropped with nothing written."""
    try:
        return art_finish.finish(
            project_root(os.environ, Path.cwd()), kind, name, pick, width=width
        )
    except TextureGenError as error:
        return _error(error)


@mcp.tool()
def import_texture(
    file: str,
    prompt: str,
    name: str | None = None,
    provider: str = "nano-banana",
    resolution: int = 1024,
    maps: str | None = None,
    ao: bool = False,
) -> dict[str, Any]:
    """Import an external image (e.g. Nano Banana output) into a seamless texture set take.

    Resizes to resolution (power of two, 256-2048), applies fix_seam(), saves
    SourceArt/Textures/Generated/<name>/<provider>_<take>_<resolution>.png with sequential takes,
    derives optional PBR maps (fabric, wood, stone, plastic, metal) and AO, appends to
    textures.json, and rebuilds contact_sheet_NNN.png. Requires no mflux, mlx, or API keys.
    Returns the imported take details or a structured error (texture.input_missing,
    texture.invalid_request).
    """
    try:
        return ingest.import_texture(
            file,
            prompt,
            name=name,
            provider=provider,
            resolution=resolution,
            maps=maps,
            ao=ao,
        )
    except TextureGenError as error:
        return _error(error)


@mcp.tool()
def import_art(
    kind: str,
    name: str,
    prompt: str,
    files: list[str],
    provider: str = "nano-banana",
) -> dict[str, Any]:
    """Stage external 2D art image(s) into SourceArt/Art/raw/<kind>/<name>-<take>.png.

    Assigns sequential take numbers without overwriting existing takes, preserves native RGBA alpha
    when present, appends to <name>.json, and rebuilds <name>_sheet.png. Requires no mflux, mlx, or
    API keys. Returns the staged takes or a structured error (texture.input_missing,
    texture.invalid_request).
    """
    try:
        return ingest.import_art(
            kind,
            name,
            prompt,
            files,
            provider=provider,
        )
    except TextureGenError as error:
        return _error(error)


@mcp.tool()
def generate_texture_gemini(
    prompt: str,
    name: str | None = None,
    resolution: int = 1024,
    maps: str | None = None,
    ao: bool = False,
) -> dict[str, Any]:
    """Generate a seamless texture via Gemini API (gemini-nano-banana-3 on v1beta) and import it.

    Reads GEMINI_API_KEY from env or git-ignored .env (Prepay-capped Ultra credits, no auto-retry).
    Pipes output directly through import_texture for seam repair, sequential takes, PBR maps, and
    contact sheet rebuild. Returns the take details or a structured error (gemini.api_key_missing,
    gemini.credits_depleted, gemini.dependency_missing, texture.invalid_request).
    """
    try:
        return gemini_image.generate_texture_gemini(
            prompt,
            name=name,
            resolution=resolution,
            maps=maps,
            ao=ao,
        )
    except PipelineError as error:
        return _error(error)


@mcp.tool()
def generate_art_gemini(
    kind: str,
    name: str,
    prompt: str,
    count: int = 1,
    aspect: str | None = None,
) -> dict[str, Any]:
    """Generate 2D art take(s) via Gemini API (gemini-nano-banana-3 on v1beta) and stage them.

    Reads GEMINI_API_KEY from env or git-ignored .env (Prepay-capped Ultra credits, no auto-retry).
    Requests a native transparent background for icon and ui (full painterly frame for painting),
    then pipes outputs through import_art. Returns the staged takes or a structured error
    (gemini.api_key_missing, gemini.credits_depleted, gemini.dependency_missing,
    texture.invalid_request).
    """
    try:
        return gemini_image.generate_art_gemini(
            kind,
            name,
            prompt,
            count=count,
            aspect=aspect,
        )
    except PipelineError as error:
        return _error(error)


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    mcp.run()


if __name__ == "__main__":
    main()
