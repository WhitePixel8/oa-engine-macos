import json
import math
import os
import re
import threading
import time
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, unquote, urlsplit
from urllib.request import Request, urlopen

from .models import SourceResult
from .query_builder import artist_names, normalize_match_text, version_artists


_GENRE_RULES = (
    ("Afro House", ("Afro House", "AfroHouse"), "House"),
    ("Afro Tech", ("Afro Tech", "AfroTech"), "House"),
    ("Amapiano", ("Amapiano",), "African"),
    ("Bass House", ("Bass House", "BassHouse"), "House"),
    ("Deep House", ("Deep House", "DeepHouse"), "House"),
    ("Disco House", ("Disco House", "DiscoHouse"), "Disco"),
    ("Funky House", ("Funky House", "FunkyHouse"), "House"),
    ("G-House", ("G-House", "Gangsta House"), "House"),
    ("Indie Dance", ("Indie Dance", "IndieDance"), "House"),
    ("Indie Tech", ("Indie Tech", "IndieTech"), "House"),
    ("Melodic House", ("Melodic House", "MelodicHouse"), "House"),
    ("Minimal House", ("Minimal House", "MinimalHouse"), "House"),
    ("Organic House", ("Organic House", "OrganicHouse"), "House"),
    ("Progressive House", ("Progressive House", "ProgressiveHouse"), "House"),
    ("Soulful House", ("Soulful House", "SoulfulHouse"), "House"),
    ("Tech House", ("Tech House", "TechHouse"), "House"),
    ("Tropical House", ("Tropical House", "TropicalHouse"), "House"),
    ("Detroit Techno", ("Detroit Techno", "DetroitTechno"), "Techno"),
    ("Dub Techno", ("Dub Techno", "DubTechno"), "Techno"),
    ("Hard Techno", ("Hard Techno", "HardTechno"), "Techno"),
    ("Hypnotic Techno", ("Hypnotic Techno", "HypnoticTechno"), "Techno"),
    ("Industrial Techno", ("Industrial Techno", "IndustrialTechno"), "Techno"),
    ("Melodic Techno", ("Melodic Techno", "MelodicTechno"), "Techno"),
    ("Minimal Techno", ("Minimal Techno", "MinimalTechno"), "Techno"),
    ("Peak Time Techno", ("Peak Time Techno", "PeakTimeTechno"), "Techno"),
    ("Progressive Trance", ("Progressive Trance", "ProgressiveTrance"), "Trance"),
    ("Psytrance", ("Psytrance", "Psy Trance"), "Trance"),
    ("Uplifting Trance", ("Uplifting Trance", "UpliftingTrance"), "Trance"),
    ("UK Garage", ("UK Garage", "UKG"), "UK Bass"),
    ("Speed Garage", ("Speed Garage", "SpeedGarage"), "UK Bass"),
    ("2-Step", ("2-Step", "2 Step"), "UK Bass"),
    ("Breakbeat", ("Breakbeat", "Breaks"), "Breaks"),
    ("Deep Dubstep", ("Deep Dubstep", "DeepDubstep"), "Bass"),
    ("Melodic Dubstep", ("Melodic Dubstep", "MelodicDubstep"), "Bass"),
    ("Drum and Bass", ("Drum and Bass", "Drum & Bass", "DnB", "D&B"), "Drum and Bass"),
    ("Liquid Funk", ("Liquid Funk", "Liquid DnB"), "Drum and Bass"),
    ("Neurofunk", ("Neurofunk",), "Drum and Bass"),
    ("Jungle", ("Jungle", "Ragga Jungle"), "Drum and Bass"),
    ("Eurodance", ("Eurodance", "Euro Dance"), "Euro and Disco"),
    ("Italo Disco", ("Italo Disco", "Italo-Disco"), "Euro and Disco"),
    ("Nu-Disco", ("Nu-Disco", "Nu Disco"), "Euro and Disco"),
    ("Afrobeats", ("Afrobeats", "Afro Beats"), "African"),
    ("Dancehall", ("Dancehall",), "Latin and Caribbean"),
    ("Reggaeton", ("Reggaeton",), "Latin and Caribbean"),
    ("Baile Funk", ("Baile Funk", "Funk Carioca"), "Latin and Caribbean"),
    ("Future Funk", ("Future Funk",), "Electronic"),
    ("Synthwave", ("Synthwave",), "Electronic"),
    ("Hyperpop", ("Hyperpop",), "Pop"),
    ("Drift Phonk", ("Drift Phonk", "DriftPhonk"), "Phonk"),
    ("Phonk House", ("Phonk House", "PhonkHouse"), "Phonk"),
    ("Trip-Hop", ("Trip-Hop", "Trip Hop"), "Downtempo"),
)

