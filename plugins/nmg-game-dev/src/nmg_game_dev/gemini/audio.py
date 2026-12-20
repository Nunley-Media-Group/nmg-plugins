"""Native Python Gemini API audio generation for Lyria 4 music and Gemini TTS speech (#342).

Reuses ``nmg_game_dev.gemini.config`` and ``nmg_game_dev.gemini.errors`` for ``GEMINI_API_KEY``
loading (process env or git-ignored ``<project>/.env``), redaction, ``gemini.api_key_missing``,
and ``gemini.credits_depleted`` hard stops without auto-retry.

Calls the official ``google-genai`` SDK lazily with ``api_version="v1beta"`` and a generous
timeout (300 s for ``lyria-4``) behind an injectable ``client`` / ``client_factory`` seam so
all unit and BDD tests run 100% offline.
"""

from __future__ import annotations

import base64
import os
import re
import tempfile
import wave
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Final

from nmg_game_dev.providers import load_providers

from .config import api_key, is_credits_depleted, project_root, redact
from .errors import GeminiError, credits_depleted_error

API_VERSION: Final = "v1beta"
LYRIA_TIMEOUT_MS: Final = 300_000
TTS_TIMEOUT_MS: Final = 120_000
DEFAULT_MUSIC_MODEL: Final = "lyria-4"
ALLOWED_MUSIC_MODELS: Final[tuple[str, ...]] = ("lyria-4",)
DEFAULT_SPEECH_MODEL: Final = "gemini-3.8-flash-tts"
ALLOWED_SPEECH_MODELS: Final[tuple[str, ...]] = (
    "gemini-3.8-flash-tts",
    "gemini-3.8-flash-lite-tts",
)
MUSIC_OUTPUT_FORMATS: Final[dict[str, tuple[str, str]]] = {
    "wav": ("audio/wav", ".wav"),
    "mp3": ("audio/mpeg", ".mp3"),
}
DEFAULT_PCM_SAMPLE_RATE: Final = 24_000
_PCM_RATE_RE: Final = re.compile(r"rate=(\d+)", re.IGNORECASE)
_NAME_RE: Final = re.compile(r"^[A-Z][A-Za-z0-9]*$")

ClientFactory = Callable[[str, int], Any]


def check_audio_provider_allowed(role: str, provider: str) -> None:
    """Fail fast for unsupported audio role/provider pairs (e.g. Google AI for discrete SFX)."""
    if provider == "none":
        raise GeminiError(
            code="audio.provider_disabled",
            message=f"Audio role '{role}' is configured as 'none' in nmg-providers.json.",
            remediation=(
                f"Enable a provider for '{role}' in nmg-providers.json (or pass an explicit "
                "per-request provider override, such as elevenlabs, lyria for music, or "
                "gemini-tts for speech)."
            ),
            stage="audio",
        )
    if role == "sfx" and provider in ("lyria", "gemini-tts"):
        raise GeminiError(
            code="audio.unsupported_provider",
            message=(
                f"Provider '{provider}' does not support discrete sound effects (role 'sfx')."
            ),
            remediation=(
                "Google AI has no standalone text-to-SFX model. Use ElevenLabs for 'sfx' "
                "(override per request or set defaults.sfx='elevenlabs' in nmg-providers.json), "
                "or import an existing audio file directly with import_audio."
            ),
            stage="audio",
        )


def build_music_prompt(
    prompt: str,
    *,
    instrumental: bool = True,
    lyrics: str | None = None,
) -> str:
    """Build the Lyria 4 prompt from the brief, keeping music instrumental by default."""
    cleaned_prompt = prompt.strip()
    if not cleaned_prompt:
        raise GeminiError(
            code="gemini.invalid_request",
            message="Music prompt must not be empty.",
            remediation="Provide a brief-faithful prompt describing the requested music track.",
        )
    cleaned_lyrics = (lyrics or "").strip()
    if instrumental:
        if cleaned_lyrics:
            raise GeminiError(
                code="gemini.invalid_request",
                message="Lyrics were supplied while instrumental=True.",
                remediation=(
                    "Leave lyrics empty for instrumental music, or pass instrumental=False with "
                    "the developer's lyrics to request vocals."
                ),
            )
        return f"{cleaned_prompt}\n\nInstrumental only. No vocals, singing, or lyrics."
    if not cleaned_lyrics:
        raise GeminiError(
            code="gemini.invalid_request",
            message="Vocals requested (instrumental=False) without user-supplied lyrics.",
            remediation=(
                "Keep instrumental=True by default, or supply the developer's lyrics verbatim "
                "when requesting vocals."
            ),
        )
    return f"{cleaned_prompt}\n\nLyrics:\n{cleaned_lyrics}"


