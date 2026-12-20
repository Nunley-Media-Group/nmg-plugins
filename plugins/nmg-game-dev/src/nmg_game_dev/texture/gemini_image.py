"""Headless native Gemini API image generation (``gemini-nano-banana-3`` on ``v1beta``) (#341).

Uses the shared ``nmg_game_dev.gemini`` key-loading, redaction, and quota-stop helpers. Generated
image bytes are piped directly through the deterministic ``import_texture`` / ``import_art``
finishing pipeline (no ``mflux``, no ``mlx``, no Apple Silicon required, and never auto-retries).
"""

from __future__ import annotations

import base64
import importlib
import os
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Final, Protocol

from nmg_game_dev.gemini import (
    GeminiError,
    api_key,
    credits_depleted_error,
    is_credits_depleted,
    redact,
)
from nmg_game_dev.texture import art, ingest
from nmg_game_dev.texture.errors import TextureGenError
from nmg_game_dev.texture.generate import STYLE_SUFFIX
from nmg_game_dev.texture.maps import resolve_material
from nmg_game_dev.texture.paths import project_root, resolve_project_env
from nmg_game_dev.texture.style import project_style

GEMINI_IMAGE_MODEL: Final = "gemini-nano-banana-3"
GEMINI_API_VERSION: Final = "v1beta"
DEFAULT_TIMEOUT_MS: Final = 120_000
MAX_ART_COUNT: Final = 8
_TRANSPARENT_ICON_FRAMING: Final = (
    "single game item icon, one object centered, whole object visible with empty margin around it, "
    "native transparent background (RGBA alpha), no background rectangle, no shadow, no text, "
    "no border"
)
_TRANSPARENT_UI_FRAMING: Final = (
    "game interface panel or frame, centered, whole element visible with empty margin around it, "
    "native transparent background (RGBA alpha), no background rectangle, no text"
)


class ImageGenerator(Protocol):
    """Injectable seam for headless Gemini image generation (faked in offline tests)."""

    def generate_image(
        self,
        prompt: str,
        *,
        model: str,
        aspect_ratio: str | None = None,
        transparent: bool = False,
    ) -> bytes: ...


def _extract_image_bytes(response: Any) -> bytes:
    candidates = getattr(response, "candidates", None) or []
    for candidate in candidates:
        content = getattr(candidate, "content", None)
        parts = getattr(content, "parts", None) or []
        for part in parts:
            inline = getattr(part, "inline_data", None)
            data = getattr(inline, "data", None) if inline is not None else None
            if isinstance(data, bytes) and data:
                return data
            if isinstance(data, str) and data:
                return base64.b64decode(data)
    raise GeminiError(
        "gemini.generation_failed",
        "Gemini API returned no image data.",
        "Adjust the prompt and retry (no automatic retry was attempted).",
    )


