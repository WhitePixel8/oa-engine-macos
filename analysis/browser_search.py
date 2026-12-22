import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import ProxyHandler, Request, build_opener

# Track analysis runs in a separate process (Scanner Engine) that has no window. It asks the app's process to read a page in the
# app's browser window through this small loopback bridge: a random token, and only the sites listed here, so the window cannot
# be used to open anything else.
_BRIDGE_HOSTS = {"www.beatport.com", "beatport.com", "bandcamp.com", "www.traxsource.com", "traxsource.com"}


def _same_page(here: str, wanted: str) -> bool:
    """The page open in the window is the one asked for: the same site and path, every asked query value there (the site may add
    its own parameters and encode spaces or quotes its own way)."""
    a, b = urlsplit(here), urlsplit(wanted)
    if a.hostname is None or a.hostname.removeprefix("www.") != (b.hostname or "").removeprefix("www.") or a.path.rstrip("/") != b.path.rstrip("/"):
        return False
    def plain(value: str) -> str:  # Bandcamp turns "a b" into "a%2Bb": a literal plus is a space too
        return " ".join(value.replace("+", " ").split()).casefold()

    have = {key: plain(value) for key, value in parse_qsl(a.query)}
    return all(have.get(key) == plain(value) for key, value in parse_qsl(b.query))


def serve_page_bridge(fetch: Callable[[str], "str | None"]) -> tuple[str, str]:
    """Starts the bridge in the app's process; returns its address and token (handed to the Scanner Engine by environment)."""
    token = secrets.token_urlsafe(32)

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if not hmac.compare_digest(self.headers.get("X-Bridge-Token", ""), token):
                self.send_response(403)
                self.end_headers()
                return
            try:
                length = min(int(self.headers.get("Content-Length") or 0), 4096)
                url = str(json.loads(self.rfile.read(length) or b"{}").get("url") or "")
            except (ValueError, AttributeError):
                url = ""
            parts = urlsplit(url)
            if parts.scheme != "https" or parts.hostname not in _BRIDGE_HOSTS:
                self.send_response(400)
                self.end_headers()
                return
            try:
                html = fetch(url)
            except Exception:
                html = None
            if not html:
                self.send_response(204)  # the check was not passed / no window
                self.end_headers()
                return
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True, name="page-bridge").start()
    return f"http://127.0.0.1:{server.server_address[1]}/fetch", token


def page_bridge_fetcher(address: str, token: str, timeout: float = 230.0) -> Callable[[str], "str | None"]:
    """For the Scanner Engine: url -> HTML read in the app's window through the bridge, None when it could not be read."""
    opener = build_opener(ProxyHandler({}))  # loopback: never through a system proxy

    def fetch(url: str) -> str | None:
        request = Request(address, data=json.dumps({"url": url}).encode("utf-8"), method="POST",
                          headers={"Content-Type": "application/json", "X-Bridge-Token": token})
        try:
            with opener.open(request, timeout=timeout) as response:
                if response.status != 200:
                    return None
                return response.read(16 * 1024 * 1024).decode("utf-8", errors="replace")
        except (OSError, ValueError):
            return None

    return fetch

# The address Bing prints under a result is shortened ("beatport.com › track › izindaba", no track number). The real one is packed into
# the redirect link as u=a1<base64>: it is unpacked so that a Beatport card found by the search can be opened and read.
_BING_EXTRACT = """(() => {
  const real = (e) => {
    const link = e.querySelector('h2 a');
    const href = link ? (link.getAttribute('href') || '') : '';
    const packed = href.match(/[?&]u=a1([^&]+)/);
    if (packed) {
      try {
        const address = atob(packed[1].replace(/-/g, '+').replace(/_/g, '/'));
        if (/^https?:\\/\\//.test(address)) return address;
      } catch (error) {}
    }
    if (/^https?:\\/\\//.test(href) && !/bing\\.com\\/ck\\//.test(href)) return href;
    return ((e.querySelector('cite') || {}).innerText || '').replace(/\\s*\\u203a\\s*/g, '/').split(' ')[0];
  };
  return [...document.querySelectorAll('li.b_algo')].slice(0, 8).map((e) => ({
    title: (e.querySelector('h2') || {}).innerText || '',
    snippet: ((e.querySelector('.b_caption p, p') || {}).innerText || '').slice(0, 900),
    url: real(e).slice(0, 300)
  })).filter((r) => r.title);
})()"""