_FALLBACK_GENRE_RULES = _GENRE_RULES
_GENRE_ENTRY = re.compile(r'^\s*\[\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"(.*)$')
_GENRE_GROUP = re.compile(r'genreGroup\("([^"]+)"')
_GENRE_PARENT = re.compile(r'^\s*,\s*"((?:\\.|[^"\\])*)"')
_GENRE_ALIAS_ARRAY = re.compile(r'\[\s*((?:"(?:\\.|[^"\\])*"\s*,?\s*)+)\]')
_JS_STRING = re.compile(r'"((?:\\.|[^"\\])*)"')
_CUSTOM_GENRE_ALIASES = {
    "ukgarage": ("UKG",),
    "drumandbass": ("DnB", "D&B", "Drum n Bass"),
    "2stepgarage": ("2-Step",),
    "nu-disco": ("Nu Disco",),
}


def _decode_js_string(value: str) -> str:
    return value.replace(r"\"", '"').replace(r"\\", "\\")


def _load_genre_rules() -> tuple[tuple[str, tuple[str, ...], str], ...]:
    rules = list(_FALLBACK_GENRE_RULES)
    positions = {normalize_match_text(genre): index for index, (genre, _, _) in enumerate(rules)}
    source_candidates = (
        Path(__file__).resolve().parents[1] / "src" / "genre-taxonomy.js",
        Path(__file__).resolve().parents[2] / "src" / "genre-taxonomy.js",
    )
    taxonomy_text = next(
        (path.read_text(encoding="utf-8") for path in source_candidates if path.is_file()),
        "",
    )
    if not taxonomy_text:
        return tuple(rules)
    family = ""
    for line in taxonomy_text.splitlines():
        group = _GENRE_GROUP.search(line)
        if group:
            family = group.group(1).strip()
        entry = _GENRE_ENTRY.match(line)
        if not entry:
            continue
        genre = _decode_js_string(entry.group(1)).strip()
        tail = entry.group(3)
        parent = _GENRE_PARENT.match(tail)
        alias_array = _GENRE_ALIAS_ARRAY.search(tail)
        aliases = [_decode_js_string(value) for value in _JS_STRING.findall(alias_array.group(1))] if alias_array else []
        aliases.extend(_CUSTOM_GENRE_ALIASES.get(normalize_match_text(genre), ()))
        index = positions.get(normalize_match_text(genre))
        if index is None:
            positions[normalize_match_text(genre)] = len(rules)
            rules.append((genre, tuple(dict.fromkeys((genre, *aliases))), parent.group(1) if parent else family))
        else:
            existing_genre, existing_aliases, existing_family = rules[index]
            rules[index] = (
                existing_genre,
                tuple(dict.fromkeys((*existing_aliases, *aliases))),
                existing_family or (parent.group(1) if parent else family),
            )
    return tuple(rules)


_GENRE_RULES = _load_genre_rules()


def _phrase_pattern(value: str) -> re.Pattern[str]:
    tokens = re.findall(r"[^\W_]+", value.casefold(), re.UNICODE)
    if not tokens:
        return re.compile(r"(?!)")
    return re.compile(r"(?<!\w)" + r"[\W_]*".join(re.escape(token) for token in tokens) + r"(?!\w)", re.I)


_COMPILED_GENRES = tuple(
    (genre, tuple(_phrase_pattern(alias) for alias in aliases), family)
    for genre, aliases, family in _GENRE_RULES
)
_WORD = re.compile(r"[\w]+", re.UNICODE)
# File-name leftovers that never appear on a release page and used to sink the title-coverage check.
_TRUSTED_DOMAINS = {"beatport.com", "traxsource.com", "1001tracklists.com", "rateyourmusic.com", "discogs.com", "junodownload.com", "musicbrainz.org", "google.com",
                    "apple.com", "soundcloud.com", "bandcamp.com", "beatsource.com", "mixesdb.com"}  # google.com = the answer box, which quotes catalogue sites
