"""Last.fm tags (free; the user's own API key). Listeners tag tracks with styles ("afro house", "melodic techno"); the most-used tag
that is a genre of the app's list is the answer. A track nobody tagged yet falls back to the artist's tags: a weaker hint."""
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode

from .catalog_http import CACHE, Pacer, get_json, known_genres, question_key
from .models import SourceResult
from .query_builder import remix_parts
from .source_keys import SourceKeys

_API = "https://ws.audioscrobbler.com/2.0/"


class LastFmProvider:
    name = "lastfm"

    def __init__(self, keys: SourceKeys | None = None, fetch: Any | None = None) -> None:
        self.keys = keys or SourceKeys()
        self._fetch = fetch or get_json
        self._pacer = Pacer(min_gap=0.3, jitter=0.4, max_wait=15.0)  # an official API: five requests a second are allowed

    @property
    def key_available(self) -> bool:
        return bool(self.keys.get("lastfm"))

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        key = self.keys.get("lastfm")
        # the whole credit: "Earth, Wind & Fire", not its first name "Earth" (a drone-doom band: "Ambient" on a TUCCI house remix)
        artist, title = str(track.get("artist_full") or track.get("artist") or "").strip(), str(track.get("title") or "").strip()
        if not key or not artist or not title:
            return None
        # Last.fm merges every version under the plain title: for somebody's remix / edit its tags are the original's ("Funk" for
        # TUCCI's house remix of "September"), and so are the artist's
        if remix_parts(track.get("mix_tags")) or track.get("version_guesses"):
            return SourceResult(source=self.name, error="Last.fm tags the original song, not this remix or edit.")
        try:
            tags = self._tags({"method": "track.gettoptags", "artist": artist, "track": title}, key)
            match = 0.75
            if not tags:
                tags = self._tags({"method": "artist.gettoptags", "artist": artist}, key)
                match = 0.6  # the artist's usual style: a hint, not the track's own genre
        except HTTPError as error:
            return SourceResult(source=self.name, error=f"Last.fm: HTTP {error.code}")
        except (URLError, TimeoutError, OSError, ValueError) as error:
            return SourceResult(source=self.name, error=f"Last.fm failed: {str(error)[:160]}")
        genres = known_genres(tags)
        if not genres:
            return SourceResult(source=self.name, error="Last.fm has no genre tags for this track.")
        return SourceResult(source=self.name, genre=genres[0], genres=genres[:3], confidence=0.5, match_score=match,
                            metadata={"tags": tags[:10], "by": "track" if match > 0.7 else "artist", "url": f"https://www.last.fm/music/{artist}"})

    def _tags(self, parameters: dict[str, str], key: str) -> list[str]:
        question = question_key(parameters["method"], parameters.get("artist"), parameters.get("track", ""))
        cached = CACHE.get(self.name, question)
        if cached is not None:
            return cached
        self._pacer.turn()
        payload = self._fetch(_API + "?" + urlencode({**parameters, "api_key": key, "format": "json", "autocorrect": 1}))
        if isinstance(payload, dict) and payload.get("error"):
            raise ValueError(f"Last.fm: {payload.get('message') or payload['error']}")  # a bad key is not "no tags": nothing is cached
        rows = (payload.get("toptags") or {}).get("tag") or [] if isinstance(payload, dict) else []
        # tags used by a handful of listeners only are noise ("seen live", a username)
        tags = [str(row.get("name") or "") for row in rows if isinstance(row, dict) and int(row.get("count") or 0) >= 5][:20]
        CACHE.put(self.name, question, tags)
        return tags
