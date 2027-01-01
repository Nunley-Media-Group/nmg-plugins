"""Finding and report builders for the contract checks, plus the rule catalogue.

A report is plain JSON, so the Blender side and the host-side gate share one schema without
importing each other (design § Data / Storage Changes).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

RULES: Final[dict[str, str]] = {
    "scene.collection": (
        "Move lights, cameras, and set dressing into <Name>_Preview; the asset collection holds "
        "only shipping meshes and empties (contract section 1)."
    ),
    "scene.units": "Set Scene > Units to Metric with Unit Scale 1.0 (contract section 2).",
    "naming.root": "Name the root SM_<Name> (Mobile: SM_<Name>_Mobile), contract section 1.",
    "naming.part": "Name child parts SM_<Name>_<Part> and parent each one to the root (section 1).",
    "naming.mesh_data": (
        "Give each part its own mesh data: select the parts and run Object > Relations > Make "
        "Single User > Object & Data (contract section 1)."
    ),
    "naming.material": "Name each material M_<Name>_<Part> (contract section 4).",
    "naming.texture": "Name each image T_<Name>_<Part>_BC, _N, or _ORM (contract section 4).",
    "transform.root_applied": (
        "Apply the root transform (Ctrl+A > All Transforms) so location, rotation, and scale are "
        "identity (contract section 2)."
    ),
    "transform.part_applied": (
        "Clear the child part's rotation and set its scale to 1; keep its pivot in the origin "
        "(contract section 2)."
    ),
    "pivot.bottom_center": (
        "Set the origin to the bottom center of the asset and place it at the world origin "
        "(contract section 2). A rigged asset may sit up to 5 mm off at authoring time; finalize's "
        "variants step moves its mesh data onto the origin. Larger offsets: move the mesh data."
    ),
    "geometry.loose": "Delete loose vertices and edges (Mesh > Clean Up > Delete Loose).",
    "geometry.zero_area": "Delete zero-area faces (Mesh > Clean Up > Degenerate Dissolve).",
    "geometry.duplicates": "Merge duplicate vertices (Mesh > Clean Up > Merge by Distance).",
    "geometry.normals": (
        "Closed parts: recalculate normals outside (Shift+N) on that part only, so every face "
        "points outward. Open sheets such as floors, roof planes, and decals: do not recalculate "
        "outside; flip only the faces wound opposite to their neighbours (Mesh > Normals > Flip), "
        "so the sheet is wound consistently and faces the viewer."
    ),
    "geometry.twist_seam": (
        "A narrow seam joins this part back to itself with reversed winding, so no outward "
        "direction is consistent. Delete the faces at the reported seam edges and rebuild that "
        "join, or let finalize cleanup delete them."
    ),
    "geometry.shredded_mesh": (
        "Close holes or weld split edges so the welded open boundary-edge ratio is at most 5% "
        "(warning above 2%). If this mesh is intentionally an open sheet (foliage card, decal, "
        "ground sheet), set the custom property nmg_open_sheet = True on the object or on all "
        "assigned materials (contract section 3)."
    ),
    "geometry.unexpected_color_attribute": (
        "Remove unreferenced vertex color attributes from non-terrain meshes (or run Desktop "
        "cleanup) so stray COLOR_0/COLOR_1 attributes do not ship in the exported GLB. Only color "
        "attributes sampled by ShaderNodeVertexColor or ShaderNodeAttribute are kept "
        "(contract section 3)."
    ),
    "uv.single_map": "Keep exactly one UV map on every mesh, named UVMap (contract section 4).",
    "uv.overlap": (
        "Unwrap so UV islands do not overlap; environment pieces use the tiling mode instead "
        "(contract section 4)."
    ),
    "material.node_types": (
        "Bake the material to images and feed the Principled BSDF only from Image Texture, "
        "Normal Map, and Separate Color nodes (plus the 'glTF Material Output' group node "
        "for ambient occlusion; contract section 4)."
    ),
    "material.uv_coordinates": (
        "Sample every Image Texture through a UV Map node set to UVMap; remove Generated, "
        "Object, and Position coordinates (contract section 4)."
    ),
    "texture.power_of_two": "Resize the image to a power-of-two square, such as 512 or 1024.",
    "budget.tris": (
        "Reduce triangles to the class budget in contract section 6, or set a justified override "
        "in nmg-budgets.json."
    ),
    "budget.materials": "Merge materials to the class material limit (contract section 6).",
    "budget.texture_size": "Resize textures to the class maximum (contract section 6).",
    "texel.density": (
        "Density is checked per material slot. Raise the slot to 256 px/m (Desktop) or 128 px/m "
        "(Mobile) with more texture resolution or less UV area per meter, or set the custom "
        "property nmg_trim_atlas to True on the material if it is a trim atlas (contract "
        "section 6)."
    ),
    "variants.names_match": (
        "Give each Mobile object, material, and image the Desktop name plus the _Mobile suffix; "
        "LOD objects add _LOD0 to _LOD2 (contract section 5)."
    ),
    "terrain.structure": (
        "Keep only the terrain mesh SM_<Name> in the terrain collection, with no other objects "
        "and no transform on it (terrain contract, docs/asset-contract.md)."
    ),
    "terrain.resolution_invalid": (
        "Rebuild the grid as n x n vertices, one per grid point, with n one of 127, 253, 505, "
        "1009, 2017, or 4033 (terrain contract)."
    ),
    "terrain.spacing": (
        "Space the grid vertices exactly 1 m apart along X and Y (terrain contract)."
    ),
    "terrain.not_centered": (
        "Center the grid on the origin so its X and Y extents are symmetric about 0 "
        "(terrain contract)."
    ),
    "terrain.layer_missing": (
        "Add at least one Layer_<LayerName> float point attribute, with weights from 0 to 1, to "
        "the grid (terrain contract)."
    ),
    "terrain.layer_range": (
        "Clamp every Layer_<LayerName> attribute to values from 0 to 1 (terrain contract)."
    ),
    "terrain.over_budget": (
        "Reduce the grid to the Desktop heightmap_px and layers and the texture maximum in the "
        "terrain budget, or set a justified override in nmg-budgets.json (contract section 6)."
    ),
    "terrain.layer_texture_missing": (
        "Map each layer to a material M_<Name>_<LayerName> on the grid; after the bake, that "
        "material must also carry the T_<Name>_<LayerName>_BC, _N, and _ORM images (terrain "
        "contract)."
    ),
    "material_variant.name": (
        "Name each material variant in PascalCase letters and digits, and pick a name so that "
        "<Part>_<Variant> is not another part's name (contract section 4)."
    ),
    "material_variant.duplicate": (
        "Give each material variant on one material a different name (contract section 4)."
    ),
    "material_variant.material_missing": (
        "Declare the variant on a material the asset has after the bake, M_<Name>_<Part> "
        "(contract section 4)."
    ),
    "material_variant.material_merged": (
        "The bake merges these authored materials into M_<Name>_Body; declare the variant on "
        "M_<Name>_Body instead (contract section 4)."
    ),
    "material_variant.texture_missing": (
        "Point base_color at an existing PNG file beside the declaration (contract section 4)."
    ),
    "material_variant.texture_size": (
        "Make the replacement base colour a power-of-two square the size of the Desktop base "
        "colour of its material (contract section 4)."
    ),
    "material_variant.parameter": (
        "Use a material variant parameter (Tint), with [r, g, b] or [r, g, b, a] finite numbers "
        "of at least 0 (contract section 4)."
    ),
    "material_variant.empty": (
        "Give the material variant a base_color, parameters, or both (contract section 4)."
    ),
    "material_variant.declaration_invalid": (
        "Fix <Name>.material-variants.json to the format in contract section 4 (raised as an "
        "error, not a finding)."
    ),
    "reimport.texture_missing": "Re-export so each BC and N PNG sits beside the GLB (section 7).",
    "reimport.orm_missing": "Re-export so the ORM PNG sits beside the GLB (section 7).",
    "reimport.uv_missing": "Re-export with UVMap present on every mesh (contract section 4).",
    "reimport.name_mismatch": "Re-export so object and material names match the pre-export report.",
    "reimport.dimensions": "Re-export without changing scale or geometry, then validate again.",
    "reimport.pivot": "Re-export with child-part pivots unchanged from the pre-export report.",
    "reimport.tris": "Re-export with the same triangle count as the pre-export report.",
    "reimport.terrain": (
        "Re-export the terrain so the heightmap, weightmaps, and layer textures match the "
        "pre-export report: resolution, layer files, weights summing to 255, and heights within "
        "0.05 m (terrain contract, section 7)."
    ),
    "reimport.skin_missing": (
        "Re-export the rigged variant with the armature and its skin: every mesh needs an "
        "Armature modifier or armature parent, and vertex groups (#102)."
    ),
}


class ContractError(Exception):
    """A contract step that must stop, carrying the code, message, and remediation to report."""

    def __init__(self, code: str, message: str, remediation: str) -> None:
        super().__init__(f"{code}: {message} — {remediation}")
        self.code = code
        self.message = message
        self.remediation = remediation


def finding(rule: str, target: str, message: str) -> dict[str, str]:
    """One violated rule, with the catalogue's remediation for that rule."""
    return {"rule": rule, "target": target, "message": message, "remediation": RULES[rule]}


def build_report(
    kind: str,
    asset: str,
    asset_class: str,
    findings: list[dict[str, Any]],
    snapshot: dict[str, Any],
    extra: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Assemble the shared report shape; passed is true when no blocking findings remain.

    Findings with ``severity == "warning"`` are reported without failing ``passed``.
    ``extra`` holds class-specific keys, such as the terrain object (#154), merged into the report.
    """
    blocking = [item for item in findings if item.get("severity") != "warning"]
    report: dict[str, Any] = {
        "kind": kind,
        "asset": asset,
        "class": asset_class,
        "passed": not blocking,
        "findings": findings,
        "snapshot": snapshot,
    }
    if extra:
        report.update(extra)
    return report