# Yahoo packs the real address into its redirect link as /RU=<encoded>/
_YAHOO_EXTRACT = """(() => [...document.querySelectorAll('div.algo')].slice(0, 8).map((e) => {
  const link = e.querySelector('h3 a, a');
  const href = link ? (link.getAttribute('href') || '') : '';
  const packed = href.match(/\\/RU=([^/]+)\\//);
  let url = href;
  try { if (packed) url = decodeURIComponent(packed[1]); } catch (error) {}
  return {title: (e.querySelector('h3') || {}).innerText || '', snippet: ((e.querySelector('.compText') || {}).innerText || '').slice(0, 900),
          url: /^https?:\\/\\//.test(url) && !/yahoo\\.com/.test(url) ? url.slice(0, 300) : ''};
}).filter((r) => r.title && r.url))()"""

# Google: the AI answer block (h3 without a link) usually states "Genre: ..." outright; organic blocks carry Beatport/Traxsource lines.
_GOOGLE_EXTRACT = """(() => {
  const out = [];
  for (const h of document.querySelectorAll('#rso h3, #search h3')) {
    const block = h.closest('div.MjjYud, div.g, div[data-hveid]');
    if (!block) continue;
    const text = (block.innerText || '').trim();
    if (!h.closest('a')) { out.push({ title: 'Google answer', snippet: text.slice(0, 900), url: 'https://www.google.com/answer' }); continue; }
    const link = text.match(/https?:\\/\\/[^\\s\\u203a]+/);
    out.push({ title: h.innerText, snippet: text.replace(h.innerText, '').slice(0, 900), url: link ? link[0].slice(0, 300) : '' });
  }
  if (!out.some((r) => r.title === 'Google answer')) {
    const top = document.querySelector('#rso > div');
    const text = top ? (top.innerText || '').trim() : '';
    if (text.length > 80 && /genre|house|techno|trance|bass/i.test(text) && !top.querySelector('h3 a')) {
      out.unshift({ title: 'Google answer', snippet: text.slice(0, 1200), url: 'https://www.google.com/answer' });
    }
  }
  return out.slice(0, 10);
})()"""

# A Google page after signing in: the account's cookies are set (SAPISID is readable by the page) or the account menu is shown.
_GOOGLE_PAGE = re.compile(r"https://(?!accounts\.)([a-z]+\.)?google\.[a-z.]+/", re.I)
_SIGNED_IN = """(() => /(^|; *)(SAPISID|__Secure-3PAPISID)=/.test(document.cookie)
  || !!document.querySelector('a[href*="SignOutOptions"], a[href*="myaccount.google.com"]'))()"""
_STATUS_FILE = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "THE ROLL" / "google-signin.json"


def save_google_status(signed_in: bool) -> None:
    try:
        _STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
        _STATUS_FILE.write_text(json.dumps({"signed_in": signed_in, "at": time.strftime("%Y-%m-%d %H:%M")}), encoding="utf-8")
    except OSError:
        pass


def google_status() -> dict:
    try:
        return json.loads(_STATUS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"signed_in": False}


# Google's robot-check page: only the check itself is left on screen (the explanation text around it is hidden).
_FOCUS_CAPTCHA = """(() => {
  const form = document.querySelector('#captcha-form') || document.querySelector('form');
  if (!form) return false;
  for (const node of document.body.children) if (!node.contains(form)) node.style.display = 'none';
  document.body.style.margin = '8px';
  form.scrollIntoView({ block: 'start' });
  return true;
})()"""

# Cookie-consent walls (EU/RU locales) hide the results; click the "reject/decline" button if one is showing.
_DISMISS_CONSENT = """(() => {
  const button = [...document.querySelectorAll('button, input[type=submit], [role=button]')]
    .find((b) => /reject all|decline|отклонить все|отклонить|alle ablehnen|tout refuser/i.test((b.innerText || b.value || '').trim()));
  if (button) { button.click(); return true; }
  return false;
})()"""

_BLOCK_SECONDS = 15 * 60
_REFUSED_SECONDS = 60 * 60  # Google's "403 ... does not have permission": a block of this computer that no check lifts
_REFUSED = """(() => /^Error 4[0-9][0-9]/.test(document.title) || /does not have permission to get URL|That.s an error/i.test(((document.body || {}).innerText || '').slice(0, 600)))()"""

