"""Replace embedded glTF image buffer views in a ``.glb`` with external PNG URIs (#332).

Export writes ``T_<Name>_<Part>_{BC,N,ORM}.png`` beside each variant's ``<Name>.glb``. Blender's
glTF exporter still embeds those images inside the ``.glb`` binary chunk, which causes Godot's
default importer to extract duplicate ``<Name>_T_*.png`` copies. Rewriting each embedded image
entry to ``"uri": "<file>.png"`` and compacting away the dropped image buffer views lets both
Godot and Blender load the sibling ``T_*.png`` files directly with no duplicate copy.

Pure Python with no ``bpy`` import so host tests can exercise it directly.
"""

from __future__ import annotations

import json
import os
import struct
from pathlib import Path
from typing import Any, Final

EXTERNAL_TEXTURES_VERSION: Final = "2"
_GLB_MAGIC: Final = b"glTF"
_GLB_VERSION: Final = 2
_JSON_CHUNK: Final = b"JSON"
_BIN_CHUNK: Final = b"BIN\x00"
_MIME_SUFFIXES: Final[dict[str, str]] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}


def externalize_glb_images(glb_path: Path, folder: Path | None = None) -> list[str]:
    """Rewrite embedded images in ``glb_path`` to relative URIs matching files in ``folder``.

    Only images whose corresponding file already exists in ``folder`` (default: ``glb_path.parent``)
    are externalized; unreferenced image buffer views are stripped from the BIN chunk while keeping
    4-byte alignment and remapping every remaining ``bufferView`` index. Returns the sorted list
    of externalized filenames, or ``[]`` when nothing changed.
    """
    target_dir = folder if folder is not None else glb_path.parent
    raw = glb_path.read_bytes()
    parsed = _read_chunks(raw)
    if parsed is None:
        return []
    doc, bin_data = parsed
    images = doc.get("images")
    if not isinstance(images, list) or not images:
        return []

    externalized_names: list[str] = []
    externalized_indices: set[int] = set()
    candidate_bvs: set[int] = set()
    for index, image in enumerate(images):
        if not isinstance(image, dict):
            continue
        if "uri" in image or "bufferView" not in image:
            continue
        filename = _matching_filename(image, target_dir)
        if filename is None:
            continue
        bv_index = image["bufferView"]
        if isinstance(bv_index, int):
            candidate_bvs.add(bv_index)
        image.pop("bufferView", None)
        image.pop("mimeType", None)
        image["uri"] = filename
        externalized_indices.add(index)
        externalized_names.append(filename)

    if not externalized_indices:
        return []

    still_used = _referenced_buffer_views(doc)
    drop_bvs = candidate_bvs - still_used
    if drop_bvs and bin_data is not None:
        bin_data = _compact_bin(doc, bin_data, drop_bvs)

    _write_glb(glb_path, doc, bin_data)
    return sorted(set(externalized_names))


def _matching_filename(image: dict[str, Any], target_dir: Path) -> str | None:
    raw_name = image.get("name")
    if not isinstance(raw_name, str) or not raw_name:
        return None
    mime = image.get("mimeType")
    preferred_suffix = _MIME_SUFFIXES.get(mime, ".png") if isinstance(mime, str) else ".png"
    candidates = [raw_name]
    if not raw_name.lower().endswith(preferred_suffix):
        candidates.append(f"{raw_name}{preferred_suffix}")
    if preferred_suffix != ".png" and not raw_name.lower().endswith(".png"):
        candidates.append(f"{raw_name}.png")
    for candidate in candidates:
        if "/" in candidate or "\\" in candidate or candidate in (".", ".."):
            continue
        if (target_dir / candidate).is_file():
            return candidate
    return None


def _read_chunks(data: bytes) -> tuple[dict[str, Any], bytes | None] | None:
    if len(data) < 20 or data[:4] != _GLB_MAGIC:
        return None
    version, total = struct.unpack_from("<II", data, 4)
    if version != _GLB_VERSION or total > len(data):
        return None
    offset = 12
    doc: dict[str, Any] | None = None
    bin_data: bytes | None = None
    while offset + 8 <= total:
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, offset)
        offset += 8
        chunk_end = offset + chunk_len
        if chunk_end > total:
            return None
        payload = data[offset:chunk_end]
        if chunk_type == _JSON_CHUNK:
            parsed = json.loads(payload.decode("utf-8"))
            if not isinstance(parsed, dict):
                return None
            doc = parsed
        elif chunk_type == _BIN_CHUNK:
            bin_data = payload
        offset = chunk_end
    if doc is None:
        return None
    return doc, bin_data


def _referenced_buffer_views(node: Any) -> set[int]:
    """Collect every integer ``bufferView`` index still referenced inside ``node``."""
    found: set[int] = set()
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "bufferView" and isinstance(value, int) and not isinstance(value, bool):
                found.add(value)
            else:
                found.update(_referenced_buffer_views(value))
    elif isinstance(node, list):
        for item in node:
            found.update(_referenced_buffer_views(item))
    return found


