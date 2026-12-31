import argparse
import collections
import hashlib
import hmac
from html import escape
from http.cookies import CookieError, SimpleCookie
import json
import mimetypes
import os
import posixpath
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from updater import Updater  # in-app update: download the new installer and run it over this copy
from app_paths import resource  # shipped folders (src, tools, .env): inside _internal in the built app, so the install folder stays clean

APP_ROOT = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
LOCAL_PYTHON_RUNTIME = APP_ROOT / "python-runtime"
if LOCAL_PYTHON_RUNTIME.is_dir():
    sys.path.insert(0, str(LOCAL_PYTHON_RUNTIME))

from analysis import ai_restore, spectrum
from analysis.audio_converter import CONVERTIBLE_EXTENSIONS, convert_audio_file
from analysis.track_mastering import OUTPUT_FORMATS as MASTER_FORMATS, analyze_master_source, master_file
from analysis.audio_decoder import AudioDecodeCancelled, AudioDecodeError, decode_audio_file, ffmpeg_executable
from analysis.environment_check import check_components
from analysis.fingerprint import fingerprint_file, fingerprint_tool
from analysis.source_keys import SourceKeys
from analysis.key_health import KeyHealth
from analysis.trust import compute_source_trust
from analysis.waveform_generator import AudioWaveformError, AudioWaveformUnavailable, SUPPORTED_WAVEFORM_EXTENSIONS, generate_waveform_peaks, generate_waveform_peaks_any
from analysis import HybridAnalyzer
from analysis import auto_cue
from analysis.dj_base import AUDIO_EXTENSIONS as DJ_AUDIO_EXTENSIONS, DjBase, default_data_directory
from analysis.genre_learning import GenreLearningStore
from analysis.system_resources import get_gpu_metrics, get_processor_counts, get_process_metrics
from analysis.spotify_oauth import SpotifyAuthError
from analysis.scanner_engine import ScannerQueueFullError
from analysis.scanner_supervisor import ScannerEngineSupervisor, ScannerEngineUnavailableError
from analysis.windows_shell import locate_audio_file, move_to_recycle_bin, open_filename_search_in_explorer, reveal_audio_file_in_explorer

try:  # accounts and subscriptions (payment/): optional, the program must start without them
    from payment.agent import AccountAgent
except Exception:  # noqa: BLE001
    AccountAgent = None


WEB_ROOT = resource("src")
try:  # the built program: its own interface is compiled into the exe (installer/pack_web.py), nothing of it is on disk
    import webbundle as _webbundle

    WEB_BUNDLE: dict = _webbundle.load()
    VENDOR_HASHES: dict = dict(_webbundle.DISK_HASHES)
except ImportError:  # the sources: every file comes from src as before
    WEB_BUNDLE, VENDOR_HASHES = {}, {}
HYBRID_ENDPOINT = "/api/hybrid/analyze"
SOURCE_SETTINGS_ENDPOINT = "/api/settings/sources"
SOURCE_KEYS_ENDPOINT = "/api/settings/keys"
ACOUSTID_LOOKUP_ENDPOINT = "/api/acoustid/lookup"
SOURCE_TRUST_ENDPOINT = "/api/source-trust"
DJ_BASE_ENDPOINT = "/api/dj-base"
COMPONENTS_ENDPOINT = "/api/system/components"
AUDIO_FINGERPRINT_ENDPOINT = "/api/audio/fingerprint"
SPOTIFY_AUTH_START_ENDPOINT = "/api/auth/spotify/start"
SPOTIFY_AUTH_DISCONNECT_ENDPOINT = "/api/auth/spotify/disconnect"
SPOTIFY_CALLBACK_ENDPOINT = "/api/auth/spotify/callback"
# Only the program's own window may use the local API. desktop_app sets a random key for each launch and opens its window with
# it; the first page load swaps the key for an HttpOnly cookie. A browser pointed at 127.0.0.1 (its developer tools, or any other
# program) has no cookie and gets 403 for everything, the interface code included, so it cannot read the bought genre pack,
# drive the program or read its code. Empty (sources, tests, preview): no check.
LAUNCH_TOKEN = ""
LAUNCH_COOKIE = "oa_launch"
OPEN_PATHS = {"/api/health", SPOTIFY_CALLBACK_ENDPOINT, "/oauth-callback.js"}  # the second-instance ping; Spotify returns through the user's own browser
GENRE_LEARNING_ENDPOINT = "/api/genre-learning"
AUDIO_DECODE_ENDPOINT = "/api/audio/decode"
AUDIO_DECODE_CANCEL_ENDPOINT = "/api/audio/decode/cancel"
AUDIO_WAVEFORM_ENDPOINT = "/api/audio/waveform"
AUDIO_CONVERT_ENDPOINT = "/api/audio/convert"
AUDIO_MASTER_ENDPOINT = "/api/audio/master"
AUDIO_SPECTRUM_ENDPOINT = "/api/audio/spectrum"
AUDIO_QUALITY_ENDPOINT = "/api/audio/quality"
SYSTEM_RESOURCES_ENDPOINT = "/api/system/resources"
SYSTEM_METRICS_ENDPOINT = "/api/system/metrics"
SCANNER_JOBS_ENDPOINT = "/api/scanner/jobs"
SCANNER_AUDIO_ENDPOINT = "/api/scanner/audio"
APP_VERSION = "1.0.16"  # raise it for every release; programs older than the version set in the owner's panel show "update available"
MAX_JSON_BODY = 64 * 1024
MAX_SUPPORT_LOG = 20_000  # characters of the program's own output attached to a bug report
MAX_BACKUP_BODY = 100 * 1024 * 1024
MAX_GENRE_LEARNING_BODY = 2 * 1024 * 1024
MAX_AUDIO_DECODE_BODY = 1024 * 1024 * 1024
MAX_AUDIO_CONVERT_BODY = 2 * 1024 * 1024 * 1024
_AUDIO_DECODE_ID_PATTERN = re.compile(r"[A-Za-z0-9-]{1,80}\Z")
_SCANNER_AUDIO_ID_PATTERN = re.compile(r"[0-9a-f]{32}\Z")
MAX_SCANNER_AUDIO_BODY = 1024 * 1024 * 1024
_SCANNER_STAGING_TEMP = tempfile.TemporaryDirectory(prefix="oa-scanner-")
SCANNER_STAGING_DIRECTORY = Path(_SCANNER_STAGING_TEMP.name).resolve()
_RESERVED_NAMES = {"CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10))}
_AUDIO_TAILS = (".mp3", ".wav", ".aif", ".aiff", ".flac", ".mpeg", ".mpga", ".mp2", ".m4a", ".aac", ".ogg", ".opus", ".wma")


def _safe_output_name(name: str, target: str) -> str:
    """The converted file keeps the person's title but always gets the extension of the chosen format (never .bat, .lnk, ..), and no stream/device tricks."""
    from pathlib import PureWindowsPath
    stem = PureWindowsPath(name).name
    stem = os.path.splitext(stem)[0]
    while stem.lower().endswith(_AUDIO_TAILS):  # "Song.mp3.mpeg" -> "Song"
        shorter = os.path.splitext(stem)[0]
        if shorter == stem:  # a name that is only an extension
            stem = ""
            break
        stem = shorter
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).strip(" .")[:150]
    if not stem or stem.upper() in _RESERVED_NAMES:
        stem = "converted"
    return stem + target


def _forbidden_output_folder(folder: Path) -> bool:
    """Results may go to the person's own folders, not into the system, program-files or start-up places."""
    if sys.platform == "darwin":
        target = folder.resolve()
        return any(target.is_relative_to(base) for base in (APP_ROOT, Path("/System"), Path("/Applications"), Path("/usr"), Path("/bin"), Path("/sbin")))
    resolved = str(folder.resolve()).lower().rstrip("\\")
    blocked = [os.environ.get(name, "") for name in ("SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData")] + [str(APP_ROOT)]
    if any(item and (resolved == item.lower() or resolved.startswith(item.lower().rstrip("\\") + "\\")) for item in blocked):
        return True
    return "\\start menu\\" in resolved + "\\" or resolved.endswith("\\startup")


# A replacement needs the old audio for A/B until its queue entry is removed.
_MASTER_PREVIEWS = {}


def _keep_master_preview(source, render=None):
    directory = tempfile.TemporaryDirectory(prefix="oa-ab-", ignore_cleanup_errors=True)
    try:
        snapshot = Path(directory.name) / source.name
        source.replace(snapshot)
        record = desktop_import_record(snapshot, source.name)
        _MASTER_PREVIEWS[record["token"]] = (directory, render)
        return record
    except Exception:
        directory.cleanup()
        raise


def _release_master_preview(token):
    saved = _MASTER_PREVIEWS.pop(token, None)
    if saved:
        directory, _ = saved
        release_desktop_import_files([token])
        directory.cleanup()


def _master_digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _replace_master(original, rendered, digest):
    # Stage beside the original so even cross-volume temporary storage is safe.
    with tempfile.TemporaryDirectory(prefix=".oa-master-", dir=original.parent) as folder:
        staged = Path(folder) / original.name
        shutil.copyfile(rendered, staged)
        if _master_digest(original) != digest:
            raise ValueError("Файл изменился. Повтори анализ.")
        modified = staged.stat().st_mtime_ns // 1_000_000
        os.replace(staged, original)
        return modified


def _save_into_folder(produced: Path, folder: str, name: str) -> Path:
    """A result into a folder the person chose with the native dialog (the browser picker refuses Downloads and the like): never overwrites."""
    target_folder = Path(folder)
    if not target_folder.is_dir() or _forbidden_output_folder(target_folder):
        raise ValueError("Папка для результата недоступна.")
    stem, suffix = os.path.splitext(name)
    destination, copy = target_folder / name, 2
    while destination.exists():
        destination = target_folder / f"{stem} ({copy}){suffix}"
        copy += 1
    shutil.move(str(produced), str(destination))
    return destination


