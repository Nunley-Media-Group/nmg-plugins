"""Closed role-to-provider registry and data models for ``nmg-providers.json`` (#340)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

CONFIG_VERSION: Final[int] = 1
CONFIG_FILENAME: Final[str] = "nmg-providers.json"
LOCAL_CONFIG_FILENAME: Final[str] = "nmg-providers.local.json"

ALLOWED_PROVIDERS: Final[dict[str, tuple[str, ...]]] = {
    "textures": ("nano-banana", "local-mflux", "procedural"),
    "art_2d": ("nano-banana", "local-mflux"),
    "music": ("lyria", "elevenlabs", "none"),
    "sfx": ("elevenlabs", "none"),
    "speech": ("gemini-tts", "elevenlabs", "none"),
    "models_3d": ("blender", "meshy"),
}

ROLES: Final[tuple[str, ...]] = tuple(ALLOWED_PROVIDERS)

DEFAULT_PROVIDERS: Final[dict[str, str]] = {
    "textures": "local-mflux",
    "art_2d": "local-mflux",
    "music": "elevenlabs",
    "sfx": "elevenlabs",
    "speech": "elevenlabs",
    "models_3d": "blender",
}

ALLOWED_OPTIONS: Final[dict[str, dict[str, tuple[str, ...]]]] = {
    "local-mflux": {
        "model": ("flux2-klein-4b", "z-image-turbo"),
    },
    "nano-banana": {
        "mode": ("auto", "antigravity", "gemini-api"),
    },
    "lyria": {
        "model": ("lyria-4",),
    },
    "gemini-tts": {
        "model": ("gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"),
    },
}

FREE_STRING_OPTIONS: Final[dict[str, frozenset[str]]] = {
    "gemini-tts": frozenset({"voice", "style"}),
}

DEFAULT_OPTIONS: Final[dict[str, dict[str, str]]] = {
    "local-mflux": {"model": "flux2-klein-4b"},
    "nano-banana": {"mode": "auto"},
    "lyria": {"model": "lyria-4"},
    "gemini-tts": {"model": "gemini-3.8-flash-tts"},
}

ALLOWED_TOP_KEYS: Final[frozenset[str]] = frozenset({"version", "defaults", "options"})


@dataclass(frozen=True)
class ProviderConfig:
    """Effective merged provider configuration for a consumer project."""

    version: int
    defaults: dict[str, str]
    options: dict[str, dict[str, str]]
    sources: tuple[str, ...] = ()
    role_sources: dict[str, str] | None = None

    def to_file_dict(self) -> dict[str, Any]:
        """Return the canonical JSON structure persisted to ``nmg-providers.json``."""
        return {
            "version": self.version,
            "defaults": {role: self.defaults[role] for role in sorted(self.defaults)},
            "options": {
                provider: {key: opts[key] for key in sorted(opts)}
                for provider, opts in sorted(self.options.items())
            },
        }

    def as_json(self) -> dict[str, Any]:
        """Return the effective provider config payload for CLI and MCP callers."""
        return {
            "version": self.version,
            "defaults": {role: self.defaults[role] for role in ROLES},
            "options": {
                provider: {key: opts[key] for key in sorted(opts)}
                for provider, opts in sorted(self.options.items())
            },
            "allowed": {role: list(ALLOWED_PROVIDERS[role]) for role in ROLES},
            "sources": list(self.sources),
        }


@dataclass(frozen=True)
class ResolvedProvider:
    """Result of resolving a single creative role with an optional per-request override."""

    role: str
    provider: str
    default: str
    overridden: bool
    source: str
    options: dict[str, str]

    def as_json(self) -> dict[str, Any]:
        return {
            "role": self.role,
            "provider": self.provider,
            "default": self.default,
            "overridden": self.overridden,
            "source": self.source,
            "options": dict(self.options),
            "allowed": list(ALLOWED_PROVIDERS[self.role]),
        }
