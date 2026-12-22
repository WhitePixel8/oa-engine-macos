"""Where the program's shipped folders live.

In the built app they sit inside `_internal` (next to the Python runtime PyInstaller puts there), so the install folder shows
only `O.A. Engine.exe` and `_internal`, like an ordinary Windows program, and nobody pokes at `src`, `payment` or `.env`. Older
builds kept them next to the exe, so that is still accepted as a fallback. Run from the sources, a resource is the project folder.
"""
import sys
from pathlib import Path


def install_dir() -> Path:
    """The folder the program's exe sits in (built app), or the project root (sources)."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def resource(name: str) -> Path:
    """A shipped file or folder by name: inside `_internal` in the built app (falling back to next to the exe for older builds),
    or the project folder when run from the sources."""
    root = install_dir()
    if getattr(sys, "frozen", False):
        internal = root / "_internal" / name
        if internal.exists():
            return internal
    return root / name
