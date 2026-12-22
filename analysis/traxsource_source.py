"""Traxsource search (no key): a DJ shop that sorts house music finely (Afro, Deep, Soulful, Jackin, Organic, UK Garage). Its card
names one genre per track, like Beatport's. Traxsource checks browsers (Cloudflare), so the page is read in the app's window."""
import html as html_text
import re
from typing import Any
from urllib.parse import urlencode

from .catalog_http import CACHE, Pacer, known_genres, question_key, window_page
from .models import SourceResult
from .query_builder import is_confident_match, track_match_score

_SEARCH_URL = "https://www.traxsource.com/search/tracks"
_HOME_URL = "https://www.traxsource.com/"
_ROW_START = re.compile(r'<div\b[^>]*\bclass="trk-row[\s"]')  # the live page puts data-trid="..." before the class
_CELL = '<div class="trk-cell {}">(.*?)</div>'
_TITLE_LINK = re.compile(r'<a[^>]*href="([^"]*/track/\d+[^"]*)"[^>]*>(.*?)</a>', re.S)
_SERVER_ERROR = re.compile(r"<title>[^<]*(?:\b5\d\d\b|bad gateway|service unavailable|gateway time-?out)", re.I)
_VERSION = re.compile(r'<span class="version">(.*?)(?:<span class="duration">|</span>)', re.S)


def _clean(value: str) -> str:
    return re.sub(r"\s+", " ", html_text.unescape(re.sub(r"<[^>]+>", " ", value or ""))).strip()


def _cell(row: str, name: str) -> str:
    found = re.search(_CELL.format(re.escape(name)), row, re.S)
    return found.group(1) if found else ""


def parse_results(page: str) -> list[dict[str, Any]]:
    page = page or ""
    starts = [found.start() for found in _ROW_START.finditer(page)]
    cards = []
    for index, start in enumerate(starts):
        row = page[start: starts[index + 1] if index + 1 < len(starts) else len(page)]
        title_cell = _cell(row, "title")
        link = _TITLE_LINK.search(title_cell)
        if not link:
            continue
        version = _VERSION.search(title_cell)
        key_bpm = [_clean(part) for part in re.split(r"<br\s*/?>", _cell(row, "key-bpm"))]
        bpm = next((float(part) for part in key_bpm if re.fullmatch(r"\d{2,3}(?:\.\d+)?", part)), None)
        href = link.group(1).split("?")[0]
        cards.append({
            "title": _clean(link.group(2)),
            "mix_name": _clean(version.group(1)) if version else "",
            "artist": ", ".join(_clean(name) for name in re.findall(r"<a[^>]*>(.*?)</a>", _cell(row, "artists"), re.S)),
            "genre": _clean(_cell(row, "genre")),
            "label": _clean(_cell(row, "label")),
            "key": next((part for part in key_bpm if part and not re.fullmatch(r"[\d.]+", part)), ""),
            "bpm": bpm,
            "released": _clean(_cell(row, "r-date")),
            "url": "https://www.traxsource.com" + href if href.startswith("/") else href,
        })
    return cards


def card_genres(genre: str) -> list[str]:
    """"Afro House" -> [Afro House]; a shared shelf "Nu Disco / Indie Dance" -> both, so the sound decides between them."""
    return known_genres([genre]) or known_genres([part.strip() for part in genre.split("/")])


class TraxsourceProvider:
    name = "traxsource"

    def __init__(self, fetch: Any | None = None) -> None:
        self._fetch = fetch or window_page
        self._pacer = Pacer()

    @property
    def key_available(self) -> bool:
        """Read only in the app's window: without one (the server alone, tests) it is not asked."""
        from . import sources

        return self._fetch is not window_page or sources.PAGE_FETCHER is not None

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        best = None
        for query in [str(item) for item in (track.get("queries") or []) if str(item).strip()][:2]:
            question = question_key(query)
            cards = CACHE.get(self.name, question)
            if cards is None:
                try:
                    self._pacer.turn()
                    url = _SEARCH_URL + "?" + urlencode({"term": query})
                    page = self._fetch(url)
                    if page is not None and _SERVER_ERROR.search(page):
                        # Traxsource answers a search opened "cold" with 502 until the browser has been on its front page (which
                        # starts the site's session): the front page once, then the search again
                        self._fetch(_HOME_URL)
                        page = self._fetch(url)
                except (TimeoutError, OSError) as error:
                    return SourceResult(source=self.name, error=f"Traxsource: {str(error)[:160]}")
                if page is None:
                    return SourceResult(source=self.name, error="Traxsource could not be read (no window or the check was not passed).")
                if _SERVER_ERROR.search(page):
                    # "502: Bad gateway": the shop is down, not "nothing found"; it rests a while instead of answering every track
                    self._pacer.pause(600)
                    return SourceResult(source=self.name, error="Traxsource is unavailable right now (server error); paused for 10 min.")
                cards = parse_results(page)
                if cards:  # nothing found may be a challenge or an error page: not remembered
                    CACHE.put(self.name, question, cards)
            for card in cards:
                score = track_match_score(track, card)
                if card["genre"] and score >= 0.6 and is_confident_match(track, card) and (best is None or score > best[0]):
                    best = (score, card)
            if best and best[0] >= 0.8:
                break
        genres = card_genres(best[1]["genre"]) if best else []
        if not genres:
            return SourceResult(source=self.name, error="No sufficiently close Traxsource match was found.")
        score, card = best
        return SourceResult(source=self.name, genre=genres[0], genres=genres, bpm=card["bpm"], confidence=min(1.0, 0.55 + score * 0.4),
                            match_score=round(score, 3),
                            metadata={"matched_title": card["title"], "matched_mix": card["mix_name"], "matched_artist": card["artist"],
                                      "url": card["url"], "label": card["label"], "released": card["released"], "shop_genre": card["genre"]})
