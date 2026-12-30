"""Link the Blender add-on into Blender's extensions folder (#7 FR6, AC3, AC8, AC9).

``<BLENDER_EXTENSIONS_DIR>/nmg_game_dev_blender_addon`` is a symlink to the framework's add-on. A
correct link is unchanged. A link to somewhere else, or a non-link at that path, is drift. With
``refresh`` the path is replaced by the correct link.
"""

from __future__ import annotations

import os
import platform
import re
import shutil
from collections.abc import Mapping
from pathlib import Path

from nmg_game_dev.onboard.report import REFRESH_REMEDIATION, StepResult

ADDON_LINK_NAME = "nmg_game_dev_blender_addon"
ADDON_SOURCE_REL = Path("plugins") / "nmg-game-dev-blender-addon"
DEFAULT_BLENDER_VERSION = "5.2"
_VERSION_DIR_RE = re.compile(r"^(\d+)\.(\d+)$")
DEFAULT_EXTENSIONS_DIR = (
    Path.home()
    / "Library"
    / "Application Support"
    / "Blender"
    / DEFAULT_BLENDER_VERSION
    / "extensions"
    / "user_default"
)


def default_extensions_dir(
    env: Mapping[str, str] | None = None,
    *,
    system: str | None = None,
    home: Path | None = None,
) -> Path:
    """Return the platform default Blender ``extensions/user_default`` directory."""
    environ = os.environ if env is None else env
    os_name = platform.system() if system is None else system
    home_dir = Path.home() if home is None else home
    if os_name == "Darwin":
        base = home_dir / "Library" / "Application Support" / "Blender"
    else:
        xdg = environ.get("XDG_CONFIG_HOME", "").strip()
        config_root = Path(xdg).expanduser() if xdg else home_dir / ".config"
        base = config_root / "blender"
    version = _latest_blender_version(base)
    return base / version / "extensions" / "user_default"


def _latest_blender_version(base: Path) -> str:
    found: list[tuple[int, int, str]] = []
    try:
        entries = list(base.iterdir())
    except OSError:
        return DEFAULT_BLENDER_VERSION
    for entry in entries:
        if not entry.is_dir():
            continue
        match = _VERSION_DIR_RE.match(entry.name)
        if match:
            found.append((int(match.group(1)), int(match.group(2)), entry.name))
    if not found:
        return DEFAULT_BLENDER_VERSION
    found.sort(reverse=True)
    return found[0][2]


def link_addon(framework: Path, extensions_dir: Path, *, refresh: bool) -> StepResult:
    """Create, verify, or (with ``refresh``) repair the add-on symlink in ``extensions_dir``."""
    source = framework / ADDON_SOURCE_REL
    link = extensions_dir / ADDON_LINK_NAME
    name = "blender_addon"
    if link.is_symlink():
        if os.readlink(link) == str(source):
            return StepResult(name, "unchanged", f"{link} links to the framework add-on")
        if not refresh:
            return StepResult(
                name,
                "drift",
                f"{link} points at {os.readlink(link)}, not {source}; left unchanged",
                REFRESH_REMEDIATION,
            )
        link.unlink()
        link.symlink_to(source, target_is_directory=True)
        return StepResult(name, "refreshed", f"relinked {link} to the framework add-on")
    if link.exists():
        if not refresh:
            return StepResult(
                name,
                "drift",
                f"{link} exists and is not a link to the framework add-on; left unchanged",
                REFRESH_REMEDIATION,
            )
        if link.is_dir():
            shutil.rmtree(link)
        else:
            link.unlink()
        link.symlink_to(source, target_is_directory=True)
        return StepResult(name, "refreshed", f"replaced {link} with a link to the framework add-on")
    extensions_dir.mkdir(parents=True, exist_ok=True)
    link.symlink_to(source, target_is_directory=True)
    return StepResult(name, "installed", f"linked {link} to the framework add-on")
