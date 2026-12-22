"""Opens pages a web search found and reads the genre they state about the track.

SoundCloud: the uploader (the artist or the label) picks the genre of every track, and the track page carries it in its data. It is
author-written, so only a genre of the app's own list counts, and only when the page really is this track (same artist and title).
No account, key or AI is needed: the page is read the way a browser would load it.
"""
import json
import re
import threading
import time
from typing import Any
from urllib.request import Request, urlopen

from .genre_names import canonical_genre, is_known_genre, main_list_genre
from .models import SourceResult
from .query_builder import SmartQueryBuilder, is_confident_match, normalize_match_text, track_match_score

_SC_TRACK = re.compile(r"^https?://(?:www\.|m\.)?soundcloud\.com/([^/?#\s]+)/([^/?#\s]+)/?(?:[?#].*)?$", re.I)
_SC_NOT_A_TRACK_USER = {"discover", "search", "tags", "charts", "stations", "you", "pages", "upload", "signin", "mobile", "terms-of-use"}
_SC_NOT_A_TRACK_SLUG = {"sets", "likes", "tracks", "reposts", "albums", "popular-tracks", "followers", "following", "comments"}
_HYDRATION = re.compile(r"window\.__sc_hydration\s*=\s*(\[.*?\]);\s*</script>", re.S)
_TAG = re.compile(r'"([^"]+)"|(\S+)')
# Words uploaders put in the genre field that are not a genre of a track
_NOT_A_GENRE = {"electronic", "dance", "edm", "house", "techno", "music", "other", "remix", "deep", "dj", "mix", "club", "electronica", "dance edm"}
_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"


def soundcloud_links(pages: list[dict[str, str]] | None) -> list[str]:
    links = []
    for page in pages or []:
        url = str(page.get("url") or "").strip()
        found = _SC_TRACK.match(url)
        if not found or found.group(1).lower() in _SC_NOT_A_TRACK_USER or found.group(2).lower() in _SC_NOT_A_TRACK_SLUG:
            continue
        clean = f"https://soundcloud.com/{found.group(1)}/{found.group(2)}"
        if clean not in links:
            links.append(clean)
    return links


_TRACKLISTS_TRACK = re.compile(r"^https?://(?:www\.)?1001tracklists\.com/track/[^/?#]+/[^/?#]+", re.I)


def tracklists_links(pages: list[dict[str, str]] | None) -> list[str]:
    """1001Tracklists track pages among search results: they state the genre of the track ("A Tech House track released on HELIX.")."""
    return list(dict.fromkeys(str(page.get("url") or "") for page in pages or [] if _TRACKLISTS_TRACK.match(str(page.get("url") or ""))))


def page_summary(html: str | None) -> str:
    """What a page says about itself in its head: the description and a schema.org genre, read like a search snippet."""
    from html import unescape

    # 1001Tracklists' Beatport tab is the store's player: its track number leads to the Beatport card, which the engine opens and reads
    beatport = re.findall(r"embed\.beatport\.com/\?id=(\d{3,12})&(?:amp;)?type=track", html or "")
    parts = [f"Beatport: https://www.beatport.com/track/-/{track_id}" for track_id in dict.fromkeys(beatport)][:3]
    for tag in re.findall(r"<meta\b[^>]*>", html or "", re.I):
        kind = re.search(r'\b(?:name|property|itemprop)\s*=\s*"([^"]+)"', tag, re.I)
        content = re.search(r'\bcontent\s*=\s*"([^"]*)"', tag, re.I)
        if not kind or not content or not content.group(1).strip():
            continue
        name, text = kind.group(1).lower(), " ".join(unescape(content.group(1)).split())
        if name == "genre":
            parts.append(f"Genre: {text}.")
        elif name in ("description", "og:description"):
            parts.append(text)
    # 1001Tracklists: the track's own line ("A Tech House track released on HELIX."), else the styles of the DJ sets that played it -
    # a hint, not a label: most-played style first
    parts += [" ".join(unescape(found).split()) for found in re.findall(r"\bAn?\s+[^.<>]{2,50}\btrack released on [^.<>]{1,80}\.", html or "")]
    styles: dict[str, int] = {}
    for found in re.findall(r'title="musicstyle\(s\)">(?:<i[^>]*></i>)?([^<]{2,120})<', html or ""):
        for style in unescape(found).split(","):
            if style.strip():
                styles[style.strip()] = styles.get(style.strip(), 0) + 1
    top = max(styles.values(), default=0)
    if top >= 2:  # one set says little; a tie names every leader
        parts.append("Played in DJ sets of " + ", ".join(style for style, count in styles.items() if count == top) + ".")
    return " ".join(dict.fromkeys(parts))[:900]


