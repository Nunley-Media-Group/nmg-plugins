"""Load, validate, merge, save, and resolve ``nmg-providers.json`` (#340).

The committed ``nmg-providers.json`` stores shared project defaults; optional git-ignored
``nmg-providers.local.json`` overrides any subset of ``defaults`` and/or ``options``. Neither file
ever holds API keys or billing credentials.
"""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from nmg_game_dev.design.paths import project_root as _project_root

from .errors import ProviderError
from .registry import (
    ALLOWED_OPTIONS,
    ALLOWED_PROVIDERS,
    ALLOWED_TOP_KEYS,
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


def default_providers_path(
    project_root: Path | None = None,
    *,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
) -> Path:
    """Return ``<project_root>/nmg-providers.json`` using standard consumer root discovery."""
    root = project_root if project_root is not None else _project_root(env=env, cwd=cwd)
    return root / CONFIG_FILENAME


def _clone_default_options() -> dict[str, dict[str, str]]:
    return {provider: dict(opts) for provider, opts in DEFAULT_OPTIONS.items()}


def _invalid(source: str, field: str, reason: str, remediation: str) -> ProviderError:
    return ProviderError(
        code="providers.config_invalid",
        message=f"Invalid provider config in {source} ({field}): {reason}",
        remediation=remediation,
    )


def validate_providers_dict(
    data: Any,
    *,
    source: str,
    require_version: bool,
) -> tuple[dict[str, str], dict[str, dict[str, str]]]:
    """Validate a provider config object and return normalized ``(defaults, options)``."""
    if not isinstance(data, Mapping):
        raise _invalid(
            source,
            "<root>",
            "expected a JSON object.",
            f"Write a JSON object in {source} with version {CONFIG_VERSION}, defaults, and "
            "optional options.",
        )

    unknown_top = sorted(set(data.keys()) - ALLOWED_TOP_KEYS)
    if unknown_top:
        valid = ", ".join(sorted(ALLOWED_TOP_KEYS))
        raise _invalid(
            source,
            ", ".join(str(k) for k in unknown_top),
            f"unknown top-level key(s): {', '.join(str(k) for k in unknown_top)}.",
            f"Keep only allowed top-level keys in {source}: {valid}.",
        )

    if "version" in data:
        version = data["version"]
        if isinstance(version, bool) or not isinstance(version, int) or version != CONFIG_VERSION:
            raise _invalid(
                source,
                "version",
                f"unsupported version {version!r}.",
                f'Set "version" to {CONFIG_VERSION} in {source}.',
            )
    elif require_version:
        raise _invalid(
            source,
            "version",
            'missing required "version" field.',
            f'Set "version" to {CONFIG_VERSION} in {source}.',
        )

    parsed_defaults: dict[str, str] = {}
    if "defaults" in data:
        raw_defaults = data["defaults"]
        if not isinstance(raw_defaults, Mapping):
            raise _invalid(
                source,
                "defaults",
                "expected a JSON object mapping role names to provider names.",
                f'Set "defaults" in {source} to an object using roles: {", ".join(ROLES)}.',
            )
        for role, provider in raw_defaults.items():
            if not isinstance(role, str) or role not in ALLOWED_PROVIDERS:
                valid_roles = ", ".join(ROLES)
                raise ProviderError(
                    code="providers.unknown_role",
                    message=f"Unknown role {role!r} in {source} (defaults.{role}).",
                    remediation=f"Use one of the valid roles: {valid_roles}.",
                )
            allowed = ALLOWED_PROVIDERS[role]
            if not isinstance(provider, str) or provider not in allowed:
                valid_providers = ", ".join(allowed)
                raise ProviderError(
                    code="providers.unknown_provider",
                    message=(
                        f"Provider {provider!r} is not allowed for role {role!r} in "
                        f"{source} (defaults.{role})."
                    ),
                    remediation=(
                        f"Choose one of the valid providers for {role}: {valid_providers}."
                    ),
                )
            parsed_defaults[role] = provider

    parsed_options: dict[str, dict[str, str]] = {}
    if "options" in data:
        raw_options = data["options"]
        if not isinstance(raw_options, Mapping):
            raise _invalid(
                source,
                "options",
                "expected a JSON object keyed by provider name.",
                f'Set "options" in {source} using providers: {", ".join(sorted(ALLOWED_OPTIONS))}.',
            )
        valid_opt_providers = ", ".join(sorted(ALLOWED_OPTIONS))
        for provider, opts in raw_options.items():
            if not isinstance(provider, str) or provider not in ALLOWED_OPTIONS:
                raise _invalid(
                    source,
                    f"options.{provider}",
                    f"unknown provider options key {provider!r}.",
                    f"Use only providers that accept options: {valid_opt_providers}.",
                )
            if not isinstance(opts, Mapping):
                raise _invalid(
                    source,
                    f"options.{provider}",
                    "expected a JSON object of option key/value pairs.",
                    f"Set options.{provider} in {source} to an object with keys: "
                    f"{', '.join(sorted(ALLOWED_OPTIONS[provider]))}.",
                )
            provider_schema = ALLOWED_OPTIONS[provider]
            free_keys = FREE_STRING_OPTIONS.get(provider, frozenset())
            valid_key_list = sorted(set(provider_schema) | free_keys)
            cleaned_opts: dict[str, str] = {}
            for key, value in opts.items():
                if not isinstance(key, str) or key not in valid_key_list:
                    valid_keys = ", ".join(valid_key_list)
                    raise _invalid(
                        source,
                        f"options.{provider}.{key}",
                        f"unknown option key {key!r} for provider {provider!r}.",
                        f"Use valid option keys for {provider}: {valid_keys}.",
                    )
                if key in free_keys:
                    if not isinstance(value, str) or not value.strip():
                        raise _invalid(
                            source,
                            f"options.{provider}.{key}",
                            f"invalid value {value!r} for options.{provider}.{key}.",
                            f"Set options.{provider}.{key} to a non-empty string.",
                        )
                    cleaned_opts[key] = value.strip()
                    continue
                allowed_values = provider_schema[key]
                if not isinstance(value, str) or value not in allowed_values:
                    valid_values = ", ".join(allowed_values)
                    raise _invalid(
                        source,
                        f"options.{provider}.{key}",
                        f"invalid value {value!r} for options.{provider}.{key}.",
                        f"Use one of: {valid_values}.",
                    )
                cleaned_opts[key] = value
            parsed_options[provider] = cleaned_opts

    return parsed_defaults, parsed_options


def _read_json_file(path: Path, source: str) -> Any:
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise _invalid(
            source,
            "<file>",
            f"cannot read UTF-8 JSON file ({exc}).",
            f"Ensure {path} is a readable UTF-8 JSON file.",
        ) from exc
    try:
        return json.loads(raw)
    except json.JSONDecodeError as exc:
        raise _invalid(
            source,
            "<json>",
            f"malformed JSON ({exc.msg} at line {exc.lineno}, column {exc.colno}).",
            f"Fix the JSON syntax in {path}.",
        ) from exc


def parse_providers_input(raw: Mapping[str, Any] | Path | str) -> dict[str, Any]:
    """Parse ``--providers <json-or-path>`` (or a mapping) into a validated full file payload."""
    if isinstance(raw, Mapping):
        source = "--providers"
        payload: Any = dict(raw)
    else:
        text = str(raw).strip()
        if not text:
            raise _invalid(
                "--providers",
                "<root>",
                "empty provider configuration.",
                "Pass a JSON object or path to a JSON file containing provider defaults.",
            )
        candidate = Path(text).expanduser()
        if not text.startswith("{") and candidate.exists():
            if not candidate.is_file():
                raise _invalid(
                    str(candidate),
                    "<file>",
                    "path is not a regular file.",
                    f"Pass a JSON file path instead of {candidate}.",
                )
            source = str(candidate)
            payload = _read_json_file(candidate, source)
        elif not text.startswith("{"):
            raise _invalid(
                text,
                "<file>",
                "file does not exist and input is not a JSON object.",
                "Pass an inline JSON object starting with '{' or an existing JSON file path.",
            )
        else:
            source = "--providers"
            try:
                payload = json.loads(text)
            except json.JSONDecodeError as exc:
                raise _invalid(
                    source,
                    "<json>",
                    f"malformed JSON ({exc.msg} at line {exc.lineno}, column {exc.colno}).",
                    "Pass valid JSON to --providers.",
                ) from exc

    defaults, options = validate_providers_dict(payload, source=source, require_version=False)
    merged_defaults = dict(DEFAULT_PROVIDERS)
    merged_defaults.update(defaults)
    merged_options = _clone_default_options()
    for provider, opts in options.items():
        merged_options.setdefault(provider, {}).update(opts)
    return {
        "version": CONFIG_VERSION,
        "defaults": {role: merged_defaults[role] for role in sorted(merged_defaults)},
        "options": {
            provider: {key: opts[key] for key in sorted(opts)}
            for provider, opts in sorted(merged_options.items())
        },
    }


def load_providers(
    project_root: Path | None = None,
    *,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
) -> ProviderConfig:
    """Load and merge ``nmg-providers.json`` and optional ``nmg-providers.local.json``.

    Never writes or modifies any file on disk.
    """
    root = project_root if project_root is not None else _project_root(env=env, cwd=cwd)
    defaults = dict(DEFAULT_PROVIDERS)
    options = _clone_default_options()
    role_sources = {role: "default" for role in ROLES}
    sources: list[str] = []

    project_path = root / CONFIG_FILENAME
    if project_path.exists():
        if not project_path.is_file():
            raise _invalid(
                CONFIG_FILENAME,
                "<file>",
                "path exists but is not a regular file.",
                f"Replace {project_path} with a valid JSON file.",
            )
        data = _read_json_file(project_path, CONFIG_FILENAME)
        file_defaults, file_options = validate_providers_dict(
            data, source=CONFIG_FILENAME, require_version=True
        )
        for role, provider in file_defaults.items():
            defaults[role] = provider
            role_sources[role] = CONFIG_FILENAME
        for provider, opts in file_options.items():
            options.setdefault(provider, {}).update(opts)
        sources.append(CONFIG_FILENAME)

    local_path = root / LOCAL_CONFIG_FILENAME
    if local_path.exists():
        if not local_path.is_file():
            raise _invalid(
                LOCAL_CONFIG_FILENAME,
                "<file>",
                "path exists but is not a regular file.",
                f"Replace {local_path} with a valid JSON file.",
            )
        data = _read_json_file(local_path, LOCAL_CONFIG_FILENAME)
        local_defaults, local_options = validate_providers_dict(
            data, source=LOCAL_CONFIG_FILENAME, require_version=False
        )
        for role, provider in local_defaults.items():
            defaults[role] = provider
            role_sources[role] = LOCAL_CONFIG_FILENAME
        for provider, opts in local_options.items():
            options.setdefault(provider, {}).update(opts)
        sources.append(LOCAL_CONFIG_FILENAME)

    return ProviderConfig(
        version=CONFIG_VERSION,
        defaults=defaults,
        options=options,
        sources=tuple(sources),
        role_sources=role_sources,
    )


def format_providers_json(payload: Mapping[str, Any]) -> str:
    """Format a validated provider payload as sorted, indented UTF-8 JSON with trailing newline."""
    return json.dumps(payload, indent=2, sort_keys=True) + "\n"


def save_providers(
    path: Path,
    defaults: Mapping[str, str] | None = None,
    options: Mapping[str, Mapping[str, str]] | None = None,
) -> Path:
    """Validate and atomically write ``nmg-providers.json`` at ``path``."""
    raw: dict[str, Any] = {"version": CONFIG_VERSION}
    if defaults is not None:
        raw["defaults"] = dict(defaults)
    if options is not None:
        raw["options"] = {provider: dict(opts) for provider, opts in options.items()}
    normalized = parse_providers_input(raw)
    content = format_providers_json(normalized)

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    return path


def resolve_provider(
    role: str,
    override: str | None = None,
    project_root: Path | None = None,
    *,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
) -> ResolvedProvider:
    """Resolve the active provider for ``role``, honoring an explicit per-request ``override``.

    Never modifies ``nmg-providers.json`` or ``nmg-providers.local.json``.
    """
    if role not in ALLOWED_PROVIDERS:
        valid_roles = ", ".join(ROLES)
        raise ProviderError(
            code="providers.unknown_role",
            message=f"Unknown provider role {role!r}.",
            remediation=f"Use one of the valid roles: {valid_roles}.",
        )
    config = load_providers(project_root, env=env, cwd=cwd)
    default_provider = config.defaults[role]
    if override is not None:
        allowed = ALLOWED_PROVIDERS[role]
        if override not in allowed:
            valid_providers = ", ".join(allowed)
            raise ProviderError(
                code="providers.unknown_provider",
                message=f"Provider {override!r} is not allowed for role {role!r}.",
                remediation=f"Choose one of the valid providers for {role}: {valid_providers}.",
            )
        selected = override
        overridden = True
        source = "override"
    else:
        selected = default_provider
        overridden = False
        source = (config.role_sources or {}).get(role, "default")
    return ResolvedProvider(
        role=role,
        provider=selected,
        default=default_provider,
        overridden=overridden,
        source=source,
        options=dict(config.options.get(selected, {})),
    )
