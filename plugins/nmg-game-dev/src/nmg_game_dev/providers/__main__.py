"""CLI: ``python -m nmg_game_dev.providers show|resolve`` (#340)."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from .config import load_providers, resolve_provider
from .errors import ProviderError


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m nmg_game_dev.providers",
        description="Inspect or resolve project provider routing defaults (nmg-providers.json).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    show = sub.add_parser("show", help="Print the merged effective provider config as JSON.")
    show.add_argument(
        "--project",
        type=Path,
        default=None,
        help="Consumer project root (default: PROJECT_DIR, CLAUDE_PROJECT_DIR, or cwd).",
    )

    resolve = sub.add_parser("resolve", help="Resolve the provider for one creative role.")
    resolve.add_argument("--role", required=True, help="Creative role to resolve.")
    resolve.add_argument(
        "--override",
        default=None,
        help="Optional per-request provider override (never modifies config).",
    )
    resolve.add_argument(
        "--project",
        type=Path,
        default=None,
        help="Consumer project root (default: PROJECT_DIR, CLAUDE_PROJECT_DIR, or cwd).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        if args.command == "show":
            payload = load_providers(args.project).as_json()
        else:
            payload = resolve_provider(
                args.role,
                override=args.override,
                project_root=args.project,
            ).as_json()
    except ProviderError as error:
        print(f"ERROR [{error.code}]: {error.message}", file=sys.stderr)
        print(f"Remediation: {error.remediation}", file=sys.stderr)
        return 1
    print(json.dumps(payload, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
