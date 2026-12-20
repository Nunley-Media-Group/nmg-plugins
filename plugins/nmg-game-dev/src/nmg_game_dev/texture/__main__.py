"""CLI: ``python -m nmg_game_dev.texture`` with ``generate``, ``art``, ``art-finish``, ``status``,
``seamless``, ``sheet``, ``run-job``, or ``run-queue``.

``generate`` runs synchronously and prints the JSON result. ``generate --batch FILE`` runs a JSON
array of requests in one run and prints ``{"results": [...]}`` (#143 FR7). ``art`` generates 2D
game art (icon, ui, or painting) untiled into ``SourceArt/Art/raw/<kind>/``, skipping seeds that
already have a take, and prints the ``ArtResult`` JSON (#253). ``art-finish`` cuts a picked take
out into game files and prints the files written (#253). ``status`` prints the
availability of each backend. ``seamless`` makes an existing PNG tile (#147, #238): a PNG that
already passes the seam rule is written unchanged, a narrowly failing one gets an edge-band repair,
and a non-tiling one is cross-faded with ``make_seamless`` and then edge-banded (``fix_seam``). The
result always passes and its wrap never gets worse. It is written in place or to ``--out``, and the
command prints ``{"path", "seamless"}``. ``sheet`` rebuilds the root
contact sheet from the texture sets and prints ``{"pages", "cells", "skipped"}`` (#152). ``run-job``
runs one job without the queue, and ``run-queue`` is the internal entry the queue runner runs. On
``TextureGenError`` the CLI prints
``ERROR [<code>]: …`` and ``Remediation: …`` to stderr and exits 1. Argument errors exit 2.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image as PILImage

from nmg_game_dev.gemini import GeminiError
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
from nmg_game_dev.texture.paths import output_root, project_root
from nmg_game_dev.texture.seamless import fix_seam, is_seamless

_SEAMLESS_MODES = ("L", "RGB", "RGBA")


def _maps_from_args(args: argparse.Namespace) -> str | tuple[float, float] | None:
    maps_arg: str | None = args.maps
    if args.roughness is None and args.metallic is None:
        return maps_arg
    if args.roughness is None or args.metallic is None:
        raise TextureGenError(
            "texture.invalid_request",
            "Explicit maps need both --roughness and --metallic.",
            "Pass --roughness R and --metallic M together, or use --maps with a preset.",
        )
    if args.maps is not None:
        raise TextureGenError(
            "texture.invalid_request",
            "Pass either --maps or --roughness/--metallic, not both.",
            "Remove one of the two map options.",
        )
    return (args.roughness, args.metallic)


def _make_seamless_file(source: Path, out: Path | None) -> dict[str, Any]:
    """Repair a PNG's wrap seams with ``fix_seam``, write it in place or to ``out``, and report the
    seam check."""
    try:
        with PILImage.open(source) as opened:
            mode = opened.mode if opened.mode in _SEAMLESS_MODES else "RGB"
            image = np.asarray(opened.convert(mode))
    except OSError as error:
        raise TextureGenError(
            "texture.input_missing",
            f"Cannot read the texture at {source}: {error.strerror or error}.",
            "Pass the path of an existing PNG texture.",
        ) from error
    result = fix_seam(image)
    target = out if out is not None else source
    target.parent.mkdir(parents=True, exist_ok=True)
    PILImage.fromarray(result).save(target)
    return {"path": str(target), "seamless": is_seamless(result)}


def _generate_request(args: argparse.Namespace) -> generate.TextureRequest:
    kwargs: dict[str, Any] = {
        "prompt": args.prompt,
        "backend": args.backend,
        "resolution": args.resolution,
        "name": args.name,
        "maps": _maps_from_args(args),
        "ao": args.ao,
        "style_suffix": args.style_suffix,
    }
    if args.seeds:
        kwargs["seeds"] = list(args.seeds)
    return generate.TextureRequest(**kwargs)


def _seeds_from_text(text: str) -> list[int]:
    """Parse ``--seeds 1,2,3``. Anything that is not a comma-separated integer is refused."""
    try:
        return [int(part) for part in text.split(",") if part.strip()]
    except ValueError as error:
        raise TextureGenError(
            "texture.invalid_request",
            f"--seeds {text!r} is not a comma-separated list of integers.",
            "Pass seeds such as --seeds 1,2,3.",
        ) from error


def _art_request(args: argparse.Namespace) -> art.ArtRequest:
    kwargs: dict[str, Any] = {
        "kind": args.kind,
        "name": args.name,
        "prompt": args.prompt,
        "backend": args.backend,
        "aspect": args.aspect,
        "resolution": args.resolution,
    }
    if args.seeds is not None:
        kwargs["seeds"] = _seeds_from_text(args.seeds)
    return art.ArtRequest(**kwargs)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m nmg_game_dev.texture",
        description="Generate seamless albedo textures locally and derive PBR maps.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser("generate", help="Generate textures and wait for the JSON result.")
    source = gen.add_mutually_exclusive_group(required=True)
    source.add_argument("--prompt", default=None, help="What the texture shows.")
    source.add_argument(
        "--batch",
        type=Path,
        default=None,
        metavar="FILE",
        help=(
            "A JSON array of request objects, all generated in one run. Each object takes the "
            "request fields, so the single-request options above are not used with --batch."
        ),
    )
    gen.add_argument(
        "--backend",
        default=generate.DEFAULT_BACKEND,
        help="z-image-turbo, flux2-klein-4b, or both (default: flux2-klein-4b).",
    )
    gen.add_argument(
        "--seed",
        dest="seeds",
        type=int,
        action="append",
        help="A seed; repeat for several images. Default: one random seed.",
    )
    gen.add_argument(
        "--resolution", type=int, default=1024, help="Square size in pixels (default 1024)."
    )
    gen.add_argument(
        "--name", default=None, help="Output folder name. Default: a slug of the prompt."
    )
    gen.add_argument(
        "--maps", default=None, help="Material preset: fabric, wood, stone, plastic, metal."
    )
    gen.add_argument("--roughness", type=float, default=None, help="Explicit roughness, 0 to 1.")
    gen.add_argument("--metallic", type=float, default=None, help="Explicit metallic, 0 to 1.")
    gen.add_argument("--ao", action="store_true", help="Also derive an AO map (needs --maps).")
    gen.add_argument(
        "--style-suffix",
        default=generate.STYLE_SUFFIX,
        help="Text appended to every prompt.",
    )

    art_cmd = sub.add_parser(
        "art",
        help="Generate untiled 2D art (icon, ui, painting) as raw takes and print the result.",
    )
    art_cmd.add_argument("--kind", required=True, choices=sorted(art.KINDS), help="Art kind.")
    art_cmd.add_argument(
        "--name", required=True, help="PascalCase name, such as HealthPotion. Names the takes."
    )
    art_cmd.add_argument("--prompt", required=True, help="What the art shows.")
    art_cmd.add_argument(
        "--seeds",
        default=None,
        help="Comma-separated seeds, such as 1,2,3. Default: one random seed.",
    )
    art_cmd.add_argument(
        "--backend",
        default=art.DEFAULT_BACKEND,
        help="z-image-turbo or flux2-klein-4b (default: flux2-klein-4b).",
    )
    art_cmd.add_argument(
        "--aspect",
        default=None,
        help="16:9, 3:2, or 1:1 for painting (default 16:9); icon and ui are 1:1.",
    )
    art_cmd.add_argument(
        "--resolution", type=int, default=1024, help="Long side in pixels (default 1024)."
    )

    finish_cmd = sub.add_parser(
        "art-finish",
        help="Cut a picked art take out into game files (icons, UI panels, paintings).",
    )
    finish_cmd.add_argument("--kind", required=True, choices=sorted(art_finish.DEST))
    finish_cmd.add_argument(
        "--name", required=True, help="The name the takes were generated under."
    )
    finish_cmd.add_argument("--pick", required=True, type=int, help="The seed of the chosen take.")
    finish_cmd.add_argument(
        "--width",
        type=int,
        default=None,
        help="Painting width in pixels (default 1920); painting only.",
    )

    imp_tex = sub.add_parser(
        "import-texture",
        help="Import an external image (e.g. Nano Banana) as a seamless texture set take.",
    )
    imp_tex.add_argument("--file", required=True, type=Path, help="Input image path.")
    imp_tex.add_argument("--prompt", required=True, help="Prompt used to create the texture.")
    imp_tex.add_argument("--name", default=None, help="Output folder name (default: prompt slug).")
    imp_tex.add_argument(
        "--provider",
        default=ingest.DEFAULT_IMPORT_PROVIDER,
        help="Provider slug recorded in textures.json (default: nano-banana).",
    )
    imp_tex.add_argument(
        "--resolution",
        type=int,
        default=1024,
        help="Power-of-two square size in pixels, 256-2048 (default 1024).",
    )
    imp_tex.add_argument(
        "--maps", default=None, help="Material preset: fabric, wood, stone, plastic, metal."
    )
    imp_tex.add_argument("--roughness", type=float, default=None, help="Explicit roughness, 0-1.")
    imp_tex.add_argument("--metallic", type=float, default=None, help="Explicit metallic, 0-1.")
    imp_tex.add_argument("--ao", action="store_true", help="Also derive an AO map (needs --maps).")

    imp_art = sub.add_parser(
        "art-import",
        help="Stage external 2D art image(s) into SourceArt/Art/raw/<kind>/ as sequential takes.",
    )
    imp_art.add_argument("--kind", required=True, choices=sorted(art.KINDS), help="Art kind.")
    imp_art.add_argument("--name", required=True, help="PascalCase art identifier.")
    imp_art.add_argument("--prompt", required=True, help="Prompt used to create the art.")
    imp_art.add_argument(
        "--files", required=True, nargs="+", type=Path, help="Input image path(s)."
    )
    imp_art.add_argument(
        "--provider",
        default=ingest.DEFAULT_IMPORT_PROVIDER,
        help="Provider slug recorded in <Name>.json (default: nano-banana).",
    )

    gem_tex = sub.add_parser(
        "gemini-texture",
        help="Generate a seamless texture via Gemini API (gemini-nano-banana-3) and import it.",
    )
    gem_tex.add_argument("--prompt", required=True, help="What the texture shows.")
    gem_tex.add_argument("--name", default=None, help="Output folder name (default: prompt slug).")
    gem_tex.add_argument(
        "--resolution",
        type=int,
        default=1024,
        help="Power-of-two square size in pixels, 256-2048 (default 1024).",
    )
    gem_tex.add_argument(
        "--maps", default=None, help="Material preset: fabric, wood, stone, plastic, metal."
    )
    gem_tex.add_argument("--roughness", type=float, default=None, help="Explicit roughness, 0-1.")
    gem_tex.add_argument("--metallic", type=float, default=None, help="Explicit metallic, 0-1.")
    gem_tex.add_argument("--ao", action="store_true", help="Also derive an AO map (needs --maps).")
    gem_tex.add_argument(
        "--model",
        default=gemini_image.GEMINI_IMAGE_MODEL,
        help="Gemini image model (default: gemini-nano-banana-3).",
    )

    gem_art = sub.add_parser(
        "gemini-art",
        help="Generate 2D art take(s) via Gemini API (gemini-nano-banana-3) and stage them.",
    )
    gem_art.add_argument("--kind", required=True, choices=sorted(art.KINDS), help="Art kind.")
    gem_art.add_argument("--name", required=True, help="PascalCase art identifier.")
    gem_art.add_argument("--prompt", required=True, help="What the art shows.")
    gem_art.add_argument(
        "--count", type=int, default=1, help="Number of takes to generate (1-8, default 1)."
    )
    gem_art.add_argument(
        "--aspect",
        default=None,
        help="16:9, 3:2, or 1:1 for painting (default 16:9); icon and ui are 1:1.",
    )
    gem_art.add_argument(
        "--model",
        default=gemini_image.GEMINI_IMAGE_MODEL,
        help="Gemini image model (default: gemini-nano-banana-3).",
    )

    sub.add_parser("status", help="Print the availability of each backend.")

    tile = sub.add_parser(
        "seamless",
        help=(
            "Make an existing PNG tile: leave a passing PNG unchanged, otherwise repair its wrap "
            "seams so it passes. Writes in place or to --out."
        ),
    )
    tile.add_argument("png", type=Path, help="The PNG texture to make seamless.")
    tile.add_argument(
        "--out", type=Path, default=None, help="Write here instead of over the input PNG."
    )

    sheet_cmd = sub.add_parser(
        "sheet",
        help="Rebuild contact_sheet_NNN.png at the output root from every texture set.",
    )
    sheet_cmd.add_argument(
        "--root",
        type=Path,
        default=None,
        help="Output root holding the texture sets. Default: the project's output folder.",
    )

    run_job = sub.add_parser("run-job", help="Internal: run a started job to completion.")
    run_job.add_argument("job_dir", type=Path)

    run_queue = sub.add_parser("run-queue", help="Internal: drain the texture job queue.")
    run_queue.add_argument("jobs_root", type=Path)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        if args.command == "generate" and args.batch is not None:
            batch = generate.run_batch(generate.load_batch_file(args.batch))
            print(json.dumps(batch.as_json(), indent=2, sort_keys=True))
        elif args.command == "generate":
            result = generate.run(_generate_request(args))
            print(json.dumps(result.as_json(), indent=2, sort_keys=True))
        elif args.command == "art":
            art_result = art.run(_art_request(args))
            print(json.dumps(art_result.as_json(), indent=2, sort_keys=True))
        elif args.command == "art-finish":
            root = project_root(os.environ, Path.cwd())
            finished = art_finish.finish(root, args.kind, args.name, args.pick, width=args.width)
            print(json.dumps(finished, indent=2, sort_keys=True))
        elif args.command == "import-texture":
            imported = ingest.import_texture(
                args.file,
                args.prompt,
                name=args.name,
                provider=args.provider,
                resolution=args.resolution,
                maps=_maps_from_args(args),
                ao=args.ao,
            )
            print(json.dumps(imported, indent=2, sort_keys=True))
        elif args.command == "art-import":
            staged = ingest.import_art(
                args.kind,
                args.name,
                args.prompt,
                args.files,
                provider=args.provider,
            )
            print(json.dumps(staged, indent=2, sort_keys=True))
        elif args.command == "gemini-texture":
            generated = gemini_image.generate_texture_gemini(
                args.prompt,
                name=args.name,
                resolution=args.resolution,
                maps=_maps_from_args(args),
                ao=args.ao,
                model=args.model,
            )
            print(json.dumps(generated, indent=2, sort_keys=True))
        elif args.command == "gemini-art":
            generated_art = gemini_image.generate_art_gemini(
                args.kind,
                args.name,
                args.prompt,
                count=args.count,
                aspect=args.aspect,
                model=args.model,
            )
            print(json.dumps(generated_art, indent=2, sort_keys=True))
        elif args.command == "run-queue":
            jobs.run_queue(args.jobs_root)
        elif args.command == "status":
            print(json.dumps(generate.backend_status(), indent=2, sort_keys=True))
        elif args.command == "seamless":
            print(json.dumps(_make_seamless_file(args.png, args.out), indent=2, sort_keys=True))
        elif args.command == "sheet":
            root = args.root if args.root is not None else output_root(os.environ, Path.cwd())
            sheet = contact_sheet.build(root, require_sets=True)
            print(json.dumps(sheet.as_json(), indent=2, sort_keys=True))
        else:
            final = jobs.run_job(args.job_dir)
            print(json.dumps(final, indent=2, sort_keys=True))
    except (TextureGenError, GeminiError) as error:
        print(f"ERROR [{error.code}]: {error.message}", file=sys.stderr)
        print(f"Remediation: {error.remediation}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
