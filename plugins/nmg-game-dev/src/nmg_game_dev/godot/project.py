"""Locate a Godot project and read or update its ``ConfigFile`` text (#249 FR1, FR10).

Godot's ``project.godot``, ``export_presets.cfg`` and ``*.import`` files share one INI-like format:
``[section]`` headers followed by ``key=value`` lines whose values are Godot variant literals. The
helpers here treat values as opaque literal strings, so callers pass already-encoded values such as
``'"gl_compatibility"'`` or ``'PackedStringArray("res://a")'``.
"""

from __future__ import annotations

import json
import re
import struct
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any, Final, cast

from nmg_game_dev.pipeline.errors import PipelineError

PROJECT_FILE: Final = "project.godot"
_SECTION = re.compile(r"^\[(?P<name>[^\]]+)\]\s*$")
_KEY = re.compile(r"^(?P<key>[^=;\s][^=]*?)\s*=\s*(?P<value>.*)$")
_INVALID_NODE_CHARS: Final = '.:@/"%'
_GLB_MAGIC: Final = b"glTF"
_GLB_VERSION: Final = 2
_GLB_JSON_CHUNK: Final = b"JSON"

ConfigKey = tuple[str, str]
"""``(section, key)``; the empty section holds keys before the first header."""


def find_project(export_root: Path) -> Path:
    """Return the nearest directory at or above ``export_root`` holding ``project.godot``."""
    start = export_root.resolve()
    for candidate in (start, *start.parents):
        if (candidate / PROJECT_FILE).is_file():
            return candidate
    raise PipelineError(
        code="import_godot.project_missing",
        message=f"No {PROJECT_FILE} was found at or above {export_root}.",
        remediation="Run /onboard-consumer to create game/project.godot, or set export_root to a "
        "folder inside the Godot project.",
        stage="import_godot",
    )


def require_project(project_file: Path) -> Path:
    """Return the project folder of ``project_file`` (a ``project.godot``), or raise.

    A missing file raises ``godot.project_missing`` (#251): the smoke run, the screenshot, and its
    MCP tool all start from the consumer's ``game/project.godot``.
    """
    if not project_file.is_file():
        raise PipelineError(
            code="godot.project_missing",
            message=f"No Godot project file at {project_file}.",
            remediation="Run /onboard-consumer to create game/project.godot, or pass --project "
            "with the path to a project.godot.",
            stage="godot",
        )
    return project_file.parent


def res_path(project: Path, path: Path) -> str:
    """Return the ``res://`` path for ``path`` inside ``project``."""
    relative = path.resolve().relative_to(project.resolve())
    return "res://" + relative.as_posix()


def godot_string(value: str) -> str:
    """Encode ``value`` as a Godot string literal."""
    return json.dumps(value)


def parse_config(text: str) -> dict[ConfigKey, str]:
    """Return every ``(section, key) -> value literal`` in ``text``. Later duplicates win."""
    values: dict[ConfigKey, str] = {}
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            continue
        match = _KEY.match(stripped)
        if match:
            values[(section, match.group("key").strip())] = match.group("value").strip()
    return values


def read_config(path: Path) -> dict[ConfigKey, str]:
    """Parse the config file at ``path``."""
    return parse_config(path.read_text(encoding="utf-8"))


def ensure_keys(
    text: str, required: Mapping[ConfigKey, str]
) -> tuple[str, list[ConfigKey], list[ConfigKey]]:
    """Add each missing required key; report keys whose value differs without changing them.

    Returns ``(new_text, added, drifted)``. A missing section is appended at the end.
    """
    existing = parse_config(text)
    added: list[ConfigKey] = []
    drifted: list[ConfigKey] = []
    pending: dict[str, list[tuple[str, str]]] = {}
    for (section, key), value in required.items():
        current = existing.get((section, key))
        if current is None:
            pending.setdefault(section, []).append((key, value))
            added.append((section, key))
        elif current != value:
            drifted.append((section, key))
    if not pending:
        return text, added, drifted
    lines = text.splitlines()
    for section, entries in pending.items():
        new_lines = [f"{key}={value}" for key, value in entries]
        index = _section_end(lines, section)
        if index is None:
            if lines and lines[-1].strip():
                lines.append("")
            lines.extend([f"[{section}]", "", *new_lines])
        else:
            lines[index:index] = new_lines
    return "\n".join(lines) + "\n", added, drifted


