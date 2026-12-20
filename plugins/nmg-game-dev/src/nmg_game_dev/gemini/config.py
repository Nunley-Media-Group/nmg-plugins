"""Gemini API key resolution, redaction, and quota-stop helpers (#340).

Mirrors ``src/nmg_game_dev/meshy/config.py``: reads ``GEMINI_API_KEY`` from process env or the
git-ignored ``<project>/.env`` file, never writes any file, and never echoes the key in messages.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path
from typing import Final

from nmg_game_dev.meshy.config import DOTENV_NAME, REDACTED, project_root, read_dotenv

from .errors import GeminiError, api_key_missing_error

KEY_NAME: Final = "GEMINI_API_KEY"
_DEPLETED_MARKERS: Final[tuple[str, ...]] = (
    "429",
    "resource_exhausted",
    "quota",
    "credit",
    "rate limit",
)


def api_key(env: Mapping[str, str] | None = None, cwd: Path | None = None) -> str:
    """Return ``GEMINI_API_KEY`` from ``env`` or ``<project>/.env``, else raise ``GeminiError``."""
    environment = os.environ if env is None else env
    key = environment.get(KEY_NAME, "").strip()
    if key:
        return key
    root = project_root(environment, cwd or Path.cwd())
    key = read_dotenv(root / DOTENV_NAME).get(KEY_NAME, "").strip()
    if key:
        return key
    raise api_key_missing_error()


def has_api_key(env: Mapping[str, str] | None = None, cwd: Path | None = None) -> bool:
    """Return True when a non-empty ``GEMINI_API_KEY`` is configured."""
    try:
        api_key(env=env, cwd=cwd)
    except GeminiError:
        return False
    return True


def redact(text: str, key: str) -> str:
    """Replace every occurrence of ``key`` in ``text`` with ``***``."""
    return text.replace(key, REDACTED) if key else text


def is_credits_depleted(exc: BaseException) -> bool:
    """Return True when ``exc`` indicates HTTP 429 / exhausted Prepay credits."""
    code = getattr(exc, "code", None)
    if code == 429:
        return True
    status_code = getattr(exc, "status_code", None)
    if status_code == 429:
        return True
    lowered = str(exc).lower()
    return any(marker in lowered for marker in _DEPLETED_MARKERS)


__all__ = [
    "DOTENV_NAME",
    "KEY_NAME",
    "REDACTED",
    "api_key",
    "has_api_key",
    "is_credits_depleted",
    "project_root",
    "redact",
]
