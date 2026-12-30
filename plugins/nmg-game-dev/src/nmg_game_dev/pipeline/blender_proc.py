"""Headless Blender runner for finalize steps (#69).

Every Blender step runs in its own ``blender --background`` process, so a crash loses only that step
and never touches the open session.  The process writes ``<job_dir>/<step>.json``, the envelope that
``steps.envelope_outputs`` reads, and for mutating steps ``<job_dir>/<step>.blend``.  It prints
``NMG_PROGRESS {json}`` lines, which are forwarded to the caller.  Its full output goes to
``<job_dir>/blender-<step>.log``.  A process that exits without writing its envelope is a crash.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Final, Protocol

from nmg_game_dev.design.paths import project_root

from .errors import PipelineError

ProgressCallback = Callable[[dict[str, Any]], None]

REPO_ROOT: Final = Path(__file__).resolve().parents[3]
ENTRY_SCRIPT: Final = REPO_ROOT / "scripts" / "blender" / "finalize_entry.py"
DEFAULT_BLENDER_APP: Final = Path("/Applications/Blender.app")
_BINARY_RELATIVE: Final = Path("Contents") / "MacOS" / "Blender"
_SETTINGS_LOCAL: Final = Path(".claude") / "settings.local.json"
_PROGRESS_PREFIX: Final = "NMG_PROGRESS "


class StepRunner(Protocol):
    """Runs Blender steps and content hashing.  Tests substitute an in-process fake."""

    def run_step(
        self,
        step: str,
        *,
        job_dir: Path,
        in_blend: Path | None,
        inputs: Mapping[str, Any] | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        """Run one step and return its envelope."""
        ...

    def hash(self, *, job_dir: Path, in_blend: Path) -> str:
        """Return ``finalize_core.content_hash`` for the collection in ``in_blend``."""
        ...


def _read_settings_env(path: Path) -> dict[str, str]:
    """Read string entries from ``env`` in ``.claude/settings.local.json``; skip if unreadable."""
    if not path.is_file():
        return {}
    try:
        data: Any = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    env = data.get("env")
    if not isinstance(env, dict):
        return {}
    return {k: v for k, v in env.items() if isinstance(k, str) and isinstance(v, str)}


def _check_source_env(
    env: Mapping[str, str],
    *,
    label_prefix: str,
    tried: list[str],
) -> Path | None:
    """Try ``BLENDER_BIN`` then ``BLENDER_APP`` from one environment mapping."""
    override = env.get("BLENDER_BIN", "")
    if override:
        candidate = Path(override)
        if _is_executable(candidate):
            return candidate
        tried.append(f"{label_prefix}BLENDER_BIN={override}")

    app = env.get("BLENDER_APP", "")
    if app:
        candidate = Path(app) / _BINARY_RELATIVE
        if _is_executable(candidate):
            return candidate
        tried.append(f"{label_prefix}{candidate}")
    return None


def resolve_blender(
    *,
    error_code: str = "finalize.blender_not_found",
    stage: str = "finalize",
    default_app: Path | None = None,
) -> Path:
    """Return the Blender executable.

    Resolution order: process env ``BLENDER_BIN``, process env ``BLENDER_APP``,
    ``<project>/.claude/settings.local.json`` ``env.BLENDER_BIN``, settings-file
    ``env.BLENDER_APP``, ``/Applications/Blender.app``, then ``blender`` on ``PATH``.
    Raises ``PipelineError`` with ``error_code`` when none is executable.
    """
    tried: list[str] = []

    found = _check_source_env(os.environ, label_prefix="", tried=tried)
    if found is not None:
        return found

    settings_path = project_root() / _SETTINGS_LOCAL
    settings_env = _read_settings_env(settings_path)
    before_settings = len(tried)
    found = _check_source_env(settings_env, label_prefix=f"{settings_path} ", tried=tried)
    if found is not None:
        return found
    if len(tried) == before_settings:
        tried.append(str(settings_path))

    bundle = DEFAULT_BLENDER_APP if default_app is None else default_app
    default_binary = bundle / _BINARY_RELATIVE
    if _is_executable(default_binary):
        return default_binary
    tried.append(str(default_binary))

    path_binary = shutil.which("blender")
    if path_binary and _is_executable(Path(path_binary)):
        return Path(path_binary)
    tried.append(f"PATH ({path_binary})" if path_binary else "blender on PATH")

    raise PipelineError(
        code=error_code,
        message=f"Blender was not found. Tried: {', '.join(tried)}.",
        remediation=(
            "Set BLENDER_BIN to the Blender executable or BLENDER_APP to the Blender.app bundle "
            "in the environment or in the project's .claude/settings.local.json env block, "
            "then rerun."
        ),
        stage=stage,
    )


def blender_subprocess_env(env: Mapping[str, str] | None = None) -> dict[str, str]:
    """Return a clean environment for spawning Blender.

    On Linux, drops ``VIRTUAL_ENV``, ``PYTHONHOME``, ``PYTHONPATH``, and ``PATH`` entries whose
    parent holds ``pyvenv.cfg`` so a system-Python Blender keeps its own ``site-packages``.
    """
    merged = dict(os.environ if env is None else env)
    if sys.platform != "linux":
        return merged
    for key in ("VIRTUAL_ENV", "PYTHONHOME", "PYTHONPATH"):
        merged.pop(key, None)
    raw_path = merged.get("PATH", "")
    if raw_path:
        entries = [
            entry
            for entry in raw_path.split(os.pathsep)
            if entry and not (Path(entry).parent / "pyvenv.cfg").is_file()
        ]
        merged["PATH"] = os.pathsep.join(entries)
    return merged


class SubprocessStepRunner:
    """Runs each step in a headless Blender process.

    Parameters:
        blender: Explicit executable.  ``None`` resolves it from the environment on first use.
    """

    def __init__(self, blender: Path | None = None) -> None:
        self._blender = blender

    def _binary(self) -> Path:
        if self._blender is None:
            self._blender = resolve_blender()
        return self._blender

    def run_step(
        self,
        step: str,
        *,
        job_dir: Path,
        in_blend: Path | None,
        inputs: Mapping[str, Any] | None = None,
        on_progress: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        """Run ``step`` headless and return its envelope.  Raises ``finalize.job_crashed``."""
        envelope_path = job_dir / f"{step}.json"
        envelope_path.unlink(missing_ok=True)

        args = [step, "--job-dir", str(job_dir)]
        if inputs is not None:
            inputs_path = job_dir / f"{step}.inputs.json"
            inputs_path.write_text(json.dumps(inputs, indent=2, sort_keys=True), encoding="utf-8")
            args += ["--inputs", str(inputs_path)]

        command = [str(self._binary()), "--background"]
        if step == "reimport":
            command.append("--factory-startup")
        if in_blend is not None:
            command.append(str(in_blend))
        command += ["--python", str(ENTRY_SCRIPT), "--", *args]

        log_path = job_dir / f"blender-{step}.log"
        with log_path.open("w", encoding="utf-8") as log:
            process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=blender_subprocess_env(),
            )
            assert process.stdout is not None
            for line in process.stdout:
                log.write(line)
                event = _progress_event(line)
                if event is not None and on_progress is not None:
                    on_progress(event)
            exit_code = process.wait()

        if not envelope_path.is_file():
            raise PipelineError(
                code="finalize.job_crashed",
                message=f"The Blender {step} step exited with code {exit_code} before writing "
                "its result",
                remediation=f"Read {log_path} for the Blender output, then rerun the step.",
                stage=step,
            )
        loaded: dict[str, Any] = json.loads(envelope_path.read_text(encoding="utf-8"))
        return loaded

    def hash(self, *, job_dir: Path, in_blend: Path) -> str:
        """Return the collection content hash for ``in_blend``, computed headless."""
        hash_path = job_dir / "hash.json"
        hash_path.unlink(missing_ok=True)
        command = [
            str(self._binary()),
            "--background",
            str(in_blend),
            "--python",
            str(ENTRY_SCRIPT),
            "--",
            "hash",
            "--job-dir",
            str(job_dir),
        ]
        log_path = job_dir / "blender-hash.log"
        with log_path.open("w", encoding="utf-8") as log:
            exit_code = subprocess.run(
                command,
                stdout=log,
                stderr=subprocess.STDOUT,
                check=False,
                env=blender_subprocess_env(),
            ).returncode
        if not hash_path.is_file():
            raise PipelineError(
                code="finalize.job_crashed",
                message=f"The Blender hash pass exited with code {exit_code} before writing "
                "its result",
                remediation=f"Read {log_path} for the Blender output, then rerun.",
                stage="finalize",
            )
        data = json.loads(hash_path.read_text(encoding="utf-8"))
        error = data.get("error") if isinstance(data, dict) else None
        if isinstance(error, dict):
            raise PipelineError(
                code=str(error.get("code", "finalize.hash_failed")),
                message=str(error.get("message", "The content hash failed")),
                remediation=str(error.get("remediation", f"Read {log_path} and rerun.")),
                stage="finalize",
            )
        value = data.get("hash") if isinstance(data, dict) else None
        if not isinstance(value, str) or not value:
            raise PipelineError(
                code="finalize.bad_envelope",
                message="The Blender hash pass wrote no hash",
                remediation=f"Read {log_path} and rerun.",
                stage="finalize",
            )
        return value


def _progress_event(line: str) -> dict[str, Any] | None:
    if not line.startswith(_PROGRESS_PREFIX):
        return None
    try:
        event = json.loads(line[len(_PROGRESS_PREFIX) :])
    except json.JSONDecodeError:
        return None
    return event if isinstance(event, dict) else None


def _is_executable(path: Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)
