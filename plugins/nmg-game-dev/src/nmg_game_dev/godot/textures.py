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
from urllib.parse import unquote

from nmg_game_dev.design.paths import project_root as resolve_project_root
from nmg_game_dev.pipeline.errors import PipelineError

from . import binary as godot_binary
from .project import (
    PROJECT_FILE,
    ConfigKey,
    find_project,
    has_importer,
    read_glb_json,
    res_path,
    set_keys,
)
from .runner import GodotRunner, SubprocessGodotRunner, import_project

TEXTURE_SETTINGS_VERSION: Final = "1"
EXTERNAL_TEXTURES_VERSION: Final = "2"
TEXTURE_IMPORTER: Final = '"texture"'
VARIANTS: Final = ("Desktop", "Mobile")
VARIANTS_SIDECAR: Final = "nmg-variants.json"
_STAGE: Final = "import_godot"
_TEXTURE_MISSING_REMEDIATION: Final = (
    "Rerun the export step so each variant folder holds every T_*.png referenced by <Name>.glb."
)
_MISMATCH_REMEDIATION: Final = (
    "Re-export the asset so <Name>.glb references the T_*.png files beside it, then rerun "
    "import_godot."
)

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


def expected_glb_textures(glb: Path) -> dict[str, dict[str, str]]:
    """Return ``{material_name: {slot: filename}}`` referenced by ``glb``'s materials.

    Maps glTF PBR texture references to Godot ``BaseMaterial3D`` slot names (``albedo``,
    ``normal``, ``roughness``, ``metallic``, ``ao``). Non-glTF stubs return ``{}``.
    """
    doc = read_glb_json(glb)
    if doc is None:
        return {}
    images = doc.get("images")
    textures = doc.get("textures")
    materials = doc.get("materials")
    if not isinstance(images, list) or not isinstance(textures, list):
        return {}
    if not isinstance(materials, list):
        return {}

    def _image_file(tex_ref: object) -> str | None:
        if not isinstance(tex_ref, dict):
            return None
        tex_idx = tex_ref.get("index")
        if not isinstance(tex_idx, int) or not (0 <= tex_idx < len(textures)):
            return None
        tex_obj = textures[tex_idx]
        if not isinstance(tex_obj, dict):
            return None
        img_idx = tex_obj.get("source")
        if not isinstance(img_idx, int) or not (0 <= img_idx < len(images)):
            return None
        img_obj = images[img_idx]
        if not isinstance(img_obj, dict):
            return None
        uri = img_obj.get("uri")
        if isinstance(uri, str) and uri and not uri.startswith("data:"):
            return Path(unquote(uri)).name
        raw_name = img_obj.get("name")
        if isinstance(raw_name, str) and raw_name:
            return raw_name if raw_name.lower().endswith(".png") else f"{raw_name}.png"
        return None

    result: dict[str, dict[str, str]] = {}
    for material in materials:
        if not isinstance(material, dict):
            continue
        mat_name = material.get("name")
        if not isinstance(mat_name, str) or not mat_name:
            continue
        slots: dict[str, str] = {}
        pbr = material.get("pbrMetallicRoughness")
        if isinstance(pbr, dict):
            bc = _image_file(pbr.get("baseColorTexture"))
            if bc is not None:
                slots["albedo"] = bc
            mr = _image_file(pbr.get("metallicRoughnessTexture"))
            if mr is not None:
                slots["roughness"] = mr
                slots["metallic"] = mr
        nrm = _image_file(material.get("normalTexture"))
        if nrm is not None:
            slots["normal"] = nrm
        occ = _image_file(material.get("occlusionTexture"))
        if occ is not None:
            slots["ao"] = occ
        if slots:
            result[mat_name] = slots
    return result


def check_expected_textures(variant: str, folder: Path, glb: Path) -> dict[str, dict[str, str]]:
    """Verify every ``T_*.png`` referenced by ``glb`` exists in ``folder`` before import (#332).

    Raises ``import_godot.texture_missing`` naming ``variant`` and the missing file.
    """
    expected = expected_glb_textures(glb)
    checked: set[str] = set()
    for slots in expected.values():
        for filename in sorted(slots.values()):
            if filename in checked:
                continue
            checked.add(filename)
            if not (folder / filename).is_file():
                raise PipelineError(
                    code="import_godot.texture_missing",
                    message=f"{variant} is missing texture {filename} required by {glb.name} "
                    f"in {folder}.",
                    remediation=_TEXTURE_MISSING_REMEDIATION,
                    stage=_STAGE,
                )
    return expected


