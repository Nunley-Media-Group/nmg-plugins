"""Project provider routing configuration (``nmg-providers.json``) (#340)."""

from __future__ import annotations

from .config import (
    default_providers_path,
    format_providers_json,
    load_providers,
    parse_providers_input,
    resolve_provider,
    save_providers,
    validate_providers_dict,
)
from .errors import ProviderError
from .registry import (
    ALLOWED_OPTIONS,
    ALLOWED_PROVIDERS,
    CONFIG_FILENAME,
    CONFIG_VERSION,
    DEFAULT_OPTIONS,
    DEFAULT_PROVIDERS,
    FREE_STRING_OPTIONS,
    LOCAL_CONFIG_FILENAME,
    ROLES,
    ProviderConfig,
    ResolvedProvider,
)

__all__ = [
    "ALLOWED_OPTIONS",
    "ALLOWED_PROVIDERS",
    "CONFIG_FILENAME",
    "CONFIG_VERSION",
    "DEFAULT_OPTIONS",
    "DEFAULT_PROVIDERS",
    "FREE_STRING_OPTIONS",
    "LOCAL_CONFIG_FILENAME",
    "ROLES",
    "ProviderConfig",
    "ProviderError",
    "ResolvedProvider",
    "default_providers_path",
    "format_providers_json",
    "load_providers",
    "parse_providers_input",
    "resolve_provider",
    "save_providers",
    "validate_providers_dict",
]
