"""CLI entrypoint for ``python -m nmg_game_dev.gemini.audio`` (#342)."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from .audio import (
    MUSIC_OUTPUT_FORMATS,
    ClientFactory,
    generate_music,
    generate_speech,
)
from .errors import GeminiError


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m nmg_game_dev.gemini.audio",
        description="Generate Lyria 4 music or Gemini 3.8 Flash TTS speech via the Gemini API.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    music = sub.add_parser("music", help="Generate one Lyria 4 music track (WAV or MP3).")
    music.add_argument("--prompt", required=True, help="Brief-faithful music prompt.")
    music.add_argument("--model", default=None, help="Lyria model (default: lyria-4).")
    music.add_argument(
        "--vocals",
        action="store_true",
        help="Request vocals (requires --lyrics with user-supplied lyrics).",
    )
    music.add_argument("--lyrics", default=None, help="User-supplied lyrics verbatim.")
    music.add_argument(
        "--format",
        dest="output_format",
        choices=sorted(MUSIC_OUTPUT_FORMATS),
        default="wav",
        help="Output audio format (default: wav).",
    )
    music.add_argument("--output", type=Path, default=None, help="Optional output file path.")
    music.add_argument("--name", default=None, help="Optional PascalCase track name.")
    music.add_argument(
        "--generations-count",
        type=int,
        default=1,
        help="Strictly 1 take per generation call.",
    )
    music.add_argument("--project", type=Path, default=None, help="Consumer project root.")

    speech = sub.add_parser("speech", help="Generate one Gemini TTS speech clip (.wav).")
    speech.add_argument("--text", required=True, help="Dialogue line (inline vocal tags allowed).")
    speech.add_argument(
        "--model",
        default=None,
        help="TTS model (gemini-3.8-flash-tts or gemini-3.8-flash-lite-tts).",
    )
    speech.add_argument("--voice", default=None, help="Optional prebuilt voice name (e.g. Kore).")
    speech.add_argument("--style", default=None, help="Optional sustained delivery style.")
    speech.add_argument("--output", type=Path, default=None, help="Optional output .wav path.")
    speech.add_argument("--name", default=None, help="Optional PascalCase clip name.")
    speech.add_argument(
        "--generations-count",
        type=int,
        default=1,
        help="Strictly 1 take per generation call.",
    )
    speech.add_argument("--project", type=Path, default=None, help="Consumer project root.")
    return parser


def main(
    argv: Sequence[str] | None = None,
    *,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> int:
    """Run ``python -m nmg_game_dev.gemini.audio`` and print JSON on stdout."""
    parser = build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        if args.command == "music":
            result = generate_music(
                args.prompt,
                model=args.model,
                instrumental=not args.vocals,
                lyrics=args.lyrics,
                output_format=args.output_format,
                output=args.output,
                name=args.name,
                generations_count=args.generations_count,
                root=args.project,
                client=client,
                client_factory=client_factory,
            )
        else:
            result = generate_speech(
                args.text,
                model=args.model,
                voice=args.voice,
                style=args.style,
                output=args.output,
                name=args.name,
                generations_count=args.generations_count,
                root=args.project,
                client=client,
                client_factory=client_factory,
            )
    except GeminiError as error:
        print(f"ERROR [{error.code}] {error.message}", file=sys.stderr)
        print(f"Remediation: {error.remediation}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, sort_keys=True))
    return 0
