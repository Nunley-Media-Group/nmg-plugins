"""VRAM-compressed texture import settings and project-wide refresh (#329).

Headless Godot does not run the editor's 3D texture detection, so finalized textures would
otherwise import Lossless with no mipmaps. This module owns the contract's per-texture ``.import``
parameters and the ``project.godot`` format-family keys:

- ``T_*_BC``, ``T_*_BC_<Variant>``, ``T_*_ORM`` (and extracted ``.glb`` copies) ->
  VRAM Compressed (``compress/mode=2``), ``compress/high_quality=false``,
  ``compress/normal_map=0``, ``mipmaps/generate=true``.
- ``T_*_N`` (and extracted ``.glb`` copies) -> same, with ``compress/normal_map=1``.
- Terrain ``T_<Name>_Splat`` and ``T_<Name>_Height`` -> Lossless (``compress/mode=0``),
  ``compress/high_quality=false``, ``compress/normal_map=0``, ``mipmaps/generate=false``.
- ``project.godot`` enables both ``import_s3tc_bptc`` and ``import_etc2_astc``.
"""

from __future__ import annotations

import json
from collections.abc import Collection, Mapping, Sequence
from pathlib import Path
from typing import Any, Final

from nmg_game_dev.design.paths import project_root as resolve_project_root
from nmg_game_dev.pipeline.errors import PipelineError

from . import binary as godot_binary
from .project import PROJECT_FILE, ConfigKey, find_project, has_importer, set_keys
from .runner import GodotRunner, SubprocessGodotRunner, import_project

TEXTURE_SETTINGS_VERSION: Final = "1"
TEXTURE_IMPORTER: Final = '"texture"'
VARIANTS: Final = ("Desktop", "Mobile")
VARIANTS_SIDECAR: Final = "nmg-variants.json"

VRAM_FORMAT_KEYS: Final[dict[ConfigKey, str]] = {
    ("rendering", "textures/vram_compression/import_s3tc_bptc"): "true",
    ("rendering", "textures/vram_compression/import_etc2_astc"): "true",
}

COLOR_ORM_PARAMS: Final[dict[ConfigKey, str]] = {
    ("params", "compress/mode"): "2",
    ("params", "compress/high_quality"): "false",
    ("params", "compress/normal_map"): "0",
    ("params", "mipmaps/generate"): "true",
}
NORMAL_PARAMS: Final[dict[ConfigKey, str]] = {
    ("params", "compress/mode"): "2",
    ("params", "compress/high_quality"): "false",
    ("params", "compress/normal_map"): "1",
    ("params", "mipmaps/generate"): "true",
}
LOSSLESS_PARAMS: Final[dict[ConfigKey, str]] = {
    ("params", "compress/mode"): "0",
    ("params", "compress/high_quality"): "false",
    ("params", "compress/normal_map"): "0",
    ("params", "mipmaps/generate"): "false",
}

_IMAGE_SUFFIXES: Final = frozenset({".png", ".jpg", ".jpeg", ".tga", ".webp", ".bmp"})
_TERRAIN_LOSSLESS_SUFFIXES: Final = ("_Splat", "_Height")
_NORMAL_SUFFIX: Final = "_N"


def import_settings_path(texture: Path) -> Path:
    """Return the ``.import`` file Godot keeps beside ``texture``."""
    return texture.with_name(texture.name + ".import")


def ensure_vram_format_keys(project: Path) -> bool:
    """Ensure ``project.godot`` enables S3TC/BPTC and ETC2/ASTC. Returns whether it wrote."""
    path = project / PROJECT_FILE
    text = path.read_text(encoding="utf-8")
    updated = set_keys(text, VRAM_FORMAT_KEYS)
    if updated == text:
        return False
    path.write_text(updated, encoding="utf-8")
    return True