def _usable_genre(value: Any) -> str | None:
    """A genre of the app's list, not an umbrella word; "Afro-House", "afrohouse" and "Afro House" are one genre."""
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if not text or normalize_match_text(text) in {normalize_match_text(word) for word in _NOT_A_GENRE}:
        return None
    genre = canonical_genre(text)
    return genre if is_known_genre(genre) and normalize_match_text(genre) not in {normalize_match_text(word) for word in _NOT_A_GENRE} else None


class PageReader:
    MIN_INTERVAL = 1.0  # seconds between page loads: an ordinary visitor's pace

    def __init__(self, timeout: float = 8.0) -> None:
        self.timeout = timeout
        self._lock = threading.Lock()
        self._next = 0.0
        self._cache: dict[str, tuple[float, str]] = {}

    def soundcloud(self, track: dict[str, Any], pages: list[dict[str, str]] | None) -> SourceResult | None:
        """The genre the uploader gave the track on SoundCloud; None when no page of this track was found."""
        best = None
        for url in soundcloud_links(pages)[:3]:
            try:
                sound = self._sound(url)
            except Exception:
                continue
            if not sound:
                continue
            card = self._card(sound)
            if not card["title"]:
                continue
            score = track_match_score(track, card)
            if score < 0.6 or not is_confident_match(track, card):
                continue
            genre = _usable_genre(sound.get("genre"))
            source_field = "genre"
            if genre is None:
                # no usable genre field: a genre among the tags ("afrohouse", "\"Melodic House\"") is the uploader's word too
                for quoted, plain in _TAG.findall(str(sound.get("tag_list") or "")):
                    genre = _usable_genre(quoted or plain)
                    if genre:
                        source_field = "tags"
                        break
            if genre and (best is None or score > best[0]):
                best = (score, genre, source_field, card, url)
        if best is None:
            return None
        score, genre, source_field, card, url = best
        main = main_list_genre(genre) or genre
        return SourceResult(
            source="soundcloud", genre=main, genres=[main],
            genre_candidates=[{"genre": main, "score": 0.62 if source_field == "genre" else 0.5, "votes": 1, "family": ""}],
            confidence=0.62 if source_field == "genre" else 0.5, match_score=round(score, 3),
            metadata={"url": url, "matched_artist": card["artist"], "matched_title": card["title"], "matched_mix": card["mix_name"],
                      "genre_from": source_field, "uploader_genre": genre},
        )

    @staticmethod
    def _card(sound: dict[str, Any]) -> dict[str, str]:
        """SoundCloud titles are written like file names ("Voodoochild - Izindaba (Original Mix)", uploaded by the label): they are
        read with the same parser; without an artist in the title, the credited artist or the uploader is the artist."""
        parsed = SmartQueryBuilder.parse_filename(str(sound.get("title") or ""))
        publisher = sound.get("publisher_metadata") if isinstance(sound.get("publisher_metadata"), dict) else {}
        user = sound.get("user") if isinstance(sound.get("user"), dict) else {}
        artist = parsed.get("artist_full") or str(publisher.get("artist") or "") or str(user.get("username") or "")
        return {"artist": artist, "title": parsed.get("title") or "", "mix_name": " ".join(parsed.get("mix_tags") or [])}

    def _sound(self, url: str) -> dict[str, Any] | None:
        found = _HYDRATION.search(self._fetch(url))
        if not found:
            return None
        for item in json.loads(found.group(1)):
            if isinstance(item, dict) and item.get("hydratable") == "sound" and isinstance(item.get("data"), dict):
                return item["data"]
        return None

    def _fetch(self, url: str) -> str:
        with self._lock:
            cached = self._cache.get(url)
            if cached and time.monotonic() - cached[0] < 1800:
                return cached[1]
            wait = self._next - time.monotonic()
            self._next = max(time.monotonic(), self._next) + self.MIN_INTERVAL
        if wait > 0:
            time.sleep(wait)
        request = Request(url, headers={"Accept": "text/html", "User-Agent": _USER_AGENT, "Accept-Language": "en"})
        with urlopen(request, timeout=self.timeout) as response:
            html = response.read(3 * 1024 * 1024).decode("utf-8", errors="replace")
        with self._lock:
            if len(self._cache) >= 200:
                self._cache.pop(min(self._cache, key=lambda key: self._cache[key][0]), None)
            self._cache[url] = (time.monotonic(), html)
        return html
