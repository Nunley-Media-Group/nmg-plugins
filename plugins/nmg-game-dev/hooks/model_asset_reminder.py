"""Hard-block dual-harness PreToolUse skill gate for Blender/export/texture work (#130, #392).

Supports both Claude Code snake_case payloads (``session_id``, ``tool_name``, ``tool_input``) and
Antigravity camelCase protojson payloads (``conversationId``, ``toolCall.name``, ``toolCall.args``).

Before running ``execute_blender_code``, headless ``blender --background`` / ``blender -b``,
editing procedural ``gen/*.py`` scripts, or authoring/running ad-hoc ``.glb`` export scripts, the
matching skill (``model-asset``, ``finalize-asset``, or ``generate-texture``) must have a session
skill-loaded marker in ``NMG_GAME_DEV_HOOK_STATE_DIR``. Reading ``skills/<skill>/SKILL.md`` or
invoking the skill records that marker and allows subsequent matching calls for the session.

Read-only ``inspect_asset`` calls, official ``python -m nmg_game_dev.finalize`` invocations, and
``scripts/run-blender-tests.sh`` are exempt. Malformed JSON, missing session ids, or unwritable
state directories fail open (exit 0 with no output).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

STATE_ENV = "NMG_GAME_DEV_HOOK_STATE_DIR"
GATED_SKILLS = ("model-asset", "finalize-asset", "generate-texture")

_SKILL_MD_RE = re.compile(r"(?:^|/)skills/(model-asset|finalize-asset|generate-texture)/SKILL\.md$")
_GEN_SCRIPT_RE = re.compile(r"(?:^|/)gen/(?:[^/]+/)*[^/]*\.py$")
_ADHOC_EXPORT_FILE_RE = re.compile(
    r"(?:^|/)(?:fast_export|export_glb|export_one|export_assets?)[^/]*\.py$"
)
_EXEMPT_REPO_PATHS_RE = re.compile(
    r"(?:^|/)(?:plugins/nmg-game-dev-blender-addon|src/nmg_game_dev|tests)/"
)
_BLENDER_BG_RE = re.compile(r"\bblender(?:\.exe)?\b[^\n]*(?:\s--background\b|\s-b\b)")
_BLENDER_BIN_BG_RE = re.compile(r"\bBLENDER_BIN\b[^\n]*(?:\s--background\b|\s-b\b)")
_ENV_PREFIX = r"^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\"[^\"]*\"|\S+)\s+)*"
_FINALIZE_CLI_RE = re.compile(
    _ENV_PREFIX + r"(?:python3?|uv\s+run\s+python3?)\s+-m\s+nmg_game_dev\.finalize(?:\s|$)"
)
_TEST_RUNNER_RE = re.compile(
    _ENV_PREFIX + r"(?:(?:ba)?sh\s+)?(?:\./|\S*/)?scripts/run-blender-tests\.sh(?:\s|$)"
)
_SHELL_SPLIT_RE = re.compile(r"&&|\|\||[;\n|]")
_ADHOC_EXPORT_CODE_RE = re.compile(
    r"\b(?:export_scene\.gltf|(?:fast_export|export_glb|export_one)[A-Za-z0-9_]*)\b"
)
_MUTATING_BLENDER_RE = re.compile(
    r"\b(?:export_scene\.gltf|bmesh|objects\.new|modifiers\.new|save_as_mainfile|"
    r"save_mainfile|bpy\.ops\.(?!wm\.addon_enable))"
)
_TEXTURE_CLI_RE = re.compile(r"\b(?:mflux|gemini-texture)\b")
_READ_TOOLS = frozenset({"Read", "read_file", "view_file"})
_EDIT_TOOLS = frozenset({"Edit", "Write", "MultiEdit", "edit_file", "write_file"})
_SHELL_TOOLS = frozenset({"Bash", "run_command"})


def state_dir() -> Path:
    """Return the directory holding per-session skill-loaded marker files."""
    override = os.environ.get(STATE_ENV)
    if override:
        return Path(override)
    return Path(tempfile.gettempdir()) / "nmg-game-dev-hooks" / "model-asset-reminder"


def _marker_path(session_id: str, skill: str) -> Path:
    digest = hashlib.sha256(session_id.encode("utf-8")).hexdigest()
    return state_dir() / f"{digest}.{skill}.loaded"


def _has_marker(session_id: str, skill: str) -> bool:
    return _marker_path(session_id, skill).is_file()


def _record_marker(session_id: str, skill: str) -> bool:
    try:
        marker = _marker_path(session_id, skill)
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text("", encoding="utf-8")
        return True
    except (OSError, ValueError):
        return False


def _normalize_path(raw: object) -> str:
    return str(raw).replace("\\", "/") if isinstance(raw, str) else ""


def _extract_file_path(tool_input: dict[str, object]) -> str:
    for key in ("file_path", "Path", "path", "TargetFile"):
        value = tool_input.get(key)
        if isinstance(value, str) and value:
            return _normalize_path(value)
    return ""


def _extract_command(tool_input: dict[str, object]) -> str:
    for key in ("command", "CommandLine"):
        value = tool_input.get(key)
        if isinstance(value, str):
            return value
    return ""


def _extract_code(tool_input: dict[str, object]) -> str:
    value = tool_input.get("code")
    return value if isinstance(value, str) else ""


def _parse_event(stdin_text: str) -> tuple[bool, str, str, dict[str, object]] | None:
    try:
        event = json.loads(stdin_text)
    except ValueError:
        return None
    if not isinstance(event, dict):
        return None

    is_antigravity = "toolCall" in event or "conversationId" in event
    if is_antigravity:
        session_id = event.get("conversationId")
        tool_call = event.get("toolCall")
        if not isinstance(session_id, str) or not session_id or not isinstance(tool_call, dict):
            return None
        tool_name = tool_call.get("name")
        tool_input = tool_call.get("args")
        if not isinstance(tool_name, str) or not isinstance(tool_input, dict):
            return None
        return True, session_id, tool_name, tool_input

    session_id = event.get("session_id")
    tool_name = event.get("tool_name")
    tool_input = event.get("tool_input")
    if not isinstance(session_id, str) or not session_id:
        return None
    if not isinstance(tool_name, str):
        return None
    if tool_input is None:
        tool_input = {}
    if not isinstance(tool_input, dict):
        return None
    return False, session_id, tool_name, tool_input


def _skill_loaded_by_call(tool_name: str, tool_input: dict[str, object]) -> str | None:
    if tool_name in _READ_TOOLS:
        path = _extract_file_path(tool_input)
        match = _SKILL_MD_RE.search(path)
        if match:
            return match.group(1)
        return None
    if tool_name == "Skill":
        raw_skill = tool_input.get("skill")
        if isinstance(raw_skill, str):
            short = raw_skill.removeprefix("nmg-game-dev:").strip("/")
            if short in GATED_SKILLS:
                return short
    return None


def _is_exempt_shell_segment(segment: str) -> bool:
    stripped = segment.strip()
    if not stripped:
        return True
    if _FINALIZE_CLI_RE.search(stripped):
        return True
    if _TEST_RUNNER_RE.search(stripped):
        return True
    return False


def _classify_shell(command: str) -> str | None:
    for segment in _SHELL_SPLIT_RE.split(command):
        if _is_exempt_shell_segment(segment):
            continue
        if _BLENDER_BG_RE.search(segment) or _BLENDER_BIN_BG_RE.search(segment):
            if _ADHOC_EXPORT_CODE_RE.search(segment) or _ADHOC_EXPORT_FILE_RE.search(segment):
                return "finalize-asset"
            return "model-asset"
        if _ADHOC_EXPORT_CODE_RE.search(segment) or _ADHOC_EXPORT_FILE_RE.search(segment):
            return "finalize-asset"
        if _TEXTURE_CLI_RE.search(segment):
            return "generate-texture"
    return None


def _extract_edit_text(tool_input: dict[str, object]) -> str:
    parts = [
        tool_input[key]
        for key in ("content", "Content", "new_string", "Replacement")
        if isinstance(tool_input.get(key), str)
    ]
    for list_key, item_key in (("edits", "new_string"), ("Edits", "Replacement")):
        entries = tool_input.get(list_key)
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if isinstance(entry, dict) and isinstance(entry.get(item_key), str):
                parts.append(entry[item_key])
    return "\n".join(parts)


def _classify_edit(tool_input: dict[str, object]) -> str | None:
    path = _extract_file_path(tool_input)
    if not path or _EXEMPT_REPO_PATHS_RE.search(path):
        return None
    if _GEN_SCRIPT_RE.search(path):
        return "model-asset"
    if _ADHOC_EXPORT_FILE_RE.search(path):
        return "finalize-asset"
    content = _extract_edit_text(tool_input)
    if path.endswith(".py") and _ADHOC_EXPORT_CODE_RE.search(content):
        return "finalize-asset"
    return None


def _classify_blender_mcp(tool_input: dict[str, object]) -> str | None:
    code = _extract_code(tool_input)
    if _ADHOC_EXPORT_CODE_RE.search(code):
        return "finalize-asset"
    if "inspect_asset(" in code and not _MUTATING_BLENDER_RE.search(code):
        return None
    if _FINALIZE_CLI_RE.search(code):
        return None
    return "model-asset"


def _classify_required_skill(tool_name: str, tool_input: dict[str, object]) -> str | None:
    if tool_name.endswith("execute_blender_code"):
        return _classify_blender_mcp(tool_input)
    if tool_name in _SHELL_TOOLS:
        return _classify_shell(_extract_command(tool_input))
    if tool_name in _EDIT_TOOLS:
        return _classify_edit(tool_input)
    return None


def _deny_reason(skill: str) -> str:
    if skill == "finalize-asset":
        return (
            "nmg-game-dev: load the /finalize-asset skill (read skills/finalize-asset/SKILL.md or "
            "invoke nmg-game-dev:finalize-asset) before running or editing .glb export scripts. "
            "Use finalize_asset or `python -m nmg_game_dev.finalize` with --collision, "
            "--skip-rebake, or --export-only instead of ad-hoc export scripts."
        )
    if skill == "generate-texture":
        return (
            "nmg-game-dev: load the /generate-texture skill (read skills/generate-texture/SKILL.md "
            "or invoke nmg-game-dev:generate-texture) before generating standalone PBR textures."
        )
    return (
        "nmg-game-dev: load the /model-asset skill (read skills/model-asset/SKILL.md or invoke "
        "nmg-game-dev:model-asset) before authoring in Blender, running headless `blender "
        "--background` / `-b` scripts, or editing `gen/*.py` procedural generators. Scene "
        "inspection (`inspect_asset`), official `nmg_game_dev.finalize` runs, and "
        "`scripts/run-blender-tests.sh` are exempt."
    )


def _deny_payload(skill: str, *, antigravity: bool) -> str:
    reason = _deny_reason(skill)
    if antigravity:
        return json.dumps({"decision": "deny", "reason": reason})
    return json.dumps(
        {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            }
        }
    )


def main(stdin_text: str) -> str:
    """Return the hook's JSON output for one event, or "" / "{}" to allow."""
    parsed = _parse_event(stdin_text)
    if parsed is None:
        return ""
    antigravity, session_id, tool_name, tool_input = parsed

    loaded_skill = _skill_loaded_by_call(tool_name, tool_input)
    if loaded_skill is not None:
        _record_marker(session_id, loaded_skill)
        return "{}" if antigravity else ""

    required_skill = _classify_required_skill(tool_name, tool_input)
    if required_skill is None:
        return "{}" if antigravity else ""

    try:
        target_dir = state_dir()
        if not target_dir.exists():
            # Verify state dir is creatable; fail open if blocked by permissions or a regular file.
            target_dir.mkdir(parents=True, exist_ok=True)
        elif not target_dir.is_dir():
            return ""
        if _has_marker(session_id, required_skill):
            return "{}" if antigravity else ""
    except (OSError, ValueError):
        return ""

    return _deny_payload(required_skill, antigravity=antigravity)


if __name__ == "__main__":
    try:
        output = main(sys.stdin.read())
        if output:
            print(output)
    except Exception:
        # Fail open: an unexpected error must never block or corrupt the tool call.
        pass
    sys.exit(0)