# Obscura's page is a robot check (Google's /sorry/ page or "unusual traffic" text, any captcha form): it cannot solve it, the user can.
_ROBOT_NOTE = "ROBOT CHECK"
_ROBOT_PAGE = """(/\\/sorry\\/|captcha/i.test(location.href) || !!document.querySelector('#captcha-form, form[action*="sorry"]')
  || /unusual traffic|not a robot/i.test(((document.body || {}).innerText || '').slice(0, 1500)))"""

# A site's security check page instead of the page itself (Cloudflare's "Just a moment...", its Turnstile box)
_SECURITY_CHECK = """(() => /^just a moment|^attention required|^client challenge/i.test(document.title || '')
  || !!document.querySelector('#challenge-form, #challenge-running, #challenge-stage, #turnstile-container'))()"""  # 1001Tracklists' own check page

_ENGINES = {
    "google": ("https://www.google.com/search?", {"hl": "en", "gl": "us"}, _GOOGLE_EXTRACT),
    "bing": ("https://www.bing.com/search?", {"setlang": "en", "cc": "us"}, _BING_EXTRACT),
    # Yahoo shows Bing's index; Bing itself gives a browser that is not signed in unrelated results ("WhatsApp", "ChatGPT")
    "yahoo": ("https://search.yahoo.com/search?", {}, _YAHOO_EXTRACT),
}


