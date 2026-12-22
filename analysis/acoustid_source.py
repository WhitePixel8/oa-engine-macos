"""AcoustID + MusicBrainz: recognise a track by its sound, then read the genres people have tagged it with.

Only the audio fingerprint and the duration are sent to AcoustID (never the audio itself); MusicBrainz is asked about
the recording id that AcoustID returns. Both services are free; AcoustID needs the user's own key.
"""
import json
import threading
import time
from typing import Any, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .genre_names import canonical_genre, is_known_genre
from .models import SourceResult
from .source_keys import SourceKeys

_LOOKUP_URL = "https://api.acoustid.org/v2/lookup"
_RECORDING_URL = "https://musicbrainz.org/ws/2/recording/"
_USER_AGENT = "THE-ROLL/2.0 (local DJ library; https://acoustid.org)"
_MIN_SCORE = 0.8  # below this the fingerprint match is a guess, so neither the names nor the genres are used
_MUSICBRAINZ_PAUSE = 1.1  # MusicBrainz allows about one request per second
_musicbrainz_lock = threading.Lock()
_last_musicbrainz_request = 0.0
# Too generic to tell one club genre from another.
_IGNORED = {"electronic", "electronica", "dance", "pop"}


def _fetch(url: str, data: bytes | None = None, timeout: float = 8.0) -> bytes:
    request = Request(url, data=data, headers={"User-Agent": _USER_AGENT, "Accept": "application/json"})
    with urlopen(request, timeout=timeout) as response:  # noqa: S310 - fixed https endpoints
        return response.read(2_000_000)


class AcoustIdProvider:
    def __init__(self, keys: SourceKeys | None = None, fetch: Callable[..., bytes] | None = None, timeout: float = 8.0) -> None:
        self.keys = keys or SourceKeys()
        self._fetch = fetch or _fetch
        self.timeout = timeout

    @property
    def key_available(self) -> bool:
        return bool(self.keys.get("acoustid"))

    def lookup(self, fingerprint: str, duration: int) -> SourceResult:
        if self._fetch is _fetch and self.key_available and fingerprint and duration > 0:
            from .catalog_http import cached_match
            return cached_match("acoustid", [fingerprint, duration], lambda: self._lookup(fingerprint, duration))
        return self._lookup(fingerprint, duration)

    def _lookup(self, fingerprint, duration):
        key = self.keys.get("acoustid")
        if not key:
            return SourceResult(source="acoustid", error="Ключ AcoustID не указан: вставь его в окне «Источники».")
        if not fingerprint or duration <= 0:
            return SourceResult(source="acoustid", error="Нет звукового отпечатка трека.")
        try:
            body = urlencode({"client": key, "meta": "recordings", "duration": int(duration), "fingerprint": fingerprint, "format": "json"}).encode()
            reply = json.loads(self._fetch(_LOOKUP_URL, body, self.timeout))
        except HTTPError as error:
            return SourceResult(source="acoustid", error="AcoustID вернул ошибку %s%s." % (error.code, " (проверь ключ)" if error.code in (400, 401, 403) else ""))
        except (URLError, TimeoutError, OSError, ValueError) as error:
            return SourceResult(source="acoustid", error="AcoustID недоступен: " + str(error)[:120])
        if reply.get("status") != "ok":
            return SourceResult(source="acoustid", error="AcoustID не принял запрос: " + str((reply.get("error") or {}).get("message", ""))[:120])
        match = max((item for item in reply.get("results", []) if item.get("recordings")), key=lambda item: item.get("score", 0), default=None)
        if not match or float(match.get("score") or 0) < _MIN_SCORE:
            return SourceResult(source="acoustid", error="AcoustID не узнал этот трек.")
        recording = next((item for item in match["recordings"] if item.get("title")), None)
        if recording is None:
            return SourceResult(source="acoustid", error="AcoustID узнал запись, но без названия.")
        artists = ", ".join(artist.get("name", "") for artist in recording.get("artists", []) if artist.get("name"))
        score = float(match["score"])
        candidates = self._genres(str(recording.get("id") or ""))
        top = candidates[0]["genre"] if candidates else None
        return SourceResult(
            source="acoustid",
            genre=top,
            genres=[item["genre"] for item in candidates[:4]],
            genre_candidates=candidates,
            confidence=min(0.8, 0.45 + score * 0.35) if top else 0.4,
            match_score=score,
            metadata={
                "identified_artist": artists,
                "identified_title": str(recording.get("title") or ""),
                "recording_id": str(recording.get("id") or ""),
                "url": "https://musicbrainz.org/recording/" + str(recording.get("id") or ""),
                "acoustid_score": round(score, 3),
            },
        )

    def _genres(self, recording_id: str) -> list[dict[str, Any]]:
        """MusicBrainz genres/tags of the recording, kept only when they are genres this app knows."""
        global _last_musicbrainz_request
        if not recording_id:
            return []
        with _musicbrainz_lock:
            wait = _MUSICBRAINZ_PAUSE - (time.monotonic() - _last_musicbrainz_request)
            if wait > 0:
                time.sleep(wait)
            try:
                document = json.loads(self._fetch(_RECORDING_URL + recording_id + "?" + urlencode({"inc": "genres+tags", "fmt": "json"}), None, self.timeout))
            except (HTTPError, URLError, TimeoutError, OSError, ValueError):
                return []
            finally:
                _last_musicbrainz_request = time.monotonic()
        counts: dict[str, int] = {}
        for bucket, weight in (("genres", 2), ("tags", 1)):  # curated genres count double
            for item in document.get(bucket, []) or []:
                name = canonical_genre(str(item.get("name") or "").strip())
                if name and is_known_genre(name) and name.casefold() not in _IGNORED:
                    counts[name] = counts.get(name, 0) + max(1, int(item.get("count") or 1)) * weight
        ranked = sorted(counts.items(), key=lambda pair: pair[1], reverse=True)[:6]
        # Heuristic scores: one tag is a weak hint, several agreeing taggers are a real signal.
        return [{"genre": name, "score": round(min(0.85, 0.35 + 0.1 * count), 3), "votes": min(12, count), "family": ""} for name, count in ranked]
