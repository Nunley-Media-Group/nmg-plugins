"""Export-ready materials that sample the baked PNGs, part naming, and slot reassignment.

A rewired material is a Principled BSDF fed only by Image Texture nodes (BC sRGB into Base Color;
ORM Non-Color into Separate Color, R to glTF Material Output Occlusion, G to Roughness, and B to
Metallic; N Non-Color through a Normal Map on UVMap). Every Image Texture's Vector input is linked
to one UV Map node on UVMap, which the contract (section 4, material.uv_coordinates) requires.
Leaving it unlinked makes Blender sample Generated coordinates, so the export gate would reject
the bake output.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from pathlib import Path

import bpy

from ..contract_core.texel import TRIM_ATLAS_PROPERTY
from ..utils.materials import CONTRACT_TEXTURE_RE as _CONTRACT_TEXTURE
from ..utils.materials import GLTF_OCCLUSION_SOCKET, contract_texture_name, ensure_gltf_output_group

_NUMBER_SUFFIX = re.compile(r"\.\d+$")


def part_names(sources: Sequence[bpy.types.Material], asset: str, merged: bool) -> list[str]:
    """Part name for each source material: kept from M_<Name>_<Part>, Body, or PascalCase."""
    if merged:
        return ["Body"]
    names: list[str] = []
    used: set[str] = set()
    prefix = f"M_{asset}_"
    for source in sources:
        plain = _NUMBER_SUFFIX.sub("", source.name)
        if plain.startswith(prefix) and len(plain) > len(prefix):
            part = plain[len(prefix) :]
        elif len(sources) == 1:
            part = "Body"
        else:
            words = re.findall(r"[A-Za-z0-9]+", plain)
            part = "".join(word[:1].upper() + word[1:] for word in words) or "Part"
        base, number = part, 2
        while part in used:
            part = f"{base}{number}"
            number += 1
        used.add(part)
        names.append(part)
    return names


def build_material(
    name: str, asset: str, part: str, paths: dict[str, Path], trim_atlas: bool = False
) -> bpy.types.Material:
    """A new M_<Name>_<Part> material whose image nodes reference the Desktop PNGs.

    A trim-atlas source keeps its marker (nmg_trim_atlas), so the baked material stays exempt from
    the per-slot texel density check (contract section 6).
    """
    images = {
        "BC": _load_contract_image(contract_texture_name(asset, part, "BC"), paths["BC"], "sRGB"),
        "ORM": _load_contract_image(
            contract_texture_name(asset, part, "ORM"), paths["ORM"], "Non-Color"
        ),
        "N": _load_contract_image(contract_texture_name(asset, part, "N"), paths["N"], "Non-Color"),
    }
    return _wire_contract_material(name, images, trim_atlas=trim_atlas)


def rename_and_wire(
    name: str,
    asset: str,
    part: str,
    channel_images: dict[str, bpy.types.Image],
    *,
    trim_atlas: bool = False,
) -> bpy.types.Material:
    """Rename and pack existing PBR image datablocks to contract names and wire a new material.

    Preserves source pixel values without re-baking or reloading through color management (#387).
    """
    colorspaces = {"BC": "sRGB", "N": "Non-Color", "ORM": "Non-Color"}
    renamed: dict[str, bpy.types.Image] = {}
    for kind in ("BC", "ORM", "N"):
        image = channel_images[kind]
        target_name = contract_texture_name(asset, part, kind)
        if image.name != target_name:
            _free_contract_name(target_name)
            image.name = target_name
        # Pack before touching colorspace_settings: on Blender 5.3+, assigning colorspace_settings
        # clears is_dirty on GENERATED images and makes a subsequent image.pack() a silent no-op.
        if not image.packed_file:
            image.pack()
        target_cs = colorspaces[kind]
        if image.colorspace_settings.name != target_cs:
            image.colorspace_settings.name = target_cs
        renamed[kind] = image
    return _wire_contract_material(name, renamed, trim_atlas=trim_atlas)


def _wire_contract_material(
    name: str,
    images: dict[str, bpy.types.Image],
    *,
    trim_atlas: bool = False,
) -> bpy.types.Material:
    material = bpy.data.materials.new(name)
    if trim_atlas:
        material[TRIM_ATLAS_PROPERTY] = True
    material.use_nodes = True
    tree = material.node_tree
    nodes = tree.nodes
    links = tree.links
    bsdf = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")

    base = _bind_image_node(tree, images["BC"])
    orm = _bind_image_node(tree, images["ORM"])
    normal = _bind_image_node(tree, images["N"])
    split = nodes.new("ShaderNodeSeparateColor")
    normal_map = nodes.new("ShaderNodeNormalMap")
    normal_map.uv_map = "UVMap"
    uv = nodes.new("ShaderNodeUVMap")
    uv.uv_map = "UVMap"
    gltf_out = nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = ensure_gltf_output_group()
    gltf_out.label = gltf_out.node_tree.name

    for image_node in (base, orm, normal):
        links.new(uv.outputs["UV"], image_node.inputs["Vector"])
    links.new(base.outputs["Color"], bsdf.inputs["Base Color"])
    links.new(orm.outputs["Color"], split.inputs["Color"])
    links.new(split.outputs["Red"], gltf_out.inputs[GLTF_OCCLUSION_SOCKET])
    links.new(split.outputs["Green"], bsdf.inputs["Roughness"])
    links.new(split.outputs["Blue"], bsdf.inputs["Metallic"])
    links.new(normal.outputs["Color"], normal_map.inputs["Color"])
    links.new(normal_map.outputs["Normal"], bsdf.inputs["Normal"])
    return material


def assign(
    meshes: Sequence[bpy.types.Object],
    replacements: dict[int, bpy.types.Material],
) -> None:
    """Point every slot holding a replaced source material at its rewired material."""
    for obj in meshes:
        slots = obj.data.materials
        for index, material in enumerate(list(slots)):
            if material is not None and material.as_pointer() in replacements:
                slots[index] = replacements[material.as_pointer()]


def collapse(meshes: Sequence[bpy.types.Object], material: bpy.types.Material) -> None:
    """Merged asset: every face uses the one material in a single slot.

    Faces are moved to index 0 first, so removing the extra slots never strands a face.
    """
    for obj in meshes:
        obj.data.polygons.foreach_set("material_index", [0] * len(obj.data.polygons))
        slots = obj.data.materials
        while len(slots) > 1:
            slots.pop()
        if len(slots):
            slots[0] = material
        else:
            slots.append(material)


def retire(sources: Sequence[bpy.types.Material]) -> None:
    """Rename authored originals to <name>_Authoring and keep them alive for re-authoring.

    Images that already carry a contract texture name (a reduce's T_<Name>_Body_BC, for example)
    move to <name>_Src when the rewired material takes that name (_free_contract_name, #142).
    """
    for source in sources:
        source.name = f"{source.name}_Authoring"
        source.use_fake_user = True


def contract_images(materials: Sequence[bpy.types.Material]) -> list[bpy.types.Image]:
    """The images in materials named T_<Name>_<Part>_<BC|N|ORM>, which a new bake would rename."""
    found: dict[int, bpy.types.Image] = {}
    for material in materials:
        if material.node_tree is None:
            continue
        for node in material.node_tree.nodes:
            image = node.image if node.type == "TEX_IMAGE" else None
            if image is not None and _CONTRACT_TEXTURE.fullmatch(image.name):
                found[image.as_pointer()] = image
    return list(found.values())


def _free_contract_name(name: str) -> None:
    """Move an image already holding name to the first free <name>_Src, <name>_Src2, ...

    The image keeps its pixels, packing, and users, so a retired authored material still samples
    it, and the next image can take the exact contract name without a .001 suffix (#142).
    """
    holder = bpy.data.images.get(name)
    if holder is None:
        return
    free = f"{name}_Src"
    number = 2
    while free in bpy.data.images:
        free = f"{name}_Src{number}"
        number += 1
    holder.name = free


def _load_contract_image(name: str, path: Path, colorspace: str) -> bpy.types.Image:
    _free_contract_name(name)
    image = bpy.data.images.load(str(path), check_existing=False)
    image.name = name
    image.colorspace_settings.name = colorspace
    return image


def _bind_image_node(tree: bpy.types.NodeTree, image: bpy.types.Image) -> bpy.types.Node:
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    node.label = image.name
    return node
