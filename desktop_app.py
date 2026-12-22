import ctypes
import http.client
import math
import mimetypes
import os
import re
import secrets
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import wave
import webbrowser
from pathlib import Path
from urllib.parse import urlencode, urlsplit

if sys.platform == "darwin":
    # Stable across releases. Never import a preview library or sign-in automatically.
    data = Path(os.getenv("OA_MAC_HOME") or Path.home() / "Library/Application Support/OA Engine/Release")
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.environ.update(LOCALAPPDATA=str(data), OA_PAYMENT_DIR=str(data / "payment"))
    import certifi
    os.environ["SSL_CERT_FILE"] = certifi.where()

if "--scanner-engine" in sys.argv:
    # The engine runs without a console: its errors and hard crashes go to a log in the temp folder, the only trace of why it stopped
    import faulthandler

    _engine_log = open(Path(tempfile.gettempdir()) / "oa-scanner-engine.log", "a", encoding="utf-8", buffering=1)
    _engine_log.write("\n--- scanner engine started " + time.strftime("%Y-%m-%d %H:%M:%S") + "\n")
    sys.stderr = _engine_log
    if sys.stdout is None:
        sys.stdout = _engine_log
    faulthandler.enable(_engine_log)
    from analysis.scanner_engine import main as scanner_engine_main

    raise SystemExit(scanner_engine_main([argument for argument in sys.argv[1:] if argument != "--scanner-engine"]))

from analysis.audio_decoder import ffmpeg_executable
from analysis.windows_shell import move_to_recycle_bin, reveal_audio_file_in_explorer
import server
if sys.platform == "darwin" and (not server.ACCOUNT or not server.ACCOUNT.enforced or server.ACCOUNT.backend.mode != "remote"):
    raise RuntimeError("Не удалось загрузить настройки аккаунта.")


WINDOW_TITLE = "O.A. Engine"
# OA_SERVER_PORT: a from-source check copy runs beside the installed program without taking its port (WinError 10048)
# WKWebView stores UI preferences per origin. Keep the preview origin separate.
SERVER_PORT = int(os.environ.get("OA_SERVER_PORT") or (45179 if sys.platform == "darwin" else 4174))


