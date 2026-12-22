"""Discogs database search (free; the user's own personal access token).

Discogs lists the styles of every release ("Tech House", "Melodic Techno", "Afro House"), which are exactly the club genres the app
uses. It is asked after Beatport and Apple Music, for tracks the shops do not carry (vinyl-only, old, small-label releases).
"""
import json
import re
import threading
import time
from collections import Counter
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .genre_names import canonical_genre, is_known_genre
from .models import SourceResult
from .query_builder import artist_names, artist_similarity, normalize_match_text, normalize_title_words, remix_parts, same_artist_name
from .source_keys import SourceKeys

_SEARCH_URL = "https://api.discogs.com/database/search"
_USER_AGENT = "THE-ROLL/2.0 +local-dj-library"
_ARTIST_NUMBER = re.compile(r"\s*\(\d+\)")  # Discogs tells namesakes apart as "Artist (2)"


class DiscogsProvider:
    MIN_INTERVAL = 1.1   # Discogs allows 60 authenticated requests a minute
    MAX_WAIT = 10.0

    def __init__(self, keys: SourceKeys | None = None, timeout: float = 8.0, fetch: Any | None = None) -> None:
        self.keys = keys or SourceKeys()
        self.timeout = timeout
        self._fetch = fetch or self._http
        self._lock = threading.Lock()
        self._next_request = 0.0
        self._paused_until = 0.0
        self._cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}

    @property
    def key_available(self) -> bool:
        return bool(self.keys.get("discogs"))

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        token = self.keys.get("discogs")
        if not token:
            return None
        title = str(track.get("title") or "").strip()
        if not title:
            return SourceResult(source="discogs", error="Нет названия трека для поиска в Discogs.")
        if not track.get("artist"):
            # without an artist any release with a track of that name answers ("Paris 1985" -> a Sting record): not asked
            return SourceResult(source="discogs", error="Без исполнителя Discogs не спрашивается: слишком много однофамильных треков.")
        remix = " ".join(remix_parts(track.get("mix_tags")))
        parameters = {"track": f"{title} {remix}".strip(), "type": "release", "per_page": 15}
        if track.get("artist"):
            parameters["artist"] = str(track["artist"])
        try:
            releases = self._search(parameters, token)
        except HTTPError as error:
            return SourceResult(source="discogs", error="Discogs вернул ошибку %s%s." % (error.code, " (проверь токен)" if error.code in (401, 403) else ""))
        except (URLError, TimeoutError, OSError, ValueError) as error:
            return SourceResult(source="discogs", error="Discogs недоступен: " + str(error)[:120])
        title_words = set(re.findall(r"\w+", normalize_title_words(title)))
        votes: Counter[str] = Counter()
        matched = []
        for release in releases:
            artist, _, release_title = str(release.get("title") or "").partition(" - ")
            artist = _ARTIST_NUMBER.sub("", artist)
            # a release only says which artist it is by: with two artists in the file both must be on it ("Hunter, Sarab" is not the
            # rock band "Hunter")
            names = artist_names(str(track.get("artist_full") or track.get("artist") or ""))
            if len(names) >= 2 and not all(any(same_artist_name(name, other) for other in artist_names(artist)) for name in names[:2]):
                continue
            if track.get("artist") and artist_similarity(track, {"artist": artist}) < 0.6:
                continue  # another artist's release that merely has a track of the same name ("Hunter" is not "Alfonzo Hunter")
            parts = remix_parts(track.get("mix_tags"))
            if parts and not any(part in normalize_match_text(release_title) for part in parts[:2]):
                continue  # the file is somebody's remix: the original's release (its style) is another version
            styles = [canonical_genre(style) for style in release.get("style") or [] if is_known_genre(style)]
            if not styles:
                continue
            # a single named after the track speaks for it more than a compilation that contains it
            weight = 2 if title_words and title_words <= set(re.findall(r"\w+", normalize_title_words(release_title))) else 1
            for style in dict.fromkeys(styles):
                votes[style] += weight
            matched.append({"artist": artist, "release": release_title, "styles": styles, "year": release.get("year"), "url": release.get("uri")})
            if len(matched) >= 6:
                break
        if not votes:
            return SourceResult(source="discogs", error="В Discogs не нашлось релиза этого трека со стилем.")
        ranked = votes.most_common()
        total = sum(votes.values())
        top, top_votes = ranked[0]
        share = top_votes / total
        single = any(item["styles"][0] == top and normalize_title_words(title) in normalize_title_words(item["release"]) for item in matched)
        match = 0.78 if single else 0.72
        return SourceResult(
            source="discogs",
            genre=top,
            genres=[name for name, _ in ranked[:3]],
            genre_candidates=[{"genre": name, "score": round(count / total, 3), "votes": count, "family": ""} for name, count in ranked[:5]],
            confidence=min(0.9, 0.5 + share * 0.4),
            match_score=match,
            metadata={"matched_artist": matched[0]["artist"], "matched_title": matched[0]["release"], "url": "https://www.discogs.com" + str(matched[0]["url"] or ""), "released": str(matched[0]["year"] or "")},
        )

    def _search(self, parameters: dict[str, Any], token: str) -> list[dict[str, Any]]:
        key = json.dumps(parameters, sort_keys=True).casefold()
        with self._lock:
            cached = self._cache.get(key)
            if cached and time.monotonic() - cached[0] < 1800:
                return cached[1]
            now = time.monotonic()
            if now < self._paused_until:
                raise TimeoutError("Discogs попросил подождать; источник на паузе минуту.")
            wait = self._next_request - now
            if wait > self.MAX_WAIT:
                raise TimeoutError("Слишком много запросов к Discogs в очереди.")
            self._next_request = max(now, self._next_request) + self.MIN_INTERVAL
        if wait > 0:
            time.sleep(wait)
        try:
            payload = self._fetch(_SEARCH_URL + "?" + urlencode(parameters), token)
        except HTTPError as error:
            if error.code == 429:
                with self._lock:
                    self._paused_until = time.monotonic() + 60
            raise
        records = [item for item in (payload.get("results") or []) if isinstance(item, dict)]
        with self._lock:
            if len(self._cache) >= 300:
                self._cache.pop(min(self._cache, key=lambda name: self._cache[name][0]), None)
            self._cache[key] = (time.monotonic(), records)
        return records

    def _http(self, url: str, token: str) -> dict[str, Any]:
        request = Request(url, headers={"User-Agent": _USER_AGENT, "Accept": "application/json", "Authorization": f"Discogs token={token}"})
        with urlopen(request, timeout=self.timeout) as response:  # noqa: S310 - fixed https endpoint
            return json.loads(response.read(2 * 1024 * 1024))