def set_keys(text: str, updates: Mapping[ConfigKey, str]) -> str:
    """Set every ``(section, key)`` in ``updates``, replacing existing values and preserving others.

    Missing keys are appended to their section (or a new section at the end). All unrelated keys,
    sections, and comments are kept intact.
    """
    updated, _added, drifted = ensure_keys(text, updates)
    if not drifted:
        return updated
    wanted = {key: updates[key] for key in drifted}
    lines = updated.splitlines(keepends=True)
    section = ""
    for index, line in enumerate(lines):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            continue
        match = _KEY.match(stripped)
        if match is None:
            continue
        key = match.group("key").strip()
        if (section, key) in wanted:
            ending = "\n" if line.endswith("\n") else ""
            lines[index] = f"{key}={wanted[(section, key)]}{ending}"
    return "".join(lines)


def _value_end_line(lines: Sequence[str], start_index: int) -> int:
    """Return the index after a key's value, spanning multi-line ``{}``/``[]``/``()`` blocks."""
    line = lines[start_index]
    eq = line.find("=")
    depth = 0
    in_string = False
    escaped = False
    index = start_index
    pos = eq + 1 if eq != -1 else 0
    while True:
        current = lines[index]
        for char in current[pos:]:
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char in "{[(":
                depth += 1
            elif char in "}])":
                depth = max(0, depth - 1)
        if depth <= 0 or index + 1 >= len(lines):
            return index + 1
        index += 1
        pos = 0


def _section_end(lines: Sequence[str], section: str) -> int | None:
    """Return the insert index after the last key of ``section``, or None when it is absent."""
    current = ""
    present = section == ""
    insert: int | None = 0 if present else None
    index = 0
    while index < len(lines):
        stripped = lines[index].strip()
        header = _SECTION.match(stripped)
        if header:
            current = header.group("name")
            if current == section:
                present = True
                insert = index + 1
            index += 1
            continue
        if current == section and _KEY.match(stripped):
            end = _value_end_line(lines, index)
            insert = end
            index = end
            continue
        index += 1
    return insert if present else None


def render_config(sections: Iterable[tuple[str, Sequence[tuple[str, str]]]]) -> str:
    """Render ``[(section, [(key, value literal), ...]), ...]`` as Godot ``ConfigFile`` text."""
    blocks: list[str] = []
    for section, entries in sections:
        body = "\n".join(f"{key}={value}" for key, value in entries)
        blocks.append(f"[{section}]\n\n{body}\n" if body else f"[{section}]\n")
    return "\n".join(blocks)


def godot_node_name(name: str) -> str:
    """Return ``name`` as Godot's glTF importer names the node (invalid characters become ``_``)."""
    for char in _INVALID_NODE_CHARS:
        name = name.replace(char, "_")
    return name