class DesktopBridge:
    @staticmethod
    def _active_window():
        import webview

        return next(iter(webview.windows), None)

    @staticmethod
    def _selection_paths(selection):
        if isinstance(selection, (str, os.PathLike)):
            return [Path(selection)] if selection else []
        return [Path(path) for path in (selection or []) if path]

    @staticmethod
    def _audio_import_record(filepath, relative_path):
        path = Path(filepath).expanduser().resolve(strict=True)
        if not path.is_file() or path.suffix.lower() not in server.DESKTOP_IMPORT_EXTENSIONS:
            return None
        details = path.stat()
        if details.st_size <= 0:
            return None
        return {
            "token": server.register_desktop_import_file(path),
            "name": path.name,
            "size": details.st_size,
            "lastModified": details.st_mtime_ns // 1_000_000,
            "type": mimetypes.guess_type(path.name)[0] or "application/octet-stream",
            "relativePath": str(relative_path).replace("\\", "/"),
            "sourcePath": str(path),
        }

    def choose_audio_files(self):
        window = self._active_window()
        if window is None:
            raise RuntimeError("Окно приложения ещё не готово к выбору файлов.")
        import webview

        selection = window.create_file_dialog(
            webview.FileDialog.OPEN,
            allow_multiple=True,
            file_types=("Audio files (*.mp3;*.ogg;*.flac;*.wav;*.aiff;*.aif;*.m4a;*.aac;*.opus;*.wma)",),
        )
        records = []
        for path in self._selection_paths(selection):
            try:
                record = self._audio_import_record(path, path.name)
            except (OSError, ValueError):
                continue
            if record:
                records.append(record)
        return records

    def choose_rekordbox_xml(self):
        """The collection file Rekordbox exported (File -> Export Collection in xml format): Auto Cue writes its hot cues into a copy of it."""
        window = self._active_window()
        if window is None:
            raise RuntimeError("Окно приложения ещё не готово к выбору файла.")
        import webview

        files = self._selection_paths(window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=False, file_types=("Rekordbox XML (*.xml)",)))
        return str(files[0]) if files else ""

    def save_spectrum_png(self, name, encoded):
        import base64
        import webview

        window = self._active_window()
        if window is None:
            raise RuntimeError("Save dialog unavailable")
        image = base64.b64decode(encoded, validate=True)
        if not image.startswith(b"\x89PNG\r\n\x1a\n") or not image.endswith(b"IEND\xae\x42\x60\x82"):
            raise ValueError("Invalid PNG")
        suggested = Path(name).name.replace(":", "-")
        paths = self._selection_paths(window.create_file_dialog(
            webview.FileDialog.SAVE, save_filename=suggested, file_types=("PNG (*.png)",)))
        if not paths:
            return ""
        target = paths[0]
        append_extension = target.suffix.lower() != ".png"
        if append_extension:
            target = target.with_name(target.name + ".png")
        # Confirmed names can be replaced atomically. Never overwrite an
        # unconfirmed path when adding a missing extension.
        if append_extension:
            with target.open("xb") as output:
                try:
                    output.write(image)
                    output.flush()
                except OSError:
                    target.unlink(missing_ok=True)
                    raise
        else:
            temp = tempfile.NamedTemporaryFile(dir=target.parent, delete=False)
            try:
                with temp:
                    temp.write(image)
                os.replace(temp.name, target)
            finally:
                Path(temp.name).unlink(missing_ok=True)
        return target.name

    def save_macos_playlist(self, name, contents):
        from mac_library import save_set
        return save_set(name,contents)

    def choose_output_folder(self):
        """Native folder dialog for the converter result: the browser picker refuses Downloads, Desktop roots and other system folders."""
        window = self._active_window()
        if window is None:
            raise RuntimeError("Окно приложения ещё не готово к выбору папки.")
        import webview

        folders = self._selection_paths(window.create_file_dialog(webview.FileDialog.FOLDER, allow_multiple=False))
        if not folders:
            return ""
        folder = folders[0].expanduser().resolve(strict=True)
        if not folder.is_dir():
            raise ValueError("Выбери папку.")
        return str(folder)

    def open_folder(self, folder):
        """"Open the output folder" of the mastering window: shows a folder the person picked earlier in Explorer."""
        path = Path(folder).expanduser().resolve(strict=True)
        if not path.is_dir():
            raise ValueError("Папка не найдена.")
        subprocess.Popen(["/usr/bin/open", str(path)])  # a folder opens in Explorer, never runs anything
        return True

    def dropped_audio_records(self):
        """Full paths of the files just dropped on the window (WebView2 hands them to pywebview, the page only sees names), so a
        dropped track can have its original moved to the Recycle Bin after export like a picked one."""
        from webview.dom import _dnd_state

        paths, _dnd_state["paths"] = list(_dnd_state["paths"]), []
        records = []
        for _name, dropped in paths:
            root = Path(dropped)
            files = [root] if root.is_file() else [Path(current) / name for current, _dirs, names in os.walk(root) for name in names]
            for path in files:
                try:
                    record = self._audio_import_record(path, path.name)
                except (OSError, ValueError):
                    continue
                if record:
                    records.append(record)
        return records

    def reopen_audio_file(self, filepath):
        """A track added in an earlier session is a link to its file on disk: this hands out a fresh read token for that path."""
        path = Path(str(filepath or ""))
        return self._audio_import_record(path, path.name) if path.is_absolute() else None

    def choose_tag_folder(self):
        from analysis.dj_base import read_mp3_tags
        records = self.choose_audio_folder()
        for row in records:
            file = Path(row["sourcePath"])
            try:
                row["tags"] = read_mp3_tags(file) if file.suffix.lower() == ".mp3" else {}
            except (ValueError,OSError):
                row.update(tags={},readOnly=True)
        return records

    def choose_audio_folder(self):
        window = self._active_window()
        if window is None:
            raise RuntimeError("Окно приложения ещё не готово к выбору папки.")
        import webview

        selection = window.create_file_dialog(webview.FileDialog.FOLDER, allow_multiple=False)
        folders = self._selection_paths(selection)
        if not folders:
            return []
        root = folders[0].expanduser().resolve(strict=True)
        if not root.is_dir():
            raise ValueError("Выбери папку с аудиофайлами.")
        records = []
        skipped = []
        for current, directories, filenames in os.walk(root, followlinks=False):
            directories.sort(key=str.casefold)
            for filename in sorted(filenames, key=str.casefold):
                path = Path(current) / filename
                if path.suffix.lower() not in server.DESKTOP_IMPORT_EXTENSIONS:
                    continue
                try:
                    record = self._audio_import_record(path, path.relative_to(root).as_posix())
                except (OSError, ValueError) as error:
                    skipped.append(f"{filename}: {error}")
                    continue
                if record:
                    records.append(record)
                else:
                    skipped.append(f"{filename}: пустой файл")
        if skipped:
            print("[import] skipped", len(skipped), skipped[:20], flush=True)
        return records

    _browser_search = None
    _NOISE = re.compile(r"\b(?:aiff?|wav|mp3|flac|master(?:ed)?|mstr|\d{2,3}\s?khz|2448|4824|24\s?bit)\b", re.I)

    def web_search_pages(self, filename, artist="", title=""):
        """Searches Bing in a hidden browser window ("<artist> <title> genre") and returns result snippets."""
        import webview
        from analysis.browser_search import BrowserSearch
        from analysis.query_builder import SmartQueryBuilder
        from analysis.web_search import OpenWebSearchProvider as Web

        if DesktopBridge._browser_search is None:
            DesktopBridge._browser_search = BrowserSearch(webview)
        query = SmartQueryBuilder.build(str(filename)[:512], {"artist": str(artist)[:256], "title": str(title)[:256]})
        base = self._NOISE.sub(" ", query["queries"][0] if query["queries"] else "")
        base = " ".join(base.split())
        if not base:
            return []
        pages = []
        found = False
        # A remix is its own release: "Cheri Cheri Lady (A M R Remix)" is Indie Dance, the original song is not.
        # (the engine's own test: a named version counts too, "Messy (Chris Lake Extended)" is Chris Lake's remix, not the pop song)
        from analysis.query_builder import remix_parts

        remix = next((tag for tag in query["mix_tags"] if remix_parts([tag])), "")
        remix = " ".join(self._NOISE.sub(" ", remix).split())
        # "<track> which genre" is the phrasing that makes Google answer in a box.
        searches = [base + " which genre", base + " beatport", self._NOISE.sub(" ", query["title"]).strip() + " genre"]
        if remix and remix.casefold() not in base.casefold():
            searches.insert(0, f"{base} {remix} which genre")
        reader = Web()

        def answered() -> bool:
            # enough when the pages state the genre clearly, or one of them is the track's own Beatport card (the engine opens it)
            if any(re.search(r"beatport\.com/\S*track/", page["url"] + " " + page["snippet"], re.I) and Web._is_relevant(page, query["artist"], query["title"]) for page in pages):
                return True
            result = reader.lookup(query, tasks=["genre"], browser_pages=pages)
            return result.error is None and result.confidence >= 0.55

        def ask(text: str, engine: str) -> None:
            for page in DesktopBridge._browser_search.search(text, engine):
                if page not in pages:
                    pages.append(page)

        from analysis.page_reader import page_summary, tracklists_links

        opened = set()

        def read_tracklists() -> bool:
            # like a person: no Beatport card in the results, so open the track's 1001Tracklists page and read what it says
            # (its own check page shows the window; the user passes it). Songstats shows no genre without a subscription.
            for page in pages:
                url = page["url"]
                if url in opened or url not in tracklists_links([page]) or not Web._is_relevant(page, query["artist"], query["title"]):
                    continue
                opened.add(url)
                summary = page_summary(DesktopBridge._browser_search.fetch_page(url))
                if summary:
                    page["snippet"] = (summary + " " + page.get("snippet", ""))[:900]
                    return True
            return False

        # Not Google: it blocks a program that searches a whole folder (robot checks, then "403" for an hour). Yahoo first (Bing's index,
        # real addresses); Bing when Yahoo found nothing about the track - Bing answers a browser that is not signed in with unrelated pages.
        native_search = sys.platform == "darwin" and not getattr(DesktopBridge._browser_search, "_obscura", None)
        for text in (searches[:1] if native_search else searches):
            ask(text, "yahoo")
            if not any(Web._is_relevant(page, query["artist"], query["title"]) for page in pages):
                ask(text, "bing")
            if answered() or (read_tracklists() and answered()):
                break
        return pages[:16]

    def google_login(self):
        """Opens Google's sign-in page in the search window; the user types the password there themself."""
        import webview
        from analysis.browser_search import BrowserSearch

        if DesktopBridge._browser_search is None:
            DesktopBridge._browser_search = BrowserSearch(webview)
        return DesktopBridge._browser_search.google_login()

    @staticmethod
    def google_status():
        from analysis.browser_search import google_status
        return google_status()

    _google_lock = threading.Lock()
    _google_next = 0.0

    @classmethod
    def _google_turn(cls, spacing: float = 4.0, patience: float = 8.0) -> bool:
        """Waits for this track's turn to ask Google; False when the queue is too long (the track goes to Bing only)."""
        with cls._google_lock:
            now = time.monotonic()
            wait = cls._google_next - now
            if wait > patience:
                return False
            cls._google_next = max(now, cls._google_next) + spacing
        if wait > 0:
            time.sleep(wait)
        return True

    def delete_audio_file(self, filepath, size, last_modified):
        """Recycle-Bins an imported source file after export, only if it is unchanged and was imported in this session."""
        try:
            path = Path(filepath).expanduser().resolve(strict=True)
        except OSError:
            return {"error": "Исходный файл уже недоступен."}
        if not server.is_registered_import_path(path):
            return {"error": "Файл не был импортирован в этой сессии, поэтому оставлен на месте."}
        details = path.stat()
        if details.st_size != int(size) or abs(details.st_mtime_ns // 1_000_000 - int(last_modified or 0)) > 2000:
            return {"error": "Исходник изменился после импорта и оставлен на месте."}
        if not move_to_recycle_bin(path):
            return {"error": "Finder не смог переместить файл в Корзину."}
        return True

    @staticmethod
    def reveal_audio_file(filepath):
        return str(reveal_audio_file_in_explorer(filepath))

    @staticmethod
    def _registry_browser_path(executable_names):
        if os.name != "nt":
            return None
        import winreg

        access_views = [winreg.KEY_READ]
        access_views.extend(
            winreg.KEY_READ | getattr(winreg, view_name)
            for view_name in ("KEY_WOW64_64KEY", "KEY_WOW64_32KEY")
            if hasattr(winreg, view_name)
        )
        registry_roots = (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE)
        for executable_name in executable_names:
            key_path = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{executable_name}"
            for registry_root in registry_roots:
                for access in access_views:
                    try:
                        with winreg.OpenKey(registry_root, key_path, 0, access) as app_path_key:
                            executable = Path(winreg.QueryValueEx(app_path_key, "")[0].strip('"'))
                    except OSError:
                        continue
                    if executable.is_file():
                        return executable
        return None

    @staticmethod
    def _installed_browsers():
        if sys.platform == "darwin": return []
        roots = [
            Path(value)
            for value in (
                os.getenv("ProgramFiles"),
                os.getenv("ProgramFiles(x86)"),
                os.getenv("ProgramW6432"),
                os.getenv("LOCALAPPDATA"),
            )
            if value
        ]
        candidates = (
            ("chrome", "Google Chrome", ("Google/Chrome/Application/chrome.exe",), ("chrome.exe", "chrome")),
            ("firefox", "Mozilla Firefox", ("Mozilla Firefox/firefox.exe",), ("firefox.exe", "firefox")),
            ("brave", "Brave", ("BraveSoftware/Brave-Browser/Application/brave.exe",), ("brave.exe", "brave")),
            ("opera", "Opera", ("Opera/launcher.exe", "Programs/Opera/launcher.exe"), ("opera.exe", "opera")),
            ("edge", "Microsoft Edge", ("Microsoft/Edge/Application/msedge.exe",), ("msedge.exe", "msedge")),
        )
        installed = []
        for browser_id, name, relative_paths, commands in candidates:
            executable = next(
                (root / relative for root in roots for relative in relative_paths if (root / relative).is_file()),
                None,
            )
            if executable is None:
                executable = DesktopBridge._registry_browser_path(commands)
            if executable is None:
                executable = next((Path(found) for command in commands if (found := shutil.which(command))), None)
            if executable:
                installed.append({"id": browser_id, "name": name, "path": executable})
        return installed

    def get_spotify_browsers(self):
        return [
            {"id": "auto", "name": "Автоматически · установленный браузер"},
            {"id": "system", "name": "Браузер macOS по умолчанию"},
            *[{"id": browser["id"], "name": browser["name"]} for browser in self._installed_browsers()],
        ]

    @staticmethod
    def set_zoom(factor):
        """Settings -> Interface size -> Program size: WebView2's own zoom (like Ctrl + mouse wheel), so the page lays itself out again
        for the window. A CSS zoom on the page left an empty band below it: every height measured from the window shrank with it."""
        value = min(1.3, max(0.8, float(factor)))
        if sys.platform == "darwin":
            from PyObjCTools import AppHelper
            from webview.platforms.cocoa import BrowserView
            AppHelper.callAfter(BrowserView.instances[MAIN_WINDOW.uid].webview.setPageZoom_, value)
            return True
        form = getattr(MAIN_WINDOW, "native", None)
        if form is None:
            return False
        from System import Func, Type  # pythonnet, present wherever the WinForms window is

        def run():
            form.webview.ZoomFactor = value

        form.Invoke(Func[Type](run))
        return True

    @staticmethod
    def _open_with_shell(url):
        if sys.platform == "darwin":
            return subprocess.run(["/usr/bin/open", url]).returncode == 0
        """Hands the address to the running Windows shell (explorer), which opens it in the default browser as the user would.
        Through a .url shortcut: explorer cuts an address given on its command line at the first "&"."""
        try:
            shortcut = Path(tempfile.gettempdir()) / f"oa-engine-sign-in-{secrets.token_hex(4)}.url"
            shortcut.write_text("[InternetShortcut]\nURL=" + url + "\n", encoding="utf-8")
            subprocess.Popen(["explorer.exe", str(shortcut)], close_fds=True)
            cleanup = threading.Timer(60.0, lambda: shortcut.unlink(missing_ok=True))
            cleanup.daemon = True
            cleanup.start()
            return True
        except OSError:
            return False

    def open_spotify_login(self, authorization_url, browser_id="auto"):
        parsed_url = urlsplit(str(authorization_url))
        if parsed_url.scheme != "https" or parsed_url.netloc != "accounts.spotify.com" or parsed_url.path != "/authorize":
            raise ValueError("Разрешено открывать только официальный адрес входа Spotify.")

        browsers = self._installed_browsers()
        if browser_id in ("auto", "system"):
            # the Windows default browser (here Yandex, not in the list), opened by the shell: a browser started straight from this
            # process inherits its context - started from a packaged terminal, Chrome then shows "Profile error occurred"
            if self._open_with_shell(str(authorization_url)):
                return True
            selected = None
        else:
            selected = next((browser for browser in browsers if browser["id"] == browser_id), None)
            if selected is None:
                raise ValueError("Выбранный браузер больше не найден. Обнови список и попробуй снова.")

        if selected is None:
            try:
                opened = webbrowser.open(str(authorization_url), new=1)
            except OSError as error:
                raise RuntimeError("Не удалось открыть системный браузер. Установи Chrome/Firefox/Brave или назначь браузер по умолчанию в Windows.") from error
            if not opened:
                raise RuntimeError("Windows не смог открыть системный браузер. Установи Chrome/Firefox/Brave или назначь браузер по умолчанию.")
            return True

        try:
            subprocess.Popen(
                [str(selected["path"]), str(authorization_url)],
                close_fds=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as error:
            raise RuntimeError(f"Не удалось запустить {selected['name']}. Выбери другой браузер.") from error
        return True

    def open_web_search(self, query, browser_id="auto"):
        safe_query = " ".join(str(query or "").split())
        if not safe_query or len(safe_query) > 500:
            raise ValueError("Поисковый запрос пуст или слишком длинный.")
        url = "https://www.google.com/search?" + urlencode({"q": safe_query})
        browsers = self._installed_browsers()
        selected = next((browser for browser in browsers if browser["id"] == browser_id), None)
        if selected is None and browser_id != "system":
            selected = next(iter(browsers), None)
        if selected:
            try:
                subprocess.Popen(
                    [str(selected["path"]), url],
                    close_fds=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except OSError as error:
                raise RuntimeError(f"Не удалось открыть поиск в {selected['name']}.") from error
            return True
        try:
            opened = webbrowser.open(url, new=2)
        except OSError as error:
            raise RuntimeError("Windows не смог открыть системный браузер для поиска.") from error
        if not opened:
            raise RuntimeError("Не найден доступный браузер для поиска.")
        return True


# The bridge answers only the program's own page. pywebview hands pywebview.api to whatever the window shows, so if the window
# ever showed a web site (a dragged link, a redirect), that site could otherwise delete files or open folders through it.
MAIN_WINDOW = None  # set by run_application; None (tests, the build's self-check): no window to check


def _called_from_own_page() -> bool:
    if MAIN_WINDOW is None:
        return True
    return str(MAIN_WINDOW.get_current_url() or "").startswith(f"http://127.0.0.1:{SERVER_PORT}/")


def _own_page_only(function, static: bool):
    def guarded(self, *arguments, **options):
        if not _called_from_own_page():
            raise PermissionError("Эта функция доступна только окну O.A. Engine.")
        return function(*arguments, **options) if static else function(self, *arguments, **options)

    guarded.__name__ = function.__name__
    guarded.__doc__ = function.__doc__
    return guarded


for _name, _member in list(vars(DesktopBridge).items()):
    if _name.startswith("_"):
        continue
    if isinstance(_member, staticmethod):
        setattr(DesktopBridge, _name, _own_page_only(_member.__func__, True))
    elif callable(_member):
        setattr(DesktopBridge, _name, _own_page_only(_member, False))


def resource_root():
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def locate_web_root():
    bundle_root = resource_root()
    candidates = (
        bundle_root / "src",
        bundle_root / "_internal" / "src",
        bundle_root,
        bundle_root / "_internal",
    )
    for candidate in candidates:
        # the built program has its interface inside the exe (server.WEB_BUNDLE): its src folder only holds models and vendor
        if (candidate / "index.html").is_file() or (server.WEB_BUNDLE and (candidate / "vendor").is_dir()):
            return candidate
    searched_paths = "\n".join(str(candidate) for candidate in candidates)
    raise FileNotFoundError(f"Не найдены файлы интерфейса index.html. Проверены пути:\n{searched_paths}")


SETUP_MUTEX = "OAEngineSetupRunning"  # held by the installer (installer/OA-Engine.iss, SetupMutex) for as long as it runs
_INSTANCE_MUTEX = None


def wait_for_setup_and_claim_instance() -> bool:
    """An update installs silently: the program closes, the setup replaces its files for a minute and starts the new version. Opened
    again in that minute, the program started from half-replaced files ("interface files not found"). It now waits until the setup
    has finished. Only one copy runs (a second one could not get the server port anyway): a second start brings the open window
    forward and quits. Returns False when this start should quit."""
    global _INSTANCE_MUTEX
    if os.name != "nt":
        return True
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenMutexW.restype = kernel.CreateMutexW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        handle = kernel.OpenMutexW(0x00100000, False, SETUP_MUTEX)  # SYNCHRONIZE
        if not handle:
            break
        kernel.CloseHandle(handle)
        time.sleep(0.5)
    _INSTANCE_MUTEX = kernel.CreateMutexW(None, False, "OAEngineAppInstance")
    if ctypes.get_last_error() != 183:  # ERROR_ALREADY_EXISTS
        return True
    user = ctypes.windll.user32
    for _ in range(40):  # the other copy may still be opening its window
        window = user.FindWindowW(None, WINDOW_TITLE)
        if window:
            user.ShowWindow(window, 9)  # SW_RESTORE
            user.SetForegroundWindow(window)
            break
        time.sleep(0.25)
    return False


def watch_webview_crashes(window):
    """If WebView2's page or GPU process dies (out of memory on a huge scan, a resize at the wrong moment) the window stays white.
    Reload the page then: every finished track is already saved, so the person just sees the program again."""
    if getattr(window, "_oa_crash_watch", False):  # the shown event can come more than once
        return
    window._oa_crash_watch = True

    def attach():
        core = getattr(getattr(window.native, "webview", None), "CoreWebView2", None)
        if core is None:
            return False

        def reload_page():
            from System import Action

            try:
                window.native.Invoke(Action(core.Reload))
            except Exception:
                pass

        def on_failed(_sender, args):
            kind = str(getattr(args, "ProcessFailedKind", ""))
            if any(name in kind for name in ("RenderProcess", "GpuProcess", "FrameRenderProcess")):
                threading.Timer(1.5, reload_page).start()

        core.ProcessFailed += on_failed
        # pywebview listens to every response (its response_received event, unused here); WebView2 then keeps a network log of all of
        # them inside the page, and the scan's thousands of status requests grew the window's memory for as long as it ran
        browser = getattr(window.native, "browser", None)
        if browser is not None:
            try:
                core.WebResourceResponseReceived -= browser.on_web_resource_response
            except Exception:
                pass
        return True

    def wait_and_attach():
        from System import Boolean, Func  # WebView2 may only be touched on the window's own thread: reaching it from here hung the window

        for _ in range(100):  # CoreWebView2 appears a moment after the window is shown
            try:
                if window.native.Invoke(Func[Boolean](attach)):
                    return
            except Exception:
                return
            time.sleep(0.1)

    threading.Thread(target=wait_and_attach, daemon=True).start()


def keep_running_in_background():
    """A minimised window must keep scanning. Measured in this app's WebView2: with only the --disable-*-throttling switches a minimised page
    still ran chained timers once per second; also disabling native window occlusion tracking (the page then never counts as hidden)
    restored full speed (about 190 timer steps per second instead of 1)."""
    flags = ("--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows "
             "--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion,ElasticOverscroll")
    existing = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "")
    if flags not in existing:
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (existing + " " + flags).strip()


def warn_if_webview2_missing():
    """The window is drawn by Microsoft's WebView2 Runtime (already on Windows 11 and updated Windows 10). Without it the program cannot
    open at all, so say plainly what to install instead of failing with a technical error."""
    from analysis.environment_check import webview2_runtime_version

    if os.name != "nt" or webview2_runtime_version():
        return
    ctypes.windll.user32.MessageBoxW(
        0,
        "Не найден компонент Microsoft Edge WebView2 Runtime: он рисует окно программы.\n\n"
        "Установи его (бесплатно, один раз): на сайте Microsoft найди «WebView2 Runtime» → «Evergreen Standalone Installer» (x64) "
        "и запусти программу снова.",
        "O.A. Engine: нужен WebView2",
        0x10,
    )
    raise SystemExit(1)


def prepare_webview_profile(root: Path) -> Path:
    """The browser profile keeps only its cookies (the Google sign-in of the search window) and the key that encrypts them
    ("Local State", one level up): the library's stored audio, page storage and caches are removed, so every launch starts empty."""
    default = root / "EBWebView" / "Default"
    if default.is_dir():
        for item in default.iterdir():
            if item.name in ("Network", "Cookies", "Cookies-journal", "Preferences"):
                continue
            if item.is_dir():
                shutil.rmtree(item, ignore_errors=True)
            else:
                try:
                    item.unlink()
                except OSError:
                    pass
    root.mkdir(parents=True, exist_ok=True)
    return root


def run_application():
    import webview

    server.WEB_ROOT = locate_web_root()
    local_server = server.LoopbackHTTPServer(("127.0.0.1", SERVER_PORT), server.LocalAppHandler)
    server_thread = threading.Thread(target=local_server.serve_forever, daemon=True)
    server_thread.start()

    profile_directory = None
    try:
        bridge = DesktopBridge()
        # only this window may use the local API; OA_OPEN_BROWSER=1 (testing) lets a browser in too
        server.LAUNCH_TOKEN = secrets.token_urlsafe(32) if sys.platform == "darwin" or os.environ.get("OA_OPEN_BROWSER") != "1" else ""
        # Beatport refuses the app's plain requests (Cloudflare, 403): its pages are then read in the search window, which shows
        # the security check to the user when it does not pass by itself (analysis.sources.PAGE_FETCHER).
        from analysis import sources as _sources

        def _beatport_page(url):
            from analysis.browser_search import BrowserSearch

            if DesktopBridge._browser_search is None:
                DesktopBridge._browser_search = BrowserSearch(webview)
            return DesktopBridge._browser_search.fetch_page(url)

        _sources.PAGE_FETCHER = _beatport_page
        # Track analysis runs in the Scanner Engine process, which has no window: it reaches this one through the page bridge.
        # The supervisor starts the engine with a copy of this environment.
        from analysis.browser_search import serve_page_bridge

        bridge_address, bridge_token = serve_page_bridge(_beatport_page)
        os.environ["THE_ROLL_PAGE_BRIDGE"] = bridge_address
        os.environ["THE_ROLL_PAGE_BRIDGE_TOKEN"] = bridge_token
        main_window = webview.create_window(
            WINDOW_TITLE,
            f"http://127.0.0.1:{SERVER_PORT}/?launch={server.LAUNCH_TOKEN}",  # swapped for a cookie at once (server._launch_gate)
            width=1440,
            height=920,
            min_size=(980, 640),
            js_api=bridge,
        )
        global MAIN_WINDOW
        MAIN_WINDOW = main_window  # from now on the bridge checks the page that calls it (_called_from_own_page)

        def close_helper_windows(*_):
            # The hidden web-search window would otherwise keep webview.start() alive after the main window is closed.
            if DesktopBridge._browser_search is not None:
                DesktopBridge._browser_search.shutting_down = True
            for window in list(webview.windows):
                if window is not main_window:
                    try:
                        window.destroy()
                    except Exception:
                        pass

        # pywebview keeps the full paths of dropped files only while something listens for drops; the page asks for them
        # through dropped_audio_records (main.js, the window's drop handler)
        from webview.dom import _dnd_state
        _dnd_state["num_listeners"] += 1
        if sys.platform != "darwin":
            main_window.events.shown += lambda: watch_webview_crashes(main_window)
        main_window.events.closing += close_helper_windows
        main_window.events.closed += close_helper_windows
        # Private mode keeps every imported audio blob in RAM (~2 GB later fetch() fails and the rest of a
        # large folder is dropped). A throw-away on-disk profile spills blobs to disk, yet every launch
        # still starts with an empty library.
        if os.getenv("OA_UI_TEST") == "1":
            def check_ui():
                main_window.events.loaded.wait(30)
                time.sleep(3)
                main_window.run_js("window.pywebview.api.get_spotify_browsers().then(b=>document.title=b[1].name)")
                time.sleep(1)
                print(main_window.run_js("JSON.stringify([document.title,document.readyState,document.body.classList.contains('is-account-locked'),typeof window.pywebview.api.choose_audio_files])"), flush=True)
                main_window.destroy()
            webview.start(check_ui, gui="cocoa", private_mode=False)
        else:
            webview.start(gui="cocoa", private_mode=False)
    finally:
        local_server.shutdown()
        server_thread.join(timeout=2)
        local_server.server_close()
        server.SCANNER_ENGINE.shutdown()
        server._SCANNER_STAGING_TEMP.cleanup()
        if profile_directory:
            prepare_webview_profile(Path(profile_directory))
    # Whatever is still alive (hung worker thread, helper process) must not outlive the window in Task Manager.
    os._exit(0)


def verify_bundle_resources():
    subprocess.run([ffmpeg_executable(), "-version"], capture_output=True, text=True, timeout=15, check=True)
    # the accounts code ships only compiled inside the exe (no readable payment\*.py): a build without it must fail here,
    # not ship a program whose subscription lock silently fell away
    if server.AccountAgent is None:
        raise RuntimeError("Код аккаунтов (payment) не попал в exe.")
    from payment.config import shipped_settings

    if shipped_settings() is None:  # without it the lock would follow editable files next to the program
        raise RuntimeError("Настройки блокировки (payment/shipped.py) не вшиты в exe.")
    if getattr(sys, "frozen", False):  # the interface must be inside the exe, not files next to it
        missing = [name for name in ("index.html", "main.js", "styles.css", "account.js", "app-settings.js", "spectrum-meter.js", "dj-base.js",
                                     "i18n/en.js", "genre-evaluation.js", "genre-offline.js", "local-model-manifest.json") if name not in server.WEB_BUNDLE]
        if missing:
            raise RuntimeError("Интерфейс не упакован в exe: " + ", ".join(missing))
    server.WEB_ROOT = locate_web_root()
    local_server = server.LoopbackHTTPServer(("127.0.0.1", 0), server.LocalAppHandler)
    server_thread = threading.Thread(target=local_server.serve_forever, daemon=True)
    server_thread.start()
    connection = http.client.HTTPConnection("127.0.0.1", local_server.server_address[1], timeout=5)

    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        response.read()
        if response.status != 200:
            raise RuntimeError(f"Главная страница вернула HTTP {response.status}.")
        if "genre-classifier.worker.js" in server.WEB_BUNDLE:
            raise RuntimeError("Legacy genre classifier in build")
    finally:
        connection.close()
        local_server.shutdown()
        server_thread.join(timeout=2)
        local_server.server_close()

    _verify_scanner_engine_bundle()


def _verify_scanner_engine_bundle():
    # The check proves the bundle is complete, not that the graphics card is free: it runs on the CPU (a busy GPU or a first-run
    # DirectML compile once crashed it and failed a good build), and one engine restart gets a second try.
    try:
        _scanner_smoke_test()
    except RuntimeError:
        _scanner_smoke_test()
    finally:
        server.SCANNER_ENGINE.shutdown()
        server._SCANNER_STAGING_TEMP.cleanup()


def _scanner_smoke_test():
    audio_id = uuid.uuid4().hex
    staged_path = server.SCANNER_STAGING_DIRECTORY / f"{audio_id}.audio"
    sample_rate = 11025
    frames = b"".join(
        struct.pack("<h", round(math.sin(2 * math.pi * 110 * index / sample_rate) * 10000))
        for index in range(sample_rate * 2)
    )
    with wave.open(str(staged_path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(sample_rate)
        output.writeframes(frames)
    try:
        accepted = server.SCANNER_ENGINE.submit({
            "mode": "local",
            "audio_id": audio_id,
            "filename": "scanner-runtime-check.wav",
            "tasks": ["bpm", "key", "energy", "genre"],
            "taxonomy": [{
                "name": "House",
                "prompt": "A house DJ track with a steady four-on-the-floor beat and a warm bass groove.",
                "family": "House",
            }],
            "compute_mode": "cpu",
            "cpu_threads": 1,
        })
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            snapshot = server.SCANNER_ENGINE.get_job(accepted["job_id"])
            if snapshot["status"] in {"completed", "failed", "cancelled"}:
                break
            time.sleep(0.1)
        if snapshot["status"] != "completed":
            raise RuntimeError("Scanner Engine smoke test failed: " + str(snapshot.get("error") or snapshot["status"]))
        result = snapshot.get("result") or {}
        genre_result = result.get("genreResult") or {}
        if len(genre_result.get("embedding") or []) != 512 or len(result.get("waveform") or []) != 128:
            raise RuntimeError("Scanner Engine smoke test returned incomplete CLAP or waveform output.")
        health = server.SCANNER_ENGINE.health()
        if not health.get("genre_model_loaded") or not health.get("audio_dsp_in_engine"):
            raise RuntimeError("Scanner Engine did not retain its local analysis runtime.")
    finally:
        staged_path.unlink(missing_ok=True)


if __name__ == "__main__":
    if "--verify-resources" in sys.argv:
        try:
            verify_bundle_resources()
        except Exception as error:
            verification_log = Path(sys.executable).resolve().parent / "build-verification-error.txt"
            verification_log.write_text(f"{type(error).__name__}: {error}", encoding="utf-8")
            raise SystemExit(1)
        raise SystemExit(0)

    if not wait_for_setup_and_claim_instance():
        raise SystemExit(0)
    try:
        run_application()
    except Exception as error:
        if sys.platform == "darwin":
            raise
        ctypes.windll.user32.MessageBoxW(
            0,
            f"O.A. Engine не удалось запустить.\n\n{error}",
            WINDOW_TITLE,
            0x10,
        )
        raise