def _replace_source_file(source: Path, produced: Path) -> Path:
    """The converted result takes the place of the original on disk, in the original's own folder. Same format: the file is swapped
    in one step (a staged copy next to it, then a rename), so a failure never leaves half a file. A new format: the result gets the
    original's name with the new extension and the original goes to the Recycle Bin (recoverable)."""
    source = Path(source)
    target = source.with_suffix(Path(produced).suffix.lower())
    same = os.path.normcase(str(target.resolve())) == os.path.normcase(str(source.resolve()))
    if not same and target.exists():
        raise FileExistsError("Рядом с исходником уже есть файл " + target.name + ": удали или переименуй его.")
    staged = target.with_name(".oa-convert-" + secrets.token_hex(4) + ".part")
    try:
        shutil.copyfile(produced, staged)
        os.replace(staged, target)
    except PermissionError as error:
        raise PermissionError("Файл занят другой программой (плеер, Rekordbox) или защищён от записи: " + source.name) from error
    finally:
        if staged.exists():
            staged.unlink()
    if not same:
        try:
            recycled = move_to_recycle_bin(source)
        except OSError:
            recycled = False
        if not recycled and source.exists():
            source.unlink()
    return target


def _inside_dj_base(path: Path) -> str:
    """The base-relative path of a file that lives in the DJ base, or "" (its index is updated when such a file is replaced)."""
    root = DJ_BASE.get_path()
    if not root:
        return ""
    try:
        return Path(path).resolve().relative_to(Path(root).resolve()).as_posix()
    except ValueError:
        return ""


MAX_STAGING_TOTAL = 8 * 1024 ** 3   # all staged audio together
MAX_STAGING_AGE = 6 * 3600          # a staged file older than this is left over from a crashed run


def _make_room_in_staging(incoming: int) -> bool:
    """Deletes stale staged files, then says whether `incoming` more bytes fit under the total cap."""
    now, total = time.time(), 0
    for item in SCANNER_STAGING_DIRECTORY.glob("*"):
        try:
            info = item.stat()
        except OSError:
            continue
        if now - info.st_mtime > MAX_STAGING_AGE:
            item.unlink(missing_ok=True)
        else:
            total += info.st_size
    return total + incoming <= MAX_STAGING_TOTAL
_AUDIO_DECODE_JOBS: dict[str, threading.Event] = {}
_AUDIO_DECODE_JOBS_LOCK = threading.Lock()
_SPOTIFY_AUTH_FLOW = {"state": "idle", "message": ""}
_SPOTIFY_AUTH_FLOW_LOCK = threading.Lock()
DESKTOP_IMPORT_EXTENSIONS = {".mp3", ".ogg", ".flac", ".wav", ".aiff", ".aif", ".m4a", ".aac", ".opus", ".wma"}
_DESKTOP_IMPORT_TOKENS: dict[str, tuple[Path, float, int]] = {}
_DESKTOP_IMPORT_TOKENS_LOCK = threading.Lock()
_DESKTOP_IMPORT_TOKEN_PATTERN = re.compile(r"[0-9a-f]{32}\Z")
_DESKTOP_IMPORT_TOKEN_TTL = 12 * 60 * 60  # tokens live for the whole session: waveforms are built from the file on disk
_DESKTOP_IMPORT_MAX_READS = 4096
MAX_DESKTOP_IMPORT_RANGE_BYTES = 16 * 1024 * 1024


def register_desktop_import_file(filepath: str | Path) -> str:
    path = Path(filepath).expanduser().resolve(strict=True)
    if not path.is_file() or path.suffix.lower() not in DESKTOP_IMPORT_EXTENSIONS:
        raise ValueError("Нужно выбрать существующий аудиофайл поддерживаемого формата.")
    token = uuid.uuid4().hex
    now = time.monotonic()
    with _DESKTOP_IMPORT_TOKENS_LOCK:
        expired = [key for key, (_, expires_at, _) in _DESKTOP_IMPORT_TOKENS.items() if expires_at <= now]
        for key in expired:
            _DESKTOP_IMPORT_TOKENS.pop(key, None)
        _DESKTOP_IMPORT_TOKENS[token] = (path, now + _DESKTOP_IMPORT_TOKEN_TTL, 0)
    return token


def desktop_import_record(path: Path, relative_path: str) -> dict:
    """What the browser needs to load a file from disk through the import endpoint (same record as for a file picked in the window)."""
    path = Path(path).resolve(strict=True)
    details = path.stat()
    return {
        "token": register_desktop_import_file(path),
        "name": path.name,
        "size": details.st_size,
        "lastModified": details.st_mtime_ns // 1_000_000,
        "type": mimetypes.guess_type(path.name)[0] or "application/octet-stream",
        "relativePath": relative_path.replace("\\", "/"),
        "sourcePath": str(path),
    }


def resolve_desktop_import_file(token: str) -> Path:
    if not _DESKTOP_IMPORT_TOKEN_PATTERN.fullmatch(str(token or "")):
        raise KeyError("Import token not found.")
    with _DESKTOP_IMPORT_TOKENS_LOCK:
        entry = _DESKTOP_IMPORT_TOKENS.get(token)
        if not entry or entry[1] <= time.monotonic() or entry[2] >= _DESKTOP_IMPORT_MAX_READS:
            _DESKTOP_IMPORT_TOKENS.pop(token, None)
            raise KeyError("Import token not found, expired, or exhausted.")
        path, expires_at, read_count = entry
        _DESKTOP_IMPORT_TOKENS[token] = (path, expires_at, read_count + 1)
    if not path.is_file() or path.suffix.lower() not in DESKTOP_IMPORT_EXTENSIONS:
        raise FileNotFoundError("Исходный аудиофайл больше недоступен.")
    return path


def is_registered_import_path(path: Path) -> bool:
    with _DESKTOP_IMPORT_TOKENS_LOCK:
        return any(entry[0] == path for entry in _DESKTOP_IMPORT_TOKENS.values())


def release_desktop_import_files(tokens) -> int:
    valid_tokens = [token for token in tokens if isinstance(token, str) and _DESKTOP_IMPORT_TOKEN_PATTERN.fullmatch(token)]
    with _DESKTOP_IMPORT_TOKENS_LOCK:
        removed = sum(_DESKTOP_IMPORT_TOKENS.pop(token, None) is not None for token in valid_tokens)
    return removed


def _set_spotify_auth_flow(state: str, message: str = "") -> None:
    with _SPOTIFY_AUTH_FLOW_LOCK:
        _SPOTIFY_AUTH_FLOW["state"] = state
        _SPOTIFY_AUTH_FLOW["message"] = message[:240]


def _load_environment_file():
    config_path = resource(".env")
    if not config_path.is_file():
        return
    for raw_line in config_path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        name = name.strip()
        value = value.strip().strip("\"'")
        if name and value:
            os.environ.setdefault(name, value)


def _spotify_settings_payload() -> dict[str, bool | str]:
    spotify = HYBRID_ANALYZER.spotify
    with _SPOTIFY_AUTH_FLOW_LOCK:
        auth_flow = dict(_SPOTIFY_AUTH_FLOW)
    return {
        "spotify_auth_available": bool(spotify.auth_available),
        "spotify_connected": bool(spotify.auth_connected),
        "spotify_session_persisted": bool(spotify.auth_available and spotify.auth_persisted),
        "spotify_auth_flow_state": auth_flow["state"],
        "spotify_auth_message": auth_flow["message"],
        "beatport_mode": "public_catalog",
        "keys": SOURCE_KEYS.status(),
        "acoustid_fingerprint_tool": (fingerprint_tool([resource("tools"), resource("tools") / "fpcalc"]) or (None,))[0],
    }


_load_environment_file()
HYBRID_ANALYZER = HybridAnalyzer()
GENRE_LEARNING_STORE = GenreLearningStore()
DJ_BASE = DjBase()
try:
    ACCOUNT = AccountAgent() if AccountAgent else None
except Exception:  # noqa: BLE001  (a broken payment/config.json must not stop the program)
    ACCOUNT = None
ACCOUNT_ENDPOINT = "/api/account"


class _LogTail:
    """Keeps the last things the program printed (requests, warnings, tracebacks) for a bug report; they still go where they went before.
    The window build has no console (sys.stderr is None there), so this is the only place they survive."""

    def __init__(self, target, tail):
        self.target, self.tail = target, tail

    def write(self, text):
        if text:
            self.tail.append(text)
        if self.target is not None:
            try:
                return self.target.write(text)
            except (OSError, ValueError):
                pass
        return len(text)

    def flush(self):
        if self.target is not None:
            try:
                self.target.flush()
            except (OSError, ValueError):
                pass

    def __getattr__(self, name):
        return getattr(self.target, name)


LOG_TAIL = collections.deque(maxlen=600)
sys.stdout, sys.stderr = _LogTail(sys.stdout, LOG_TAIL), _LogTail(sys.stderr, LOG_TAIL)


def version_tuple(text):
    try:
        return tuple(int(part) for part in str(text).split("."))
    except ValueError:
        return ()


def update_state(release):
    latest = str(release.get("version") or "")
    url = str(release.get("url") or "")
    newer = bool(latest) and url.startswith("https://") and version_tuple(latest) > version_tuple(APP_VERSION)
    return {"current": APP_VERSION, "latest": latest, "available": newer, "url": url if newer else "", "notes": str(release.get("notes") or "") if newer else "",
            "sig": str(release.get("sig") or "") if newer else ""}  # the author's signature of the setup exe (updater.py checks it)


UPDATER = Updater()


def quit_for_update():
    """The installer is waiting to replace the program's files: close every window (the app then shuts down as usual), and end
    the process a few seconds later anyway so a window that refuses to close cannot block the update."""
    try:
        import webview

        for window in list(webview.windows):
            window.destroy()
    except Exception:
        pass
    threading.Timer(5.0, lambda: os._exit(0)).start()


def _finite(value, low, high):
    number = float(value)
    if not low <= number <= high:  # also refuses NaN
        raise ValueError("Значение вне допустимого диапазона.")
    return number


