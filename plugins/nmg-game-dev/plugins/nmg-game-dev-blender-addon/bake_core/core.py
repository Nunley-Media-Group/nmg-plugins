"""bake_asset and run_for_mcp: the one implementation behind the operator, the Blender MCP call,
and the pipeline texture stage.

Order: validate budgets and materials, return a cache hit if nothing changed, render the pre-bake
proof, bake and pack the channels, retire the authored materials, rewire, render the post-bake
proof, and gate on its tolerance. A failure after the first mutation restores the file (state.py).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import bpy

from ..contract_core.texel import is_trim_atlas
from ..utils.budgets import BudgetOverrideError, resolve_budget
from . import bake, cache, pack, proof, rewire, tiling, uv
from .errors import BakeError
from .inspect import (
    AlreadyBakedInfo,
    check_misnamed_datablocks,
    classify_already_baked,
    extract_prebake_channel_images,
    inspect_materials,
)
from .state import BakeState


@dataclass
class _TextureSet:
    """One output set: the authored sources it covers and the float images it was baked into."""

    part: str
    sources: list[bpy.types.Material]
    source_names: list[str]
    images: dict[str, bpy.types.Image]
    paths: dict[str, dict[str, Path]] = field(default_factory=dict)


def bake_asset(
    collection: str,
    asset_class: str,
    out_dir: str | Path,
    budgets_path: str | Path | None = None,
    device: str = "GPU",
    samples: int = 32,
    *,
    rename_only: bool = False,
) -> dict[str, Any]:
    """Bake the collection's authored materials to contract textures. Returns the result dict.

    When ``rename_only=True``, already-baked PBR materials whose image datablocks are misnamed
    are renamed, packed, and rewired to contract names without launching Cycles (#387).

    Raises BakeError (code texture.bake_failed or bake.misnamed_image_datablocks) with a reason,
    a message naming the target, and a remediation. On a raised error the file is restored to its
    state before the call.
    """
    try:
        return _bake(
            collection,
            asset_class,
            Path(out_dir),
            budgets_path,
            device,
            samples,
            rename_only=rename_only,
        )
    except BakeError:
        raise
    except Exception as exc:
        raise BakeError(
            "internal_error",
            f"Unexpected error while baking '{collection}': {exc}",
            target=collection,
        ) from exc


def run_for_mcp(**kwargs: Any) -> dict[str, Any]:
    """The MCP entry point: the result dict, or {"error": {...}} instead of raising."""
    try:
        return bake_asset(**kwargs)
    except BakeError as error:
        return {"error": error.as_dict()}


def _bake(
    collection_name: str,
    asset_class: str,
    out: Path,
    budgets_path: str | Path | None,
    device: str,
    samples: int,
    *,
    rename_only: bool = False,
) -> dict[str, Any]:
    collection = bpy.data.collections.get(collection_name)
    if collection is None:
        raise BakeError(
            "collection_missing",
            f"No collection named {collection_name} is in the open file.",
            target=collection_name,
        )
    desktop, mobile = _budgets(asset_class, budgets_path)
    desktop_px = desktop["max_texture_px"]
    mobile_px = mobile["max_texture_px"]
    # Terrain layers tile like environment pieces (#154). A reduced environment piece keeps its
    # atlas (#139): only an untagged one tiles. Terrain's material limit is the Desktop one,
    # because the Mobile layer reduction happens in the variants step.
    tiled = asset_class == "terrain" or (
        asset_class == "environment_piece" and not collection.get("nmg_reduced")
    )
    mode = "tiling" if tiled else "unique"
    material_limit = desktop["materials"] if asset_class == "terrain" else mobile["materials"]
    meshes = sorted(
        (obj for obj in collection.all_objects if obj.type == "MESH"), key=lambda obj: obj.name
    )
    if not meshes:
        raise BakeError(
            "no_mesh",
            f"Collection {collection_name} has no mesh objects to bake.",
            target=collection_name,
        )
    sources = inspect_materials(meshes)
    merged = mode == "unique" and len(sources) > mobile["materials"]
    if mode == "tiling" and len(sources) > material_limit:
        raise BakeError(
            "material_limit",
            f"{collection_name} has {len(sources)} tiling materials; the {asset_class} limit "
            f"is {material_limit}.",
            target=collection_name,
        )

    settings = {
        "asset_class": asset_class,
        "mode": mode,
        "budget": {"desktop": desktop, "mobile": mobile},
        "version": cache.BAKE_VERSION,
    }
    if rename_only:
        settings["rename_only"] = True
    source_hash = cache.hash_asset(meshes, settings)
    manifest = cache.read_manifest(out)
    if cache.is_cache_hit(manifest, source_hash) and manifest is not None:
        return {**manifest, "cache_hit": True}

    individual_names = rewire.part_names(sources, collection_name, merged=False)
    if rename_only:
        return _rename_only(
            collection,
            collection_name,
            asset_class,
            mode,
            meshes,
            sources,
            individual_names,
            out,
            settings,
            source_hash,
            desktop_px,
            mobile_px,
        )

    # Refuse silent re-bakes of already-baked PBR materials with misnamed datablocks (#387).
    check_misnamed_datablocks(sources, collection_name, individual_names, allow_body_name=merged)

    names = rewire.part_names(sources, collection_name, merged)
    out.mkdir(parents=True, exist_ok=True)
    with BakeState(collection, meshes) as state:
        state.track_names([*sources, *rewire.contract_images(sources)])
        prebake_images = {
            source.as_pointer(): extract_prebake_channel_images(source) for source in sources
        }
        check_ao_flat = mode == "unique" and proof.is_self_occluding(meshes)
        state.make_render_enabled()
        device_used = bake.select_device(device)
        bake.configure(samples)
        frame = proof.frame_for(collection)
        pre_bake = out / f"{collection_name}_prebake.png"
        proof.render_three_quarter(collection, pre_bake, frame)
        bpy.ops.wm.save_as_mainfile(
            filepath=str(out / f"{collection_name}_prebake.blend"), copy=True
        )

        unwrapped = False
        texel_density: dict[str, list[dict[str, Any]]] = {}
        if mode == "unique":
            groups = uv.faces_of(meshes, _source_map(meshes, sources, merged))
            if not uv.layout_is_valid(meshes, groups.values()):
                uv.joint_unwrap(meshes)
                unwrapped = True
            sets = _bake_unique(meshes, sources, names, merged, collection_name, desktop_px)
        else:
            uv.require_uv_layers(meshes)
            texel_density = tiling.check_density(meshes, desktop_px, mobile_px)
            sets = _bake_tiling(sources, names, collection_name, desktop_px)

        channel_reports: dict[str, Any] = {}
        warnings: list[dict[str, Any]] = []
        for item in sets:
            rgba = {channel: pack.read_rgba(image) for channel, image in item.images.items()}
            _pack_rgba(item, rgba, collection_name, mode, out, desktop_px, mobile_px)
            mat_name = f"M_{collection_name}_{item.part}"
            ao_rgba = rgba["AO"]
            mask = ao_rgba[..., 3] > 0.5
            item_pre = (
                proof.read_prebake_channel_means(
                    prebake_images.get(item.sources[0].as_pointer(), {}),
                    bake_mask=mask if (mode == "unique" and not unwrapped) else None,
                )
                if len(item.sources) == 1
                else {}
            )
            post_arrays = {
                "BC": pack.base_color_rgb(rgba["BC"]),
                "R": rgba["ROUGH"][..., 0],
                "M": rgba["METAL"][..., 0],
                "AO": ao_rgba[..., 0],
            }
            ch_report = proof.evaluate_channel_metrics(
                item_pre,
                post_arrays,
                post_mask=mask,
                check_ao_flat=check_ao_flat,
            )
            channel_reports[mat_name] = ch_report
            washout = proof.check_mirror_metallic_washout(
                mat_name,
                post_arrays["BC"],
                post_arrays["M"],
                post_arrays["R"],
                mask=mask,
            )
            if washout is not None:
                warnings.append(washout)
            ao_entry = ch_report.get("AO", {})
            if check_ao_flat and not bool(ao_entry.get("passed", True)):
                _discard_outputs(sets, out)
                raise BakeError(
                    "flat_ao",
                    proof.format_flat_ao_failure(mat_name, ao_entry),
                    target=collection_name,
                )
            if proof.failing_deltas(ch_report):
                _discard_outputs(sets, out)
                raise BakeError(
                    "channel_delta_exceeded",
                    proof.format_delta_failure(mat_name, ch_report),
                    target=collection_name,
                )
        for item in sets:
            for image in item.images.values():
                bpy.data.images.remove(image)

        if mode == "unique":
            if unwrapped:
                uv.finalize_unwrap(meshes)
        else:
            uv.finalize_tiling(meshes)

        rewire.retire(sources)
        replacements: dict[int, bpy.types.Material] = {}
        for item in sets:
            material = rewire.build_material(
                f"M_{collection_name}_{item.part}",
                collection_name,
                item.part,
                item.paths["desktop"],
                trim_atlas=any(is_trim_atlas(source) for source in item.sources),
            )
            for source in item.sources:
                replacements[source.as_pointer()] = material
        rewire.assign(meshes, replacements)
        if merged:
            body = replacements[sets[0].sources[0].as_pointer()]
            rewire.collapse(meshes, body)

        baked = out / f"{collection_name}_baked.png"
        proof.render_three_quarter(collection, baked, frame)
        metrics = proof.compare(pre_bake, baked)
        if not proof.within_tolerance(metrics):
            _discard_outputs(sets, out)
            raise BakeError(
                "proof_mismatch",
                f"The baked render of {collection_name} differs from the pre-bake render: mean "
                f"difference {metrics['mean_abs_diff']:.4f} (limit {proof.MEAN_TOLERANCE}), "
                f"outlier ratio {metrics['outlier_ratio']:.4f} (limit {proof.OUTLIER_TOLERANCE}). "
                f"Pre-bake: {pre_bake}; baked: {baked}.",
                target=collection_name,
            )
        baked_hash = cache.hash_asset(meshes, settings)
        result = _result(
            collection_name,
            asset_class,
            mode,
            merged,
            device_used,
            out,
            source_hash,
            baked_hash,
            desktop_px,
            mobile_px,
            sets,
            metrics,
            pre_bake,
            baked,
            texel_density=texel_density,
            channel_reports=channel_reports,
            warnings=warnings,
        )
    cache.write_manifest(out, result)
    return result


def _discard_outputs(sets: list[_TextureSet], out: Path) -> None:
    """Remove the PNGs and manifest a failed run wrote, so no stale cache entry survives.

    The run overwrote the previous outputs, so the old manifest no longer matches their content.
    Removing both makes the next run bake from the authored materials instead of hitting the cache.
    """
    for item in sets:
        for variant in item.paths.values():
            for path in variant.values():
                path.unlink(missing_ok=True)
    (out / cache.MANIFEST).unlink(missing_ok=True)


def _budgets(
    asset_class: str, budgets_path: str | Path | None
) -> tuple[dict[str, int], dict[str, int]]:
    path = budgets_path or None
    try:
        desktop = resolve_budget(asset_class, path, "desktop")
        mobile = resolve_budget(asset_class, path, "mobile")
    except BudgetOverrideError as error:
        raise BakeError(
            "budget_invalid",
            error.message,
            target=asset_class,
            remediation=error.remediation,
        ) from error
    for label, budget in (("Desktop", desktop), ("Mobile", mobile)):
        size = budget["max_texture_px"]
        if size <= 0 or size & (size - 1):
            raise BakeError(
                "budget_invalid",
                f"{label} texture size {size} for {asset_class} is not a power of two.",
                target=asset_class,
            )
    return desktop, mobile


def _source_map(
    meshes: list[bpy.types.Object], sources: list[bpy.types.Material], merged: bool
) -> dict[str, list[int]]:
    """For each mesh, the source index behind each slot (all zero when merging)."""
    index_of = {source.as_pointer(): index for index, source in enumerate(sources)}
    return {
        obj.name: [
            0 if merged else index_of[slot.material.as_pointer()] for slot in obj.material_slots
        ]
        for obj in meshes
    }


def _bake_unique(
    meshes: list[bpy.types.Object],
    sources: list[bpy.types.Material],
    names: list[str],
    merged: bool,
    asset: str,
    size: int,
) -> list[_TextureSet]:
    """Bake every channel. One atlas when merged, otherwise one set per authored material."""
    if merged:
        images = {
            channel: bake.new_channel_image(f"__nmg_{asset}_Body_{channel}", size)
            for channel in bake.CHANNELS
        }
        for channel in bake.CHANNELS:
            bake.bake_channel(meshes, sources, [images[channel]] * len(sources), channel, size)
        return [_TextureSet("Body", list(sources), [s.name for s in sources], images)]
    per_source = [
        {
            channel: bake.new_channel_image(f"__nmg_{asset}_{part}_{channel}", size)
            for channel in bake.CHANNELS
        }
        for part in names
    ]
    for channel in bake.CHANNELS:
        bake.bake_channel(
            meshes, sources, [images[channel] for images in per_source], channel, size
        )
    return [
        _TextureSet(part, [source], [source.name], images)
        for part, source, images in zip(names, sources, per_source, strict=True)
    ]


def _bake_tiling(
    sources: list[bpy.types.Material], names: list[str], asset: str, size: int
) -> list[_TextureSet]:
    """Bake each tiling material on its own 1 m tile, with every other object hidden from the bake.

    The image is one UV period, and the asset cannot occlude the tile's ambient occlusion.
    """
    sets: list[_TextureSet] = []
    for part, source in zip(names, sources, strict=True):
        tile = tiling.make_tile()
        mesh = tile.data
        mesh.materials.append(source)
        try:
            with tiling.isolated(tile):
                images = {
                    channel: bake.new_channel_image(f"__nmg_{asset}_{part}_{channel}", size)
                    for channel in bake.CHANNELS
                }
                for channel in bake.CHANNELS:
                    bake.bake_channel(
                        [tile],
                        [source],
                        [images[channel]],
                        channel,
                        size,
                        allow_ao_fallback=False,
                    )
        finally:
            bpy.data.objects.remove(tile, do_unlink=True)
            bpy.data.meshes.remove(mesh)
        sets.append(_TextureSet(part, [source], [source.name], images))
    return sets


def _rename_only(
    collection: bpy.types.Collection,
    collection_name: str,
    asset_class: str,
    mode: str,
    meshes: list[bpy.types.Object],
    sources: list[bpy.types.Material],
    parts: list[str],
    out: Path,
    settings: dict[str, Any],
    source_hash: str,
    desktop_px: int,
    mobile_px: int,
) -> dict[str, Any]:
    """Rename, pack, export PNGs, and rewire already-baked PBR materials without Cycles (#387)."""
    infos: list[AlreadyBakedInfo] = []
    for source, part in zip(sources, parts, strict=True):
        info = classify_already_baked(source, collection_name, part)
        if info is None:
            raise BakeError(
                "misnamed_image_datablocks",
                f"Material '{source.name}' is not an already-baked image-only PBR material; "
                "cannot run rename_only.",
                target=source.name,
                code="bake.misnamed_image_datablocks",
            )
        missing = [role for role in ("BC", "N", "ORM") if role not in info.channel_images]
        if missing:
            raise BakeError(
                "misnamed_image_datablocks",
                f"Material '{source.name}' is missing {', '.join(missing)} image datablock(s); "
                "cannot run rename_only.",
                target=source.name,
                code="bake.misnamed_image_datablocks",
            )
        infos.append(info)

    tracked_images = [img for info in infos for img in info.channel_images.values()]
    out.mkdir(parents=True, exist_ok=True)
    sets: list[_TextureSet] = []
    channel_reports: dict[str, Any] = {}
    warnings: list[dict[str, Any]] = []
    with BakeState(collection, meshes) as state:
        state.track_names([*sources, *rewire.contract_images(sources), *tracked_images])
        try:
            rewire.retire(sources)
            replacements: dict[int, bpy.types.Material] = {}
            desktop_dir = out / "Desktop"
            mobile_dir = out / "Mobile"
            desktop_dir.mkdir(parents=True, exist_ok=True)
            mobile_dir.mkdir(parents=True, exist_ok=True)
            mobile_limit = min(mobile_px, desktop_px)
            for info in infos:
                # Measure pre-rename stats directly from source pixels (zero Cycles / gamma shift).
                bc_rgba = pack.read_rgba(info.channel_images["BC"])
                orm_rgba = pack.read_rgba(info.channel_images["ORM"])
                pre_post = {
                    "BC": bc_rgba[..., :3],
                    "R": orm_rgba[..., 1],
                    "M": orm_rgba[..., 2],
                    "AO": orm_rgba[..., 0],
                }
                ch_report = proof.compare_channels(pre_post, pre_post, check_ao_flat=False)
                mat_name = f"M_{collection_name}_{info.part}"
                channel_reports[mat_name] = ch_report
                bc_image = info.channel_images["BC"]
                bc_for_lint = (
                    pack.srgb_encode(pre_post["BC"])
                    if (bc_image.is_float or bc_image.colorspace_settings.name != "sRGB")
                    else pre_post["BC"]
                )
                lint_mask = (bc_rgba[..., 3] > 0.5) & (orm_rgba[..., 3] > 0.5)
                washout = proof.check_mirror_metallic_washout(
                    mat_name,
                    bc_for_lint,
                    pre_post["M"],
                    pre_post["R"],
                    mask=lint_mask,
                )
                if washout is not None:
                    warnings.append(washout)

                paths: dict[str, dict[str, Path]] = {"desktop": {}, "mobile": {}}
                tex_set = _TextureSet(
                    info.part, [info.material], [info.material.name], {}, paths=paths
                )
                sets.append(tex_set)
                for kind in ("BC", "N", "ORM"):
                    image = info.channel_images[kind]
                    file_name = f"T_{collection_name}_{info.part}_{kind}.png"
                    desktop_path = desktop_dir / file_name
                    mobile_path = mobile_dir / file_name
                    _save_image_copy(image, desktop_path, max_px=desktop_px)
                    paths["desktop"][kind] = desktop_path
                    _save_image_copy(image, mobile_path, max_px=mobile_limit)
                    paths["mobile"][kind] = mobile_path

                material = rewire.rename_and_wire(
                    mat_name,
                    collection_name,
                    info.part,
                    info.channel_images,
                    trim_atlas=is_trim_atlas(info.material),
                )
                replacements[info.material.as_pointer()] = material
            rewire.assign(meshes, replacements)
            baked_hash = cache.hash_asset(meshes, settings)
            result = _result(
                collection_name,
                asset_class,
                mode,
                False,
                "none",
                out,
                source_hash,
                baked_hash,
                desktop_px,
                mobile_px,
                sets,
                {"mean_abs_diff": 0.0, "outlier_ratio": 0.0},
                None,
                None,
                texel_density={},
                channel_reports=channel_reports,
                warnings=warnings,
                rename_only=True,
            )
        except Exception:
            _discard_outputs(sets, out)
            raise
    cache.write_manifest(out, result)
    return result


def _save_image_copy(image: bpy.types.Image, path: Path, *, max_px: int) -> None:
    """Save a copy of ``image`` as PNG, downscaling only when larger than ``max_px``."""
    copy = image.copy()
    try:
        width, height = copy.size
        if max(width, height) > max_px:
            scale = max_px / max(width, height)
            copy.scale(max(1, round(width * scale)), max(1, round(height * scale)))
        copy.filepath_raw = str(path)
        copy.file_format = "PNG"
        copy.save()
    finally:
        bpy.data.images.remove(copy)


def _pack_rgba(
    item: _TextureSet,
    rgba: dict[str, Any],
    asset: str,
    mode: str,
    out: Path,
    desktop_px: int,
    mobile_px: int,
) -> None:
    channels = {
        "BC": pack.base_color_rgb(rgba["BC"]),
        "N": pack.normal_rgb(rgba["N"]),
        "ORM": pack.orm_rgb(rgba["AO"], rgba["ROUGH"], rgba["METAL"]),
    }
    if mode == "tiling":
        tiling.check_seams(item.source_names[0], channels)
    item.paths = pack.pack_set(
        item.part,
        asset,
        channels,
        out / "Desktop",
        out / "Mobile",
        desktop_px,
        mobile_px,
    )


def _result(
    asset: str,
    asset_class: str,
    mode: str,
    merged: bool,
    device: str,
    out: Path,
    source_hash: str,
    baked_hash: str,
    desktop_px: int,
    mobile_px: int,
    sets: list[_TextureSet],
    metrics: dict[str, float],
    pre_bake: Path | None,
    baked: Path | None,
    *,
    texel_density: dict[str, list[dict[str, Any]]],
    channel_reports: dict[str, Any] | None = None,
    warnings: list[dict[str, Any]] | None = None,
    rename_only: bool = False,
) -> dict[str, Any]:
    desktop_paths = [path for item in sets for path in item.paths["desktop"].values()]
    mobile_paths = [path for item in sets for path in item.paths["mobile"].values()]
    count = len(sets)
    proof_payload: dict[str, Any] = {
        "pre_bake": str(pre_bake) if pre_bake is not None else None,
        "baked": str(baked) if baked is not None else None,
        "mean_abs_diff": round(metrics["mean_abs_diff"], 6),
        "outlier_ratio": round(metrics["outlier_ratio"], 6),
    }
    if channel_reports is not None:
        proof_payload["channels"] = channel_reports
    summary = (
        f"Renamed {count} material{'s' if count != 1 else ''} for {asset} ({asset_class}) "
        f"without baking: Desktop {desktop_px} px, Mobile {mobile_px} px"
        if rename_only
        else f"Baked {count} material{'s' if count != 1 else ''} for {asset} ({asset_class}): "
        f"Desktop {desktop_px} px, Mobile {mobile_px} px, proof diff {metrics['mean_abs_diff']:.3f}"
    )
    return {
        "kind": "bake",
        "asset": asset,
        "class": asset_class,
        "mode": mode,
        "merged": merged,
        "rename_only": rename_only,
        "cache_hit": False,
        "device": device,
        "manifest_path": str(out / cache.MANIFEST),
        "source_hash": source_hash,
        "baked_hash": baked_hash,
        "desktop_dir": str(out / "Desktop"),
        "mobile_dir": str(out / "Mobile"),
        "desktop_px": desktop_px,
        "mobile_px": mobile_px,
        "materials": [
            {
                "name": f"M_{asset}_{item.part}",
                "source": item.source_names,
                "desktop": {kind: str(path) for kind, path in item.paths["desktop"].items()},
                "mobile": {kind: str(path) for kind, path in item.paths["mobile"].items()},
            }
            for item in sets
        ],
        "desktop_textures": sorted(str(path) for path in desktop_paths),
        "mobile_textures": sorted(str(path) for path in mobile_paths),
        "texture_bytes_desktop": pack.file_bytes(desktop_paths),
        "texture_bytes_mobile": pack.file_bytes(mobile_paths),
        "proof": proof_payload,
        "texel_density": texel_density,
        "warnings": list(warnings or ()),
        "summary": summary,
    }
