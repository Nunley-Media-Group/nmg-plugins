"""External image ingestion for textures and 2D game art (#341).

Ingests externally generated images (such as Nano Banana output from Antigravity's
``image-generator`` subagent or the Gemini API ``gemini-nano-banana-3``) into the
exact same deterministic finishing pipeline used by local ``mflux`` runs:

- ``import_texture``: validates input, resizes to a power-of-two square resolution, applies
  ``fix_seam()``, derives optional PBR maps + AO, auto-assigns sequential take numbers, appends to
  ``textures.json`` (compatible with ``contact_sheet.py``), and rebuilds ``contact_sheet_NNN.png``.
- ``import_art``: validates input, stages untiled images into ``SourceArt/Art/raw/<kind>/`` with
  sequential take numbers and preserved RGBA alpha, appends to ``<Name>.json``, and rebuilds
  ``<Name>_sheet.png``.

Never imports ``mflux`` or ``mlx``, reads no API keys, and makes no network calls.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Final

import numpy as np
from PIL import Image as PILImage

from nmg_game_dev.texture import art, contact_sheet
from nmg_game_dev.texture.errors import TextureGenError
from nmg_game_dev.texture.generate import MAX_RESOLUTION, MIN_RESOLUTION, STYLE_SUFFIX
from nmg_game_dev.texture.maps import MapSet, derive, resolve_material
from nmg_game_dev.texture.paths import output_root, project_root, resolve_project_env, slugify
from nmg_game_dev.texture.seamless import fix_seam, is_seamless
from nmg_game_dev.texture.sheet import compare
from nmg_game_dev.texture.style import project_style

DEFAULT_IMPORT_PROVIDER: Final = "nano-banana"
ALLOWED_IMAGE_SUFFIXES: Final[tuple[str, ...]] = (".png", ".jpg", ".jpeg", ".webp")
_PROVIDER_PATTERN: Final = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
_LANCZOS = PILImage.Resampling.LANCZOS


def _invalid(message: str, remediation: str) -> TextureGenError:
    return TextureGenError("texture.invalid_request", message, remediation)


def _missing(path: Path, reason: str) -> TextureGenError:
    return TextureGenError(
        "texture.input_missing",
        f"Cannot read input image {path}: {reason}",
        "Pass the path of an existing readable .png, .jpg, .jpeg, or .webp image file.",
    )


def _validate_provider(provider: str) -> str:
    cleaned = provider.strip()
    if not _PROVIDER_PATTERN.fullmatch(cleaned):
        raise _invalid(
            f"Invalid provider identifier {provider!r}.",
            "Use a lowercase slug such as nano-banana or local-mflux.",
        )
    return cleaned


def _is_power_of_two(value: int) -> bool:
    return value > 0 and (value & (value - 1)) == 0


def _validate_resolution(resolution: int) -> int:
    if (
        isinstance(resolution, bool)
        or not isinstance(resolution, int)
        or not (MIN_RESOLUTION <= resolution <= MAX_RESOLUTION)
        or not _is_power_of_two(resolution)
    ):
        raise _invalid(
            f"Resolution {resolution!r} must be a power of two from "
            f"{MIN_RESOLUTION} to {MAX_RESOLUTION}.",
            "Pass --resolution 256, 512, 1024, or 2048.",
        )
    return resolution


def _open_image(path: Path) -> PILImage.Image:
    if not path.is_file():
        raise _missing(path, "file does not exist.")
    if path.suffix.lower() not in ALLOWED_IMAGE_SUFFIXES:
        allowed = ", ".join(ALLOWED_IMAGE_SUFFIXES)
        raise _invalid(
            f"Unsupported image format {path.suffix!r} for {path}.",
            f"Convert the image to one of: {allowed}.",
        )
    try:
        with PILImage.open(path) as opened:
            opened.load()
            return opened.copy()
    except OSError as error:
        raise _missing(path, str(error)) from error


def _has_alpha(image: PILImage.Image) -> bool:
    if image.mode in ("RGBA", "LA"):
        return True
    return image.mode == "P" and "transparency" in image.info


def _atomic_save_png(path: Path, image: PILImage.Image) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    os.close(fd)
    try:
        image.save(tmp_name, format="PNG")
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def _atomic_write_json(path: Path, data: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, indent=2, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def _read_manifest(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return dict(data) if isinstance(data, dict) else {}


def _next_texture_take(set_dir: Path, manifest: Mapping[str, Any], provider: str) -> int:
    taken: list[int] = []
    images = manifest.get("images")
    if isinstance(images, list):
        for entry in images:
            if isinstance(entry, dict) and entry.get("backend") == provider:
                seed = entry.get("seed")
                if isinstance(seed, int) and not isinstance(seed, bool) and seed > 0:
                    taken.append(seed)
    pattern = re.compile(rf"^{re.escape(provider)}_(\d+)_")
    if set_dir.is_dir():
        for existing in set_dir.iterdir():
            match = pattern.match(existing.name)
            if match is not None:
                taken.append(int(match.group(1)))
    return max(taken, default=0) + 1


def _refresh_contact_sheet(base: Path) -> contact_sheet.ContactSheet:
    try:
        return contact_sheet.build(base, require_sets=False)
    except OSError as error:
        return contact_sheet.ContactSheet(
            skipped=({"path": str(base), "reason": f"{type(error).__name__}: {error}"},),
        )


def import_texture(
    file: str | Path,
    prompt: str,
    *,
    name: str | None = None,
    provider: str = DEFAULT_IMPORT_PROVIDER,
    resolution: int = 1024,
    maps: str | tuple[float, float] | None = None,
    ao: bool = False,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
    output_root_override: Path | None = None,
    project_root_override: Path | None = None,
) -> dict[str, Any]:
    """Import an external image as a seamless texture set take under SourceArt/Textures/Generated/.

    Validates every argument and reads the source image before creating any output file.
    """
    cleaned_prompt = prompt.strip()
    if not cleaned_prompt:
        raise _invalid("The texture prompt is empty.", "Pass a non-empty --prompt.")
    cleaned_provider = _validate_provider(provider)
    checked_resolution = _validate_resolution(resolution)
    if ao and maps is None:
        raise _invalid(
            "AO derivation requires a material preset or explicit roughness/metallic.",
            "Pass --maps <preset> (or --roughness and --metallic) along with --ao.",
        )
    material = resolve_material(maps) if maps is not None else None

    work_dir = project_root_override or cwd or Path.cwd()
    env_map = resolve_project_env(os.environ if env is None else env, work_dir)
    root = project_root_override or project_root(env_map, work_dir)
    base = output_root_override or output_root(env_map, work_dir)
    style = project_style(root)

    source = Path(file).expanduser()
    opened = _open_image(source)
    rgb = opened.convert("RGB")
    if rgb.size != (checked_resolution, checked_resolution):
        rgb = rgb.resize((checked_resolution, checked_resolution), _LANCZOS)
    repaired = fix_seam(np.asarray(rgb))
    seamless_ok = is_seamless(repaired)
    final_image = PILImage.fromarray(repaired)

    set_name = slugify(name or cleaned_prompt)
    set_dir = base / set_name
    manifest_file = set_dir / contact_sheet.MANIFEST_NAME
    manifest = _read_manifest(manifest_file)
    take = _next_texture_take(set_dir, manifest, cleaned_provider)
    albedo_path = set_dir / f"{cleaned_provider}_{take}_{checked_resolution}.png"

    _atomic_save_png(albedo_path, final_image)
    map_set: MapSet | None = None
    if material is not None:
        roughness, metallic = material
        map_set = derive(albedo_path, roughness, metallic, ao=ao)

    existing_images = manifest.get("images")
    images: list[dict[str, Any]] = (
        [entry for entry in existing_images if isinstance(entry, dict)]
        if isinstance(existing_images, list)
        else []
    )
    record: dict[str, Any] = {
        "backend": cleaned_provider,
        "maps": map_set.as_dict() if map_set is not None else {},
        "path": str(albedo_path),
        "resolution": checked_resolution,
        "seed": take,
        "seamless": seamless_ok,
        "source_file": str(source),
    }
    images.append(record)
    updated_manifest: dict[str, Any] = {
        "name": set_name,
        "prompt": cleaned_prompt,
        "style_suffix": str(manifest.get("style_suffix", STYLE_SUFFIX)),
        "project_style": style,
        "images": images,
        "skipped": manifest.get("skipped", []),
    }
    _atomic_write_json(manifest_file, updated_manifest)
    sheet = _refresh_contact_sheet(base)
    return {
        "name": set_name,
        "provider": cleaned_provider,
        "take": take,
        "resolution": checked_resolution,
        "path": str(albedo_path),
        "maps": record["maps"],
        "seamless": seamless_ok,
        "project_style": style,
        "source_file": str(source),
        "manifest": str(manifest_file),
        "contact_sheet": sheet.as_json(),
    }


def _next_art_takes(
    raw: Path, name: str, manifest: Mapping[str, Any], provider: str, count: int
) -> list[int]:
    taken: list[int] = []
    entries = manifest.get("takes")
    if isinstance(entries, list):
        for entry in entries:
            if isinstance(entry, dict) and entry.get("provider") == provider:
                val = entry.get("take", entry.get("seed"))
                if isinstance(val, int) and not isinstance(val, bool) and val > 0:
                    taken.append(val)
    candidate = max(taken, default=0) + 1
    assigned: list[int] = []
    while len(assigned) < count:
        if not (raw / f"{name}-{candidate}.png").exists():
            assigned.append(candidate)
        candidate += 1
    return assigned


def import_art(
    kind: str,
    name: str,
    prompt: str,
    files: Sequence[str | Path],
    *,
    provider: str = DEFAULT_IMPORT_PROVIDER,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
    project_root_override: Path | None = None,
) -> dict[str, Any]:
    """Stage external 2D art images into ``SourceArt/Art/raw/<kind>/`` with sequential takes.

    Preserves native RGBA alpha when present and rebuilds ``<Name>_sheet.png``. Validates every
    argument and reads every source image before writing anything under ``SourceArt/``.
    """
    if kind not in art.KINDS:
        raise _invalid(
            f"Unknown art kind {kind!r}.",
            "Use --kind icon, ui, or painting.",
        )
    if not art.NAME_PATTERN.match(name):
        raise _invalid(
            f"Art name {name!r} is not a PascalCase identifier.",
            "Use a name starting with a capital letter with letters and digits only, "
            "such as HealthPotion.",
        )
    cleaned_prompt = prompt.strip()
    if not cleaned_prompt:
        raise _invalid("The art prompt is empty.", "Pass a non-empty --prompt describing the art.")
    cleaned_provider = _validate_provider(provider)
    if not files:
        raise _invalid("No input image files were given.", "Pass one or more image paths.")

    work_dir = project_root_override or cwd or Path.cwd()
    env_map = resolve_project_env(os.environ if env is None else env, work_dir)
    root = project_root_override or project_root(env_map, work_dir)
    style = project_style(root)

    loaded: list[tuple[Path, PILImage.Image, bool]] = []
    for raw_file in files:
        src = Path(raw_file).expanduser()
        image = _open_image(src)
        keep_alpha = _has_alpha(image)
        converted = image.convert("RGBA") if keep_alpha else image.convert("RGB")
        loaded.append((src, converted, keep_alpha))

    raw = art.raw_dir(root, kind)
    manifest_file = raw / f"{name}{art.MANIFEST_SUFFIX}"
    sheet_file = raw / f"{name}{art.SHEET_SUFFIX}"
    manifest = _read_manifest(manifest_file)

    existing_takes_raw = manifest.get("takes")
    takes: list[dict[str, Any]] = (
        [dict(entry) for entry in existing_takes_raw if isinstance(entry, dict)]
        if isinstance(existing_takes_raw, list)
        else []
    )
    assigned = _next_art_takes(raw, name, manifest, cleaned_provider, len(loaded))
    added: list[dict[str, Any]] = []
    for take_num, (src, image, keep_alpha) in zip(assigned, loaded, strict=True):
        dest = raw / f"{name}-{take_num}.png"
        _atomic_save_png(dest, image)
        entry: dict[str, Any] = {
            "has_alpha": keep_alpha,
            "path": str(dest),
            "provider": cleaned_provider,
            "seconds": None,
            "seed": take_num,
            "source_file": str(src),
            "take": take_num,
        }
        takes.append(entry)
        added.append(entry)

    updated_manifest: dict[str, Any] = {
        "kind": kind,
        "name": name,
        "prompt": cleaned_prompt,
        "project_style": style,
        "provider": cleaned_provider,
        "takes": takes,
    }
    _atomic_write_json(manifest_file, updated_manifest)

    sheet_paths = [Path(str(t["path"])) for t in takes if Path(str(t["path"])).is_file()]
    sheet_labels = [
        f"take {t.get('take', t.get('seed'))}" for t in takes if Path(str(t["path"])).is_file()
    ]
    if sheet_paths:
        compare(sheet_paths, sheet_labels, sheet_file)

    return {
        "kind": kind,
        "name": name,
        "provider": cleaned_provider,
        "prompt": cleaned_prompt,
        "project_style": style,
        "images": added,
        "takes": takes,
        "manifest": str(manifest_file),
        "contact_sheet": str(sheet_file),
    }
