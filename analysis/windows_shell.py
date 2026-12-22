import os
import shutil
import subprocess
from pathlib import Path
from urllib.parse import quote


_SUPPORTED_AUDIO_EXTENSIONS = {".mp3", ".ogg", ".flac", ".wav", ".aiff", ".aif", ".m4a", ".aac", ".opus", ".wma"}
IS_WINDOWS = os.name == "nt"


def build_windows_file_search_uri(filename: str) -> str:
    value = str(filename or "").strip()
    if (
        not value
        or len(value) > 255
        or value in {".", ".."}
        or "/" in value
        or "\\" in value
        or any(ord(character) < 32 for character in value)
        or Path(value).suffix.lower() not in _SUPPORTED_AUDIO_EXTENSIONS
    ):
        raise ValueError("Нужно передать только имя поддерживаемого аудиофайла.")
    query = f'System.FileName:="{value}"'
    display_name = f"Поиск файла: {value}"
    return "search-ms:query=" + quote(query, safe="") + "&displayname=" + quote(display_name, safe="")


def open_filename_search_in_explorer(filename: str) -> None:
    if not IS_WINDOWS:
        raise RuntimeError("Поиск файла в Проводнике доступен только в Windows.")
    search_uri = build_windows_file_search_uri(filename)
    explorer = shutil.which("explorer.exe") or str(Path(os.getenv("WINDIR", r"C:\Windows")) / "explorer.exe")
    subprocess.Popen(
        [explorer, search_uri],
        close_fds=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def reveal_audio_file_in_explorer(filepath: str | Path) -> Path:
    path = Path(filepath).expanduser().resolve(strict=True)
    if __import__("sys").platform == "darwin" and path.is_file() and path.suffix.lower() in _SUPPORTED_AUDIO_EXTENSIONS:
        subprocess.Popen(["/usr/bin/open", "-R", str(path)])
        return path
    if not IS_WINDOWS:
        raise RuntimeError("Выделение файла в Проводнике доступно только в Windows.")
    if not path.is_file() or path.suffix.lower() not in _SUPPORTED_AUDIO_EXTENSIONS:
        raise ValueError("Путь не указывает на существующий аудиофайл.")
    explorer = shutil.which("explorer.exe") or str(Path(os.getenv("WINDIR", r"C:\Windows")) / "explorer.exe")
    command = subprocess.list2cmdline([explorer]) + f' /select,"{path}"'
    subprocess.Popen(
        command,
        close_fds=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return path


def move_to_recycle_bin(path: str | Path, permanent: bool = False) -> bool:
    """Sends a file to the Windows Recycle Bin (recoverable). `permanent` exists only for tests on throw-away files."""
    if __import__("sys").platform == "darwin":
        from Foundation import NSFileManager, NSURL
        target = Path(path).absolute()
        if target.is_symlink() or not target.is_file() or target.suffix.lower() not in _SUPPORTED_AUDIO_EXTENSIONS:
            return False
        ok, _, _ = NSFileManager.defaultManager().trashItemAtURL_resultingItemURL_error_(NSURL.fileURLWithPath_(str(target)), None, None)
        return bool(ok)
    import ctypes
    from ctypes import wintypes

    if not IS_WINDOWS:
        raise OSError("The Recycle Bin is only available on Windows.")

    class _FileOperation(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", wintypes.BOOL), ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    # FO_DELETE; FOF_SILENT | FOF_NOCONFIRMATION | FOF_NOERRORUI, plus FOF_ALLOWUNDO (= Recycle Bin) unless permanent.
    flags = 0x0004 | 0x0010 | 0x0400 | (0 if permanent else 0x0040)
    operation = _FileOperation(None, 3, str(Path(path).resolve(strict=True)) + "\0", None, flags, False, None, None)
    return ctypes.windll.shell32.SHFileOperationW(ctypes.byref(operation)) == 0 and not operation.fAnyOperationsAborted


_LIBRARY_ROOT_CACHE: dict[str, Path] = {}
_SKIPPED_DIRECTORIES = {"windows", "program files", "program files (x86)", "programdata", "appdata", "$recycle.bin", "system volume information", "node_modules", ".git"}


def _search_roots() -> list[Path]:
    home = Path.home()
    roots = [home / "Desktop", home / "Music", home / "Documents", home / "Downloads", home]
    roots += [Path(f"{letter}:/") for letter in "DEFGHCIJKLMNOPQRSTUVWXYZ"]
    return [root for root in roots if root.is_dir()]


def locate_audio_file(
    filename: str,
    size: int | None = None,
    root_name: str | None = None,
    relative_path: str | None = None,
    search_roots: list[Path] | None = None,
    max_depth: int = 4,
    time_limit: float = 20.0,
) -> Path | None:
    """Finds where an audio file really lives, without Windows Search (it may be switched off).
    1) a library file: look for the library folder by its name and check the relative path (fast, cached);
    2) any file: walk the disks for the same name (and size when known)."""
    import time

    if not filename or Path(filename).name != filename:
        raise ValueError("Нужно передать только имя аудиофайла.")
    deadline = time.monotonic() + time_limit
    roots = search_roots if search_roots is not None else _search_roots()

    parts = [part for part in str(relative_path or "").replace("\\", "/").split("/") if part]
    if root_name and parts and not any(part in {".", ".."} or ":" in part for part in parts) and "/" not in root_name and "\\" not in root_name:
        cached = _LIBRARY_ROOT_CACHE.get(root_name)
        if cached and Path(cached, *parts).is_file():
            return Path(cached, *parts)
        for base in roots:
            queue = [(base, 0)]
            while queue and time.monotonic() < deadline:
                directory, depth = queue.pop(0)
                try:
                    children = [entry for entry in os.scandir(directory) if entry.is_dir(follow_symlinks=False)]
                except OSError:
                    continue
                for entry in children:
                    if entry.name.lower() in _SKIPPED_DIRECTORIES:
                        continue
                    if entry.name.lower() == root_name.lower() and Path(entry.path, *parts).is_file():
                        _LIBRARY_ROOT_CACHE[root_name] = Path(entry.path)
                        return Path(entry.path, *parts)
                    if depth + 1 < max_depth:
                        queue.append((Path(entry.path), depth + 1))

    wanted = filename.casefold()
    for base in roots:
        queue = [base]
        while queue and time.monotonic() < deadline:
            directory = queue.pop(0)
            try:
                entries = list(os.scandir(directory))
            except OSError:
                continue
            for entry in entries:
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if entry.name.lower() not in _SKIPPED_DIRECTORIES:
                            queue.append(Path(entry.path))
                    elif entry.name.casefold() == wanted and (size is None or entry.stat().st_size == size):
                        return Path(entry.path)
                except OSError:
                    continue
    return None