_NOISE_TOKENS = {
    "aiff", "aif", "wav", "mp3", "flac", "master", "mastered", "mstr", "promo", "khz", "2448", "4824", "24bit", "16bit",
    "original", "extended", "mix", "remix", "edit", "radio", "version", "records", "recordings", "music", "feat", "ft",
    "final", "bounce", "render", "rendered", "premaster", "demo", "dither", "mstr",
}
# "Genre: Indie Dance", "Genres: G-House, Deep Tech", "The genre of the track X is Indie Dance" - an explicit statement, not a passing mention.
_GENRE_LABEL = re.compile(r"genres?\s*(?:[:\-–]|\bis\b|\bare\b)\s*|genre of [^.\n]{0,80}?\bis\s+", re.I)
# A sentence that names the genre of the track without the word "genre": "is an Afro House track", "classified as Melodic Techno".
_GENRE_STATEMENT = re.compile(
    r"\b(?:is|was)\s+(?:an?|the)\s+([^.\n]{0,70}?)\b(?:track|song|tune|record|single|anthem|production|release|remix|cut|banger)\b"
    r"|\b(?:categori[sz]ed|classified|described|tagged|labell?ed|listed|filed|falls?|fits?)\s+(?:as|under|in|into|within)\s+([^.\n]{0,70})"
    r"|(?:^|[.!?]\s+)An?\s+([^.\n]{0,50}?)\btrack\s+released\b",  # 1001Tracklists: "A Tech House track released on HELIX."
    re.I,
)
# Capitalised words that start a genre name ("Afro House", "Tech House", "Genre: House"): a one-word genre after them is still a genre
_GENRE_PREFIX_WORDS = {
    "afro", "tech", "deep", "melodic", "organic", "progressive", "soulful", "funky", "minimal", "hard", "indie", "nu", "bass", "future",
    "electro", "dub", "acid", "uk", "latin", "tribal", "jackin", "french", "chicago", "detroit", "italo", "euro", "dance", "garage",
    "genre", "genres", "style", "styles", "tags", "tag", "classic", "vocal", "jazzy", "piano", "lofi", "lo", "big", "room", "slap",
    "g", "brazilian", "dark", "peak", "raw", "hypnotic", "industrial", "ambient", "disco", "electronic", "and", "the", "a", "an",
}
# Umbrella words: true of almost anything, so a passing "house" or "disco" on a page says little about the track.
_BROAD_GENRES = {"dance", "electronic", "electronica", "house", "techno", "disco", "trance", "pop", "edm", "breaks", "bass", "club"}
_VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}


class _DuckDuckGoResultParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.results: list[dict[str, str]] = []
        self._current: dict[str, Any] | None = None
        self._capture_field: str | None = None
        self._capture_root = ""
        self._capture_depth = 0
        self._capture_text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        classes = set((attributes.get("class") or "").split())
        if self._capture_field:
            if tag not in _VOID_TAGS:
                self._capture_depth += 1
            return
        if tag == "div" and "result" in classes:
            self._finish_result()
            self._current = {"title": "", "snippet": "", "url": ""}
            return
        if self._current is None and tag == "a" and "result__a" in classes:
            self._current = {"title": "", "snippet": "", "url": ""}
        if self._current is None:
            return
        if tag == "a" and "result__a" in classes:
            self._current["url"] = self._unwrap_url(attributes.get("href") or "")
            self._begin_capture("title", tag)
        elif "result__snippet" in classes:
            self._begin_capture("snippet", tag)

    def handle_data(self, data: str) -> None:
        if self._capture_field:
            self._capture_text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if not self._capture_field:
            return
        if tag not in _VOID_TAGS:
            self._capture_depth -= 1
        if self._capture_depth <= 0:
            if self._current is not None:
                self._current[self._capture_field] = " ".join(" ".join(self._capture_text).split())
            self._capture_field = None
            self._capture_root = ""
            self._capture_text = []

    def close(self) -> None:
        super().close()
        self._finish_result()

    def _begin_capture(self, field: str, root: str) -> None:
        self._capture_field = field
        self._capture_root = root
        self._capture_depth = 1
        self._capture_text = []

    def _finish_result(self) -> None:
        if self._current and self._current.get("title"):
            self.results.append({
                "title": str(self._current["title"])[:240],
                "snippet": str(self._current.get("snippet") or "")[:900],
                "url": str(self._current.get("url") or "")[:1000],
            })
        self._current = None

    @staticmethod
    def _unwrap_url(value: str) -> str:
        if value.startswith("//"):
            value = "https:" + value
        parsed = urlsplit(value)
        if parsed.hostname and parsed.hostname.endswith("duckduckgo.com"):
            target = parse_qs(parsed.query).get("uddg", [""])[0]
            if target:
                return unquote(target)
        return value


