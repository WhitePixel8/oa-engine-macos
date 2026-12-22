"""Apple Music catalogue (the public iTunes Search API: free, no key, no account).

It lists a genre for every track ("Afro House", "Tech House", "Amapiano", ...), so it is the second shop asked when Beatport does not
carry the track. Apple allows roughly 20 searches a minute: requests are spaced, answers are remembered, and a refusal pauses the source.
"""
import json
import re
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .models import SourceResult
from .query_builder import is_confident_match, track_match_score

_VERSION_BRACKET = re.compile(r"\s*[\(\[]([^)\]]*\b(?:mix|edit|version|remix|rework|bootleg|dub|instrumental|vip)\b[^)\]]*)[\)\]]\s*$", re.I)


class AppleMusicProvider:
    SEARCH_URL = "https://itunes.apple.com/search"
    MIN_INTERVAL = 3.1   # seconds between requests: Apple refuses clients that ask more than about 20 times a minute
    MAX_WAIT = 12.0      # a track never waits longer than this in the queue; it simply goes on without this source

    def __init__(self, timeout: float = 8.0, max_queries: int = 2) -> None:
        self.timeout = timeout
        self.max_queries = max_queries
        self._lock = threading.Lock()
        self._next_request = 0.0
        self._paused_until = 0.0
        self._cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        best = None
        last_error = None
        for query in (track.get("queries") or [])[: self.max_queries]:
            if not str(query).strip():
                continue
            try:
                records = self._search(str(query))
            except HTTPError as error:
                last_error = f"HTTP {error.code}"
                break
            except (URLError, TimeoutError, OSError, ValueError) as error:
                last_error = str(error)[:160]
                continue
            for item in records:
                score = track_match_score(track, item)
                if score >= 0.6 and is_confident_match(track, item) and (best is None or score > best[0]):
                    best = (score, item)
            if best and best[0] >= 0.8:
                break
        if best is None:
            return SourceResult(source="apple", error=f"Apple Music search failed: {last_error}" if last_error else "No sufficiently close Apple Music match was found.")
        score, item = best
        return SourceResult(
            source="apple",
            genre=item["genre"] or None,
            genres=[item["genre"]] if item["genre"] else [],
            confidence=min(1.0, 0.5 + score * 0.4),
            match_score=score,
            metadata={"matched_title": item["title"], "matched_mix": item["mix_name"], "matched_artist": item["artist"], "url": item["url"], "released": item["released"]},
        )

    def _search(self, query: str) -> list[dict[str, Any]]:
        key = " ".join(sorted(re.findall(r"\w+", query.casefold())))  # word order does not change a search
        with self._lock:
            cached = self._cache.get(key)
            if cached and time.monotonic() - cached[0] < 1800:
                return cached[1]
            now = time.monotonic()
            if now < self._paused_until:
                raise TimeoutError("Apple Music asked to slow down; the source is paused for a minute.")
            wait = self._next_request - now
            if wait > self.MAX_WAIT:
                raise TimeoutError("Too many Apple Music searches are waiting.")
            self._next_request = max(now, self._next_request) + self.MIN_INTERVAL
        if wait > 0:
            time.sleep(wait)
        url = self.SEARCH_URL + "?" + urlencode({"term": query, "media": "music", "entity": "song", "limit": 15})
        try:
            with urlopen(Request(url, headers={"Accept": "application/json", "User-Agent": "THE-ROLL local DJ library (metadata lookup)"}), timeout=self.timeout) as response:
                payload = json.loads(response.read(2 * 1024 * 1024))
        except HTTPError as error:
            if error.code in (403, 429):
                with self._lock:
                    self._paused_until = time.monotonic() + 60
            raise
        records = [self._record(item) for item in (payload.get("results") or []) if isinstance(item, dict) and item.get("trackName")]
        with self._lock:
            if len(self._cache) >= 300:
                self._cache.pop(min(self._cache, key=lambda name: self._cache[name][0]), None)
            self._cache[key] = (time.monotonic(), records)
        return records

    @staticmethod
    def _record(item: dict[str, Any]) -> dict[str, Any]:
        name = str(item.get("trackName") or "").strip()
        version = _VERSION_BRACKET.search(name)  # "Missing You (Extended Mix)" -> the title and its version, like a Beatport card
        return {
            "title": name[: version.start()].strip() if version else name,
            "mix_name": version.group(1).strip() if version else "",
            "artist": str(item.get("artistName") or "").strip(),
            "genre": str(item.get("primaryGenreName") or "").strip(),
            "url": str(item.get("trackViewUrl") or "")[:300],
            "released": str(item.get("releaseDate") or "")[:10],
        }