def classify_texture(
    path: Path,
    *,
    glb_stems: Collection[str],
    is_terrain: bool = False,
) -> dict[ConfigKey, str] | None:
    """Return the import parameters for a finalized texture, or ``None`` if not a contract texture.

    Matches both separate ``T_*`` textures and image copies Godot extracted from a ``.glb`` in the
    same folder (``<glb_stem>_T_*``).
    """
    if path.suffix.lower() not in _IMAGE_SUFFIXES:
        return None
    stem = path.stem
    logical: str | None = None
    if stem.startswith("T_"):
        logical = stem
    else:
        for glb_stem in glb_stems:
            prefix = f"{glb_stem}_"
            if stem.startswith(prefix) and stem[len(prefix) :].startswith("T_"):
                logical = stem[len(prefix) :]
                break
    if logical is None:
        return None
    if is_terrain and logical.endswith(_TERRAIN_LOSSLESS_SUFFIXES):
        return LOSSLESS_PARAMS
    return NORMAL_PARAMS if logical.endswith(_NORMAL_SUFFIX) else COLOR_ORM_PARAMS


def write_texture_import(texture: Path, params: Mapping[ConfigKey, str]) -> bool:
    """Write or update ``texture``'s ``.import`` with ``params``. Returns whether it wrote.

    Overwrites only the pipeline-owned keys in ``params`` (and ensures ``importer="texture"`` in
    ``[remap]``), preserving ``uid``, ``path``, ``[deps]``, and every other existing key.
    """
    settings = import_settings_path(texture)
    if not settings.is_file():
        lines = [
            "[remap]",
            "",
            f"importer={TEXTURE_IMPORTER}",
            'type="CompressedTexture2D"',
            "",
            "[params]",
            "",
            *(f"{key}={value}" for (_section, key), value in params.items()),
        ]
        settings.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return True

    text = settings.read_text(encoding="utf-8")
    updates = dict(params)
    if not has_importer(text, TEXTURE_IMPORTER):
        updates[("remap", "importer")] = TEXTURE_IMPORTER
    updated = set_keys(text, updates)
    if updated == text:
        return False
    settings.write_text(updated, encoding="utf-8")
    return True


def apply_variant_textures(folder: Path, *, is_terrain: bool = False) -> list[Path]:
    """Apply texture import settings to every contract texture in ``folder``.

    Returns the sorted list of texture paths whose ``.import`` file was written or updated.
    """
    if not folder.is_dir():
        return []
    glb_stems = {path.stem for path in folder.glob("*.glb")}
    changed: list[Path] = []
    for path in sorted(folder.iterdir()):
        if not path.is_file():
            continue
        params = classify_texture(path, glb_stems=glb_stems, is_terrain=is_terrain)
        if params is not None and write_texture_import(path, params):
            changed.append(path)
    return changed


def refresh_texture_imports(
    project: str | Path | None = None,
    *,
    assets: Sequence[Mapping[str, str]] | None = None,
    export_root: str | Path | None = None,
    runner: GodotRunner | None = None,
    timeout: float | None = None,
) -> dict[str, Any]:
    """Apply contract texture import settings to existing finalized assets without Blender (#329).

    When nothing changes (all finalized texture ``.import`` files and ``project.godot`` already
    match), writes nothing and skips starting Godot.
    """
    root = Path(project) if project is not None else resolve_project_root()
    assets_root = Path(export_root) if export_root is not None else root / "game" / "assets"
    godot_project = find_project(assets_root)
    folders = _discover_asset_folders(assets_root, assets)

    project_path = godot_project / PROJECT_FILE
    project_text = project_path.read_text(encoding="utf-8")
    updated_project = set_keys(project_text, VRAM_FORMAT_KEYS)
    project_updated = updated_project != project_text
    pending_textures = _pending_variant_textures(folders)

    if not pending_textures and not project_updated:
        return {"changed_textures": [], "project_updated": False, "imported": False}

    # Resolve Godot before mutating any file so godot.not_found leaves the project untouched.
    godot = (
        runner
        if runner is not None
        else SubprocessGodotRunner(
            godot_binary.resolve_godot(default_app=godot_binary.DEFAULT_GODOT_APP_BINARY)
        )
    )
    if project_updated:
        project_path.write_text(updated_project, encoding="utf-8")
    changed_paths: list[Path] = []
    for tex, params in pending_textures:
        if write_texture_import(tex, params):
            changed_paths.append(tex)
    import_project(godot, godot_project, timeout=timeout)

    # Extracted .glb image copies appear only after Godot imports the .glb once.
    second_pass: list[Path] = []
    for asset_dir, is_terrain in folders:
        for variant in VARIANTS:
            second_pass.extend(apply_variant_textures(asset_dir / variant, is_terrain=is_terrain))
    if second_pass:
        import_project(godot, godot_project, timeout=timeout)
        changed_paths.extend(second_pass)

    seen = sorted(
        {path.resolve().relative_to(godot_project.resolve()).as_posix() for path in changed_paths}
    )
    return {
        "changed_textures": seen,
        "project_updated": project_updated,
        "imported": True,
    }