_YAHOO_BLOCK = re.compile(r'<div class="dd algo[^"]*"(.*?)(?=<div class="dd |</ol>)', re.S)
_YAHOO_LINK = re.compile(r'href="https?://r\.search\.yahoo\.com/[^"]*?/RU=([^/"]+)/')
_YAHOO_TITLE = re.compile(r"<h3[^>]*>(.*?)</h3>", re.S)
_YAHOO_SNIPPET = re.compile(r'<div class="compText[^"]*"[^>]*>(.*?)</div>', re.S)


def _yahoo_results(document: str) -> list[dict[str, str]]:
    """Organic results of a Yahoo search page (Bing's index): the real address is packed into the redirect link as RU=."""
    from html import unescape
    from urllib.parse import unquote

    def text(fragment: str) -> str:
        return " ".join(unescape(re.sub(r"<[^>]+>", " ", fragment)).split())

    results = []
    for block in _YAHOO_BLOCK.findall(document):
        link, title = _YAHOO_LINK.search(block), _YAHOO_TITLE.search(block)
        if not link or not title:
            continue
        url = unquote(link.group(1))
        if "yahoo.com" in url:
            continue
        snippet = _YAHOO_SNIPPET.search(block)
        results.append({"title": text(title.group(1))[:240], "snippet": text(snippet.group(1))[:900] if snippet else "", "url": url[:1000]})
    return results


