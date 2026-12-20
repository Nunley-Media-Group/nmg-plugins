"""Structured errors raised by shared Gemini API callers (#340, #341, #342)."""

from __future__ import annotations

from typing import Final

from nmg_game_dev.pipeline.errors import PipelineError

PREPAY_SETUP_REMEDIATION: Final = (
    "In Google AI Studio, claim your monthly Google AI Ultra credits and enable Prepay with "
    "Auto-Reload OFF (Paid-Tier privacy, $0 overage cap). Add GEMINI_API_KEY=<key> to the "
    "project's git-ignored .env file (or export GEMINI_API_KEY), then retry. Never commit keys "
    "and never use GEMINI_API_KEY for coding-agent LLM chat."
)


class GeminiError(PipelineError):
    """A Gemini API configuration or call error carrying ``code`` and ``remediation``."""

    def __init__(
        self,
        code: str,
        message: str,
        remediation: str,
        stage: str = "gemini",
    ) -> None:
        super().__init__(code=code, message=message, remediation=remediation, stage=stage)


def api_key_missing_error() -> GeminiError:
    """Return the structured error raised when ``GEMINI_API_KEY`` is unset."""
    return GeminiError(
        code="gemini.api_key_missing",
        message="No GEMINI_API_KEY is set in the environment or in the project .env file.",
        remediation=PREPAY_SETUP_REMEDIATION,
    )


def credits_depleted_error(detail: str | None = None) -> GeminiError:
    """Return the structured hard-stop error for HTTP 429 / depleted Prepay credits."""
    base = (
        "Gemini API returned HTTP 429 / depleted Prepay credits. Stopping without auto-retry "
        "to keep overage at $0."
    )
    message = f"{base} ({detail})" if detail else base
    return GeminiError(
        code="gemini.credits_depleted",
        message=message,
        remediation=(
            "Check your Prepay balance in Google AI Studio (keep Auto-Reload OFF if you want a "
            "hard $0 cap), wait for monthly Ultra credits to reset, or override this request to "
            "another provider (such as local-mflux, antigravity, or elevenlabs)."
        ),
    )