def _pending_variant_textures(
    folders: Sequence[tuple[Path, bool]],
) -> list[tuple[Path, Mapping[ConfigKey, str]]]:
    pending: list[tuple[Path, Mapping[ConfigKey, str]]] = []
    for asset_dir, is_terrain in folders:
        for variant in VARIANTS:
            folder = asset_dir / variant
            if not folder.is_dir():
                continue
            glb_stems = {path.stem for path in folder.glob("*.glb")}
            for path in sorted(folder.iterdir()):
                if not path.is_file():
                    continue
                params = classify_texture(path, glb_stems=glb_stems, is_terrain=is_terrain)
                if params is not None and _texture_import_needs_update(path, params):
                    pending.append((path, params))
    return pending


def _texture_import_needs_update(texture: Path, params: Mapping[ConfigKey, str]) -> bool:
    settings = import_settings_path(texture)
    if not settings.is_file():
        return True
    text = settings.read_text(encoding="utf-8")
    updates = dict(params)
    if not has_importer(text, TEXTURE_IMPORTER):
        updates[("remap", "importer")] = TEXTURE_IMPORTER
    return set_keys(text, updates) != text


def _discover_asset_folders(
    assets_root: Path,
    assets: Sequence[Mapping[str, str]] | None,
) -> list[tuple[Path, bool]]:
    if assets is not None:
        selected: list[tuple[Path, bool]] = []
        for entry in assets:
            category = entry.get("category")
            collection = entry.get("collection")
            if not category or not collection:
                raise PipelineError(
                    code="finalize.invalid_request",
                    message=(
                        f"Each asset entry must include category and collection (got {entry!r})."
                    ),
                    remediation="Pass objects with non-empty category and collection keys.",
                    stage="import_godot",
                )
            folder = assets_root / category / collection
            selected.append((folder, _is_terrain_folder(folder)))
        return selected

    if not assets_root.is_dir():
        return []
    found: list[tuple[Path, bool]] = []
    for sidecar in sorted(assets_root.glob(f"*/*/{VARIANTS_SIDECAR}")):
        folder = sidecar.parent
        found.append((folder, _is_terrain_folder(folder)))
    return found


def _is_terrain_folder(folder: Path) -> bool:
    sidecar = folder / VARIANTS_SIDECAR
    if not sidecar.is_file():
        return False
    try:
        data: Any = json.loads(sidecar.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict):
        return False
    return bool(data.get("terrain")) or data.get("class") == "terrain"


__all__ = [
    "COLOR_ORM_PARAMS",
    "LOSSLESS_PARAMS",
    "NORMAL_PARAMS",
    "TEXTURE_IMPORTER",
    "TEXTURE_SETTINGS_VERSION",
    "VRAM_FORMAT_KEYS",
    "apply_variant_textures",
    "classify_texture",
    "ensure_vram_format_keys",
    "import_settings_path",
    "refresh_texture_imports",
    "write_texture_import",
]