def read_glb_json(glb: Path) -> dict[str, Any] | None:
    """Return the parsed JSON chunk of a glTF 2.0 ``.glb``, or ``None`` if not a valid GLB."""
    try:
        data = glb.read_bytes()
    except OSError:
        return None
    if len(data) < 20 or data[:4] != _GLB_MAGIC:
        return None
    try:
        version, _total = struct.unpack_from("<II", data, 4)
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
    except struct.error:
        return None
    if version != _GLB_VERSION or chunk_type != _GLB_JSON_CHUNK:
        return None
    end = 20 + chunk_len
    if end > len(data):
        return None
    try:
        parsed: Any = json.loads(data[20:end].decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    return cast(dict[str, Any], parsed) if isinstance(parsed, dict) else None


def has_importer(text: str, importer_literal: str) -> bool:
    """Return ``True`` when ``[remap]`` sets ``importer`` to ``importer_literal``."""
    section = ""
    for line in text.splitlines():
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            continue
        if section == "remap" and stripped.startswith("importer"):
            key, sep, value = stripped.partition("=")
            if sep and key.strip() == "importer":
                return value.strip() == importer_literal
    return False


def extract_subresources(text: str) -> tuple[dict[str, Any] | None, tuple[int, int] | None]:
    """Locate ``_subresources={...}`` inside ``[params]`` and parse it if valid JSON.

    Only consumes braces when the value on the ``_subresources=`` line itself starts with ``{``,
    so an empty or non-object value cannot swallow braces from a following key. Non-JSON Variant
    literals inside ``_subresources`` return ``(None, span)`` so the caller rewrites that block.
    """
    section = ""
    offset = 0
    for line in text.splitlines(keepends=True):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
        elif section == "params" and stripped.startswith("_subresources"):
            eq = line.find("=")
            if eq != -1 and line[:eq].strip() == "_subresources":
                rhs = line[eq + 1 :].rstrip("\r\n")
                trimmed = rhs.lstrip()
                value_start = offset + eq + 1
                value_end = value_start + len(rhs)
                if not trimmed.startswith("{"):
                    return None, (value_start, value_end)
                brace = value_start + (len(rhs) - len(trimmed))
                end = _matching_brace(text, brace)
                if end is None:
                    return None, None
                raw = text[brace : end + 1]
                try:
                    parsed: Any = json.loads(raw)
                except ValueError:
                    return None, (brace, end + 1)
                if isinstance(parsed, dict):
                    return cast(dict[str, Any], parsed), (brace, end + 1)
                return None, (brace, end + 1)
        offset += len(line)
    return None, None


def apply_subresources(
    text: str,
    subresources: Mapping[str, Any],
    span: tuple[int, int] | None,
    *,
    importer_literal: str | None = None,
) -> str:
    """Write ``subresources`` into ``text`` at ``span`` (or add ``[params]``), preserving keys."""
    rendered = json.dumps(subresources, indent=2, sort_keys=True) if subresources else "{}"
    if span is not None:
        updated = text[: span[0]] + rendered + text[span[1] :]
    else:
        lines = text.splitlines()
        insert_at = _params_insert_index(lines)
        if insert_at is None:
            if lines and lines[-1].strip():
                lines.append("")
            lines.extend(["[params]", "", f"_subresources={rendered}"])
        else:
            lines.insert(insert_at, f"_subresources={rendered}")
        updated = "\n".join(lines) + "\n"
    if importer_literal is not None and not has_importer(updated, importer_literal):
        updated = _ensure_importer(updated, importer_literal)
    return updated


def _matching_brace(text: str, start: int) -> int | None:
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index
    return None


def _params_insert_index(lines: Sequence[str]) -> int | None:
    section = ""
    found = False
    insert: int | None = None
    for index, line in enumerate(lines):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            section = header.group("name")
            if section == "params":
                found = True
                insert = index + 1
            continue
        if section == "params" and stripped:
            insert = index + 1
    return insert if found else None


def _ensure_importer(text: str, importer_literal: str) -> str:
    lines = text.splitlines()
    remap_index: int | None = None
    in_remap = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        header = _SECTION.match(stripped)
        if header:
            in_remap = header.group("name") == "remap"
            if in_remap:
                remap_index = index
            continue
        if in_remap and stripped.startswith("importer"):
            key, sep, _ = stripped.partition("=")
            if sep and key.strip() == "importer":
                lines[index] = f"importer={importer_literal}"
                return "\n".join(lines) + "\n"
    if remap_index is not None:
        lines.insert(remap_index + 1, f"importer={importer_literal}")
        return "\n".join(lines) + "\n"
    return f"[remap]\n\nimporter={importer_literal}\n\n{text.lstrip()}"