class GoogleGenAIImageGenerator:
    """Default ``google-genai`` SDK caller on ``v1beta`` with timeout and zero auto-retry."""

    def __init__(
        self,
        key: str,
        *,
        api_version: str = GEMINI_API_VERSION,
        timeout_ms: int = DEFAULT_TIMEOUT_MS,
    ) -> None:
        self._key = key
        self._api_version = api_version
        self._timeout_ms = timeout_ms

    def generate_image(
        self,
        prompt: str,
        *,
        model: str,
        aspect_ratio: str | None = None,
        transparent: bool = False,
    ) -> bytes:
        try:
            genai = importlib.import_module("google.genai")
            types = importlib.import_module("google.genai.types")
        except ImportError as exc:
            raise GeminiError(
                "gemini.dependency_missing",
                "The optional google-genai SDK is not installed.",
                "Install it with `uv sync --extra gemini` or `uv pip install google-genai`.",
            ) from exc

        http_kwargs: dict[str, Any] = {
            "api_version": self._api_version,
            "timeout": self._timeout_ms,
        }
        retry_cls = getattr(types, "HttpRetryOptions", None)
        http_kwargs["retry_options"] = (
            retry_cls(attempts=1) if retry_cls is not None else {"attempts": 1}
        )
        http_options_cls = getattr(types, "HttpOptions", None)
        http_options = (
            http_options_cls(**http_kwargs) if http_options_cls is not None else http_kwargs
        )
        client = genai.Client(api_key=self._key, http_options=http_options)
        config_kwargs: dict[str, Any] = {"response_modalities": ["IMAGE"]}
        image_config_cls = getattr(types, "ImageConfig", None)
        if aspect_ratio is not None and image_config_cls is not None:
            config_kwargs["image_config"] = image_config_cls(aspect_ratio=aspect_ratio)
        config = types.GenerateContentConfig(**config_kwargs)
        full = prompt
        if transparent and "transparent background" not in full.lower():
            full = f"{full}, native transparent RGBA background"
        try:
            response = client.models.generate_content(model=model, contents=full, config=config)
        except Exception as exc:  # noqa: BLE001 -- SDK errors mapped to structured GeminiError
            safe_detail = redact(str(exc), self._key)
            if is_credits_depleted(exc):
                raise credits_depleted_error(safe_detail) from exc
            raise GeminiError(
                "gemini.generation_failed",
                f"Gemini image generation failed: {safe_detail}",
                "Check your prompt, model, and Gemini API status, then retry.",
            ) from exc
        return _extract_image_bytes(response)


def _resolve_generator(
    generator: ImageGenerator | None,
    env_map: Mapping[str, str],
    root: Path,
) -> tuple[ImageGenerator, str]:
    if generator is not None:
        return generator, ""
    key = api_key(env_map, root)
    return GoogleGenAIImageGenerator(key), key


def _call_generator(
    active: ImageGenerator,
    key: str,
    prompt: str,
    *,
    model: str,
    aspect_ratio: str | None,
    transparent: bool,
) -> bytes:
    try:
        return active.generate_image(
            prompt,
            model=model,
            aspect_ratio=aspect_ratio,
            transparent=transparent,
        )
    except GeminiError:
        raise
    except Exception as exc:  # noqa: BLE001 -- injected fakes/SDK errors mapped cleanly
        safe_detail = redact(str(exc), key)
        if is_credits_depleted(exc):
            raise credits_depleted_error(safe_detail) from exc
        raise GeminiError(
            "gemini.generation_failed",
            f"Gemini image generation failed: {safe_detail}",
            "Check your prompt, model, and Gemini API status, then retry.",
        ) from exc


def generate_texture_gemini(
    prompt: str,
    *,
    name: str | None = None,
    resolution: int = 1024,
    maps: str | tuple[float, float] | None = None,
    ao: bool = False,
    model: str = GEMINI_IMAGE_MODEL,
    provider: str = ingest.DEFAULT_IMPORT_PROVIDER,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
    output_root_override: Path | None = None,
    project_root_override: Path | None = None,
    generator: ImageGenerator | None = None,
) -> dict[str, Any]:
    """Generate one seamless texture via Gemini API and finish it through ``import_texture``."""
    cleaned_prompt = prompt.strip()
    if not cleaned_prompt:
        raise TextureGenError(
            "texture.invalid_request",
            "The texture prompt is empty.",
            "Pass a non-empty --prompt describing the texture.",
        )
    checked_resolution = ingest._validate_resolution(resolution)
    if ao and maps is None:
        raise TextureGenError(
            "texture.invalid_request",
            "AO derivation requires a material preset or explicit roughness/metallic.",
            "Pass --maps <preset> (or --roughness and --metallic) along with --ao.",
        )
    if maps is not None:
        resolve_material(maps)
    cleaned_provider = ingest._validate_provider(provider)

    work_dir = project_root_override or cwd or Path.cwd()
    env_map = resolve_project_env(os.environ if env is None else env, work_dir)
    root = project_root_override or project_root(env_map, work_dir)
    project_style(root)

    active, key = _resolve_generator(generator, env_map, root)
    framed = f"{cleaned_prompt}, {STYLE_SUFFIX}"
    raw_bytes = _call_generator(
        active,
        key,
        framed,
        model=model,
        aspect_ratio="1:1",
        transparent=False,
    )
    with tempfile.TemporaryDirectory(prefix="nmg-gemini-tex-") as tmp:
        raw_path = Path(tmp) / "generated.png"
        raw_path.write_bytes(raw_bytes)
        result = ingest.import_texture(
            raw_path,
            cleaned_prompt,
            name=name,
            provider=cleaned_provider,
            resolution=checked_resolution,
            maps=maps,
            ao=ao,
            env=env_map,
            cwd=work_dir,
            output_root_override=output_root_override,
            project_root_override=project_root_override,
        )
    result["model"] = model
    return result