class BrowserSearch:
    """Searches with Obscura only; WebView2 is retained for the separate interactive Google login.

    Scripted HTTP requests to search engines get bot-blocked (DuckDuckGo 202, Bing "no results");
    Obscura is a standalone browser process, so it is discovered next to the app or on PATH.
    """

    def __init__(self, webview_module) -> None:
        self._webview = webview_module
        self._window = None
        self._lock = threading.RLock()
        self._recent_pages = {}
        self._count = 0
        self._blocked_until: dict[str, float] = {}
        self._visible = False
        self.refused = False
        self.shutting_down = False  # set by the app on exit: closing the window then really closes it
        self._obscura = self._find_obscura()

    @staticmethod
    def _find_obscura() -> str | None:
        """Find the optional Obscura executable without relying on a machine-wide installation."""
        configured = os.getenv("OA_OBSCURA_PATH")
        candidates = [configured] if configured else []
        candidates.extend((
            str(Path(sys.executable).resolve().parent / "obscura" / "obscura.exe"),
            str(Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1])) / "obscura" / "obscura.exe"),
            str(Path(__file__).resolve().parents[1] / "tools" / "obscura" / "obscura.exe"),
        ))
        for candidate in candidates:
            if candidate and Path(candidate).is_file():
                return candidate
        return shutil.which("obscura.exe") or shutil.which("obscura")

    def _search_obscura(self, url: str, extract: str, timeout: float) -> tuple[list[dict[str, str]] | None, str]:
        """Use Obscura's rendered page and existing extraction expression."""
        if not self._obscura:
            return None, "Obscura executable not found; search is unavailable until Obscura is installed."
        expression = f"JSON.stringify(({_ROBOT_PAGE}) ? {json.dumps(_ROBOT_NOTE)} : {extract})"
        command = [self._obscura, "fetch", url, "--eval", expression, "--timeout", str(max(1, int(timeout))), "--quiet"]
        options = {"capture_output": True, "text": True, "encoding": "utf-8", "errors": "replace", "timeout": max(2.0, timeout + 2.0)}
        if os.name == "nt":
            options["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            result = subprocess.run(command, **options)
        except (OSError, subprocess.TimeoutExpired) as error:
            return None, f"Obscura could not complete the search: {error}"
        if result.returncode != 0:
            return None, f"Obscura failed ({result.stderr.strip()[:240]})"
        output = result.stdout.strip()
        try:
            pages = json.loads(output)
            if pages == _ROBOT_NOTE:
                return None, _ROBOT_NOTE
            if isinstance(pages, str):
                pages = json.loads(pages)
            if not isinstance(pages, list):
                return None, "Obscura returned an unexpected result format."
            if not pages:
                return None, "Obscura found no extractable results."
            normalized = [
                {key: str(page.get(key) or "") for key in ("title", "snippet", "url")}
                for page in pages if isinstance(page, dict)
            ]
            return normalized, "Obscura"
        except (TypeError, ValueError):
            return None, f"Obscura returned unreadable output ({output[:120]})"

    def _ensure_window(self) -> None:
        if self._window is not None:
            return
        self._window = self._webview.create_window("Поиск жанров", "about:blank", hidden=True, width=1100, height=800)
        if sys.platform == "darwin":
            self._window.events.loaded.wait(0.25)
        else:
            time.sleep(1.0)  # hidden WebView2 may never signal the blank load

        def closing():
            if self.shutting_down:
                return True
            # the cross of the shown window only hides it (the search keeps using it). Hiding is done a moment later on another
            # thread: the window waits for this handler, so hiding from inside it locked the window up.
            self._visible = False
            threading.Thread(target=self._hide, daemon=True).start()
            return False

        try:
            self._window.events.closing += closing
        except AttributeError:
            pass  # a test stand-in without window events

    def _on_window_thread(self, action) -> None:
        """Runs `action(form)` on the window's own thread. pywebview's on_top / resize / move touch the window from the calling
        thread, which locked the whole app up; Invoke is the same safe route pywebview itself uses for show()."""
        form = getattr(self._window, "native", None)
        if form is None:
            return
        try:
            from System import Func, Type  # pythonnet, present wherever the WinForms window is

            def run():
                action(form)

            form.Invoke(Func[Type](run))
        except Exception:
            pass

    def _show(self, title: str, size: tuple[int, int] = (1100, 800)) -> None:
        """Shows the window in the middle of the screen, above every other window, so the user notices it at once."""
        self._visible = True
        try:
            self._window.title = title
        except Exception:
            pass

        def place(form):
            from System.Drawing import Point, Size
            from System.Windows.Forms import Screen

            scale = float(getattr(form, "_scale", 1) or 1)
            width, height = int(size[0] * scale), int(size[1] * scale)
            area = Screen.PrimaryScreen.WorkingArea
            form.Size = Size(width, height)
            form.Location = Point(area.X + max(0, (area.Width - width) // 2), area.Y + max(0, (area.Height - height) // 2))
            form.TopMost = True
            form.Activate()

        try:
            self._window.show()
        except Exception:
            pass
        self._on_window_thread(place)

    def _hide(self) -> None:
        self._visible = False

        def lower(form):
            from System.Drawing import Size

            form.TopMost = False
            # back to the desktop size: the hidden search reads Google's desktop layout, not the narrow mobile one
            scale = float(getattr(form, "_scale", 1) or 1)
            form.Size = Size(int(1100 * scale), int(800 * scale))

        self._on_window_thread(lower)
        try:
            self._window.hide()
        except Exception:
            pass

    def _open(self, url: str, timeout: float) -> bool:
        """Loads the address in the window. WebView2 reports no load for the address already open, and pywebview's scripts wait for that
        report: the same search twice in a row used to look like a security check (the window shown, the full wait, Beatport paused).
        So the same address goes through a blank page first, and a load that is never reported still lets the page be read as it is."""
        # (a fresh window has loaded nothing yet: asking it for its address would wait for that load)
        same = self._window.events.loaded.is_set() and _same_page(self._current_url(), url)
        for target in (["about:blank"] if same else []) + [url]:
            self._window.events.loaded.clear()
            self._window.load_url(target)
            if not self._window.events.loaded.wait(timeout if target == url else 5.0):
                self._window.events.loaded.set()
                if target == url:
                    return False
        return True

    def _current_url(self) -> str:
        try:
            return str(self._window.get_current_url() or "")
        except Exception:
            return ""

    def fetch_page(self, url: str, timeout: float = 20.0, patience: float = 180.0) -> str | None:
        """The page's HTML as the app's own browser window gets it (for a site that refuses the app's plain requests, Beatport).
        A security check (Cloudflare's "Just a moment...") often passes by itself in a real browser; if it is still there after a
        few seconds, the window is shown so the user passes it, and the page is read once it opens. None: closed or no window."""
        if self._webview is None or self.shutting_down:
            return None
        with self._lock:
            self._ensure_window()
            started = time.monotonic()
            self._open(url, timeout)
            settle = time.monotonic() + 8.0
            shown = False
            deadline = (started if sys.platform == "darwin" else time.monotonic()) + timeout
            try:
                while time.monotonic() < deadline and not self.shutting_down:
                    try:
                        checking = bool(self._window.evaluate_js(_SECURITY_CHECK))
                    except Exception:
                        checking = True
                    if not checking:
                        try:
                            page = self._window.evaluate_js("JSON.stringify([location.href, document.documentElement.outerHTML])")
                            here, html = json.loads(page) if page else ("", "")
                        except Exception:
                            here, html = "", ""
                        # the window still on the previous page (the load not committed yet) would hand over another track's results
                        if html and _same_page(here, url):
                            return str(html)
                    elif not shown and time.monotonic() > settle:
                        self._show("Пройди проверку сайта — окно закроется само", size=(520, 680))
                        shown = True
                        deadline = time.monotonic() + patience
                    if shown and not self._visible:
                        return None  # the user closed the window instead
                    time.sleep(0.5)
                return None
            finally:
                if shown:
                    self._hide()

    def google_login(self, patience: float = 600.0) -> str:
        """Shows the search window on Google's sign-in page. The user signs in there themself (the app never sees the password);
        the session cookie stays in the app's browser profile, and Google shows its robot check far less often to a signed-in user."""
        with self._lock:
            self._ensure_window()
            self._window.load_url("https://accounts.google.com/ServiceLogin?" + urlencode({"continue": "https://www.google.com/", "hl": "ru"}))
            self._show("Войди в свой аккаунт Google — окно закроется само", size=(520, 720))
            deadline = time.monotonic() + patience
            time.sleep(2.0)
            while time.monotonic() < deadline and self._visible:
                if self._signed_in_page():
                    time.sleep(1.0)
                    self._hide()
                    self._blocked_until.pop("google", None)
                    save_google_status(True)
                    return "signed_in"
                time.sleep(0.7)
            signed_in = self._signed_in_page()  # closed by the cross right after signing in still counts
            self._hide()
            if signed_in:
                save_google_status(True)
            return "signed_in" if signed_in else "closed"

    def _signed_in_page(self) -> bool:
        """Any Google page (google.com, google.ru, myaccount...) outside the sign-in pages, with the account's session cookie."""
        url = self._current_url()
        if not _GOOGLE_PAGE.match(url) or "/sorry/" in url:
            return False
        try:
            return bool(self._window.evaluate_js(_SIGNED_IN))
        except Exception:
            return False

    def _human_check(self, extract: str, patience: float = 180.0) -> list | None:
        """Google's robot check never goes away by waiting: the window is shown so the user can solve it; the results then load."""
        # a small window with just the check: the "I'm not a robot" box and its picture grid (about 400 x 580) fit in it
        self._show("Пройди проверку Google — окно закроется само", size=(470, 680))
        try:
            self._window.evaluate_js(_FOCUS_CAPTCHA)
        except Exception:
            pass
        deadline = time.monotonic() + patience
        try:
            while time.monotonic() < deadline and self._visible:
                try:
                    pages = self._window.evaluate_js(extract)
                except Exception:
                    pages = None
                if pages:
                    return pages
                if self._refused():
                    self.refused = True  # Google answered the solved check with "403": it is not going to show results now
                    break
                time.sleep(0.7)
        finally:
            self._hide()
        return None

    def _refused(self) -> bool:
        try:
            return bool(self._window.evaluate_js(_REFUSED))
        except Exception:
            return False

    def search(self, query: str, engine: str = "google", timeout: float = 12.0) -> list[dict[str, str]]:
        pages, note = self._search(query, engine, timeout)
        self._log(engine, query, len(pages), note)
        return pages

    @staticmethod
    def _log(engine: str, query: str, count: int, note: str) -> None:
        try:
            if sys.platform == "darwin":
                query = ""
                note = note.split(" ", 1)[0][:24]
            path = Path(os.getenv("LOCALAPPDATA") or Path.home()) / "THE ROLL" / "web-search.log"
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.exists() and path.stat().st_size > 200_000:
                path.write_text("", encoding="utf-8")
            with path.open("a", encoding="utf-8") as file:
                file.write(f"{time.strftime('%H:%M:%S')} {engine:6} results={count:<2} q={query!r} {note}\n")
        except OSError:
            pass

    def _search(self, query: str, engine: str, timeout: float) -> tuple[list[dict[str, str]], str]:
        base, parameters, extract = _ENGINES[engine]
        if time.monotonic() < self._blocked_until.get(engine, 0.0):
            return [], "SKIPPED (this engine showed a robot check a moment ago)"
        self._count += 1  # keep each search request unique
        url = base + urlencode({"q": query, **parameters, "form": f"R{self._count}"})
        obscura_pages, obscura_note = self._search_obscura(url, extract, timeout)
        if sys.platform == "darwin" and not self._obscura and obscura_note.startswith("Obscura executable not found"):
            # A catalogue request can briefly occupy the same window. Queue for a
            # bounded time and recheck the answer after acquiring it.
            if self._webview is None or self.shutting_down or not self._lock.acquire(timeout=min(timeout, 4.0)):
                return [], "WebKit busy or unavailable"
            try:
                if self.shutting_down or time.monotonic() < self._blocked_until.get(engine, 0.0):
                    return [], "WebKit paused"
                key = (engine, " ".join(query.split()).casefold())
                expires, saved = self._recent_pages.get(key, (0, []))
                if expires > time.monotonic():
                    return [dict(p) for p in saved], "WebKit cache"
                pages, note = self._search_in_window(url, engine, extract, min(timeout, 4.0))
                if pages:
                    if len(self._recent_pages) >= 64:
                        self._recent_pages.pop(next(iter(self._recent_pages)))
                    self._recent_pages[key] = (time.monotonic() + 300, [dict(p) for p in pages])
                return pages, note
            finally:
                self._lock.release()
        if obscura_note == _ROBOT_NOTE:
            # Obscura cannot answer a robot check: the same search opens in the app's own browser window, where the user solves it
            return self._search_in_window(url, engine, extract, timeout)
        return (obscura_pages, obscura_note) if obscura_pages is not None else ([], obscura_note)

    def _search_in_window(self, url: str, engine: str, extract: str, timeout: float) -> tuple[list[dict[str, str]], str]:
        if self._webview is None:
            self._blocked_until[engine] = time.monotonic() + _BLOCK_SECONDS
            return [], "BLOCKED by a robot check (no window to show it); engine paused for %d min" % (_BLOCK_SECONDS // 60)
        with self._lock:
            self._ensure_window()
            started = time.monotonic()
            loaded = self._open(url, timeout)
            if not loaded and sys.platform == "darwin" and not self._obscura:
                return [], "WebKit load timed out"
            deadline = (started if sys.platform == "darwin" and not self._obscura else time.monotonic()) + timeout
            dismissed = False
            first_read = True
            while (first_read or time.monotonic() < deadline) and not self.shutting_down:
                first_read = False
                try:
                    pages = self._window.evaluate_js(extract)
                except Exception:
                    pages = None
                if pages:
                    return [{key: str(page.get(key) or "") for key in ("title", "snippet", "url")} for page in pages], "window (after Obscura's robot check)"
                try:
                    current = str(self._window.get_current_url() or "")
                except Exception:
                    current = ""
                if self._refused():
                    self._blocked_until[engine] = time.monotonic() + _REFUSED_SECONDS
                    return [], "REFUSED (403: the engine blocked this computer); engine paused for %d min" % (_REFUSED_SECONDS // 60)
                if "/sorry/" in current or "captcha" in current.lower():
                    # the user solves the check in the shown window; if they close it instead, the engine is left alone for a while
                    self.refused = False
                    solved = self._human_check(extract)
                    if solved:
                        return [{key: str(page.get(key) or "") for key in ("title", "snippet", "url")} for page in solved], "robot check solved by the user"
                    if self.refused:
                        self._blocked_until[engine] = time.monotonic() + _REFUSED_SECONDS
                        return [], "REFUSED (403 after the robot check); engine paused for %d min" % (_REFUSED_SECONDS // 60)
                    self._blocked_until[engine] = time.monotonic() + _BLOCK_SECONDS
                    return [], "BLOCKED by a robot check; engine paused for %d min" % (_BLOCK_SECONDS // 60)
                if not dismissed:
                    try:
                        dismissed = bool(self._window.evaluate_js(_DISMISS_CONSENT))
                    except Exception:
                        pass
                time.sleep(0.4)
            try:
                note = f"EMPTY url={str(self._window.get_current_url())[:90]!r} title={str(self._window.evaluate_js('document.title'))[:60]!r}"
            except Exception as error:
                note = f"EMPTY ({error})"
        return [], note