def _compact_bin(doc: dict[str, Any], bin_data: bytes, drop_bvs: set[int]) -> bytes:
    buffer_views = doc.get("bufferViews")
    if not isinstance(buffer_views, list):
        return bin_data
    remap: dict[int, int] = {}
    new_views: list[dict[str, Any]] = []
    chunks: list[bytes] = []
    cursor = 0
    for old_index, view in enumerate(buffer_views):
        if old_index in drop_bvs or not isinstance(view, dict):
            continue
        if view.get("buffer", 0) != 0:
            remap[old_index] = len(new_views)
            new_views.append(view)
            continue
        pad = (-cursor) % 4
        if pad:
            chunks.append(b"\x00" * pad)
            cursor += pad
        start = int(view.get("byteOffset", 0))
        length = int(view.get("byteLength", 0))
        slice_bytes = bin_data[start : start + length]
        updated = dict(view)
        updated["byteOffset"] = cursor
        updated["byteLength"] = len(slice_bytes)
        remap[old_index] = len(new_views)
        new_views.append(updated)
        chunks.append(slice_bytes)
        cursor += len(slice_bytes)
    pad = (-cursor) % 4
    if pad:
        chunks.append(b"\x00" * pad)
        cursor += pad

    doc["bufferViews"] = new_views
    _remap_buffer_views(doc, remap)
    buffers = doc.get("buffers")
    if isinstance(buffers, list) and buffers and isinstance(buffers[0], dict):
        buffers[0]["byteLength"] = cursor
    return b"".join(chunks)


def _remap_buffer_views(node: Any, remap: dict[int, int]) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "bufferView" and isinstance(value, int) and not isinstance(value, bool):
                node[key] = remap[value]
            else:
                _remap_buffer_views(value, remap)
    elif isinstance(node, list):
        for item in node:
            _remap_buffer_views(item, remap)


def _write_glb(glb_path: Path, doc: dict[str, Any], bin_data: bytes | None) -> None:
    json_bytes = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    json_pad = (-len(json_bytes)) % 4
    if json_pad:
        json_bytes += b" " * json_pad
    total = 12 + 8 + len(json_bytes)
    parts = [struct.pack("<I4s", len(json_bytes), _JSON_CHUNK), json_bytes]
    if bin_data is not None:
        bin_pad = (-len(bin_data)) % 4
        if bin_pad:
            bin_data = bin_data + b"\x00" * bin_pad
        total += 8 + len(bin_data)
        parts.extend([struct.pack("<I4s", len(bin_data), _BIN_CHUNK), bin_data])
    payload = struct.pack("<4sII", _GLB_MAGIC, _GLB_VERSION, total) + b"".join(parts)
    tmp = glb_path.with_name(f".{glb_path.name}.tmp")
    tmp.write_bytes(payload)
    os.replace(tmp, glb_path)


def occlusion_defects(glb_path: Path) -> list[str]:
    """Return human-readable defects for ORM-backed glTF materials missing valid occlusionTexture.

    Every material carrying ``pbrMetallicRoughness.metallicRoughnessTexture`` must also declare
    ``occlusionTexture`` resolving to the exact same image source so Godot imports baked AO from
    the single shared ORM texture without duplication (#388).
    """
    parsed = _read_chunks(glb_path.read_bytes())
    if parsed is None:
        return []
    doc, _ = parsed
    materials = doc.get("materials")
    textures = doc.get("textures")
    if not isinstance(materials, list) or not isinstance(textures, list):
        return []

    def _source_of(tex_ref: Any) -> int | None:
        if not isinstance(tex_ref, dict):
            return None
        tex_idx = tex_ref.get("index")
        if not isinstance(tex_idx, int) or isinstance(tex_idx, bool):
            return None
        if not (0 <= tex_idx < len(textures)):
            return None
        tex_obj = textures[tex_idx]
        if not isinstance(tex_obj, dict):
            return None
        src_idx = tex_obj.get("source")
        if not isinstance(src_idx, int) or isinstance(src_idx, bool):
            return None
        return src_idx

    defects: list[str] = []
    for index, material in enumerate(materials):
        if not isinstance(material, dict):
            continue
        pbr = material.get("pbrMetallicRoughness")
        if not isinstance(pbr, dict):
            continue
        mr_ref = pbr.get("metallicRoughnessTexture")
        if not isinstance(mr_ref, dict):
            continue
        name = str(material.get("name") or f"material[{index}]")
        occ_ref = material.get("occlusionTexture")
        if not isinstance(occ_ref, dict):
            defects.append(f"{name}: missing occlusionTexture")
            continue
        mr_src = _source_of(mr_ref)
        occ_src = _source_of(occ_ref)
        if mr_src is None or occ_src is None or occ_src != mr_src:
            defects.append(
                f"{name}: occlusionTexture source ({occ_src}) != "
                f"metallicRoughnessTexture source ({mr_src})"
            )
    return defects


__all__ = ["EXTERNAL_TEXTURES_VERSION", "externalize_glb_images", "occlusion_defects"]
