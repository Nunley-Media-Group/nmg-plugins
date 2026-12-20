"""Shared Gemini API key loading, redaction, and error helpers (#340, #341, #342)."""

from __future__ import annotations

from .config import (
    DOTENV_NAME,
    KEY_NAME,
    REDACTED,
    api_key,
    has_api_key,
    is_credits_depleted,
    project_root,
    redact,
)
from .errors import (
    PREPAY_SETUP_REMEDIATION,
    GeminiError,
    api_key_missing_error,
    credits_depleted_error,
)

__all__ = [
    "DOTENV_NAME",
    "KEY_NAME",
    "PREPAY_SETUP_REMEDIATION",
    "REDACTED",
    "GeminiError",
    "api_key",
    "api_key_missing_error",
    "credits_depleted_error",
    "has_api_key",
    "is_credits_depleted",
    "project_root",
    "redact",
]