def generate_art_gemini(
    kind: str,
    name: str,
    prompt: str,
    *,
    count: int = 1,
    aspect: str | None = None,
    model: str = GEMINI_IMAGE_MODEL,
    provider: str = ingest.DEFAULT_IMPORT_PROVIDER,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
    project_root_override: Path | None = None,
    generator: ImageGenerator | None = None,
) -> dict[str, Any]:
    """Generate 2D art take(s) via Gemini API and stage them through ``import_art``."""
    if kind not in art.KINDS:
        raise TextureGenError(
            "texture.invalid_request",
            f"Unknown art kind {kind!r}.",
            "Use --kind icon, ui, or painting.",
        )
    if not art.NAME_PATTERN.match(name):
        raise TextureGenError(
            "texture.invalid_request",
            f"Art name {name!r} is not a PascalCase identifier.",
            "Use a name starting with a capital letter with letters and digits only, "
            "such as HealthPotion.",
        )
    cleaned_prompt = prompt.strip()
    if not cleaned_prompt:
        raise TextureGenError(
            "texture.invalid_request",
            "The art prompt is empty.",
            "Pass a non-empty --prompt describing the art.",
        )
    if isinstance(count, bool) or not isinstance(count, int) or not (1 <= count <= MAX_ART_COUNT):
        raise TextureGenError(
            "texture.invalid_request",
            f"count must be an integer from 1 to {MAX_ART_COUNT}, got {count!r}.",
            "Pass --count between 1 and 8.",
        )
    spec = art.KINDS[kind]
    resolved_aspect = aspect if aspect is not None else spec.default_aspect
    if resolved_aspect not in spec.aspects:
        raise TextureGenError(
            "texture.invalid_request",
            f"Aspect {resolved_aspect!r} is not allowed for {kind} art.",
            f"Use one of {', '.join(spec.aspects)} for {kind}, or omit --aspect.",
        )
    cleaned_provider = ingest._validate_provider(provider)

    work_dir = project_root_override or cwd or Path.cwd()
    env_map = resolve_project_env(os.environ if env is None else env, work_dir)
    root = project_root_override or project_root(env_map, work_dir)
    style = project_style(root)

    transparent = kind in ("icon", "ui")
    if kind == "icon":
        framing = _TRANSPARENT_ICON_FRAMING
    elif kind == "ui":
        framing = _TRANSPARENT_UI_FRAMING
    else:
        framing = spec.framing
    framed = ", ".join(part for part in (cleaned_prompt, style, framing) if part)

    active, key = _resolve_generator(generator, env_map, root)
    with tempfile.TemporaryDirectory(prefix="nmg-gemini-art-") as tmp:
        raw_paths: list[Path] = []
        for index in range(1, count + 1):
            raw_bytes = _call_generator(
                active,
                key,
                framed,
                model=model,
                aspect_ratio=resolved_aspect,
                transparent=transparent,
            )
            dest = Path(tmp) / f"{name}-{index}.png"
            dest.write_bytes(raw_bytes)
            raw_paths.append(dest)
        result = ingest.import_art(
            kind,
            name,
            cleaned_prompt,
            raw_paths,
            provider=cleaned_provider,
            env=env_map,
            cwd=work_dir,
            project_root_override=project_root_override,
        )
    result["model"] = model
    result["aspect"] = resolved_aspect
    return result
