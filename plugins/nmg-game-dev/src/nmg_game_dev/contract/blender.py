"""Blender resolution and headless launch for the contract CLI.

Delegates resolution to ``nmg_game_dev.pipeline.blender_proc.resolve_blender`` so the contract
and finalize CLIs share the same order: process env ``BLENDER_BIN``, process env ``BLENDER_APP``,
``<project>/.claude/settings.local.json`` ``env.BLENDER_BIN`` / ``env.BLENDER_APP``, the
documented ``/Applications/Blender.app`` default, then ``blender`` on ``PATH``.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Final

from nmg_game_dev.pipeline.blender_proc import (
    blender_subprocess_env,
)
from nmg_game_dev.pipeline.blender_proc import (
    resolve_blender as _resolve_blender,
)
from nmg_game_dev.pipeline.errors import PipelineError

REPO_ROOT: Final = Path(__file__).resolve().parents[3]
ENTRY_SCRIPT: Path = REPO_ROOT / "scripts" / "blender" / "contract_entry.py"
DEFAULT_BLENDER_APP: Path = Path("/Applications/Blender.app")

_STDERR_TAIL_LINES: Final = 12


def resolve_blender() -> Path:
    """Return the Blender executable, or raise ``contract.blender_not_found`` with the tries."""
    return _resolve_blender(
        error_code="contract.blender_not_found",
        stage="contract",
        default_app=DEFAULT_BLENDER_APP,
    )


def run_blender(
    blender: Path,
    subcommand: str,
    args: list[str],
    *,
    factory_startup: bool,
) -> subprocess.CompletedProcess[str]:
    """Run contract_entry.py headless with the subcommand and args; return the completed process.

    The process exit code is not interpreted here: callers decide success from the report file.
    """
    if not ENTRY_SCRIPT.is_file():
        raise PipelineError(
            code="contract.entry_missing",
            message=f"The Blender contract entry script is missing: {ENTRY_SCRIPT}",
            remediation="Run the contract CLI from a checkout of nmg-game-dev that contains "
            "scripts/blender/contract_entry.py.",
            stage="contract",
        )
    command = [str(blender), "--background"]
    if factory_startup:
        command.append("--factory-startup")
    command.extend(["--python", str(ENTRY_SCRIPT), "--", subcommand, *args])
    try:
        return subprocess.run(
            command,
            capture_output=True,
            text=True,
            check=False,
            env=blender_subprocess_env(),
        )
    except OSError as error:
        raise PipelineError(
            code="contract.blender_failed",
            message=f"Blender could not be started: {blender} ({error}).",
            remediation="Check that the Blender executable runs, then rerun.",
            stage="contract",
        ) from error


def stderr_tail(result: subprocess.CompletedProcess[str]) -> str:
    """Return the last lines of Blender's stderr, falling back to stdout when stderr is empty."""
    source = result.stderr or result.stdout or ""
    lines = [line for line in source.splitlines() if line.strip()]
    return "\n".join(lines[-_STDERR_TAIL_LINES:]) or "(Blender printed no output)"