def _reveal_in_explorer(target):
    if sys.platform == "darwin":
        subprocess.Popen(["/usr/bin/open","-R",str(target)])
    if sys.platform == "win32":
        explorer = shutil.which("explorer.exe") or str(Path(os.getenv("WINDIR", r"C:\Windows")) / "explorer.exe")
        subprocess.Popen(subprocess.list2cmdline([explorer]) + f' /select,"{target}"', close_fds=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def _rekordbox_track(item):
    """One track of the request, checked: a real audio file on this computer and only values that make sense."""
    path = DJ_BASE.resolve(str(item["relative"])) if item.get("relative") else Path(str(item.get("path") or "")).expanduser().resolve(strict=True)
    original = path
    if not item.get("relative") and DJ_BASE.get_path():
        # the copy in the DJ database is the file the DJ loads into Rekordbox: same size, same format
        copy = DJ_BASE.copy_of(path.stat().st_size, path.suffix)
        if copy:
            path = DJ_BASE.resolve(copy)
    if not path.is_file() or path.suffix.lower() not in DJ_AUDIO_EXTENSIONS:
        raise ValueError("Не аудиофайл: " + path.name)
    cues = [{"num": int(_finite(cue.get("num"), 0, 7)), "name": str(cue.get("name") or "")[:40], "time": _finite(cue.get("time"), 0, 6 * 3600),
             "color": [int(_finite(part, 0, 255)) for part in (cue.get("color") or [40, 226, 20])[:3]]} for cue in (item.get("cues") or [])[:auto_cue.MAX_CUES]]
    bpm = _finite(item["bpm"], 40, 300) if item.get("bpm") else None
    energy = item.get("energy")
    return {
        "path": str(path), "original": str(original), "size": path.stat().st_size, "title": str(item.get("title") or "")[:300], "artist": str(item.get("artist") or "")[:300],
        "key": str(item.get("key") or "")[:12], "genre": str(item.get("genre") or "")[:120],
        "energy": int(_finite(energy, 1, 10)) if isinstance(energy, (int, float)) and not isinstance(energy, bool) else None,
        "duration": _finite(item.get("duration") or 0, 0, 6 * 3600), "bpm": bpm,
        "firstBeat": _finite(item["firstBeat"], 0, 6 * 3600) if bpm and item.get("firstBeat") is not None else None,
        "beatsPerBar": 3 if item.get("beatsPerBar") == 3 else 4, "cues": cues,
    }


def rekordbox_sync(xml_path, tracks, memory_cues=True):
    """BPM, key, genre, energy, beat grid and Auto Cue points -> Rekordbox XML, the way Mixed In Key writes them.
    With xml_path: that collection (exported by Rekordbox) is updated in place, its previous state kept as "<name>.bak".
    Without: the program's own "O.A. Engine - Rekordbox.xml" next to the DJ database is created, or updated when it is already there."""
    if not isinstance(tracks, list) or not tracks or len(tracks) > 20000:
        raise ValueError("Нет треков для записи в Rekordbox XML.")
    if DJ_BASE.get_path() and any(isinstance(item, dict) and not item.get("relative") for item in tracks):
        DJ_BASE.scan()  # copies exported since the last look are found too
    clean, skipped = [], 0
    for item in tracks:
        if not isinstance(item, dict):
            raise ValueError("Некорректный трек в запросе.")
        try:
            clean.append(_rekordbox_track(item))
        except (OSError, KeyError):
            skipped += 1  # a moved or deleted file
    if not clean:
        raise ValueError("Ни один файл не найден на диске.")
    if xml_path:
        target = Path(str(xml_path)).expanduser().resolve(strict=True)
        if target.suffix.lower() != ".xml" or not target.is_file() or target.stat().st_size > 512 * 1024 * 1024:
            raise ValueError("Выбери XML-файл коллекции Rekordbox.")
        existing = target.read_bytes()
        shutil.copy2(target, target.with_name(target.name + ".bak"))
    else:
        base = DJ_BASE.get_path()
        folder = Path(base) if base and Path(base).is_dir() else default_data_directory()
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / "O.A. Engine - Rekordbox.xml"
        existing = target.read_bytes() if target.is_file() else None
    data, updated, added = auto_cue.update_rekordbox_xml(existing, clean, memory_cues)
    temporary = target.with_name(target.name + ".tmp")
    temporary.write_bytes(data)
    os.replace(temporary, target)
    _reveal_in_explorer(target)
    return {"path": str(target), "updated": updated, "added": added, "skipped": skipped, "created": existing is None}


def support_log(client_log=""):
    """What a bug report carries: the program's own recent output plus what the page caught (script errors)."""
    head = "O.A. Engine log, " + time.strftime("%Y-%m-%d %H:%M:%S") + ", " + sys.platform + "\n"
    page = ("\n--- page ---\n" + str(client_log)[-6000:]) if client_log else ""
    # successful requests are noise (the page polls every second); errors, warnings and tracebacks stay
    lines = [line for line in "".join(LOG_TAIL).splitlines() if not re.search(r'" [23]\d\d -$', line)]
    return head + "\n".join(lines)[-(MAX_SUPPORT_LOG - len(page)):] + page


SOURCE_KEYS = SourceKeys()
KEY_HEALTH = KeyHealth()
SCANNER_ENGINE = ScannerEngineSupervisor(APP_ROOT, SCANNER_STAGING_DIRECTORY)


class LocalAppHandler(SimpleHTTPRequestHandler):
    server_version = "OA-Engine/2.0"
    sys_version = ""
    timeout = 120  # seconds a client may stay silent: a stalled connection must not hold a thread for ever

    def list_directory(self, path):
        self.send_error(404, "Not found")  # never list the folders of the program
        return None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _cookie(self, name):
        jar = SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        morsel = jar.get(name)
        return morsel.value if morsel else ""

    def _launch_gate(self):
        """True when the request may go on; otherwise it is answered here (the redirect that sets the cookie, or 403)."""
        if not LAUNCH_TOKEN:
            return True
        parts = urlsplit(self.path)
        if parts.path == "/" and hmac.compare_digest(parse_qs(parts.query).get("launch", [""])[0], LAUNCH_TOKEN):
            self.send_response(303)
            self.send_header("Set-Cookie", f"{LAUNCH_COOKIE}={LAUNCH_TOKEN}; Path=/; HttpOnly; SameSite=Strict")
            self.send_header("Location", "/?desktop=1")  # the key leaves the address at once
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        if parts.path in OPEN_PATHS:
            return True
        if hmac.compare_digest(self._cookie(LAUNCH_COOKIE), LAUNCH_TOKEN):
            return True
        self._send_json(403, {"error": "Available to the program's own window only."})
        return False

    def do_GET(self):
        if not self._launch_gate():
            return
        request_path = urlsplit(self.path).path
        if request_path == "/api/health":
            if not self._is_loopback_host_request():
                self._send_json(403, {"error": "Loopback requests only."})
                return
            self._send_json(200, {"service": "O.A. Engine", "api_version": 3})
            return
        if request_path == "/api/ai/status":
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Local app only."})
                return
            self._send_json(200, {"restore": ai_restore.is_available(), "model": "Apollo"})
            return
        if request_path == "/api/scanner/health":
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Scanner status is available to the local app only."})
                return
            try:
                self._send_json(200, SCANNER_ENGINE.health())
            except ScannerEngineUnavailableError as error:
                self._send_json(503, {"error": str(error)})
            return
        if request_path.startswith(SCANNER_JOBS_ENDPOINT + "/"):
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Scanner jobs are available to the local app only."})
                return
            job_id = request_path.removeprefix(SCANNER_JOBS_ENDPOINT + "/")
            if not re.fullmatch(r"[A-Za-z0-9-]{1,80}", job_id):
                self._send_json(404, {"error": "Scanner job not found."})
                return
            try:
                after = int((parse_qs(urlsplit(self.path).query).get("after") or ["0"])[0])
                if after < 0:
                    raise ValueError
                from analysis.genre_offline import classify_job
                self._send_json(200, classify_job(SCANNER_ENGINE.get_job(job_id, after), GENRE_LEARNING_STORE, ACCOUNT))
            except ValueError:
                self._send_json(400, {"error": "Invalid scanner event cursor."})
            except KeyError:
                self._send_json(404, {"error": "Scanner job not found."})
            except ScannerEngineUnavailableError as error:
                self._send_json(503, {"error": str(error)})
            return
        if request_path == SYSTEM_RESOURCES_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "System resources are available to the local app only."})
                return
            self._send_json(200, get_processor_counts())
            return
        if request_path == SYSTEM_METRICS_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "System metrics are available to the local app only."})
                return
            self._send_json(200, {**get_process_metrics(), **(get_gpu_metrics() or {})})
            return
        if request_path == SOURCE_SETTINGS_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Source settings are available to the local app only."})
                return
            self._send_json(200, _spotify_settings_payload())
            return
        if request_path == COMPONENTS_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Component status is available to the local app only."})
                return
            self._send_json(200, {"components": check_components(APP_ROOT)})
            return
        if request_path == DJ_BASE_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "The DJ database is available to the local app only."})
                return
            self._send_json(200, DJ_BASE.state())
            return
        if request_path in ("/api/update", "/api/update/progress"):
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Available to the local app only."})
                return
            if request_path == "/api/update/progress":
                self._send_json(200, UPDATER.progress())
                return
            force = parse_qs(urlsplit(self.path).query).get("force") == ["1"]
            self._send_json(200, {**update_state(ACCOUNT.latest_release(force=force) if ACCOUNT else {}), "installed": UPDATER.installed()})
            return
        if request_path == ACCOUNT_ENDPOINT + "/tickets" and ACCOUNT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Account data is available to the local app only."})
                return
            status, data = ACCOUNT.tickets()
            self._send_json(status if status else 503, data)
            return
        if request_path == ACCOUNT_ENDPOINT + "/state":
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Account data is available to the local app only."})
                return
            self._send_json(200, ACCOUNT.state() if ACCOUNT else {"enforced": False, "signedIn": False})
            return
        if request_path == SOURCE_TRUST_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Source trust is available to the local app only."})
                return
            try:
                self._send_json(200, {"trust": compute_source_trust(GENRE_LEARNING_STORE.load())})
            except (OSError, ValueError, json.JSONDecodeError) as error:
                self._send_json(500, {"error": f"Genre learning data could not be read: {error}"})
            return
        if request_path == "/api/genre-offline/status":
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Local app only"})
                return
            try:
                from payment.author_model import current
                model = current(ACCOUNT)
                counts = {} if model is None else {str(g): int(n) for g, n in zip(model["classes"], model["counts"])}
                installed = bool(ACCOUNT and ACCOUNT.has_local_pack())
                self._send_json(200, {"ready": model is not None, "installed": installed, "counts": counts})
            except Exception:
                self._send_json(200, {"ready": False})
            return
        if request_path == GENRE_LEARNING_ENDPOINT:
            if not self._is_same_origin_loopback_read_request():
                self._send_json(403, {"error": "Genre learning data is available to the local app only."})
                return
            try:
                self._send_json(200, {"version": 1, "examples": GENRE_LEARNING_STORE.load()})
            except (OSError, ValueError, json.JSONDecodeError) as error:
                self._send_json(500, {"error": f"Genre learning data could not be read: {error}"})
            return
        if request_path == SPOTIFY_CALLBACK_ENDPOINT:
            if not self._is_loopback_host_request():
                self._send_json(403, {"error": "Spotify callback is available to the local app only."})
                return
            self._handle_spotify_callback(parse_qs(urlsplit(self.path).query))
            return
        if not self._is_loopback_host_request():  # a page that rebinds its own name to 127.0.0.1 must not read the program either
            self._send_json(403, {"error": "Loopback requests only."})
            return
        if WEB_BUNDLE and self._serve_from_bundle():
            return
        super().do_GET()

    def _serve_from_bundle(self):
        """The built program. Its own interface comes from the exe; the third-party vendor code on disk is sent only while it
        matches the hash taken at build time; model data comes from disk; nothing else on disk is served, so a file edited or
        planted next to the program cannot become part of the page. True when the request was answered here."""
        relative = posixpath.normpath(unquote(urlsplit(self.path).path).lstrip("/") or "index.html")
        if relative.startswith("..") or relative.startswith("/"):
            self.send_error(404, "Not found")
            return True
        data = WEB_BUNDLE.get(relative)
        if data is None and relative in VENDOR_HASHES:
            try:
                data = (WEB_ROOT / relative).read_bytes()
            except OSError:
                data = None
            if data is not None and hashlib.sha256(data).hexdigest() != VENDOR_HASHES[relative]:
                self.log_message("refused %s: changed after the build", relative)
                data = None
        if data is None:
            if relative.startswith("models/"):
                return False  # public model data (no code): the normal file serving sends it
            self.send_error(404, "Not found")
            return True
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(relative))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)
        return True

    def translate_path(self, path):
        url_path = unquote(urlsplit(path).path)
        relative = url_path.lstrip("/") or "index.html"
        root = WEB_ROOT.resolve()  # both sides resolved: a short (8.3) or linked install path must not block every file
        candidate = (root / relative).resolve()
        if os.path.commonpath((str(root), str(candidate))) != str(root):
            return str(WEB_ROOT / "__blocked__")
        if any(part.startswith(".") for part in Path(relative).parts):
            return str(WEB_ROOT / "__blocked__")
        return str(candidate)

    def do_POST(self):
        if not self._launch_gate():
            return
        request_path = urlsplit(self.path).path
        if request_path.startswith(ACCOUNT_ENDPOINT + "/") and ACCOUNT:
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_account(request_path.removeprefix(ACCOUNT_ENDPOINT + "/"))
            return
        if request_path == "/api/mac/library":
            if not LAUNCH_TOKEN or not self._is_same_origin_loopback_request():
                self._send_json(403, {"error":"Only the local app can access its library."})
                return
            import mac_library
            mac_library.handle(self)
            return
        if request_path in ("/api/update/download", "/api/update/install"):
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            try:
                if request_path == "/api/update/download":
                    result = UPDATER.start(update_state(ACCOUNT.latest_release() if ACCOUNT else {}))
                else:
                    result = UPDATER.install(quit_for_update)
            except (ValueError, OSError) as error:
                self._send_json(409, {"error": str(error)})
                return
            self._send_json(200, result)
            return
        if ACCOUNT and ACCOUNT.enforced and not ACCOUNT.licensed():
            self._send_json(402, {"error": "Нужна подписка. Войдите в аккаунт или введите гостевой ключ.", "code": "subscription"})
            return
        if request_path == "/api/desktop/import-file":
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_desktop_import_file()
            return
        if request_path == "/api/desktop/waveform":
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_desktop_waveform()
            return
        if request_path == "/api/windows/find-file":
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_windows_file_search()
            return
        if request_path == SCANNER_AUDIO_ENDPOINT:
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_scanner_audio_upload()
            return
        if request_path == "/api/genre-archive":
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "Local requests only."})
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/json" or not 0 < size <= 8192:
                    raise ValueError
                data = json.loads(self.rfile.read(size))
                if not isinstance(data, dict):
                    raise ValueError
            except (ValueError, RecursionError):
                self._send_json(400, {"error": "Invalid catalog request"})
                return
            from analysis.beatport_archive import lookup
            self._send_json(200, {"match": lookup(data, agent=ACCOUNT)})
            return
        if request_path == "/api/genre-profile":
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "Local requests only."})
                return
            try:
                import numpy as np
                from analysis.genre_offline import enrich
                size = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/octet-stream" or size % 4 or not 2048 < size <= 64 * 1024**2:
                    raise ValueError("Invalid profile payload")
                data = np.frombuffer(self.rfile.read(size), dtype="<f4")
                if data.nbytes != size or not np.isfinite(data).all():
                    raise ValueError("Invalid samples")
                details = {"embedding": data[:512].tolist()}
                enrich(data[512:], details)
                from analysis.genre_offline import classify
                details=classify(details, GENRE_LEARNING_STORE, ACCOUNT, fingerprint=self.headers.get("X-Audio-Fingerprint","")[:128])
                details.pop("embedding")
                self._send_json(200, details)
            except (ValueError, ImportError) as error:
                self._send_json(400, {"error": str(error)})
            return
        if request_path.startswith(DJ_BASE_ENDPOINT + "/"):
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            self._handle_dj_base(request_path.removeprefix(DJ_BASE_ENDPOINT + "/"))
            return
        if request_path not in {HYBRID_ENDPOINT, SCANNER_JOBS_ENDPOINT, SPOTIFY_AUTH_START_ENDPOINT, SPOTIFY_AUTH_DISCONNECT_ENDPOINT, GENRE_LEARNING_ENDPOINT, AUDIO_DECODE_ENDPOINT, AUDIO_DECODE_CANCEL_ENDPOINT, AUDIO_WAVEFORM_ENDPOINT, AUDIO_CONVERT_ENDPOINT, AUDIO_MASTER_ENDPOINT, AUDIO_SPECTRUM_ENDPOINT, AUDIO_QUALITY_ENDPOINT, AUDIO_FINGERPRINT_ENDPOINT, SOURCE_KEYS_ENDPOINT, SOURCE_KEYS_ENDPOINT + "/check", ACOUSTID_LOOKUP_ENDPOINT}:
            self.send_error(404)
            return
        if not self._is_same_origin_loopback_request():
            self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
            return
        if request_path == AUDIO_DECODE_ENDPOINT:
            self._handle_audio_decode()
            return
        if request_path == AUDIO_DECODE_CANCEL_ENDPOINT:
            self._handle_audio_decode_cancel()
            return
        if request_path == AUDIO_WAVEFORM_ENDPOINT:
            self._handle_audio_waveform()
            return
        if request_path == AUDIO_CONVERT_ENDPOINT:
            self._handle_audio_convert()
            return
        if request_path == AUDIO_MASTER_ENDPOINT:
            self._handle_audio_master()
            return
        if request_path == AUDIO_FINGERPRINT_ENDPOINT:
            self._handle_audio_fingerprint()
            return
        if request_path in {AUDIO_SPECTRUM_ENDPOINT, AUDIO_QUALITY_ENDPOINT}:
            self._handle_audio_analysis(request_path)
            return
        if self.headers.get_content_type() != "application/json":
            self._send_json(415, {"error": "Send a JSON request."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid content length."})
            return
        maximum_length = MAX_GENRE_LEARNING_BODY if request_path == GENRE_LEARNING_ENDPOINT else MAX_JSON_BODY
        if content_length <= 0 or content_length > maximum_length:
            self._send_json(413, {"error": "The metadata request is empty or too large."})
            return
        try:
            payload = json.loads(self.rfile.read(content_length))
            if not isinstance(payload, dict):
                raise ValueError("The request body must be a JSON object.")
            if request_path == ACOUSTID_LOOKUP_ENDPOINT:
                fingerprint, length = payload.get("fingerprint"), payload.get("duration")
                if not isinstance(fingerprint, str) or not 0 < len(fingerprint) <= 12000 or not isinstance(length, (int, float)) or not 0 < length <= 86400:
                    raise ValueError("Нужны звуковой отпечаток и длительность трека.")
                self._send_json(200, HYBRID_ANALYZER.acoustid.lookup(fingerprint, int(length)).as_dict())
                return
            if request_path == SOURCE_KEYS_ENDPOINT + "/check":
                status = KEY_HEALTH.check(SOURCE_KEYS, payload.get("name"), payload.get("force") is True)
                self._send_json(200, {"state": status})
                return
            if request_path == SOURCE_KEYS_ENDPOINT:
                # the key is stored locally and never sent back: the page only learns whether one is saved
                SOURCE_KEYS.set(str(payload.get("name") or ""), str(payload.get("value") or ""))
                self._send_json(200, {"keys": SOURCE_KEYS.status()})
                return
            if request_path == SPOTIFY_AUTH_START_ENDPOINT:
                self._handle_spotify_auth_start()
                return
            if request_path == SPOTIFY_AUTH_DISCONNECT_ENDPOINT:
                self._handle_spotify_auth_disconnect()
                return
            if request_path == GENRE_LEARNING_ENDPOINT:
                if payload.get("clear") is True:
                    removed = GENRE_LEARNING_STORE.clear()
                    self._send_json(200, {"removed": removed})
                elif "remove_label" in payload:
                    removed = GENRE_LEARNING_STORE.remove_label(payload.get("remove_label"))
                    self._send_json(200, {"removed": removed})
                elif "remove_fingerprints" in payload:
                    removed = GENRE_LEARNING_STORE.remove_many(payload.get("remove_fingerprints"))
                    self._send_json(200, {"removed": removed})
                else:
                    saved = GENRE_LEARNING_STORE.upsert_many(payload.get("examples"))
                    author_changes = None
                    if payload.get("authorConfirmed") is True:
                        from analysis.author_lab import confirm
                        author_changes = confirm(ACCOUNT, payload["examples"])
                    self._send_json(200, {"saved": saved, "authorChanges": author_changes})
                return
            if request_path == SCANNER_JOBS_ENDPOINT:
                try:
                    self._send_json(202, SCANNER_ENGINE.submit(payload))
                except ScannerQueueFullError as error:
                    self._send_json(429, {"error": str(error)})
                except (ValueError, TypeError) as error:
                    self._send_json(400, {"error": str(error)})
                except ScannerEngineUnavailableError as error:
                    self._send_json(503, {"error": str(error)})
                return
            filename = str(payload.get("filename") or "track")[:512]
            metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
            local_result = payload.get("local_result") if isinstance(payload.get("local_result"), dict) else None
            tasks = payload.get("tasks")
            sources = payload.get("sources")
            result = HYBRID_ANALYZER.analyze_metadata(
                filename=filename,
                metadata=metadata,
                local_result=local_result,
                tasks=tasks,
                sources=sources,
            )
            self._send_json(200, result)
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as error:
            self._send_json(400, {"error": str(error)})
        except Exception as error:
            message = "Hybrid analysis failed" if request_path == HYBRID_ENDPOINT else "Genre learning data could not be saved" if request_path == GENRE_LEARNING_ENDPOINT else "Spotify authorization could not be started"
            self._send_json(500, {"error": f"{message}: {error}"})

    def do_DELETE(self):
        if not self._launch_gate():
            return
        request_path = urlsplit(self.path).path
        if request_path.startswith(SCANNER_AUDIO_ENDPOINT + "/"):
            if not self._is_same_origin_loopback_request():
                self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
                return
            audio_id = request_path.removeprefix(SCANNER_AUDIO_ENDPOINT + "/")
            if not _SCANNER_AUDIO_ID_PATTERN.fullmatch(audio_id):
                self._send_json(404, {"error": "Staged audio was not found."})
                return
            staged_path = SCANNER_STAGING_DIRECTORY / f"{audio_id}.audio"
            existed = staged_path.is_file()
            staged_path.unlink(missing_ok=True)
            self._send_json(200, {"removed": existed})
            return
        if not request_path.startswith(SCANNER_JOBS_ENDPOINT + "/"):
            self.send_error(404)
            return
        if not self._is_same_origin_loopback_request():
            self._send_json(403, {"error": "This endpoint only accepts same-origin loopback requests."})
            return
        job_id = request_path.removeprefix(SCANNER_JOBS_ENDPOINT + "/")
        if not re.fullmatch(r"[A-Za-z0-9-]{1,80}", job_id):
            self._send_json(404, {"error": "Scanner job not found."})
            return
        try:
            self._send_json(200, SCANNER_ENGINE.cancel(job_id))
        except KeyError:
            self._send_json(404, {"error": "Scanner job not found."})
        except ScannerEngineUnavailableError as error:
            self._send_json(503, {"error": str(error)})

    def _handle_scanner_audio_upload(self):
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid audio upload size."})
            return
        import_token = self.headers.get("X-Import-Token", "")
        if import_token and content_length == 0:
            self._stage_scanner_audio_from_disk(import_token)
            return
        if content_length <= 0 or content_length > MAX_SCANNER_AUDIO_BODY:
            self._send_json(413, {"error": "Аудиофайл пуст или превышает предел 1 ГБ."})
            return
        if not _make_room_in_staging(content_length):
            self._send_json(507, {"error": "Временное хранилище анализа заполнено. Подождите завершения текущих проверок."})
            return
        audio_id = uuid.uuid4().hex
        temporary_path = SCANNER_STAGING_DIRECTORY / f"{audio_id}.upload"
        staged_path = SCANNER_STAGING_DIRECTORY / f"{audio_id}.audio"
        written = 0
        try:
            with temporary_path.open("xb") as destination:
                while written < content_length:
                    block = self.rfile.read(min(1024 * 1024, content_length - written))
                    if not block:
                        raise ValueError("Передача аудиофайла прервалась до завершения.")
                    destination.write(block)
                    written += len(block)
            if written != content_length:
                raise ValueError("Передача аудиофайла завершилась с неверным размером.")
            os.replace(temporary_path, staged_path)
        except (OSError, ValueError) as error:
            temporary_path.unlink(missing_ok=True)
            staged_path.unlink(missing_ok=True)
            try:
                self._send_json(400 if isinstance(error, ValueError) else 500, {"error": str(error)[:240]})
            except OSError:
                pass
            return
        self._send_json(201, {"audio_id": audio_id, "bytes": written})

    def _stage_scanner_audio_from_disk(self, import_token):
        """A track linked to its file on disk is copied into the scanner's staging folder here, disk to disk. Sending it through the
        page instead held every scanned file in the window's memory, and a long scan crashed the window (out of memory)."""
        try:
            source = resolve_desktop_import_file(import_token)
            size = source.stat().st_size
        except (KeyError, OSError) as error:
            self._send_json(404, {"error": str(error)[:240]})
            return
        if size <= 0 or size > MAX_SCANNER_AUDIO_BODY or not _make_room_in_staging(size):
            self._send_json(507, {"error": "Временное хранилище анализа заполнено. Подождите завершения текущих проверок."})
            return
        audio_id = uuid.uuid4().hex
        temporary_path = SCANNER_STAGING_DIRECTORY / f"{audio_id}.upload"
        staged_path = SCANNER_STAGING_DIRECTORY / f"{audio_id}.audio"
        try:
            shutil.copyfile(source, temporary_path)
            os.replace(temporary_path, staged_path)
        except OSError as error:
            temporary_path.unlink(missing_ok=True)
            self._send_json(500, {"error": str(error)[:240]})
            return
        self._send_json(201, {"audio_id": audio_id, "bytes": size})

    def _handle_windows_file_search(self):
        if self.headers.get_content_type() != "application/json":
            self._send_json(415, {"error": "Send a JSON request."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid content length."})
            return
        if content_length <= 0 or content_length > MAX_JSON_BODY:
            self._send_json(413, {"error": "The filename request is empty or too large."})
            return
        try:
            payload = json.loads(self.rfile.read(content_length))
            if not isinstance(payload, dict) or not isinstance(payload.get("filename"), str):
                raise ValueError("A filename is required.")
            # Find the real file on disk (Windows Search may be switched off) and select it in its folder.
            size = payload.get("size") if isinstance(payload.get("size"), int) else None
            located = locate_audio_file(
                payload["filename"], size,
                payload.get("library_root") if isinstance(payload.get("library_root"), str) else None,
                payload.get("relative_path") if isinstance(payload.get("relative_path"), str) else None,
            )
            if located:
                reveal_audio_file_in_explorer(located)
                self._send_json(200, {"opened": True, "selected": str(located)})
                return
            if payload.get("locate_only") is True:
                self._send_json(404, {"error": "Файл не найден на дисках компьютера: возможно, он перемещён или переименован."})
                return
            open_filename_search_in_explorer(payload["filename"])
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as error:
            self._send_json(400, {"error": str(error)})
            return
        except (OSError, RuntimeError) as error:
            self._send_json(503, {"error": str(error)})
            return
        self._send_json(200, {"opened": True})

    def _handle_desktop_waveform(self):
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > MAX_JSON_BODY:
                raise ValueError("The waveform request is empty or too large.")
            payload = json.loads(self.rfile.read(content_length))
            if not isinstance(payload, dict) or not isinstance(payload.get("token"), str):
                raise ValueError("A valid local import token is required.")
            path = resolve_desktop_import_file(payload["token"])
            self._send_json(200, generate_waveform_peaks_any(path))
        except KeyError:
            self._send_json(404, {"error": "Локальный файл не найден или срок доступа истёк."})
        except (AudioWaveformError, ValueError, FileNotFoundError, OSError) as error:
            self._send_json(422, {"error": str(error)[:240]})

    def _handle_desktop_import_file(self):
        if self.headers.get_content_type() != "application/json":
            self._send_json(415, {"error": "Send a JSON request."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid content length."})
            return
        if content_length <= 0 or content_length > MAX_JSON_BODY:
            self._send_json(413, {"error": "The local import request is empty or too large."})
            return
        try:
            payload = json.loads(self.rfile.read(content_length))
            if not isinstance(payload, dict) or not isinstance(payload.get("token"), str):
                raise ValueError("A valid local import token is required.")
            path = resolve_desktop_import_file(payload["token"])
            source = path.open("rb")
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as error:
            self._send_json(400, {"error": str(error)})
            return
        except KeyError:
            self._send_json(404, {"error": "Локальный файл импорта не найден или срок доступа истёк. Выбери файлы ещё раз."})
            return
        except (FileNotFoundError, OSError) as error:
            self._send_json(404, {"error": str(error)[:240]})
            return
        with source:
            try:
                size = path.stat().st_size
                payload_has_range = "start" in payload or "end" in payload
                range_header = self.headers.get("Range", "").strip()
                if payload_has_range:
                    start = payload.get("start")
                    end = payload.get("end")
                    if type(start) is not int or type(end) is not int:
                        self._send_json(416, {"error": "Запрошен неверный диапазон аудиофайла."})
                        return
                elif range_header:
                    match = re.fullmatch(r"bytes=(\d+)-(\d+)", range_header)
                    if not match:
                        self._send_json(416, {"error": "Запрошен неверный диапазон аудиофайла."})
                        return
                    start, end = (int(value) for value in match.groups())
                else:
                    start = end = None

                if start is not None:
                    if start >= size or end < start or end - start + 1 > MAX_DESKTOP_IMPORT_RANGE_BYTES:
                        self.send_response(416)
                        self.send_header("Content-Range", "bytes */" + str(size))
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    end = min(end, size - 1)
                    remaining = end - start + 1
                    source.seek(start)
                    self.send_response(206)
                    self.send_header("Content-Range", "bytes " + str(start) + "-" + str(end) + "/" + str(size))
                else:
                    remaining = size
                    self.send_response(200)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
                self.send_header("Content-Length", str(remaining))
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                while remaining:
                    chunk = source.read(min(1024 * 1024, remaining))
                    if not chunk:
                        self.close_connection = True
                        return
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except OSError:
                self.close_connection = True

    def _handle_account(self, action):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 <= length <= MAX_JSON_BODY:
                raise ValueError("Send a small JSON request.")
            payload = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("The request body must be a JSON object.")
            client = self.client_address[0]
            if action == "request-code":
                status, data = ACCOUNT.request_code(str(payload.get("email", "")), client)
            elif action == "verify":
                status, data = ACCOUNT.verify(str(payload.get("email", "")), str(payload.get("code", "")), str(payload.get("password", "")))
            elif action == "password-login":
                status, data = ACCOUNT.password_login(str(payload.get("email", "")), str(payload.get("password", "")))
            elif action == "redeem":
                status, data = ACCOUNT.redeem(str(payload.get("key", "")))
            elif action == "checkout":
                status, data = ACCOUNT.checkout(str(payload.get("plan", "")), str(payload.get("provider", "")))
            elif action == "payment-notify":
                status, data = ACCOUNT.payment_notify(str(payload.get("reference", "")), str(payload.get("txid", "")))
            elif action == "test-pay":
                status, data = ACCOUNT.test_pay(str(payload.get("plan", "")), client)
            elif action == "avatar":
                status, data = ACCOUNT.set_avatar(str(payload.get("avatar", "")))
            elif action == "tickets":
                kind = str(payload.get("kind", ""))
                log = support_log(payload.get("clientLog", "")) if kind == "bug" and payload.get("attachLog", True) else ""
                status, data = ACCOUNT.create_ticket(kind, str(payload.get("subject", "")), str(payload.get("body", "")), log)
            elif action == "tickets/reply":
                status, data = ACCOUNT.reply_ticket(int(payload.get("id") or 0), str(payload.get("body", "")))
            elif action == "tickets/delete":
                status, data = ACCOUNT.delete_ticket(int(payload.get("id") or 0))
            elif action == "pack-install":
                status, data = ACCOUNT.install_pack()
            elif action == "pack-unload":
                status, data = ACCOUNT.unload_pack()
            elif action == "logout":
                ACCOUNT.logout()
                status, data = 200, ACCOUNT.state()
            else:
                status, data = 404, {"error": "Unknown account action."}
            self._send_json(status if status else 503, data)
        except (ValueError, json.JSONDecodeError) as error:
            self._send_json(400, {"error": str(error)})

    def _handle_dj_base(self, action):
        try:
            if action == "write":  # one exported copy, raw bytes: ?folder=<inside the base>&name=<file name>
                self._write_into_dj_base()
                return
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 <= length <= (MAX_BACKUP_BODY if action in ("backup", "genre-import", "rekordbox", "rekordbox-merge") else MAX_JSON_BODY):
                raise ValueError("Send a small JSON request.")
            payload = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(payload, dict):
                raise ValueError("The request body must be a JSON object.")
            if action in ("genre-author-status","genre-author-prepare","genre-author-publish"):
                from analysis.author_lab import action as lab_action
                status, result = lab_action(ACCOUNT, action.removeprefix("genre-author-"), payload)
                self._send_json(status, result)
            elif action in ("genre-export","genre-import"):
                from analysis.genre_exchange import export_database,install_database
                result = export_database(GENRE_LEARNING_STORE) if action=="genre-export" else install_database(GENRE_LEARNING_STORE,payload)
                self._send_json(200,result)
            elif action == "backup":
                payload.pop("genreDatabase",None)
                payload["genreLearningExamples"]=GENRE_LEARNING_STORE.load()
                self._send_json(200,DJ_BASE.save_backup(payload))
            elif action == "path":
                self._send_json(200, DJ_BASE.set_path(payload.get("path", "")))
            elif action == "index":
                self._send_json(200, DJ_BASE.scan(force=payload.get("force") is True))
            elif action == "open":
                relative = str(payload.get("path", ""))
                self._send_json(200, desktop_import_record(DJ_BASE.resolve(relative), relative))
            elif action in ("rekordbox", "rekordbox-merge"):
                self._send_json(200, rekordbox_sync(payload.get("xmlPath") or "", payload.get("tracks"), payload.get("memoryCues", True) is not False))
            elif action == "native-tags":
                from analysis.dj_base import read_mp3_tags, write_mp3_tags
                try:
                    path = resolve_desktop_import_file(payload.get("token"))
                except KeyError:
                    raise ValueError("Выберите файл ещё раз.")
                values, remove = payload.get("values"), payload.get("remove")
                if path.suffix.lower() != ".mp3" or not isinstance(values,dict) or not isinstance(remove,list):
                    raise ValueError("Expected MP3 tags.")
                info = path.stat()
                if info.st_size != payload.get("size") or info.st_mtime_ns // 1000000 != payload.get("lastModified"):
                    raise ValueError("Файл изменён после импорта. Откройте его заново.")
                if not os.access(path,os.W_OK):
                    raise PermissionError("Файл доступен только для чтения.")
                write_mp3_tags(path,values,remove)
                self._send_json(200,{**desktop_import_record(path,path.name),"tags":read_mp3_tags(path)})
            elif action == "tags":
                values, remove = payload.get("values") or {}, payload.get("remove") or []
                if not isinstance(values, dict) or not isinstance(remove, list):
                    raise ValueError("Send the tags to write.")
                self._send_json(200, DJ_BASE.write_tags(str(payload.get("path", "")), values, remove))
            elif action == "rename":
                self._send_json(200, DJ_BASE.rename(str(payload.get("path", "")), str(payload.get("name", "")), str(payload.get("folder") or "") or None))
            elif action == "result":
                values = payload.get("values")
                if not isinstance(values, dict):
                    raise ValueError("Send the measured values.")
                self._send_json(200, DJ_BASE.merge_result(str(payload.get("path", "")), values))
            elif action == "list":
                self._send_json(200, {"entries": DJ_BASE.list_folder(str(payload.get("folder", "")))})
            elif action == "read":  # an exported copy read back, to check it was written whole
                path = DJ_BASE.export_file(str(payload.get("folder", "")), str(payload.get("name", "")))
                if not path.is_file():
                    raise FileNotFoundError("Файл не найден в базе: " + path.name)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(path.stat().st_size))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with path.open("rb") as source:
                    while chunk := source.read(1024 * 1024):
                        self.wfile.write(chunk)
            else:
                self._send_json(404, {"error": "Unknown DJ database action."})
        except FileNotFoundError as error:
            self._send_json(404, {"error": str(error)})
        except (ValueError, json.JSONDecodeError) as error:
            self._send_json(400, {"error": str(error)})
        except FileExistsError as error:
            self._send_json(409, {"error": str(error)[:300]})
        except PermissionError as error:
            self._send_json(423, {"error": str(error)[:300]})
        except OSError as error:
            self._send_json(500, {"error": "Не удалось прочитать диджейскую базу: " + str(error)[:200]})
        except Exception as error:  # anything else (a broken XML) is reported; unanswered, the page only saw "Failed to fetch"
            self._send_json(500, {"error": type(error).__name__ + ": " + str(error)[:300]})

    def _handle_audio_decode(self):
        job_id = self.headers.get("X-Audio-Decode-Job-ID", "").strip()
        if job_id and not _AUDIO_DECODE_ID_PATTERN.fullmatch(job_id):
            self._send_json(400, {"error": "Идентификатор декодирования имеет неверный формат."})
            return
        cancel_event = threading.Event()
        if job_id:
            with _AUDIO_DECODE_JOBS_LOCK:
                if job_id in _AUDIO_DECODE_JOBS:
                    self._send_json(409, {"error": "Такой запрос декодирования уже выполняется."})
                    return
                _AUDIO_DECODE_JOBS[job_id] = cancel_event
        try:
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                threads = int(self.headers.get("X-Audio-Threads", "1"))
                parameters = parse_qs(urlsplit(self.path).query)
                sample_rate = int((parameters.get("sample_rate") or ["22050"])[0])
                channels = int((parameters.get("channels") or ["1"])[0])
            except ValueError:
                self._send_json(400, {"error": "Параметры декодирования должны быть целыми числами."})
                return
            if content_length <= 0 or content_length > MAX_AUDIO_DECODE_BODY:
                self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 1 ГБ."})
                return
            if threads < 1:
                self._send_json(400, {"error": "Число потоков CPU должно быть не меньше одного."})
                return
            processor_counts = get_processor_counts()
            threads = min(threads, int(processor_counts.get("logical_processors") or processor_counts["physical_cores"]))

            try:
                with tempfile.TemporaryDirectory(prefix="the-roll-audio-") as temporary_directory:
                    source_path = Path(temporary_directory) / "source.audio"
                    output_path = Path(temporary_directory) / "decoded.wav"
                    remaining = content_length
                    with source_path.open("wb") as source:
                        while remaining:
                            if cancel_event.is_set():
                                raise AudioDecodeCancelled("Декодирование остановлено пользователем.")
                            chunk = self.rfile.read(min(1024 * 1024, remaining))
                            if not chunk:
                                if cancel_event.is_set():
                                    raise AudioDecodeCancelled("Декодирование остановлено пользователем.")
                                raise ValueError("Передача аудиофайла оборвалась до завершения.")
                            source.write(chunk)
                            remaining -= len(chunk)
                    decode_audio_file(source_path, output_path, sample_rate, channels, threads, cancel_event=cancel_event)
                    output_size = output_path.stat().st_size
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(output_size))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    with output_path.open("rb") as decoded:
                        while chunk := decoded.read(1024 * 1024):
                            self.wfile.write(chunk)
            except AudioDecodeCancelled:
                try:
                    self._send_json(409, {"error": "Декодирование остановлено."})
                except (BrokenPipeError, ConnectionResetError):
                    return
            except (ValueError, AudioDecodeError) as error:
                self._send_json(422, {"error": str(error)})
            except (BrokenPipeError, ConnectionResetError):
                return
            except OSError as error:
                self._send_json(500, {"error": "Не удалось завершить локальное декодирование: " + str(error)[:200]})
        finally:
            if job_id:
                with _AUDIO_DECODE_JOBS_LOCK:
                    _AUDIO_DECODE_JOBS.pop(job_id, None)

    def _handle_audio_decode_cancel(self):
        if self.headers.get_content_type() != "application/json":
            self._send_json(415, {"error": "Send a JSON request."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 1024:
                raise ValueError("Invalid request size.")
            payload = json.loads(self.rfile.read(content_length))
            job_id = str(payload.get("job_id") or "") if isinstance(payload, dict) else ""
            if not _AUDIO_DECODE_ID_PATTERN.fullmatch(job_id):
                raise ValueError("Invalid decode job identifier.")
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": str(error)})
            return
        with _AUDIO_DECODE_JOBS_LOCK:
            event = _AUDIO_DECODE_JOBS.get(job_id)
            if event:
                event.set()
        self._send_json(200, {"cancelled": event is not None})

    def _handle_audio_fingerprint(self):
        """Audio in, chromaprint fingerprint + duration out (for AcoustID; only the fingerprint ever goes online)."""
        extension = "." + self.headers.get("X-Audio-Extension", "").strip().lower().lstrip(".")
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Размер аудиофайла должен быть целым числом."})
            return
        if not re.fullmatch(r"\.[a-z0-9]{2,5}", extension) or content_length <= 0 or content_length > MAX_AUDIO_DECODE_BODY:
            self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 1 ГБ."})
            return
        try:
            with tempfile.TemporaryDirectory(prefix="the-roll-fingerprint-") as temporary_directory:
                source_path = Path(temporary_directory) / ("source" + extension)
                remaining = content_length
                with source_path.open("wb") as source:
                    while remaining:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise ValueError("Передача аудиофайла оборвалась до завершения.")
                        source.write(chunk)
                        remaining -= len(chunk)
                self._send_json(200, fingerprint_file(source_path, fingerprint_tool([resource("tools"), resource("tools") / "fpcalc"])))
        except (ValueError, AudioDecodeError) as error:
            self._send_json(422, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError as error:
            self._send_json(500, {"error": "Не удалось сделать отпечаток: " + str(error)[:200]})

    def _handle_audio_analysis(self, endpoint):
        """Raw audio in, spectrogram (Spek-like) or bitrate / authenticity scan out (see analysis/spectrum.py)."""
        extension = "." + self.headers.get("X-Audio-Extension", "").strip().lower().lstrip(".")
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            parameters = parse_qs(urlsplit(self.path).query)
            fft = int((parameters.get("fft") or ["2048"])[0])
            columns = int((parameters.get("columns") or ["1200"])[0])
        except ValueError:
            self._send_json(400, {"error": "Параметры анализа должны быть целыми числами."})
            return
        channel = (parameters.get("channel") or ["mix"])[0]
        if channel not in {"mix", "left", "right"} or not re.fullmatch(r"\.[a-z0-9]{1,8}", extension):
            self._send_json(415, {"error": "Неизвестный канал или расширение файла."})
            return
        if content_length <= 0 or content_length > MAX_AUDIO_CONVERT_BODY:
            self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 2 ГБ."})
            return
        try:
            with tempfile.TemporaryDirectory(prefix="the-roll-spectrum-") as temporary_directory:
                source_path = Path(temporary_directory) / ("source" + extension)
                remaining = content_length
                with source_path.open("wb") as source:
                    while remaining:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise ValueError("Передача аудиофайла оборвалась до завершения.")
                        source.write(chunk)
                        remaining -= len(chunk)
                if endpoint == AUDIO_SPECTRUM_ENDPOINT:
                    result = spectrum.spectrogram(ffmpeg_executable(), source_path, channel, fft, columns)
                else:
                    result = spectrum.scan_quality(ffmpeg_executable(), source_path)
                self._send_json(200, result)
        except (ValueError, AudioDecodeError) as error:
            self._send_json(422, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError as error:
            self._send_json(500, {"error": "Не удалось проанализировать файл: " + str(error)[:200]})

    def _handle_audio_convert(self):
        """Raw audio in, converted audio out: bit depth / sample rate change with resampling and dither (see analysis/audio_converter.py)."""
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            parameters = parse_qs(urlsplit(self.path).query)

            def number(name, default=None):
                value = (parameters.get(name) or [""])[0]
                return int(value) if value else default

            bits, rate = number("bits"), number("rate", 0)
            source_bits, source_rate = number("source_bits"), number("source_rate")
            source_float = (parameters.get("source_float") or ["0"])[0] == "1"
            dither = (parameters.get("dither") or ["auto"])[0]
            output_dir = (parameters.get("output_dir") or [""])[0]
            replace_base = (parameters.get("replace_base") or [""])[0]  # a file of the DJ base the result takes the place of
            source_token = (parameters.get("source") or [""])[0]       # a file picked in the desktop app: read from disk, no upload
            replace_source = (parameters.get("replace_source") or ["0"])[0] == "1"
            output_name = (parameters.get("name") or ["converted"])[0]
            mp3_quality = (parameters.get("mp3") or ["320"])[0]
            source_mp3 = (parameters.get("source_mp3") or ["0"])[0] == "1"
            restore = (parameters.get("restore") or ["off"])[0]
            target = "." + (parameters.get("format") or [""])[0].strip().lower().lstrip(".")
        except ValueError:
            self._send_json(400, {"error": "Параметры конвертации должны быть целыми числами."})
            return
        disk_source = None
        if source_token:
            try:
                disk_source = resolve_desktop_import_file(source_token)
            except (KeyError, ValueError, OSError):
                self._send_json(404, {"error": "Исходный файл недоступен или срок доступа истёк: добавь его в очередь ещё раз."})
                return
        if replace_source and disk_source is None:
            self._send_json(400, {"error": "Заменить можно только файл, выбранный в программе: добавь его кнопкой, папкой или перетаскиванием."})
            return
        # the input may be any audio file (ffmpeg detects the content); the result format comes from "format", else the input container
        extension = disk_source.suffix.lower() if disk_source else "." + self.headers.get("X-Audio-Extension", "").strip().lower().lstrip(".")
        if target == ".":
            target = extension
        if target not in CONVERTIBLE_EXTENSIONS or (bits is None and target != ".mp3"):
            self._send_json(415, {"error": "Результат: WAV, AIFF, FLAC или MP3; для остальных нужна целевая разрядность."})
            return
        if not re.fullmatch(r"\.[a-z0-9]{1,8}", extension):
            self._send_json(415, {"error": "Неизвестное расширение входного файла."})
            return
        if disk_source is None and (content_length <= 0 or content_length > MAX_AUDIO_CONVERT_BODY):
            self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 2 ГБ."})
            return
        try:
            with tempfile.TemporaryDirectory(prefix="the-roll-convert-") as temporary_directory:
                output_path = Path(temporary_directory) / ("converted" + target)
                if disk_source is not None:
                    source_path = disk_source
                else:
                    source_path = Path(temporary_directory) / ("source" + extension)
                    remaining = content_length
                    with source_path.open("wb") as source:
                        while remaining:
                            chunk = self.rfile.read(min(1024 * 1024, remaining))
                            if not chunk:
                                raise ValueError("Передача аудиофайла оборвалась до завершения.")
                            source.write(chunk)
                            remaining -= len(chunk)
                info = {}
                convert_audio_file(source_path, output_path, target, bits or 16, rate, source_bits, source_float, source_rate, dither=dither, mp3_quality=mp3_quality, source_mp3=source_mp3, restore=restore, info=info)
                if replace_base:
                    entry = DJ_BASE.replace_file(replace_base, output_path)
                    self._send_json(200, {"saved": entry["name"], "entry": entry, "cutoff": info.get("cutoff"), "ai": bool(info.get("ai"))})
                    return
                if replace_source:
                    in_base = _inside_dj_base(disk_source)
                    if in_base:
                        DJ_BASE.replace_file(in_base, output_path)
                        saved = disk_source.with_suffix(target)
                    else:
                        saved = _replace_source_file(disk_source, output_path)
                    details = saved.stat()
                    self._send_json(200, {"saved": saved.name, "sourcePath": str(saved), "token": register_desktop_import_file(saved),
                                          "size": details.st_size, "cutoff": info.get("cutoff"), "ai": bool(info.get("ai"))})
                    return
                if output_dir:
                    destination = _save_into_folder(output_path, output_dir, _safe_output_name(output_name, target))
                    self._send_json(200, {"saved": destination.name, "outputPath": str(destination), "cutoff": info.get("cutoff"), "ai": bool(info.get("ai"))})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(output_path.stat().st_size))
                self.send_header("X-Restore-Cutoff", "ai" if info.get("ai") else str(int(info.get("cutoff") or 0)))
                self.send_header("Access-Control-Expose-Headers", "X-Restore-Cutoff")
                self.end_headers()
                with output_path.open("rb") as converted:
                    while chunk := converted.read(1024 * 1024):
                        self.wfile.write(chunk)
        except (ValueError, AudioDecodeError) as error:
            self._send_json(422, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except (FileExistsError, PermissionError) as error:
            self._send_json(409, {"error": str(error)[:300]})
        except OSError as error:
            self._send_json(500, {"error": "Не удалось завершить конвертацию: " + str(error)[:200]})

    def _write_into_dj_base(self):
        """An exported copy into a folder of the DJ base (created when missing): written next to its place, then swapped in,
        so a broken transfer never leaves half a file under the real name."""
        parameters = parse_qs(urlsplit(self.path).query)
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 <= length <= MAX_AUDIO_DECODE_BODY:
            raise ValueError("Файл пуст или больше локального лимита 1 ГБ.")
        folder = (parameters.get("folder") or [""])[0]
        name = (parameters.get("name") or [""])[0]
        DJ_BASE.folder(folder, create=True)
        target = DJ_BASE.export_file(folder, name)
        handle, temporary = tempfile.mkstemp(dir=target.parent, prefix=".oa-export-", suffix=".part")
        try:
            remaining = length
            with os.fdopen(handle, "wb") as output:
                while remaining:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError("Передача файла оборвалась до завершения.")
                    output.write(chunk)
                    remaining -= len(chunk)
            os.replace(temporary, target)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
        self._send_json(200, {"name": target.name, "size": target.stat().st_size})

    def _receive_upload(self, folder: str, extension: str) -> Path:
        """The request body (one audio file) into `folder`; size limits are checked by the caller."""
        path = Path(folder) / ("source" + extension)
        remaining = int(self.headers.get("Content-Length", "0"))
        with path.open("wb") as source:
            while remaining:
                chunk = self.rfile.read(min(1024 * 1024, remaining))
                if not chunk:
                    raise ValueError("Передача аудиофайла оборвалась до завершения.")
                source.write(chunk)
                remaining -= len(chunk)
        return path

    def _handle_audio_master(self):
        """Measure or master an upload or registered desktop file. Replacement requires its analyzed digest."""
        parameters = parse_qs(urlsplit(self.path).query)
        value = lambda name, default="": (parameters.get(name) or [default])[0]
        extension = "." + self.headers.get("X-Audio-Extension", "").strip().lower().lstrip(".")
        output_format = value("format", "wav").lower()
        try:
            target = float(value("target", "-11"))
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Целевая громкость и размер должны быть числами."})
            return
        token = self.headers.get("X-Import-Token", "")
        if value("mode") == "release" and not content_length:
            _release_master_preview(token)
            self._send_json(200, {"ok": True})
            return
        if output_format not in MASTER_FORMATS or not re.fullmatch(r"\.[a-z0-9]{1,8}", extension):
            self._send_json(415, {"error": "Результат: WAV, AIFF, FLAC или MP3."})
            return
        if (not token and content_length <= 0) or content_length > MAX_AUDIO_CONVERT_BODY or (token and content_length):
            self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 2 ГБ."})
            return
        try:
            with tempfile.TemporaryDirectory(prefix="the-roll-master-") as temporary_directory:
                source_path = Path(temporary_directory) / ("source" + extension)
                if token:
                    try:
                        original = resolve_desktop_import_file(token)
                    except KeyError:
                        raise ValueError("Исходный файл недоступен. Добавь его заново.") from None
                    if original.suffix.lower() != extension or not 0 < original.stat().st_size <= MAX_AUDIO_CONVERT_BODY:
                        raise ValueError("Недопустимый исходный файл.")
                    shutil.copyfile(original, source_path)
                else:
                    source_path = self._receive_upload(temporary_directory, extension)
                if value("mode") == "analyze":
                    self._send_json(200, {"report": analyze_master_source(source_path), "digest": _master_digest(source_path)})
                    return
                replace = value("replace") == "1"
                digest = self.headers.get("X-Master-Digest", "")
                if replace and (not token or not digest or value("output_dir") or
                                output_format != ("aiff" if extension == ".aif" else extension[1:])):
                    raise ValueError("Для замены нужен исходный файл в том же формате.")
                if digest and _master_digest(source_path) != digest:
                    raise ValueError("Файл изменился. Повтори анализ.")
                output_path = Path(temporary_directory) / ("mastered." + output_format)
                pitch = value("pitch") == "1"
                if value("mode") == "preview":
                    digest = _master_digest(source_path)
                    report = master_file(source_path, output_path, output_format, target, pitch)
                    render = ((digest, output_format, target, pitch), report, _master_digest(output_path))
                    preview = _keep_master_preview(output_path, render)
                    self._send_json(200, {"report": report, "digest": digest, "after": preview})
                    return
                # Reuse only our own unchanged render of this exact source and settings.
                cached = _MASTER_PREVIEWS.get(self.headers.get("X-Master-Preview", ""))
                render = cached[1] if cached else None
                if render and render[0] == (digest, output_format, target, pitch):
                    shutil.copyfile(Path(cached[0].name) / output_path.name, output_path)
                    if _master_digest(output_path) != render[2]:
                        raise ValueError("Файл изменился. Повтори анализ.")
                    report = render[1]
                else:
                    report = master_file(source_path, output_path, output_format, target, pitch)
                if replace:
                    size = output_path.stat().st_size
                    preview = _keep_master_preview(source_path) if value("preview") == "1" else None
                    try:
                        modified = _replace_master(original, output_path, digest)
                    except Exception:
                        if preview:
                            _release_master_preview(preview["token"])
                        raise
                    self._send_json(200, {"saved": original.name, "size": size, "lastModified": modified, "report": report,
                                          "before": preview, "after": {"token": token, "size": size, "name": original.name}})
                    return
                if value("output_dir"):
                    destination = _save_into_folder(output_path, value("output_dir"), _safe_output_name(value("name", "mastered"), "." + output_format))
                    self._send_json(200, {"saved": destination.name, "report": report,
                                          "after": desktop_import_record(destination, destination.name)})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(output_path.stat().st_size))
                self.send_header("X-Master-Report", json.dumps(report))
                self.end_headers()
                with output_path.open("rb") as mastered:
                    while chunk := mastered.read(1024 * 1024):
                        self.wfile.write(chunk)
        except (ValueError, AudioDecodeError) as error:
            self._send_json(422, {"error": str(error)})
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError as error:
            self._send_json(500, {"error": "Не удалось обработать трек: " + str(error)[:200]})

    def _handle_audio_waveform(self):
        extension_value = self.headers.get("X-Audio-Extension", "").strip().lower().lstrip(".")
        extension = "." + extension_value
        if extension not in SUPPORTED_WAVEFORM_EXTENSIONS:
            self._send_json(415, {"error": "BBC audiowaveform не поддерживает этот формат; используется резервный локальный декодер."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Размер аудиофайла должен быть целым числом."})
            return
        if content_length <= 0 or content_length > MAX_AUDIO_DECODE_BODY:
            self._send_json(413, {"error": "Размер файла пуст или превышает локальный лимит 1 ГБ."})
            return

        try:
            with tempfile.TemporaryDirectory(prefix="the-roll-waveform-") as temporary_directory:
                source_path = Path(temporary_directory) / ("source" + extension)
                output_path = Path(temporary_directory) / "waveform.json"
                remaining = content_length
                with source_path.open("wb") as source:
                    while remaining:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise ValueError("Передача аудиофайла оборвалась до завершения.")
                        source.write(chunk)
                        remaining -= len(chunk)
                result = generate_waveform_peaks(source_path, output_path)
        except AudioWaveformUnavailable as error:
            self._send_json(501, {"error": str(error)})
            return
        except AudioWaveformError as error:
            self._send_json(422, {"error": str(error)})
            return
        except ValueError as error:
            self._send_json(400, {"error": str(error)})
            return
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError as error:
            self._send_json(500, {"error": "Не удалось построить форму локально: " + str(error)[:200]})
            return
        self._send_json(200, result)

    def _handle_spotify_auth_start(self):
        spotify = HYBRID_ANALYZER.spotify
        redirect_uri = f"http://127.0.0.1:{self.server.server_address[1]}{SPOTIFY_CALLBACK_ENDPOINT}"
        try:
            authorization_url = spotify.begin_authorization(redirect_uri)
        except SpotifyAuthError as error:
            _set_spotify_auth_flow("failed", str(error))
            self._send_json(503, {"error": str(error)})
            return
        _set_spotify_auth_flow("pending", "Ожидаю подтверждение входа в браузере Spotify…")
        self._send_json(200, {"authorization_url": authorization_url})

    def _handle_spotify_auth_disconnect(self):
        HYBRID_ANALYZER.spotify.disconnect()
        _set_spotify_auth_flow("idle")
        self._send_json(200, {"spotify_connected": False})

    def _handle_spotify_callback(self, parameters: dict[str, list[str]]):
        success = False
        message = "Вход отменён или отклонён на странице Spotify."
        if not parameters.get("error"):
            state = (parameters.get("state") or [""])[0]
            code = (parameters.get("code") or [""])[0]
            if state and code:
                try:
                    HYBRID_ANALYZER.spotify.complete_authorization(state, code)
                    success = True
                    message = "Spotify подтвердил вход. Вернись в O.A. Engine — статус обновится автоматически."
                except SpotifyAuthError as error:
                    message = str(error)
            else:
                message = "Spotify вернул неполный ответ. Вернись в O.A. Engine и повтори вход."
        _set_spotify_auth_flow("connected" if success else "failed", message)
        self._send_spotify_callback_page(success, message)

    def _send_spotify_callback_page(self, success: bool, message: str):
        status = "connected" if success else "failed"
        headline = "Spotify подключён" if success else "Не удалось завершить вход в Spotify"
        instructions = (
            "Переключись обратно в окно O.A. Engine: оно проверит подключение и покажет подтверждённый статус. Эту вкладку можно закрыть."
            if success else
            "Переключись обратно в окно O.A. Engine: причина и актуальный статус показаны в настройках источников."
        )
        document = (
            '<!doctype html><html lang="ru"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>Spotify · O.A. Engine</title>'
            f'<body data-spotify-result="{status}"><main><h1>{escape(headline)}</h1>'
            f'<p>{escape(message)}</p><p>{escape(instructions)}</p>'
            '<script type="module" src="/oauth-callback.js"></script></body></html>'
        )
        encoded = document.encode("utf-8")
        self.send_response(200 if success else 400)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _is_same_origin_loopback_read_request(self):
        if not self._is_loopback_host_request():
            return False
        host_header = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if origin and origin != "http://" + host_header:
            return False
        return self.headers.get("Sec-Fetch-Site") in (None, "same-origin")

    def _is_same_origin_loopback_request(self):
        if not self._is_loopback_host_request():
            return False
        host_header = self.headers.get("Host", "")
        if self.headers.get("Origin") != "http://" + host_header:
            return False
        fetch_site = self.headers.get("Sec-Fetch-Site")
        return fetch_site in (None, "same-origin")

    def _is_loopback_host_request(self):
        try:
            import ipaddress
            if not ipaddress.ip_address(self.client_address[0]).is_loopback:
                return False
        except ValueError:
            return False
        host_header = self.headers.get("Host", "")
        try:
            parsed_host = urlsplit("http://" + host_header)
            parsed_port = parsed_host.port
        except ValueError:
            return False
        if parsed_host.hostname not in {"127.0.0.1", "localhost"}:
            return False
        return parsed_port == self.server.server_address[1]

    def _send_json(self, status, payload):
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, message, *args):
        if sys.stderr is None:
            return
        if self.client_address[0] in {"127.0.0.1", "::1"}:
            if urlsplit(self.path).path == SPOTIFY_CALLBACK_ENDPOINT:
                super().log_message("Spotify OAuth callback received; query values redacted")
                return
            if "launch=" in urlsplit(self.path).query:  # the window's key never reaches the log (it travels with support requests)
                super().log_message("Program window opened; launch key redacted")
                return
            super().log_message(message, *args)


class LoopbackHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = sys.platform == "darwin"
    request_queue_size = 128  # default 5 drops connections under polling bursts -> "Failed to fetch"

    def server_bind(self):
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    parser = argparse.ArgumentParser(description="Serve the local O.A. Engine browser app")
    parser.add_argument("--host", default="127.0.0.1", choices=("127.0.0.1", "localhost"))
    parser.add_argument("--port", type=int, default=4173)
    arguments = parser.parse_args()
    server = LoopbackHTTPServer((arguments.host, arguments.port), LocalAppHandler)
    print(f"O.A. Engine is running at http://{arguments.host}:{arguments.port}", flush=True)
    print("Local audio is staged privately for Scanner Engine processing; network sources receive metadata only.", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        SCANNER_ENGINE.shutdown()
        _SCANNER_STAGING_TEMP.cleanup()
        print("O.A. Engine stopped.", flush=True)


if __name__ == "__main__":
    main()
