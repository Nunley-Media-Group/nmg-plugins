"""Bitmap-font panel labeling and side-by-side PNG sheet composition.

Extracted from ``contract_core/render.py`` to keep render orchestration concise and strictly
within Blender-bundled dependencies (``bpy`` lazy-imported inside ``compose_sheet``).
"""

from __future__ import annotations

from array import array
from pathlib import Path
from typing import Any

_LABEL_SCALE = 3
LABEL_BAND = 40
GAP = 16
_LABEL_COLOR = (0.1, 0.1, 0.1, 1.0)
_GLYPHS: dict[str, tuple[str, ...]] = {
    "a": (".....", ".....", ".###.", "....#", ".####", "#...#", ".####"),
    "b": ("#....", "#....", "####.", "#...#", "#...#", "#...#", "####."),
    "c": (".....", ".....", ".####", "#....", "#....", "#....", ".####"),
    "d": ("....#", "....#", ".####", "#...#", "#...#", "#...#", ".####"),
    "e": (".....", ".....", ".###.", "#...#", "#####", "#....", ".####"),
    "f": ("..###", ".#...", "####.", ".#...", ".#...", ".#...", ".#..."),
    "g": (".....", ".####", "#...#", ".####", "....#", "#...#", ".###."),
    "h": ("#....", "#....", "####.", "#...#", "#...#", "#...#", "#...#"),
    "i": ("..#..", ".....", ".##..", "..#..", "..#..", "..#..", ".###."),
    "j": ("...#.", ".....", "..##.", "...#.", "...#.", "#..#.", ".##.."),
    "k": ("#....", "#....", "#..#.", "#.#..", "##...", "#.#..", "#..#."),
    "l": (".##..", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "m": (".....", ".....", "##.#.", "#.#.#", "#.#.#", "#.#.#", "#.#.#"),
    "n": (".....", ".....", "####.", "#...#", "#...#", "#...#", "#...#"),
    "o": (".....", ".....", ".###.", "#...#", "#...#", "#...#", ".###."),
    "p": (".....", ".....", "####.", "#...#", "####.", "#....", "#...."),
    "q": (".....", ".####", "#...#", ".####", "....#", "....#", "....#"),
    "r": (".....", ".....", "#.##.", "##..#", "#....", "#....", "#...."),
    "s": (".....", ".....", ".####", "#....", ".###.", "....#", "####."),
    "t": (".#...", ".#...", "####.", ".#...", ".#...", ".#..#", "..##."),
    "u": (".....", ".....", "#...#", "#...#", "#...#", "#..##", ".##.#"),
    "v": (".....", ".....", "#...#", "#...#", "#...#", ".#.#.", "..#.."),
    "w": (".....", ".....", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."),
    "x": (".....", ".....", "#...#", ".#.#.", "..#..", ".#.#.", "#...#"),
    "y": (".....", ".....", "#...#", "#...#", ".####", "....#", ".###."),
    "z": (".....", ".....", "#####", "...#.", "..#..", ".#...", "#####"),
    "0": (".###.", "#..##", "#.#.#", "#.#.#", "##..#", "#...#", ".###."),
    "1": ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
    "2": (".###.", "#...#", "....#", "..##.", ".#...", "#....", "#####"),
    "3": ("####.", "....#", "....#", ".###.", "....#", "....#", "####."),
    "4": ("...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."),
    "5": ("#####", "#....", "####.", "....#", "....#", "#...#", ".###."),
    "6": (".###.", "#....", "####.", "#...#", "#...#", "#...#", ".###."),
    "7": ("#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."),
    "8": (".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."),
    "9": (".###.", "#...#", "#...#", ".####", "....#", "...#.", ".##.."),
    "-": (".....", ".....", ".....", "#####", ".....", ".....", "....."),
    "_": (".....", ".....", ".....", ".....", ".....", ".....", "#####"),
    ":": (".....", "..#..", "..#..", ".....", "..#..", "..#..", "....."),
    ".": (".....", ".....", ".....", ".....", ".....", "..#..", "..#.."),
    " ": (".....", ".....", ".....", ".....", ".....", ".....", "....."),
}


def compose_sheet(panels: list[tuple[str, Path]], path: Path) -> None:
    """Place the panels side by side under labeled bands and save the sheet as a PNG."""
    import bpy

    images = [bpy.data.images.load(str(panel), check_existing=False) for _, panel in panels]
    try:
        width = sum(image.size[0] for image in images) + GAP * (len(images) - 1)
        height = LABEL_BAND + max(image.size[1] for image in images)
        canvas = array("f", [1.0]) * (width * height * 4)
        scale = _label_scale(panels, images)
        x = 0
        for (label, _), image in zip(panels, images, strict=True):
            pixel_width, pixel_height = image.size
            pixels = array("f", [0.0]) * (pixel_width * pixel_height * 4)
            image.pixels.foreach_get(pixels)
            _blit(canvas, width, pixels, pixel_width, pixel_height, x)
            _draw_label(canvas, width, height, label, x + 4, scale)
            x += pixel_width + GAP
        sheet = bpy.data.images.new("__nmg_proof_sheet", width, height, alpha=True)
        try:
            sheet.pixels.foreach_set(canvas)
            sheet.filepath_raw = str(path)
            sheet.file_format = "PNG"
            sheet.save()
        finally:
            bpy.data.images.remove(sheet)
    finally:
        for image in images:
            bpy.data.images.remove(image)


def _blit(
    canvas: array,
    canvas_width: int,
    pixels: array,
    width: int,
    height: int,
    x: int,
) -> None:
    row_length = width * 4
    for row in range(height):
        start = (row * canvas_width + x) * 4
        canvas[start : start + row_length] = pixels[row * row_length : (row + 1) * row_length]


def _label_scale(panels: list[tuple[str, Path]], images: list[Any]) -> int:
    """The largest glyph scale, up to _LABEL_SCALE, at which the longest label fits its panel."""
    longest = max(len(label) for label, _ in panels)
    narrowest = min(image.size[0] for image in images)
    return max(1, min(_LABEL_SCALE, narrowest // (6 * longest)))


def _draw_label(
    canvas: array, canvas_width: int, canvas_height: int, text: str, x: int, scale: int
) -> None:
    glyph_height = 7 * scale
    top = canvas_height - 1 - (LABEL_BAND - glyph_height) // 2
    cursor = x
    for char in text.lower():
        glyph = _GLYPHS.get(char, _GLYPHS[" "])
        for row, pattern in enumerate(glyph):
            for offset in range(scale):
                y = top - row * scale - offset
                for column, mark in enumerate(pattern):
                    if mark != "#":
                        continue
                    for step in range(scale):
                        _set_pixel(canvas, canvas_width, cursor + column * scale + step, y)
        cursor += 6 * scale


def _set_pixel(canvas: array, canvas_width: int, x: int, y: int) -> None:
    if x < 0 or x >= canvas_width or y < 0:
        return
    index = (y * canvas_width + x) * 4
    if index + 4 > len(canvas):
        return
    canvas[index : index + 4] = array("f", _LABEL_COLOR)
