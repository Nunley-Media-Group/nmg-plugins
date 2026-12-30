#!/usr/bin/env bash
# start-blender-mcp.sh — Idempotent Blender MCP launcher.
#
# Ships as a consumer deliverable; invoked manually in this repo (nmg-game-dev)
# for smoke-testing, and as a SessionStart hook in consumer game projects.
#
# Design: design.md § Artifact specifications #3
# Invariants: steering/tech.md § Session-start contract invariants 1-6
set -euo pipefail

readonly PORT="${BLENDER_MCP_PORT:-9876}"
readonly LOG="/tmp/blender-mcp.log"

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "start-blender-mcp: port ${PORT} already LISTEN — skipping launch" >&2
  exit 0
elif ! command -v lsof >/dev/null 2>&1 && command -v ss >/dev/null 2>&1; then
  if [[ -n "$(ss -H -ltn "sport = :${PORT}" 2>/dev/null || true)" ]]; then
    echo "start-blender-mcp: port ${PORT} already LISTEN — skipping launch" >&2
    exit 0
  fi
fi

# Resolution order: BLENDER_BIN → explicit BLENDER_APP/Contents/MacOS/Blender →
# /Applications/Blender.app/Contents/MacOS/Blender → blender on PATH.
resolve_blender() {
  if [[ -n "${BLENDER_BIN:-}" && -x "${BLENDER_BIN}" ]]; then
    echo "${BLENDER_BIN}"
    return
  fi
  if [[ -n "${BLENDER_APP:-}" ]]; then
    local app_bin="${BLENDER_APP}/Contents/MacOS/Blender"
    if [[ -x "${app_bin}" ]]; then
      echo "${app_bin}"
      return
    fi
    echo "start-blender-mcp: Blender not found. Set BLENDER_BIN or BLENDER_APP (tried: ${app_bin})" >&2
    exit 1
  fi
  local default_bin="/Applications/Blender.app/Contents/MacOS/Blender"
  if [[ -x "${default_bin}" ]]; then
    echo "${default_bin}"
    return
  fi
  local on_path
  on_path="$(command -v blender 2>/dev/null || true)"
  if [[ -n "${on_path}" && -x "${on_path}" ]]; then
    echo "${on_path}"
    return
  fi
  echo "start-blender-mcp: Blender not found. Set BLENDER_BIN or BLENDER_APP (tried: ${default_bin}, blender on PATH)" >&2
  exit 1
}

BLENDER="$(resolve_blender)"
readonly BLENDER

# ahujasid/blender-mcp add-on registers BLENDERMCP_OT_StartServer as
# bpy.ops.blendermcp.start_server().
BOOTSTRAP_PY="$(cat <<'PYEOF'
import bpy
import addon_utils
import os
import sys

override = os.environ.get("BLENDER_MCP_ADDON_OVERRIDE", "")
candidates = [c for c in override.split(",") if c]
candidates += [
    "blender_mcp",
    "bl_ext.user_default.blender_mcp",
    "blender-mcp-addon",
    "bl_ext.user_default.blender-mcp",
    "blender-mcp",
]

enabled = None
for name in candidates:
    try:
        addon_utils.enable(name, default_set=True, persistent=True)
        enabled = name
        break
    except Exception:
        continue

if not enabled:
    sys.stderr.write(f"blender_mcp: no addon found among {candidates}\n")
    sys.exit(1)


def _start() -> None:
    try:
        bpy.ops.blendermcp.start_server()  # type: ignore[attr-defined]
    except Exception as exc:
        sys.stderr.write(f"blender_mcp: failed to start server: {exc}\n")


bpy.app.timers.register(_start, first_interval=1.0)
PYEOF
)"
readonly BOOTSTRAP_PY

# On Linux, drop active Python virtualenv variables and PATH entries belonging to a venv
# (directories whose parent has pyvenv.cfg) so a system-Python Blender keeps its site-packages.
clean_linux_path() {
  local result="" entry parent
  local -a entries=()
  IFS=':' read -r -a entries <<< "${PATH:-}"
  for entry in "${entries[@]}"; do
    [[ -z "${entry}" ]] && continue
    parent="$(dirname "${entry}")"
    if [[ -f "${parent}/pyvenv.cfg" ]]; then
      continue
    fi
    result="${result:+${result}:}${entry}"
  done
  echo "${result}"
}

if [[ "$(uname -s)" == "Linux" ]]; then
  BLENDER_CLEAN_PATH="$(clean_linux_path)"
  env -u VIRTUAL_ENV -u PYTHONHOME -u PYTHONPATH PATH="${BLENDER_CLEAN_PATH}" \
    BLENDER_MCP_ADDON_OVERRIDE="${BLENDER_MCP_ADDON:-}" \
    nohup "${BLENDER}" --python-expr "${BOOTSTRAP_PY}" >"${LOG}" 2>&1 &
else
  BLENDER_MCP_ADDON_OVERRIDE="${BLENDER_MCP_ADDON:-}" \
    nohup "${BLENDER}" --python-expr "${BOOTSTRAP_PY}" >"${LOG}" 2>&1 &
fi
disown
echo "start-blender-mcp: launched Blender (port ${PORT}, log ${LOG}, pid $!)"
exit 0
