"""The ``gitignore_env`` onboarding step: keep ``.env``, local provider overrides, Godot's cache,
and finalize records out of git (#98, #249, #247, #340).

Onboarding never creates or writes ``.env``; the optional Meshy key is the developer's to add. This
step appends ``.env``, ``.env.local``, ``nmg-providers.local.json``, ``<game>/.godot/`` (Godot's
import cache), and ``.nmg/`` (the per-asset finalize records and logs, #247) to the consumer
``.gitignore``, creating that file when it is missing. An existing line with or without a leading
``/`` (and, for the cache and the records, with or without the trailing ``/``) counts as present,
so a rerun adds nothing.
"""

from __future__ import annotations

from pathlib import Path
from typing import Final

from nmg_game_dev.onboard.report import StepResult

ENV_LINE: Final = ".env"
ENV_LOCAL_LINE: Final = ".env.local"
PROVIDERS_LOCAL_LINE: Final = "nmg-providers.local.json"
RECORDS_LINE: Final = ".nmg/"


def _variants(line: str) -> set[str]:
    bare = line.rstrip("/")
    return {line, f"/{line}", bare, f"/{bare}"} if line.endswith("/") else {line, f"/{line}"}


def ensure_gitignore_env(name: str, path: Path, *, game_dir: str = "game") -> StepResult:
    """Ensure ``.gitignore`` ignores ``.env``, ``.env.local``, ``nmg-providers.local.json``,
    ``<game_dir>/.godot/``, and ``.nmg/``.

    Return ``installed`` when a line was appended, or ``unchanged`` when all are present.
    """
    text = path.read_text(encoding="utf-8") if path.is_file() else ""
    present = {line.strip() for line in text.splitlines()}
    wanted = [
        ENV_LINE,
        ENV_LOCAL_LINE,
        PROVIDERS_LOCAL_LINE,
        f"{game_dir.rstrip('/')}/.godot/",
        RECORDS_LINE,
    ]
    missing = [line for line in wanted if not (_variants(line) & present)]
    if not missing:
        return StepResult(name, "unchanged", f"{path.name} already ignores {', '.join(wanted)}")
    separator = "" if not text or text.endswith("\n") else "\n"
    added = "".join(line + "\n" for line in missing)
    path.write_text(f"{text}{separator}{added}", encoding="utf-8")
    return StepResult(name, "installed", f"added {', '.join(missing)} to {path.name}")