def generate_music(
    prompt: str,
    *,
    model: str | None = None,
    instrumental: bool = True,
    lyrics: str | None = None,
    output_format: str = "wav",
    output: str | Path | None = None,
    name: str | None = None,
    generations_count: int = 1,
    root: str | Path | None = None,
    env: Mapping[str, str] | None = None,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> dict[str, Any]:
    """Generate one music track via Lyria 4 (``v1beta``, 300 s timeout) and save WAV or MP3."""
    _require_single_take(generations_count)
    fmt = output_format.lower().strip()
    if fmt not in MUSIC_OUTPUT_FORMATS:
        raise GeminiError(
            code="gemini.invalid_request",
            message=f"Unsupported Lyria output_format {output_format!r}.",
            remediation="Pass output_format='wav' (48 kHz WAV) or output_format='mp3'.",
        )
    mime_type, suffix = MUSIC_OUTPUT_FORMATS[fmt]
    final_prompt = build_music_prompt(prompt, instrumental=instrumental, lyrics=lyrics)
    resolved_root = _resolve_root(root, env)
    selected_model, _ = _resolve_options(
        resolved_root,
        provider="lyria",
        model=model,
        default_model=DEFAULT_MUSIC_MODEL,
        allowed_models=ALLOWED_MUSIC_MODELS,
    )
    _validate_optional_name(name)
    key = api_key(env=env, cwd=resolved_root)
    active = _get_client(key, LYRIA_TIMEOUT_MS, client=client, client_factory=client_factory)

    response = _call_lyria(
        active,
        model=selected_model,
        prompt=final_prompt,
        mime_type=mime_type,
        key=key,
    )
    audio_bytes, returned_mime = _extract_audio_bytes(response)
    if not audio_bytes:
        raise GeminiError(
            code="gemini.empty_response",
            message=f"Lyria model '{selected_model}' returned no audio data.",
            remediation="Check the prompt and try again only with the developer's go-ahead.",
        )

    target = _target_path(output, name or "MusicTrack", suffix)
    _write_atomic(target, audio_bytes)
    return {
        "provider": "lyria",
        "model": selected_model,
        "role": "music",
        "output": str(target),
        "format": fmt,
        "mime_type": returned_mime or mime_type,
        "bytes": len(audio_bytes),
        "instrumental": instrumental,
        "generations_count": 1,
        "api_version": API_VERSION,
    }


def generate_speech(
    text: str,
    *,
    model: str | None = None,
    voice: str | None = None,
    style: str | None = None,
    output: str | Path | None = None,
    name: str | None = None,
    generations_count: int = 1,
    root: str | Path | None = None,
    env: Mapping[str, str] | None = None,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> dict[str, Any]:
    """Generate one speech clip via Gemini 3.8 Flash TTS (``v1beta``) and save a ``.wav`` file."""
    _require_single_take(generations_count)
    cleaned_text = text.strip()
    if not cleaned_text:
        raise GeminiError(
            code="gemini.invalid_request",
            message="Speech text must not be empty.",
            remediation="Provide the line of dialogue to synthesize (inline tags allowed).",
        )
    resolved_root = _resolve_root(root, env)
    selected_model, provider_opts = _resolve_options(
        resolved_root,
        provider="gemini-tts",
        model=model,
        default_model=DEFAULT_SPEECH_MODEL,
        allowed_models=ALLOWED_SPEECH_MODELS,
    )
    _validate_optional_name(name)
    effective_voice = _clean_optional(voice) or _clean_optional(provider_opts.get("voice"))
    effective_style = _clean_optional(style) or _clean_optional(provider_opts.get("style"))

    key = api_key(env=env, cwd=resolved_root)
    active = _get_client(key, TTS_TIMEOUT_MS, client=client, client_factory=client_factory)

    config: dict[str, Any] = {"response_modalities": ["AUDIO"]}
    speech_config: dict[str, Any] = {}
    if effective_voice:
        speech_config["voice_config"] = {
            "prebuilt_voice_config": {"voice_name": effective_voice},
        }
    if effective_style:
        speech_config["speech_metadata"] = {"style": effective_style}
    if speech_config:
        config["speech_config"] = speech_config

    response = _call_tts(
        active,
        model=selected_model,
        text=cleaned_text,
        config=config,
        key=key,
    )
    audio_bytes, returned_mime = _extract_audio_bytes(response)
    if not audio_bytes:
        raise GeminiError(
            code="gemini.empty_response",
            message=f"Gemini TTS model '{selected_model}' returned no audio data.",
            remediation="Check the text/voice settings and retry only with the developer's okay.",
        )

    wav_bytes = _ensure_wav_bytes(audio_bytes, returned_mime)
    target = _target_path(output, name or "SpeechClip", ".wav", force_suffix=".wav")
    _write_atomic(target, wav_bytes)
    return {
        "provider": "gemini-tts",
        "model": selected_model,
        "role": "speech",
        "output": str(target),
        "format": "wav",
        "mime_type": "audio/wav",
        "bytes": len(wav_bytes),
        "voice": effective_voice,
        "style": effective_style,
        "generations_count": 1,
        "api_version": API_VERSION,
    }


def _require_single_take(generations_count: int) -> None:
    if isinstance(generations_count, bool) or generations_count != 1:
        raise GeminiError(
            code="gemini.invalid_request",
            message=(
                f"Gemini audio generation allows strictly 1 take (got {generations_count!r})."
            ),
            remediation="Pass generations_count=1 and never generate multiple takes per request.",
        )


def _validate_optional_name(name: str | None) -> None:
    if name is not None and not _NAME_RE.fullmatch(name):
        raise GeminiError(
            code="gemini.invalid_request",
            message=f"Invalid audio name {name!r}; expected PascalCase.",
            remediation="Use a PascalCase name such as ForestTheme or GuardGreeting.",
        )


def _clean_optional(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def _resolve_root(root: str | Path | None, env: Mapping[str, str] | None) -> Path:
    if root is not None:
        return Path(root)
    environment = os.environ if env is None else env
    return project_root(environment, Path.cwd())


def _resolve_options(
    root: Path,
    *,
    provider: str,
    model: str | None,
    default_model: str,
    allowed_models: tuple[str, ...],
) -> tuple[str, dict[str, str]]:
    provider_opts: dict[str, str] = {}
    if (root / "nmg-providers.json").is_file() or (root / "nmg-providers.local.json").is_file():
        provider_opts = dict(load_providers(root).options.get(provider, {}))
    selected = (
        _clean_optional(model) or _clean_optional(provider_opts.get("model")) or default_model
    )
    if selected not in allowed_models:
        allowed_text = ", ".join(allowed_models)
        raise GeminiError(
            code="gemini.invalid_request",
            message=f"Unsupported model {selected!r} for provider '{provider}'.",
            remediation=f"Use one of: {allowed_text}.",
        )
    return selected, provider_opts


def _default_client_factory(key: str, timeout_ms: int) -> Any:
    try:
        from google import genai
        from google.genai import types
    except ImportError as exc:
        raise GeminiError(
            code="gemini.sdk_missing",
            message="The optional 'google-genai' package is not installed.",
            remediation=(
                "Install the gemini extra with `uv sync --extra gemini` or "
                "`pip install 'google-genai>=1.0.0'`, then retry."
            ),
        ) from exc
    http_kwargs: dict[str, Any] = {
        "api_version": API_VERSION,
        "timeout": timeout_ms,
    }
    retry_options_cls = getattr(types, "HttpRetryOptions", None)
    if retry_options_cls is not None:
        http_kwargs["retry_options"] = retry_options_cls(attempts=1)
    return genai.Client(
        api_key=key,
        http_options=types.HttpOptions(**http_kwargs),
    )


def _get_client(
    key: str,
    timeout_ms: int,
    *,
    client: Any | None,
    client_factory: ClientFactory | None,
) -> Any:
    if client is not None:
        return client
    factory = _default_client_factory if client_factory is None else client_factory
    return factory(key, timeout_ms)


def _call_lyria(
    client: Any,
    *,
    model: str,
    prompt: str,
    mime_type: str,
    key: str,
) -> Any:
    try:
        interactions = getattr(client, "interactions", None)
        if interactions is not None and callable(getattr(interactions, "create", None)):
            return interactions.create(
                model=model,
                input=prompt,
                config={"response_mime_type": mime_type},
            )
        return client.models.generate_content(
            model=model,
            contents=prompt,
            config={"response_mime_type": mime_type},
        )
    except GeminiError:
        raise
    except Exception as exc:
        _raise_api_error(exc, key)


def _call_tts(
    client: Any,
    *,
    model: str,
    text: str,
    config: dict[str, Any],
    key: str,
) -> Any:
    try:
        return client.models.generate_content(
            model=model,
            contents=text,
            config=config,
        )
    except GeminiError:
        raise
    except Exception as exc:
        _raise_api_error(exc, key)


def _raise_api_error(exc: BaseException, key: str) -> Any:
    detail = redact(str(exc), key)
    if is_credits_depleted(exc):
        raise credits_depleted_error(detail) from exc
    raise GeminiError(
        code="gemini.generation_failed",
        message=f"Gemini API audio generation failed without auto-retry: {detail}",
        remediation=(
            "Inspect the error above. Do not auto-retry paid generation calls; retry only with "
            "the developer's go-ahead or override this request to another provider."
        ),
    ) from exc


def _extract_audio_bytes(response: Any) -> tuple[bytes, str | None]:
    # 1. Interactions API shape: response.outputs[*].{data, mime_type} or inline_data
    outputs = getattr(response, "outputs", None)
    if outputs:
        for item in outputs:
            extracted = _bytes_from_part(item)
            if extracted[0]:
                return extracted
    # 2. GenerateContent shape: response.candidates[*].content.parts[*].inline_data
    candidates = getattr(response, "candidates", None) or ()
    for candidate in candidates:
        content = getattr(candidate, "content", None)
        parts = getattr(content, "parts", None) or ()
        for part in parts:
            extracted = _bytes_from_part(part)
            if extracted[0]:
                return extracted
    return b"", None


def _bytes_from_part(part: Any) -> tuple[bytes, str | None]:
    inline = getattr(part, "inline_data", None)
    if inline is not None:
        raw = getattr(inline, "data", None)
        mime = getattr(inline, "mime_type", None)
        decoded = _coerce_bytes(raw)
        if decoded:
            return decoded, mime
    raw = getattr(part, "data", None)
    if raw is not None:
        mime = getattr(part, "mime_type", None)
        decoded = _coerce_bytes(raw)
        if decoded:
            return decoded, mime
    if isinstance(part, Mapping):
        mapping_inline = part.get("inline_data")
        if isinstance(mapping_inline, Mapping):
            decoded = _coerce_bytes(mapping_inline.get("data"))
            if decoded:
                mime_val = mapping_inline.get("mime_type")
                return decoded, str(mime_val) if mime_val else None
        decoded = _coerce_bytes(part.get("data"))
        if decoded:
            mime_val = part.get("mime_type")
            return decoded, str(mime_val) if mime_val else None
    return b"", None


def _coerce_bytes(value: Any) -> bytes:
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    if isinstance(value, str) and value.strip():
        return base64.b64decode(value)
    return b""


def _ensure_wav_bytes(audio_bytes: bytes, mime_type: str | None) -> bytes:
    if audio_bytes.startswith(b"RIFF"):
        return audio_bytes
    mime_lower = (mime_type or "").lower()
    if "pcm" in mime_lower or "l16" in mime_lower:
        rate_match = _PCM_RATE_RE.search(mime_lower)
        sample_rate = int(rate_match.group(1)) if rate_match else DEFAULT_PCM_SAMPLE_RATE
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            with wave.open(str(tmp_path), "wb") as writer:
                writer.setnchannels(1)
                writer.setsampwidth(2)
                writer.setframerate(sample_rate)
                writer.writeframes(audio_bytes)
            return tmp_path.read_bytes()
        finally:
            tmp_path.unlink(missing_ok=True)
    return audio_bytes


def _target_path(
    output: str | Path | None,
    stem: str,
    suffix: str,
    *,
    force_suffix: str | None = None,
) -> Path:
    if output is not None:
        path = Path(output)
        if force_suffix is not None and path.suffix.lower() != force_suffix:
            path = path.with_suffix(force_suffix)
        return path
    scratch = Path(tempfile.mkdtemp(prefix="nmg-gemini-audio-"))
    return scratch / f"{stem}{suffix}"


def _write_atomic(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def main(
    argv: list[str] | tuple[str, ...] | None = None,
    *,
    client: Any | None = None,
    client_factory: ClientFactory | None = None,
) -> int:
    """Delegate to ``nmg_game_dev.gemini.audio_cli.main``."""
    from .audio_cli import main as _cli_main

    return _cli_main(argv, client=client, client_factory=client_factory)


__all__ = [
    "ALLOWED_MUSIC_MODELS",
    "ALLOWED_SPEECH_MODELS",
    "API_VERSION",
    "DEFAULT_MUSIC_MODEL",
    "DEFAULT_SPEECH_MODEL",
    "LYRIA_TIMEOUT_MS",
    "MUSIC_OUTPUT_FORMATS",
    "TTS_TIMEOUT_MS",
    "build_music_prompt",
    "check_audio_provider_allowed",
    "generate_music",
    "generate_speech",
    "main",
]

if __name__ == "__main__":
    raise SystemExit(main())
