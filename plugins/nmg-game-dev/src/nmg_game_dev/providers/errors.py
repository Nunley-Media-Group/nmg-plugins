"""Structured errors raised by project provider routing (#340)."""

from __future__ import annotations

from nmg_game_dev.pipeline.errors import PipelineError


class ProviderError(PipelineError):
    """A provider config or routing error carrying ``code`` and ``remediation``."""

    def __init__(self, code: str, message: str, remediation: str, stage: str = "providers") -> None:
        super().__init__(code=code, message=message, remediation=remediation, stage=stage)
