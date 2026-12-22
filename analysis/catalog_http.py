"""What the newer catalogue sources (Traxsource, Bandcamp, Last.fm, TheAudioDB) share: one request at a time per site with an
unhurried random pause, answers kept on disk so a track is never asked about twice, and the app's own browser window for shops
that refuse plain requests."""
import json
import os
import random
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

_USER_AGENT = "THE-ROLL/2.0 local DJ library (metadata lookup)"


class Pacer:
    """One request at a time, MIN_GAP plus a random part (3.5-8 s by default) apart. A track waits at most MAX_WAIT for its turn;
    beyond that it goes on without this source rather than holding the analysis up."""

    def __init__(self, min_gap: float = 3.5, jitter: float = 4.5, max_wait: float = 40.0) -> None:
        self.min_gap, self.jitter, self.max_wait = min_gap, jitter, max_wait
        self._lock = threading.Lock()
        self._next = 0.0
        self.paused_until = 0.0

    def turn(self) -> None:
        with self._lock:
            now = time.monotonic()
            if now < self.paused_until:
                raise TimeoutError("The site asked to slow down; the source is paused for a while.")
            wait = self._next - now
            if wait > self.max_wait:
                raise TimeoutError("Too many searches are waiting for this site.")
            self._next = max(now, self._next) + self.min_gap + random.uniform(0.0, self.jitter)
        if wait > 0:
            time.sleep(wait)
            if time.monotonic() < self.paused_until:
                raise TimeoutError("Source paused while waiting")

    def pause(self, seconds: float) -> None:
        with self._lock:
            self.paused_until = max(self.paused_until, time.monotonic() + seconds)


def _cache_path() -> Path:
    override = os.getenv("THE_ROLL_SOURCE_CACHE")
    if override:
        return Path(override)
    root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return root / "THE ROLL" / "source-cache.sqlite"


class AnswerCache:
    """Answers of the outside sources by (source, question), kept for MAX_AGE in a small SQLite file."""
    MAX_AGE = 30 * 86400

    def __init__(self, path: str | Path | None = None) -> None:
        self.path = Path(path) if path else _cache_path()
        self._lock = threading.Lock()

    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=5)
        connection.execute("CREATE TABLE IF NOT EXISTS answers (source TEXT, question TEXT, saved REAL, answer TEXT, PRIMARY KEY (source, question))")
        return connection

    def get(self, source: str, question: str) -> Any:
        try:
            with self._lock:
                connection = self._connect()
                try:
                    row = connection.execute("SELECT saved, answer FROM answers WHERE source = ? AND question = ?", (source, question)).fetchone()
                finally:
                    connection.close()
        except (sqlite3.Error, OSError):
            return None
        if not row or time.time() - row[0] > self.MAX_AGE:
            return None
        try:
            return json.loads(row[1])
        except (TypeError, ValueError):
            return None

    def put(self, source: str, question: str, answer: Any) -> None:
        try:
            with self._lock:
                connection = self._connect()
                try:
                    with connection:
                        connection.execute("INSERT OR REPLACE INTO answers VALUES (?, ?, ?, ?)",
                                           (source, question, time.time(), json.dumps(answer, ensure_ascii=False)))
                finally:
                    connection.close()
        except (sqlite3.Error, OSError):
            pass  # a full or locked disk only costs a repeated question


CACHE = AnswerCache()


def question_key(*parts: Any) -> str:
    """Word order and case do not change a search."""
    return " ".join(sorted(re.findall(r"\w+", " ".join(str(part) for part in parts).casefold())))


def get_json(url: str, timeout: float = 10.0) -> Any:
    with urlopen(Request(url, headers={"Accept": "application/json", "User-Agent": _USER_AGENT}), timeout=timeout) as response:
        return json.loads(response.read(4 * 1024 * 1024))


def window_page(url: str) -> str | None:
    """The page as the app's own browser window gets it (a shop behind Cloudflare: the check passes by itself or is shown to the
    user). None without a window (tests, the server) or when the check was not passed."""
    from . import sources

    fetcher = sources.PAGE_FETCHER
    return fetcher(url) if fetcher is not None else None


def known_genres(tags: list[str]) -> list[str]:
    """Free-form tags ("afro house", "Afro House.", "tribal", "seen live") -> genres of the app's main list, most-cited first."""
    from .genre_names import canonical_genre, is_known_genre, main_list_genre

    found: list[str] = []
    for tag in tags:
        name = canonical_genre(str(tag).strip(" .,;#").strip())
        genre = main_list_genre(name) if is_known_genre(name) else None
        if genre and genre not in found:
            found.append(genre)
    from .consensus import _BROAD_GENRES
    from .query_builder import normalize_match_text

    # "electronic, house, afro house": the precise genre answers, the umbrella stays as a fallback (sorted() keeps the tag order)
    return sorted(found, key=lambda genre: normalize_match_text(genre) in _BROAD_GENRES)


# Persist successful matches only. Never store the original file path, fingerprint
# or key as the query. Keep mix/version, local verification hints and tasks distinct.
_match_locks = [threading.Lock() for _ in range(128)]


def cached_match(source, query, fetch, cache=None):
    import hashlib
    from .models import SourceResult
    if cache is None:
        cache = CACHE
    digest = hashlib.sha256(json.dumps(query, sort_keys=True, default=str).encode()).hexdigest()
    with _match_locks[int(digest[:4], 16) % len(_match_locks)]:
        bucket = "match1-" + source
        saved = cache.get(bucket, digest)
        if isinstance(saved, dict) and saved.get("source") == source and not saved.get("error"):
            try:
                return SourceResult(**saved)
            except TypeError:
                pass
        result = fetch()
        if (isinstance(result, SourceResult) and result.source == source and not result.error
                and (result.genre or result.bpm or result.key or result.metadata.get("identified_title"))):
            cache.put(bucket, digest, result.as_dict())
        return result
