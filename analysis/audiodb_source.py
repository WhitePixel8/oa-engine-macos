"""TheAudioDB (free public key): genre and style of a track by artist and title. Mostly broad ("House", "Electronic"), so its answer
is a weak hint; a style of the app's list counts like a small catalogue."""
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode

from .catalog_http import CACHE, Pacer, get_json, known_genres, question_key
from .models import SourceResult
from .query_builder import is_confident_match, track_match_score

_API = "https://www.theaudiodb.com/api/v1/json/123/searchtrack.php"  # "123": the free key TheAudioDB publishes for everyone


class AudioDbProvider:
    name = "audiodb"

    def __init__(self, fetch: Any | None = None) -> None:
        self._fetch = fetch or get_json
        self._pacer = Pacer(min_gap=2.0, jitter=1.0, max_wait=15.0)  # the free key allows about 30 requests a minute

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        artist, title = str(track.get("artist") or "").strip(), str(track.get("title") or "").strip()
        if not artist or not title:
            return None
        question = question_key(artist, "|", title)
        rows = CACHE.get(self.name, question)
        if rows is None:
            try:
                self._pacer.turn()
                payload = self._fetch(_API + "?" + urlencode({"s": artist, "t": title}))
            except HTTPError as error:
                if error.code == 404:
                    payload = {}  # TheAudioDB answers "not found" with 404
                else:
                    return SourceResult(source=self.name, error=f"TheAudioDB: HTTP {error.code}")
            except (URLError, TimeoutError, OSError, ValueError) as error:
                return SourceResult(source=self.name, error=f"TheAudioDB failed: {str(error)[:160]}")
            rows = [{"title": str(row.get("strTrack") or ""), "artist": str(row.get("strArtist") or ""),
                     "tags": [str(row.get("strStyle") or ""), str(row.get("strGenre") or "")]}
                    for row in ((payload or {}).get("track") or []) if isinstance(row, dict)]
            CACHE.put(self.name, question, rows)
        best = None
        for row in rows:
            item = {"title": row["title"], "artist": row["artist"], "mix_name": ""}
            score = track_match_score(track, item)
            if score >= 0.6 and is_confident_match(track, item) and (best is None or score > best[0]):
                best = (score, row)
        genres = known_genres(best[1]["tags"]) if best else []
        if not genres:
            return SourceResult(source=self.name, error="TheAudioDB has no genre for this track.")
        return SourceResult(source=self.name, genre=genres[0], genres=genres, confidence=0.45, match_score=round(best[0], 3),
                            metadata={"matched_title": best[1]["title"], "matched_artist": best[1]["artist"], "matched_mix": ""})