def find_extracted_copies(folder: Path, glb_name: str) -> list[Path]:
    """Return legacy extracted image copies and their ``.import`` files tied to ``glb_name``.

    Only matches files named ``<glb_stem>_<logical_stem>.<img_ext>`` (or its ``.import``) where
    ``<logical_stem>`` starts with ``T_`` and is either referenced by ``glb_name``, present as a
    sibling ``<logical_stem>.png``, or prefixed ``T_<glb_stem>_``. Never touches ``T_*`` contract
    textures, material-variant textures, ``.tres``, sidecars, or unrelated images (#332 AC6).
    """
    if not folder.is_dir():
        return []
    glb_stem = Path(glb_name).stem
    prefix = f"{glb_stem}_"
    glb_stems = {
        Path(filename).stem
        for slots in expected_glb_textures(folder / glb_name).values()
        for filename in slots.values()
    }
    sibling_t_stems = {p.stem for p in folder.iterdir() if p.is_file() and p.stem.startswith("T_")}
    known_stems = glb_stems | sibling_t_stems
    asset_prefix = f"T_{glb_stem}_"

    def _is_extracted_image_name(image_name: str) -> bool:
        image_path = Path(image_name)
        if image_path.suffix.lower() not in _IMAGE_SUFFIXES:
            return False
        stem = image_path.stem
        if stem.startswith("T_") or not stem.startswith(prefix):
            return False
        logical = stem[len(prefix) :]
        if not logical.startswith("T_"):
            return False
        return logical in known_stems or logical.startswith(asset_prefix)

    found: list[Path] = []
    for entry in sorted(folder.iterdir()):
        if not entry.is_file():
            continue
        if _is_extracted_image_name(entry.name):
            found.append(entry)
        elif entry.name.endswith(".import") and _is_extracted_image_name(
            entry.name[: -len(".import")]
        ):
            found.append(entry)
    return found


def remove_extracted_copies(project: Path, folder: Path, glb_name: str) -> list[str]:
    """Delete legacy extracted copies for ``glb_name`` and return project-relative paths."""
    removed: list[str] = []
    project_root = project.resolve()
    for path in find_extracted_copies(folder, glb_name):
        rel = path.resolve().relative_to(project_root).as_posix()
        path.unlink(missing_ok=True)
        removed.append(rel)
    return sorted(set(removed))


def verify_mesh_textures(
    variant: str,
    folder: Path,
    expected_by_mat: Mapping[str, Mapping[str, str]],
    measured_materials: Mapping[str, Sequence[Mapping[str, Any]]],
    project: Path,
) -> dict[str, list[dict[str, Any]]]:
    """Verify every probed material texture points to the sibling ``T_*.png`` in ``folder``.

    Raises ``import_godot.mismatch`` naming the variant, mesh, material, and texture whenever a
    texture is embedded (empty ``resource_path``), missing, or points at a different file.
    """
    folder_res = res_path(project, folder)
    verified: dict[str, list[dict[str, Any]]] = {}
    for mesh_name in sorted(measured_materials):
        slots_list = [dict(entry) for entry in measured_materials[mesh_name]]
        for mat_entry in slots_list:
            mat_name = str(mat_entry.get("name", ""))
            raw_tex = mat_entry.get("textures")
            textures = dict(raw_tex) if isinstance(raw_tex, dict) else {}
            expected_slots = expected_by_mat.get(mat_name, {})
            for slot, filename in sorted(expected_slots.items()):
                want = f"{folder_res}/{filename}"
                got = textures.get(slot)
                if (
                    got != want
                    and slot in ("roughness", "metallic")
                    and textures.get("orm") == want
                ):
                    continue
                if got != want:
                    actual_label = got if isinstance(got, str) and got else "<embedded/missing>"
                    raise PipelineError(
                        code="import_godot.mismatch",
                        message=f"{variant} mesh {mesh_name} material {mat_name} texture {slot}: "
                        f"expected {want}, imported {actual_label}.",
                        remediation=_MISMATCH_REMEDIATION,
                        stage=_STAGE,
                    )
                if slot == "ao" and "ao_enabled" in mat_entry and not bool(mat_entry["ao_enabled"]):
                    raise PipelineError(
                        code="import_godot.mismatch",
                        message=f"{variant} mesh {mesh_name} material {mat_name}: "
                        f"expected ao_enabled=true for {want}, imported ao_enabled=false.",
                        remediation=_MISMATCH_REMEDIATION,
                        stage=_STAGE,
                    )
            for slot, raw_path in sorted(textures.items()):
                tex_path = str(raw_path) if raw_path is not None else ""
                if not tex_path:
                    raise PipelineError(
                        code="import_godot.mismatch",
                        message=f"{variant} mesh {mesh_name} material {mat_name} texture {slot}: "
                        f"expected {folder_res}/T_*.png, imported <embedded>.",
                        remediation=_MISMATCH_REMEDIATION,
                        stage=_STAGE,
                    )
                parent, sep, name = tex_path.rpartition("/")
                if not sep or parent != folder_res or not name.startswith("T_"):
                    raise PipelineError(
                        code="import_godot.mismatch",
                        message=f"{variant} mesh {mesh_name} material {mat_name} texture {slot}: "
                        f"expected {folder_res}/T_*.png, imported {tex_path}.",
                        remediation=_MISMATCH_REMEDIATION,
                        stage=_STAGE,
                    )
        verified[mesh_name] = slots_list
    return verified


__all__ = [
    "COLOR_ORM_PARAMS",
    "EXTERNAL_TEXTURES_VERSION",
    "LOSSLESS_PARAMS",
    "NORMAL_PARAMS",
    "TEXTURE_IMPORTER",
    "TEXTURE_SETTINGS_VERSION",
    "VRAM_FORMAT_KEYS",
    "apply_variant_textures",
    "check_expected_textures",
    "classify_texture",
    "ensure_vram_format_keys",
    "expected_glb_textures",
    "find_extracted_copies",
    "import_settings_path",
    "refresh_texture_imports",
    "remove_extracted_copies",
    "verify_mesh_textures",
    "write_texture_import",
]
