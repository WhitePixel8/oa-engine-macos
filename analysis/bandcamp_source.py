"""Bandcamp search (no key): labels and artists tag their own releases ("afro house", "melodic techno"), which is often the only
catalogue that has an unsigned promo or a self-released edit. Bandcamp checks browsers, so the page is read in the app's window."""
import html as html_text
import re
from typing import Any
from urllib.parse import urlencode

from .catalog_http import CACHE, Pacer, known_genres, question_key, window_page
from .models import SourceResult
from .query_builder import is_confident_match, track_match_score

_SEARCH_URL = "https://bandcamp.com/search"
_RESULT = re.compile(r'<li class="searchresult[^"]*"(.*?)</li>', re.S)
_HEADING = re.compile(r'<div class="heading">\s*<a[^>]*>(.*?)</a>', re.S)
_SUBHEAD = re.compile(r'<div class="subhead">(.*?)</div>', re.S)
_TAGS = re.compile(r'<div class="tags[^"]*"[^>]*>\s*tags:(.*?)</div>', re.S)
_URL = re.compile(r'<div class="itemurl">\s*<a[^>]*>(.*?)</a>', re.S)
_TRACK_ITEM = re.compile(r'<div class="itemtype">\s*TRACK\s*</div>', re.I)
_VERSION = re.compile(r"\s*[\(\[]([^)\]]*)[\)\]]\s*$")


def _clean(value: str) -> str:
    return re.sub(r"\s+", " ", html_text.unescape(re.sub(r"<[^>]+>", " ", value))).strip()


def parse_results(page: str) -> list[dict[str, Any]]:
    cards = []
    for block in _RESULT.findall(page or ""):
        heading = _HEADING.search(block)
        if not heading or not _TRACK_ITEM.search(block):
            continue
        name = _clean(heading.group(1))
        subhead = _clean(_SUBHEAD.search(block).group(1)) if _SUBHEAD.search(block) else ""
        by = re.search(r"\bby (.+)$", subhead)
        artist = by.group(1).strip() if by else ""
        # uploads often name the track "Artist - Title (Mix)"
        if " - " in name:
            artist, name = (part.strip() for part in name.split(" - ", 1))
        version = _VERSION.search(name)
        tags = _TAGS.search(block)
        cards.append({
            "title": name[: version.start()].strip() if version else name,
            "mix_name": version.group(1).strip() if version else "",
            "artist": artist,
            "tags": [tag.strip() for tag in _clean(tags.group(1)).split(",") if tag.strip()] if tags else [],
            "url": _clean(_URL.search(block).group(1))[:300] if _URL.search(block) else "",
        })
    return cards


class BandcampProvider:
    name = "bandcamp"

    def __init__(self, fetch: Any | None = None) -> None:
        self._fetch = fetch or window_page
        self._pacer = Pacer()

    @property
    def key_available(self) -> bool:
        """Bandcamp is read only in the app's window: without one (the server alone, tests) it is not asked."""
        from . import sources

        return self._fetch is not window_page or sources.PAGE_FETCHER is not None

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        query = next((str(item) for item in (track.get("queries") or []) if str(item).strip()), "")
        if not query:
            return None
        question = question_key(query)
        cards = CACHE.get(self.name, question)
        if cards is None:
            try:
                self._pacer.turn()
                page = self._fetch(_SEARCH_URL + "?" + urlencode({"q": query, "item_type": "t"}))
            except (TimeoutError, OSError) as error:
                return SourceResult(source=self.name, error=f"Bandcamp: {str(error)[:160]}")
            if page is None:
                return SourceResult(source=self.name, error="Bandcamp could not be read (no window or the check was not passed).")
            cards = parse_results(page)
            if cards:  # nothing found may be a challenge or an error page: not remembered, the next track asks again
                CACHE.put(self.name, question, cards)
        best = None
        for card in cards:
            score = track_match_score(track, card)
            if card["tags"] and score >= 0.6 and is_confident_match(track, card) and (best is None or score > best[0]):
                best = (score, card)
        genres = known_genres(best[1]["tags"]) if best else []
        if not genres:
            return SourceResult(source=self.name, error="No tagged Bandcamp release of this track was found.")
        card = best[1]
        return SourceResult(source=self.name, genre=genres[0], genres=genres[:3], confidence=0.5, match_score=round(best[0], 3),
                            metadata={"matched_title": card["title"], "matched_mix": card["mix_name"], "matched_artist": card["artist"],
                                      "url": card["url"], "tags": card["tags"][:10]})