class OpenWebSearchProvider:
    BRAVE_SEARCH_URL = "https://api.search.brave.com/res/v1/web/search"
    DUCKDUCKGO_SEARCH_URL = "https://html.duckduckgo.com/html/"
    _REQUEST_SLOTS = threading.BoundedSemaphore(4)

    def __init__(self, brave_api_key: str | None = None, timeout: float = 3.5) -> None:
        self.brave_api_key = (brave_api_key if brave_api_key is not None else os.getenv("BRAVE_SEARCH_API_KEY", "")).strip()
        self.timeout = max(0.5, min(8.0, float(timeout)))
        self._cache: dict[str, tuple[float, str, list[dict[str, str]]]] = {}
        self._cache_lock = threading.Lock()

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None, browser_pages: list[dict[str, str]] | None = None) -> SourceResult:
        if "genre" not in set(tasks or ("genre",)):
            return SourceResult(source="web", error="Open Web search is only used for genre lookup.")
        title = str(track.get("title") or "").strip()
        artist = str(track.get("artist") or "").strip()
        if not title:
            return SourceResult(source="web", error="The track title is empty; web lookup was skipped.")
        search_query = self._search_query(artist, title)
        cache_key = normalize_match_text(search_query)
        try:
            if browser_pages:
                provider_name, pages = "Bing (in-app browser)", browser_pages
            else:
                provider_name, pages = self._search(cache_key, search_query)
        except HTTPError as error:
            return SourceResult(
                source="web",
                error=f"Public web search returned HTTP {error.code}; it was skipped without retry or bypass.",
                metadata={"http_status": error.code},
            )
        except (URLError, TimeoutError, OSError, ValueError) as error:
            return SourceResult(source="web", error=f"Public web search is unavailable: {str(error)[:180]}")

        relevant = [page for page in pages if self._is_relevant(page, artist, title)]
        remix_key = self._remix_key(track)
        if remix_key:  # a remix is its own release: prefer pages that name the remixer over pages about the original song
            remixed = [page for page in relevant if remix_key in normalize_match_text(" ".join((page.get("title", ""), page.get("snippet", ""))))]
            if not remixed:
                # every page is about the original song: its genre (Rihanna's pop) is not the genre of the remix in the file
                return SourceResult(source="web", error="The pages found are about the original track, not this remix or edit.",
                                    metadata={"search_provider": provider_name, "pages_checked": len(pages)})
            relevant = remixed
        elif not re.search(r"\b(?:remix|rework|bootleg)\b", title, re.I):
            # ...and the other way round: a page about somebody's remix of the track says nothing about the version in the file
            plain = [page for page in relevant if not re.search(r"\b(?:remix|rework|bootleg)\b", page.get("title", ""), re.I)]
            relevant = plain or relevant
        if not relevant:
            return SourceResult(
                source="web",
                error="No sufficiently relevant public page snippets were found.",
                metadata={"search_provider": provider_name, "pages_checked": len(pages)},
            )

        mentions: dict[str, list[dict[str, Any]]] = {}
        labeled_votes: dict[str, int] = {}
        weights: dict[str, dict[str, float]] = {}  # genre -> domain -> the strongest evidence that domain gave
        family_by_genre = {genre: family for genre, _, family in _GENRE_RULES}
        own_words = self._own_words_pattern(track)
        for position, page in enumerate(relevant):
            # The track's own names are not evidence: "Purple Disco Machine" does not make a track Disco, "Deep House Nights" is a title.
            # The address is left out too (it only repeats the title, and "discogs" or a /genre/ menu path is not a statement).
            text = own_words.sub(" ", " ".join((page.get("title", ""), page.get("snippet", ""))))
            if re.search(r"\bchords?\s*:", text, re.I):
                continue  # a chords page ("Chords: Gb, Ebm, Bbm") names keys, not genres
            found = {genre for genre in self._genre_mentions(text) if not self._only_inside_names(genre, text) and not self._in_own_name(genre, track)
                     and self._written_as_genre(genre, text)}
            if not found:
                continue
            labeled = self._labeled_genres(text)
            domain = self._domain(page.get("url", ""))
            answer_box = page.get("title") == "Google answer"
            trusted = any(domain == site or domain.endswith("." + site) for site in _TRUSTED_DOMAINS)
            page_weight = 2.2 if answer_box else 1.6 if trusted else 1.0
            page_weight *= max(0.6, 1.0 - 0.05 * position)  # search engines put the best page first
            if len(found) > 4 and not labeled:
                page_weight *= 0.3  # a menu or a list of genres, not a statement about this track
            for genre in found:
                mentions.setdefault(genre, []).append(page)
                weight = page_weight * (0.5 if normalize_match_text(genre) in _BROAD_GENRES else 1.0)
                if genre in labeled:
                    labeled_votes[genre] = labeled_votes.get(genre, 0) + 1
                    weight += 1.5  # "Genre: Afro House", "is an Afro House track": said outright
                by_domain = weights.setdefault(genre, {})
                by_domain[domain or f"page{position}"] = max(by_domain.get(domain or f"page{position}", 0.0), weight)
        if not mentions:
            return SourceResult(
                source="web",
                error="Relevant public pages were found, but their snippets did not contain a recognized genre.",
                metadata={
                    "search_provider": provider_name,
                    "pages_checked": len(pages),
                    "relevant_pages": [self._public_page(page) for page in relevant[:5]],
                },
            )

        ranked = []
        for genre, genre_pages in mentions.items():
            domains = {self._domain(page.get("url", "")) for page in genre_pages}
            domains.discard("")
            independent_pages = max(len(domains), 1)
            # every independent site adds its strongest evidence; the curve saturates, so ten passing mentions never beat one explicit statement by much
            total = sum(weights[genre].values())
            score = min(0.95, 1.0 - math.exp(-total / 1.6))
            ranked.append((score, genre, genre_pages, independent_pages))
        ranked.sort(key=lambda entry: (entry[0], len(normalize_match_text(entry[1])), entry[1]), reverse=True)
        top_score, top_genre, top_pages, independent_pages = ranked[0]
        if top_score < 0.4:
            return SourceResult(
                source="web",
                error="Only a passing mention of a genre was found online; it is too weak to name the genre of this track.",
                metadata={"search_provider": provider_name, "pages_checked": len(pages), "weak_genre": top_genre,
                          "relevant_pages": [self._public_page(page) for page in relevant[:5]]},
            )
        confidence = min(0.85, top_score * 0.9)
        candidates = [
            {
                "genre": genre,
                "score": round(score, 3),
                "votes": len({self._domain(page.get("url", "")) for page in genre_pages}),
                "family": family_by_genre.get(genre, ""),
            }
            for score, genre, genre_pages, _ in ranked[:8]
        ]
        evidence_pages = []
        for _, genre, genre_pages, _ in ranked[:5]:
            for page in genre_pages[:3]:
                evidence_pages.append({**self._public_page(page), "genre_evidence": genre})
        return SourceResult(
            source="web",
            genre=top_genre,
            genres=[entry[1] for entry in ranked[:5]],
            genre_candidates=candidates,
            confidence=confidence,
            match_score=min(1.0, top_score),
            metadata={
                "search_provider": provider_name,
                "genre_confidence_note": "Repeated public-page snippets are a weak signal, not a verified release-store tag.",
                "independent_pages": independent_pages,
                "candidate_pages": evidence_pages[:8],
            },
        )

    def search_pages(self, track: dict[str, Any]) -> list[dict[str, str]]:
        """Result pages for the track name itself ("Voodoochild Izindaba"), the way a person would search: the catalogue cards
        (Beatport, SoundCloud, 1001Tracklists) come first for such a search. A second search asks for SoundCloud when none showed."""
        artist, title = str(track.get("artist_full") or track.get("artist") or "").strip(), str(track.get("title") or "").strip()
        if not title:
            return []
        versions = " ".join(str(tag) for tag in track.get("mix_tags") or [] if re.search(r"remix|edit|rework|bootleg|mashup", str(tag), re.I))
        base = " ".join(part for part in (artist, title, versions) if part)
        pages: list[dict[str, str]] = []
        for text in (base, base + " soundcloud"):
            try:
                _, found = self._search(normalize_match_text(text) + "|pages", text)
            except (HTTPError, URLError, TimeoutError, OSError, ValueError):
                break
            pages.extend(page for page in found if page not in pages)
            if any("soundcloud.com/" in page.get("url", "") for page in pages):
                break
        return pages[:16]

    @staticmethod
    def _search_query(artist: str, title: str) -> str:
        subject = f'"{title}" "{artist}"' if artist else f'"{title}"'
        return f"{subject} (genre OR promo OR unreleased OR tracklist OR SoundCloud OR VK OR 1001Tracklists OR MixesDB OR Bandcamp)"

    def _search(self, cache_key: str, query: str) -> tuple[str, list[dict[str, str]]]:
        now = time.monotonic()
        with self._cache_lock:
            cached = self._cache.get(cache_key)
            if cached and now - cached[0] < 900:
                return cached[1], [dict(page) for page in cached[2]]
        if not self._REQUEST_SLOTS.acquire(timeout=self.timeout):
            raise TimeoutError("Too many public-search requests are already running.")
        try:
            provider_name, pages = "", []
            # the engines in turn: Brave (only with a key), Yahoo, DuckDuckGo. One that refuses or times out rests for ten minutes,
            # so a blocked engine never slows every track down.
            engines = ([("brave", self._brave_search)] if self.brave_api_key else []) + [("yahoo", self._yahoo_search), ("duckduckgo", self._duckduckgo_search)]
            last_error = None
            for engine, search in engines:
                if time.monotonic() < OpenWebSearchProvider._resting.get(engine, 0.0):
                    continue
                try:
                    provider_name, pages = search(query)
                except (HTTPError, URLError, TimeoutError, OSError) as error:
                    OpenWebSearchProvider._resting[engine] = time.monotonic() + 600
                    last_error = error
                    continue
                if pages:
                    break
            if not pages and last_error is not None:
                raise last_error
        finally:
            self._REQUEST_SLOTS.release()
        with self._cache_lock:
            if len(self._cache) >= 256:
                oldest = min(self._cache, key=lambda key: self._cache[key][0])
                self._cache.pop(oldest, None)
            self._cache[cache_key] = (time.monotonic(), provider_name, [dict(page) for page in pages])
        return provider_name, pages

    def _brave_search(self, query: str) -> tuple[str, list[dict[str, str]]]:
        url = self.BRAVE_SEARCH_URL + "?" + urlencode({"q": query, "count": 6, "text_decorations": "false"})
        request = Request(url, headers={
            "Accept": "application/json",
            "X-Subscription-Token": self.brave_api_key,
            "User-Agent": "THE-ROLL metadata lookup",
        })
        with urlopen(request, timeout=self.timeout) as response:
            payload = json.loads(response.read(2 * 1024 * 1024))
        records = payload.get("web", {}).get("results", []) if isinstance(payload, dict) else []
        pages = [
            {
                "title": str(record.get("title") or "")[:240],
                "snippet": str(record.get("description") or "")[:900],
                "url": str(record.get("url") or "")[:1000],
            }
            for record in records[:6] if isinstance(record, dict)
        ]
        return "Brave Search API", pages

    _ddg_lock = threading.Lock()
    _ddg_next = 0.0
    _resting: dict[str, float] = {}

    def _yahoo_search(self, query: str) -> tuple[str, list[dict[str, str]]]:
        with OpenWebSearchProvider._ddg_lock:  # the same calm pace as any other engine
            wait = OpenWebSearchProvider._ddg_next - time.monotonic()
            OpenWebSearchProvider._ddg_next = max(time.monotonic(), OpenWebSearchProvider._ddg_next) + 1.5
        if wait > 0:
            time.sleep(wait)
        url = "https://search.yahoo.com/search?" + urlencode({"p": query, "ei": "UTF-8"})
        request = Request(url, headers={
            "Accept": "text/html",
            "Accept-Language": "en",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        })
        with urlopen(request, timeout=max(self.timeout, 8.0)) as response:
            document = response.read(3 * 1024 * 1024).decode("utf-8", errors="replace")
        return "Yahoo public results", _yahoo_results(document)[:10]

    def _duckduckgo_search(self, query: str) -> tuple[str, list[dict[str, str]]]:
        # one search every 1.5 s at most, from all tracks together: a person's pace, so the engine keeps answering
        with OpenWebSearchProvider._ddg_lock:
            wait = OpenWebSearchProvider._ddg_next - time.monotonic()
            OpenWebSearchProvider._ddg_next = max(time.monotonic(), OpenWebSearchProvider._ddg_next) + 1.5
        if wait > 0:
            time.sleep(wait)
        url = self.DUCKDUCKGO_SEARCH_URL + "?" + urlencode({"q": query})
        request = Request(url, headers={
            "Accept": "text/html",
            "User-Agent": "THE-ROLL local DJ library (metadata search)",
        })
        with urlopen(request, timeout=self.timeout) as response:
            document = response.read(2 * 1024 * 1024).decode("utf-8", errors="replace")
        parser = _DuckDuckGoResultParser()
        parser.feed(document)
        parser.close()
        return "DuckDuckGo public results", parser.results[:10]

    @staticmethod
    def _genre_mentions(text: str) -> set[str]:
        matched = {
            genre
            for genre, patterns, _ in _COMPILED_GENRES
            if any(pattern.search(text) for pattern in patterns)
        }
        known_genres = {normalize_match_text(genre) for genre, _, _ in _GENRE_RULES}
        matched_names = {normalize_match_text(genre) for genre in matched}
        matched_parents = {
            normalize_match_text(parent)
            for genre, _, parent in _GENRE_RULES
            if normalize_match_text(genre) in matched_names
            and normalize_match_text(parent) in known_genres
            and normalize_match_text(parent) != normalize_match_text(genre)
        }
        return {genre for genre in matched if normalize_match_text(genre) not in matched_parents}

    @staticmethod
    def _remix_key(track: dict[str, Any]) -> str:
        """Who made this version ("Darco" of "Darco Remix", "POLOVICH" of "POLOVICH Edit"); for a name without a dash, the guess."""
        makers = version_artists(track.get("mix_tags")) or list(track.get("version_guesses") or [])[-1:]
        for maker in makers:
            key = normalize_match_text(maker)
            if len(key) >= 2:
                return key
        return ""

    @classmethod
    def _labeled_genres(cls, text: str) -> set[str]:
        found: set[str] = set()
        for label in _GENRE_LABEL.finditer(text):
            found |= cls._genre_mentions(text[label.end():label.end() + 70])
        for statement in _GENRE_STATEMENT.finditer(text):  # "is an Afro House track", "classified as Melodic Techno"
            found |= cls._genre_mentions(statement.group(1) or statement.group(2) or statement.group(3) or "")
        return found

    @staticmethod
    def _written_as_genre(genre: str, text: str) -> bool:
        """An abbreviation genre (EBM, IDM, UKG, EDM) counts only written in capitals: "Ebm" is E-flat minor, "edm" a word in a URL."""
        compact = re.sub(r"[^A-Za-z]", "", genre)
        if not (len(compact) <= 4 and compact.isupper()):
            return True
        return bool(re.search(r"(?<![A-Za-z])" + re.escape(genre) + r"(?![A-Za-z])", text))

    @staticmethod
    def _in_own_name(genre: str, track: dict[str, Any]) -> bool:
        """"Heartless House", "Disco Inferno": a genre whose words are all in the track's own title or artist is not said about it."""
        # the version's makers count too: the remixer "Oi" of "Oi & Mosko Maccabi Edit" is not the genre "Oi!"
        own_text = " ".join((str(track.get("title") or ""), str(track.get("artist_full") or ""), *(str(tag) for tag in track.get("mix_tags") or [])))
        own = {normalize_match_text(word) for word in re.findall(r"[^\W_]+", own_text)}
        words = [normalize_match_text(word) for word in re.findall(r"[^\W_]+", genre)]
        return bool(words) and all(word in own for word in words)

    @staticmethod
    def _only_inside_names(genre: str, text: str) -> bool:
        """A one-word genre that only appears right after another capitalised word ("Daft Punk", "Purple Disco Machine",
        "Deep House Cat" counts as a genre) is part of a name, not a genre statement."""
        if " " in genre.strip() or "-" in genre:
            return False
        occurrences = list(re.finditer(r"(?<!\w)" + re.escape(genre) + r"(?!\w)", text, re.I))
        if not occurrences:
            return False
        for found in occurrences:
            before = text[:found.start()]
            previous = re.search(r"([^\W\d_][\w'’.&]*)\s+$", before)
            if not previous or not previous.group(1)[0].isupper() or normalize_match_text(previous.group(1)) in _GENRE_PREFIX_WORDS:
                return False  # sentence start, lower case, punctuation or a genre word in front: a real mention
        return True

    @staticmethod
    def _own_words_pattern(track: dict[str, Any]) -> re.Pattern[str]:
        """Matches the track's own artist names, title and bracketed tags wherever a page repeats them."""
        names = [str(track.get("title") or ""), *artist_names(track.get("artist_full") or track.get("artist")), *(str(tag) for tag in track.get("mix_tags") or [])]
        phrases = []
        for name in names:
            tokens = re.findall(r"[^\W_]+", name, re.UNICODE)
            if tokens and len("".join(tokens)) >= 3:
                phrases.append(r"[\W_]*".join(re.escape(token) for token in tokens))
        if not phrases:
            return re.compile(r"(?!)")
        return re.compile(r"(?<!\w)(?:" + "|".join(sorted(phrases, key=len, reverse=True)) + r")(?!\w)", re.I)

    @staticmethod
    def _is_relevant(page: dict[str, str], artist: str, title: str) -> bool:
        text = " ".join((page.get("title", ""), page.get("snippet", ""), page.get("url", "")))
        normalized_text = normalize_match_text(text)
        words = {normalize_match_text(word) for word in _WORD.findall(text)}

        def present(token: str) -> bool:
            # a whole word of the page; only a long name may also sit inside a joined address ("noonetouches" in a URL)
            return token in words or (len(token) >= 5 and token in normalized_text)

        title_tokens = {
            normalize_match_text(token)
            for token in _WORD.findall(title)
            if normalize_match_text(token) and normalize_match_text(token) not in _NOISE_TOKENS
        }
        if len(title_tokens) > 1:
            title_tokens = {token for token in title_tokens if len(token) >= 2} or title_tokens  # "I Got Soul": "i" says nothing
        if not title_tokens:
            return False
        # a short title must be there in full ("Whatcha Think of Country Now" is not "WATCHA THINK"); without an artist the name holds
        # the artist too, so most of it must be on the page
        needed = 0.75 if not artist.strip() else 1.0 if len(title_tokens) <= 2 else 0.5
        title_coverage = sum(present(token) for token in title_tokens) / len(title_tokens)
        if title_coverage < needed:
            return False
        artist_tokens = {
            normalize_match_text(token)
            for token in _WORD.findall(artist)
            if normalize_match_text(token)
        }
        if artist_tokens and all(len(token) <= 1 for token in artist_tokens):
            artist_tokens = {normalize_match_text(artist)}  # "N.O.Y": the initials together, not three single letters
        if artist_tokens:
            artist_coverage = sum(present(token) for token in artist_tokens) / len(artist_tokens)
            if artist_coverage < 0.5:
                return False
        return True

    @staticmethod
    def _domain(url: str) -> str:
        try:
            host = (urlsplit(url).hostname or "").lower()
            return host[4:] if host.startswith("www.") else host
        except ValueError:
            return ""

    @staticmethod
    def _public_page(page: dict[str, str]) -> dict[str, str]:
        return {
            "title": str(page.get("title") or "")[:240],
            "url": str(page.get("url") or "")[:1000],
            "snippet": str(page.get("snippet") or "")[:480],
        }
