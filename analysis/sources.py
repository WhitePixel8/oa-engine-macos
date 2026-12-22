import json
import random
from email.utils import parsedate_to_datetime
import os
import re
import threading
import time
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from .consensus import _tempo_compatible, key_to_camelot, spotify_key_to_camelot
from .models import SourceResult
from .query_builder import _is_remix_text, is_confident_match, remix_parts, track_match_score
from .spotify_oauth import SpotifyAuthError, SpotifyPKCE


class _BeatportSearchParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.results: list[dict[str, Any]] = []
        self._row: dict[str, Any] | None = None
        self._row_depth = 0
        self._cell_depth: int | None = None
        self._anchor: dict[str, str] | None = None
        self._next_data_chunks: list[str] | None = None
        self._track_ids: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "script" and attributes.get("id") == "__NEXT_DATA__":
            self._next_data_chunks = []
            return
        if self._next_data_chunks is not None:
            return
        classes = set((attributes.get("class") or "").split())
        if self._row is None and tag == "div" and {"row", "tracks-table"}.issubset(classes):
            self._row = {"text": [], "cells": [], "anchors": []}
            self._row_depth = 1
            return
        if self._row is None:
            return
        if tag == "div":
            self._row_depth += 1
            if attributes.get("role") == "cell":
                self._cell_depth = self._row_depth
                self._row["cells"].append([])
        elif tag == "a":
            self._anchor = {"href": attributes.get("href") or "", "text": ""}

    def handle_data(self, data: str) -> None:
        if self._next_data_chunks is not None:
            self._next_data_chunks.append(data)
            return
        if self._row is None:
            return
        self._row["text"].append(data)
        if self._cell_depth is not None and self._row["cells"]:
            self._row["cells"][-1].append(data)
        if self._anchor is not None:
            self._anchor["text"] += data

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._next_data_chunks is not None:
            next_data = "".join(self._next_data_chunks)
            self._next_data_chunks = None
            self._parse_next_data(next_data)
            return
        if self._next_data_chunks is not None:
            return
        if self._row is None:
            return
        if tag == "a" and self._anchor is not None:
            self._row["anchors"].append(self._anchor)
            self._anchor = None
        elif tag == "div":
            if self._cell_depth == self._row_depth:
                self._cell_depth = None
            self._row_depth -= 1
            if self._row_depth <= 0:
                self._finish_row()

    def _finish_row(self) -> None:
        row = self._row
        self._row = None
        if not row:
            return
        track_link = next((item for item in row["anchors"] if "/track/" in item["href"]), None)
        if not track_link:
            return
        artist_link = next((item for item in row["anchors"] if "/artist/" in item["href"]), None)
        genre_link = next((item for item in row["anchors"] if "/genre/" in item["href"]), None)
        text = " ".join(" ".join(cell) for cell in row["cells"]) + " " + " ".join(row["text"])
        bpm_match = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*BPM\b", text, re.I)
        key_match = re.search(r"\b([A-G](?:#|b|♯|♭)?)\s+(Major|Minor)\b", text, re.I)
        self.results.append({
            "title": track_link["text"].strip(),
            "mix_name": "",
            "artist": artist_link["text"].strip() if artist_link else "",
            "genre": genre_link["text"].strip() if genre_link else "",
            "genres": [genre_link["text"].strip()] if genre_link and genre_link["text"].strip() else [],
            "bpm": float(bpm_match.group(1)) if bpm_match else None,
            "key": key_to_camelot(" ".join(key_match.groups())) if key_match else None,
            "url": track_link["href"],
        })

    def _parse_next_data(self, raw_data: str) -> None:
        try:
            payload = json.loads(raw_data)
        except (TypeError, ValueError):
            return
        if not isinstance(payload, dict):
            return
        page_props = payload.get("props", {}).get("pageProps", {})
        if not isinstance(page_props, dict):
            return
        dehydrated_state = page_props.get("dehydratedState", {})
        queries = dehydrated_state.get("queries", []) if isinstance(dehydrated_state, dict) else []
        if not isinstance(queries, list):
            return
        for query in queries:
            state = query.get("state", {}) if isinstance(query, dict) else {}
            data = state.get("data", {}) if isinstance(state, dict) else {}
            records = data.get("data", []) if isinstance(data, dict) else []
            if not isinstance(records, list):
                continue
            for record in records:
                if not isinstance(record, dict):
                    continue
                track_id = str(record.get("track_id") or "").strip()
                title = str(record.get("track_name") or "").strip()
                if not title or (track_id and track_id in self._track_ids):
                    continue
                if track_id:
                    self._track_ids.add(track_id)
                artists = record.get("artists") or []
                artist_names = [
                    str(artist.get("artist_name") or artist.get("name") or "").strip()
                    for artist in artists if isinstance(artist, dict)
                ]
                artist = ", ".join(name for name in artist_names if name)
                genre_records = record.get("genre") or record.get("genres") or []
                genres = [
                    str(genre.get("genre_name") or genre.get("name") or "").strip()
                    for genre in genre_records if isinstance(genre, dict)
                ]
                mix_name = str(record.get("mix_name") or "").strip()
                # the shop's sub-genre of the track ("Tech House" / "Deep Tech"): the most reliable sub-genre there is
                sub_genre = record.get("sub_genre") if isinstance(record.get("sub_genre"), dict) else {}
                slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
                url = f"https://www.beatport.com/track/{slug}/{track_id}" if track_id else ""
                length = record.get("length")
                label = record.get("label")
                self.results.append({
                    "duration": round(float(length) / 1000, 1) if isinstance(length, (int, float)) and length > 0 else None,
                    "label": str(label.get("label_name") or "") if isinstance(label, dict) else "",
                    "released": str(record.get("release_date") or "")[:10],
                    "title": title,
                    "mix_name": mix_name,
                    "artist": artist,
                    "genre": next((genre for genre in genres if genre), ""),
                    "genres": [genre for genre in genres if genre],
                    "sub_genre": str(sub_genre.get("sub_genre_name") or sub_genre.get("name") or "").strip(),
                    "bpm": record.get("bpm"),
                    "key": key_to_camelot(str(record.get("key_name") or "")),
                    "url": url,
                })


def verify_against_local(track: dict[str, Any], item: dict[str, Any]) -> tuple[float, dict[str, str]]:
    """Is this Beatport card really the track in the file? Compare its BPM and key with what the app measured itself.
    Same tempo (half/double time counts) confirms the version; a clearly different tempo means another mix or another
    track, so the match is demoted. The key only confirms (the app's own key detection is the less reliable of the two)."""
    notes: dict[str, str] = {}
    delta = 0.0
    local_bpm, card_bpm = track.get("local_bpm"), item.get("bpm")
    try:
        local_bpm, card_bpm = float(local_bpm), float(card_bpm)
    except (TypeError, ValueError):
        local_bpm = card_bpm = None
    if local_bpm and card_bpm and 40 <= local_bpm <= 240 and 40 <= card_bpm <= 240:
        if _tempo_compatible(local_bpm, card_bpm) or abs(local_bpm - card_bpm) <= max(3.0, card_bpm * 0.03):
            delta += 0.10
            notes["bpm"] = "совпал"
        else:
            delta -= 0.30
            notes["bpm"] = "не совпал (%g против %g)" % (round(local_bpm, 1), round(card_bpm, 1))
    # The file's length against the card's: Original, Extended and Radio Edit differ by minutes, so this picks the right version.
    try:
        local_length, card_length = float(track.get("local_duration")), float(item.get("duration"))
    except (TypeError, ValueError):
        local_length = card_length = None
    if local_length and card_length and local_length > 20 and card_length > 20:
        if abs(local_length - card_length) <= 4:
            delta += 0.06
            notes["duration"] = "совпала"
        elif abs(local_length - card_length) > max(20.0, card_length * 0.15):
            delta -= 0.12
            notes["duration"] = "другая версия (%d с против %d с)" % (round(local_length), round(card_length))
    local_key, card_key = key_to_camelot(track.get("local_key")), key_to_camelot(item.get("key"))
    if local_key and card_key and local_key == card_key:
        delta += 0.04
        notes["key"] = "совпал"
    return delta, notes


_CLUB_FAMILIES = {"House", "Techno", "Trance", "Breaks and bass", "Disco and groove", "African", "Hard dance", "Electronic",
                  "Euro, 90s Club & Disco", "Ambient and experimental"}


def _club_genre(genre: str) -> bool:
    from .genre_names import genre_family, main_list_genre

    name = main_list_genre(genre)
    return bool(name) and genre_family(name) in _CLUB_FAMILIES


def _umbrella_genre(card: dict[str, Any]) -> str:
    """Beatport files Neo Rave (~120-135 BPM) under "Hard Dance / Hardcore / Neo Rave" with hardcore (150+): its own tempo of the
    track tells which one it is ("RUMA, Adrian Forsen - Keep On Dancing", 124 BPM, is Neo Rave, not Hardcore)."""
    genre = str(card.get("genre") or "")
    if re.sub(r"[^a-z]", "", genre.lower()) == "harddancehardcoreneorave" and isinstance(card.get("bpm"), (int, float)) and 0 < card["bpm"] < 135:
        return "Neo Rave"
    return genre


# Set by the desktop app: url -> HTML read in its own browser window (None when the check was not passed). Beatport's Cloudflare
# refuses plain requests with 403; in the window the check passes by itself or is shown to the user. None: no window (tests, server).
PAGE_FETCHER: Callable[[str], str | None] | None = None


class BeatportProvider:
    SEARCH_URL = "https://www.beatport.com/search/tracks"

    def __init__(self, timeout: float = 8.0, max_queries: int = 4, disk_cache: Any | None = None) -> None:
        self.timeout = timeout
        self.max_queries = max_queries
        self._last_request = 0.0
        self._refused_until = 0.0
        self._busy_until = 0.0
        self._network = threading.Lock()
        self._through_window = False
        self._request_lock = threading.Lock()
        self._cache: dict[str, tuple[float, str]] = {}
        self._cache_lock = threading.Lock()
        self._in_flight: dict[str, threading.Event] = {}
        # the cards a search found, kept on disk for 30 days (catalog_http.AnswerCache): analysing the same folder again does not
        # ask Beatport again. None (tests, the bare provider): memory only.
        self.disk_cache = disk_cache

    def _search_results(self, query: str) -> list[dict[str, Any]]:
        """The cards Beatport's search shows for these words: from the disk cache, else fetched and parsed (and kept when any)."""
        question = self._cache_key(query, False)
        if self.disk_cache is not None:
            cached = self.disk_cache.get("beatport", question)
            if cached is not None:
                return cached
        parser = _BeatportSearchParser()
        parser.feed(self._fetch(query))
        results = parser.results
        if results and self.disk_cache is not None:  # an empty page may be a refusal or a check: not remembered
            self.disk_cache.put("beatport", question, results)
        return results

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        queries = track.get("queries") or [track.get("title", "")]
        last_error = None
        best_found = None
        # the file is somebody's edit / remix: the plain release of the same track is kept as a hint when that version is not sold
        plain = {**track, "mix_tags": [], "version_guesses": []} if remix_parts(track.get("mix_tags")) or track.get("version_guesses") else None
        original = None
        for query in queries[: self.max_queries]:
            if not query.strip():
                continue
            try:
                for item in self._search_results(query):
                    # the original release only (another remix has its own genre), and only a club genre: a pop / rock original says
                    # nothing about a club edit of it
                    if plain and item.get("genre") and not _is_remix_text(item.get("mix_name")) and _club_genre(_umbrella_genre(item)):
                        plain_score = track_match_score(plain, item)
                        if plain_score >= 0.48 and is_confident_match(plain, item) and (original is None or plain_score > original[0]):
                            original = (plain_score, item)
                    score = track_match_score(track, item)
                    if score >= 0.48 and is_confident_match(track, item):
                        adjustment, notes = verify_against_local(track, item)
                        score = max(0.0, min(1.0, score + adjustment))
                        if score >= 0.48 and (best_found is None or score > best_found[0]):
                            best_found = (score, item, notes)
                # A sure match ends the search; a doubtful one (a look-alike by another artist) lets the next wording try for a better card.
                if best_found and best_found[0] >= 0.8:
                    break
            except HTTPError as error:
                last_error = str(error)
                break
            except (URLError, TimeoutError, OSError) as error:
                last_error = str(error)  # transient (timeout, reset): try the next query instead of giving up
        if best_found:
            return self._result(*best_found, tasks)
        if last_error:
            return SourceResult(source="beatport", error=f"Beatport search failed: {last_error}")
        hint = {}
        if original:
            card = original[1]
            hint = {"original": {"genre": _umbrella_genre(card), "title": card["title"], "mix_name": card.get("mix_name", ""),
                                 "artist": card["artist"], "url": card["url"]}}
        return SourceResult(source="beatport", error="No sufficiently close Beatport match was found.", metadata=hint)

    @staticmethod
    def _result(score: float, best: dict[str, Any], verification: dict[str, str], tasks: list[str] | None, found_by: str = "") -> SourceResult:
        return SourceResult(
            source="beatport",
            bpm=best["bpm"],
            key=best["key"],
            genre=_umbrella_genre(best) or None,
            genres=best.get("genres", []),
            genre_secondary=best.get("sub_genre") or None,
            confidence=min(1.0, 0.55 + score * 0.45),
            match_score=score,
            metadata={
                "matched_title": best["title"],
                "matched_mix": best.get("mix_name", ""),
                "matched_artist": best["artist"],
                "url": best["url"],
                "verification": verification,
                "label": best.get("label", ""),
                "released": best.get("released", ""),
                "duration": best.get("duration"),
                **({"found_by": found_by} if found_by else {}),
                "warnings": ["The matched Beatport track does not list a genre."]
                if "genre" in set(tasks or ()) and not best["genre"] else [],
            },
        )

    _TRACK_LINK = re.compile(r"beatport\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?track/[^/\s?#]+/(\d{3,12})", re.I)

    def artist_profile(self, name: str) -> SourceResult | None:
        """The genre an artist usually releases in, from their tracks on Beatport. For a track no shop carries (an edit, a
        bootleg remix, an unreleased master) the remixer's or artist's own style is the best outside clue: Reinaldo Silva and
        Da Capo make Afro House, Chambord Melodic House & Techno. A hint, never a verdict: the sound check and the model still apply."""
        from collections import Counter

        from .genre_names import genre_family, main_list_genre
        from .query_builder import artist_names, normalize_match_text, similarity

        key = normalize_match_text(name)
        if len(key) < 3:
            return None
        cache = self.__dict__.setdefault("_profiles", {})
        if key in cache:
            return cache[key]
        genres: Counter[str] = Counter()
        for item in self._search_results(name):
            if not any(similarity(other, name) >= 0.9 for other in artist_names(str(item.get("artist") or ""))):
                continue  # a namesake title or a track by somebody else
            genre = main_list_genre(item.get("genre"))
            # only club genres count: a DJ edit is a club track, and pop / rock results are the original star or a namesake band
            if genre and genre_family(genre) in _CLUB_FAMILIES:
                genres[genre] += 1
        total = sum(genres.values())
        result = None
        if total >= 3:
            # an artist spreads over neighbouring genres (Afro House, Melodic House, Indie Tech): the family must be clear,
            # and the genre is the most frequent one inside it
            families: Counter[str] = Counter()
            for genre, votes in genres.items():
                families[genre_family(genre) or genre] += votes
            family, family_votes = families.most_common(1)[0]
            share = family_votes / total
            top = next(genre for genre, _ in genres.most_common() if (genre_family(genre) or genre) == family)
            if share >= 0.6:
                result = SourceResult(
                    source="profile", genre=top, genres=[top],
                    genre_candidates=[{"genre": genre, "score": round(0.55 * votes / total, 3), "votes": votes, "family": ""}
                                      for genre, votes in genres.most_common() if (genre_family(genre) or genre) == family][:3],
                    confidence=round(0.3 + 0.2 * share, 3), match_score=0.6,
                    metadata={"artist": name, "tracks": total, "share": round(share, 2)},
                )
        cache[key] = result
        return result

    def lookup_pages(self, track: dict[str, Any], pages: list[dict[str, str]] | None, tasks: list[str] | None = None) -> SourceResult | None:
        """A search engine often finds the Beatport card when Beatport's own search does not (messy file names, odd artist
        spelling). The card states the genre outright, so a link to it among the search results is opened and read."""
        track_ids: list[str] = []
        for page in pages or []:
            for found in self._TRACK_LINK.findall(" ".join((str(page.get("url") or ""), str(page.get("snippet") or "")))):
                if found not in track_ids:
                    track_ids.append(found)
        best = None
        for track_id in track_ids[:3]:
            try:
                item = self._track_card(track_id)
            except (HTTPError, URLError, TimeoutError, OSError, ValueError):
                continue
            if not item:
                continue
            score = track_match_score(track, item)
            if score >= 0.48 and is_confident_match(track, item):
                adjustment, notes = verify_against_local(track, item)
                score = max(0.0, min(1.0, score + adjustment))
                if score >= 0.48 and (best is None or score > best[0]):
                    best = (score, item, notes)
        return self._result(*best, tasks, found_by="search engine link") if best else None

    def _track_card(self, track_id: str) -> dict[str, Any] | None:
        if self.disk_cache is not None:
            cached = self.disk_cache.get("beatport-card", str(track_id))
            if cached:
                return cached
        html = self._fetch(f"https://www.beatport.com/track/-/{track_id}", raw_url=True)
        found = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
        card = json.loads(found.group(1)).get("props", {}).get("pageProps", {}).get("track") if found else None
        if not isinstance(card, dict) or not card.get("track_name"):
            return None
        genre = card.get("genre") if isinstance(card.get("genre"), dict) else {}
        sub_genre = genre.get("sub_genre") if isinstance(genre.get("sub_genre"), dict) else {}
        release = card.get("release") if isinstance(card.get("release"), dict) else {}
        label = card.get("label") if isinstance(card.get("label"), dict) else {}
        length = card.get("track_length_ms")
        title = str(card["track_name"]).strip()
        result = {
            "title": title,
            "mix_name": str(card.get("mix_name") or "").strip(),
            "artist": ", ".join(str(artist.get("name") or "").strip() for artist in card.get("artists") or [] if isinstance(artist, dict) and artist.get("name")),
            "genre": str(genre.get("name") or "").strip(),
            "genres": [str(genre.get("name")).strip()] if genre.get("name") else [],
            "sub_genre": str(sub_genre.get("name") or "").strip(),
            "bpm": card.get("bpm"),
            "key": key_to_camelot(str(card.get("key") or "")),
            "duration": round(float(length) / 1000, 1) if isinstance(length, (int, float)) and length > 0 else None,
            "label": str(label.get("name") or ""),
            "released": str(release.get("release_date") or "")[:10],
            "url": f"https://www.beatport.com/track/{re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')}/{track_id}",
        }

        if self.disk_cache is not None:
            self.disk_cache.put("beatport-card", str(track_id), result)
        return result

    REFUSED_PAUSE = 60 * 60  # after a 403 Beatport is not asked again for an hour
    MIN_INTERVAL = 3.5  # seconds between the starts of two requests (several tracks may be loading at once)

    @staticmethod
    def _cache_key(query: str, raw_url: bool) -> str:
        # a search engine does not care about word order: "Kususa Analog" and "Analog Kususa" are one search
        return query if raw_url else " ".join(sorted(re.findall(r"\w+", query.casefold())))

    def _fetch(self, query: str, raw_url: bool = False) -> str:
        # The same search is asked again when a track goes through the web stage (second pass of the same job): answered from memory.
        key = self._cache_key(query, raw_url)
        with self._cache_lock:
            cached = self._cache.get(key)
            if cached and time.monotonic() - cached[0] < 900:
                return cached[1]
            # the same search already on its way for another track (Original + Instrumental + a copy of one song analysed side by
            # side): wait for that answer instead of asking Beatport again
            running = self._in_flight.get(key)
            if running is None:
                self._in_flight[key] = threading.Event()
        if running is not None:
            running.wait(self.WINDOW_BUDGET)
            with self._cache_lock:
                cached = self._cache.get(key)
            if cached and time.monotonic() - cached[0] < 900:
                return cached[1]
            raise TimeoutError("Beatport search unavailable")
        try:
            html = self._fetch_locked(query, raw_url)
            with self._cache_lock:
                if len(self._cache) >= 400:
                    self._cache.pop(min(self._cache, key=lambda name: self._cache[name][0]), None)
                self._cache[key] = (time.monotonic(), html)
            return html
        finally:
            with self._cache_lock:
                self._in_flight.pop(key).set()

    def _fetch_locked(self, query: str, raw_url: bool = False) -> str:
        with self._network:
            return self._request_page(query, raw_url)

    def _request_page(self, query, raw_url):
        url = query if raw_url else f"{self.SEARCH_URL}?{urlencode({'q': query, 'per_page': 25})}"
        with self._request_lock:
            if time.monotonic() < self._refused_until:  # Beatport refused this computer: no more requests until the pause ends
                raise HTTPError(url, 403, "Beatport refused this computer; paused for %d min" % (self.REFUSED_PAUSE // 60), None, None)
            through_window = self._through_window
            if time.monotonic() < self._busy_until:
                raise HTTPError(url, 429, "Beatport rate limit, search paused", None, None)
            wait = self._last_request + random.uniform(self.MIN_INTERVAL, self.MIN_INTERVAL + 3.5) - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last_request = time.monotonic()
        if through_window:
            return self._fetch_in_window(url)
        request = Request(
            url,
            headers={
                "Accept": "text/html",
                "User-Agent": "THE-ROLL local DJ library (metadata lookup)",
            },
        )
        try:
            with urlopen(request, timeout=self.timeout) as response:
                html = response.read(8 * 1024 * 1024).decode("utf-8", errors="replace")
            if re.search(r'<title[^>]*>\s*(?:Just a moment|Attention required|Client challenge)|id=["\']challenge-form', html, re.I):
                return self._fetch_in_window(url)
            return html
        except HTTPError as error:
            if error.code == 429:
                try:
                    value = (error.headers or {}).get("Retry-After", "60")
                    retry_after = float(value) if value.isdigit() else parsedate_to_datetime(value).timestamp() - time.time()
                except (TypeError, ValueError, OverflowError, AttributeError):
                    retry_after = 60
                with self._request_lock:
                    self._busy_until = time.monotonic() + max(10, retry_after)
                raise
            if error.code == 403:
                if self._refused_until > time.monotonic():
                    raise
                if PAGE_FETCHER is not None:  # the app's browser window: Cloudflare's check passes there, or the user passes it
                    return self._fetch_in_window(url)
                with self._request_lock:  # asking again only keeps the block going: stop for a while instead of once per track
                    self._refused_until = time.monotonic() + self.REFUSED_PAUSE
            raise

    WINDOW_BUDGET = 240.0  # seconds a track's Beatport search may take through the window (queued behind other tracks, a check)

    def time_budget(self) -> float:
        """How long the engine waits for this source: the window is slower than plain requests, and it may show a check."""
        return self.WINDOW_BUDGET if PAGE_FETCHER is not None else 60.0

    def _fetch_in_window(self, url: str) -> str:
        try:
            html = PAGE_FETCHER(url) if PAGE_FETCHER is not None else None
        except Exception:
            html = None
        with self._request_lock:
            if html:
                self._through_window = True
                return html
            # the check was not passed (window closed) or there is no window: Beatport rests for the pause, as after a plain 403
            self._through_window = False
            self._refused_until = time.monotonic() + self.REFUSED_PAUSE
        raise HTTPError(url, 403, "Beatport security check not passed; paused for %d min" % (self.REFUSED_PAUSE // 60), None, None)


class _SpotifyApiError(Exception):
    def __init__(self, status: int | None, retry_after: float = 0.0, message: str | None = None) -> None:
        super().__init__(message or (f"Spotify API returned HTTP {status}." if status else "Spotify API is unreachable."))
        self.status = status
        self.retry_after = retry_after


class _SpotifyApiClient:
    API_URL = "https://api.spotify.com/v1"

    def __init__(self, authorization: SpotifyPKCE, timeout: float = 8.0) -> None:
        self.authorization = authorization
        self.timeout = timeout

    def get(self, endpoint: str, parameters: dict[str, Any] | None = None) -> dict[str, Any]:
        suffix = "?" + urlencode(parameters) if parameters else ""
        request_url = f"{self.API_URL}/{endpoint.lstrip('/')}{suffix}"
        refresh_token = False
        for attempt in range(2):
            try:
                token = self.authorization.access_token(force_refresh=refresh_token)
            except SpotifyAuthError as error:
                raise _SpotifyApiError(error.status, message=str(error)) from error
            refresh_token = False
            request = Request(request_url, headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            })
            try:
                with urlopen(request, timeout=self.timeout) as response:
                    payload = json.loads(response.read(4 * 1024 * 1024))
                return payload if isinstance(payload, dict) else {}
            except HTTPError as error:
                if error.code == 401 and attempt == 0:
                    refresh_token = True
                    continue
                if error.code == 429 and attempt == 0:
                    try:
                        delay = float(error.headers.get("Retry-After", "1"))
                    except (TypeError, ValueError):
                        delay = 1.0
                    delay = min(3.0, max(0.0, delay))
                    time.sleep(delay)
                    continue
                retry_after = 0.0
                if error.code == 429:
                    try:
                        retry_after = float(error.headers.get("Retry-After", "0"))
                    except (TypeError, ValueError):
                        retry_after = 0.0
                detail = ""
                error_body = ""
                try:
                    error_body = error.read(64 * 1024).decode("utf-8", errors="replace").strip()
                    body = json.loads(error_body)
                    detail = str(body.get("error", {}).get("message") or "").strip()
                except (AttributeError, TypeError, ValueError, json.JSONDecodeError):
                    detail = error_body[:240]
                message = f"Spotify API returned HTTP {error.code}"
                if detail:
                    message += f": {detail[:240]}"
                raise _SpotifyApiError(error.code, retry_after, message) from error
            except (URLError, TimeoutError, OSError) as error:
                raise _SpotifyApiError(None) from error
        raise _SpotifyApiError(429)


class SpotifyProvider:
    def __init__(self, client_id: str | None = None) -> None:
        self.client_id = (client_id if client_id is not None else os.getenv("SPOTIFY_CLIENT_ID", "")).strip()
        self.authorization = SpotifyPKCE(self.client_id)
        self._api_client: _SpotifyApiClient | None = None

    def _client(self) -> _SpotifyApiClient:
        if self._api_client is None:
            self._api_client = _SpotifyApiClient(self.authorization)
        return self._api_client

    @property
    def auth_available(self) -> bool:
        return self.authorization.available

    @property
    def auth_connected(self) -> bool:
        return self.authorization.is_connected()

    @property
    def auth_persisted(self) -> bool:
        return self.authorization.session_persisted

    def begin_authorization(self, redirect_uri: str) -> str:
        return self.authorization.begin_authorization(redirect_uri)

    def complete_authorization(self, state: str, code: str) -> None:
        self.authorization.complete_authorization(state, code)

    def disconnect(self) -> None:
        self.authorization.disconnect()

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if not self.auth_available:
            return SourceResult(source="spotify", error="Spotify login is not configured by the application owner.")
        if not self.auth_connected:
            return SourceResult(source="spotify", error="Sign in to Spotify from Sources before searching the catalog.")
        client = self._client()
        selected = set(tasks or ("bpm", "key", "genre"))
        last_error = None
        for query in (track.get("queries") or [])[:4]:
            try:
                response = client.get("search", {"q": query, "type": "track", "limit": 10})
            except _SpotifyApiError as error:
                return SourceResult(source="spotify", error=str(error))
            items = response.get("tracks", {}).get("items", [])
            candidates = []
            for item in items:
                artists = item.get("artists", [])
                candidate = {
                    "title": item.get("name", ""),
                    "artist": ", ".join(artist.get("name", "") for artist in artists),
                    "id": item.get("id"),
                    "artists": artists,
                    "duration_ms": item.get("duration_ms"),
                }
                candidates.append((track_match_score(track, candidate), candidate))
            if not candidates:
                continue
            score, best = max(candidates, key=lambda value: value[0])
            if score < 0.52 or not is_confident_match(track, best):
                continue
            features = None
            warnings = []
            if selected & {"bpm", "key"}:
                try:
                    feature_response = client.get("audio-features", {"ids": best["id"]})
                    feature_items = feature_response.get("audio_features", []) or []
                    features = feature_items[0] if feature_items else None
                    if not features:
                        warning = "Spotify did not return audio features (endpoint unavailable or restricted)."
                        last_error = warning
                        warnings.append(warning)
                except _SpotifyApiError as error:
                    last_error = f"Spotify audio-features endpoint unavailable (HTTP {error.status})." if error.status else "Spotify audio-features endpoint is unreachable."
                    warnings.append(last_error)
            genres = []
            if "genre" in selected and best["artists"]:
                try:
                    artist_id = quote(str(best["artists"][0]["id"]), safe="")
                    artist_data = client.get(f"artists/{artist_id}")
                    genres = [str(item) for item in artist_data.get("genres", []) if item]
                except _SpotifyApiError as error:
                    warning = f"Spotify artist genres unavailable (HTTP {error.status})." if error.status else "Spotify artist genres are unreachable."
                    last_error = last_error or warning
                    warnings.append(warning)
            bpm = features.get("tempo") if features and "bpm" in selected else None
            key = spotify_key_to_camelot(features.get("key"), features.get("mode")) if features and "key" in selected else None
            return SourceResult(
                source="spotify",
                bpm=bpm,
                key=key,
                genre=genres[0] if genres else None,
                genres=genres,
                confidence=min(1.0, 0.55 + score * 0.45),
                match_score=score,
                error=(last_error or "Spotify did not return the requested metadata.") if not any((bpm, key, genres)) else None,
                metadata={
                    "matched_title": best["title"],
                    "matched_artist": best["artist"],
                    "spotify_id": best["id"],
                    "duration_ms": best["duration_ms"],
                    "warnings": warnings,
                },
            )
        return SourceResult(source="spotify", error=last_error or "No sufficiently close Spotify match was found.")

class EssentiaLocalAnalyzer:
    def __init__(self, genre_model: str | None = None, effnet_model: str | None = None, labels_file: str | None = None) -> None:
        self.genre_model = genre_model or os.getenv("ESSENTIA_GENRE_MODEL", "")
        self.effnet_model = effnet_model or os.getenv("ESSENTIA_EFFNET_MODEL", "")
        self.labels_file = labels_file or os.getenv("ESSENTIA_GENRE_LABELS", "")
        self._genre_models: dict[tuple[str, str, str], tuple[Any, Any, list[str]]] = {}
        self._genre_model_lock = threading.Lock()
        self._genre_inference_lock = threading.Lock()

    @staticmethod
    def available() -> bool:
        try:
            import essentia.standard
            return True
        except (ImportError, OSError):
            return False

    def analyze(self, filepath: str | Path, tasks: list[str] | None = None) -> SourceResult:
        try:
            import essentia.standard as standard
        except (ImportError, OSError):
            return SourceResult(
                source="local",
                error="Essentia is unavailable in this Python environment. The official Windows installation requires cross-compiling.",
            )
        try:
            selected = set(tasks or ("bpm", "key", "genre"))
            bpm = key = genre = None
            genre_candidates: list[dict[str, Any]] = []
            metadata: dict[str, Any] = {"engine": "Essentia"}
            source_confidence = 0.0
            if selected & {"bpm", "key"}:
                audio = standard.MonoLoader(filename=str(filepath), sampleRate=44100)()
                if "bpm" in selected:
                    bpm, _, confidence, estimates, _ = standard.RhythmExtractor2013(
                        method="multifeature",
                        minTempo=40,
                        maxTempo=208,
                    )(audio)
                    source_confidence = max(source_confidence, max(0.0, min(1.0, float(confidence))))
                    metadata["tempo_estimates"] = [round(float(value), 2) for value in list(estimates)[:8]]
                if "key" in selected:
                    key_name, scale, key_strength = standard.KeyExtractor()(audio)
                    key = key_to_camelot(f"{key_name} {scale}")
                    metadata["key_confidence"] = max(0.0, min(1.0, float(key_strength)))
                    source_confidence = max(source_confidence, max(0.0, min(1.0, float(key_strength))))
            if "genre" in selected:
                genre_audio = standard.MonoLoader(filename=str(filepath), sampleRate=16000)()
                genre_candidates = self._predict_genre(standard, genre_audio)
                if genre_candidates:
                    genre = genre_candidates[0]["genre"]
                    genre_confidence = genre_candidates[0]["score"]
                    metadata["genre_confidence"] = genre_confidence
                    metadata["genre_candidates"] = genre_candidates
                    source_confidence = max(source_confidence, genre_confidence)
            return SourceResult(
                source="local",
                bpm=float(bpm) if bpm else None,
                key=key,
                genre=genre,
                genres=[candidate["genre"] for candidate in genre_candidates],
                genre_candidates=genre_candidates,
                confidence=source_confidence,
                metadata=metadata,
            )
        except Exception as error:
            return SourceResult(source="local", error=f"Essentia could not analyze this audio: {error}")

    def _predict_genre(self, standard: Any, audio: Any) -> list[dict[str, Any]]:
        if not self.genre_model or not self.effnet_model or not self.labels_file:
            return []
        for path in (self.genre_model, self.effnet_model, self.labels_file):
            if not Path(path).is_file():
                return []
        try:
            cache_key = tuple(str(Path(path).resolve()) for path in (self.genre_model, self.effnet_model, self.labels_file))
            with self._genre_model_lock:
                models = self._genre_models.get(cache_key)
                if models is None:
                    with open(self.labels_file, "r", encoding="utf-8") as file:
                        labels_data = json.load(file)
                    labels = labels_data.get("classes") or labels_data.get("labels") or labels_data
                    if not isinstance(labels, list) or not labels:
                        return []
                    metadata_path = Path(self.genre_model).with_suffix(".json")
                    model_metadata = {}
                    if metadata_path.is_file():
                        with metadata_path.open("r", encoding="utf-8") as file:
                            model_metadata = json.load(file)
                    output_name = os.getenv("ESSENTIA_GENRE_OUTPUT") or model_metadata.get("output")
                    input_name = os.getenv("ESSENTIA_GENRE_INPUT") or model_metadata.get("input")
                    if not output_name:
                        return []
                    embedder = standard.TensorflowPredictEffnetDiscogs(graphFilename=self.effnet_model)
                    options = {"graphFilename": self.genre_model, "output": output_name}
                    if input_name:
                        options["input"] = input_name
                    predictor = standard.TensorflowPredict2D(**options)
                    models = (embedder, predictor, [str(label) for label in labels])
                    self._genre_models[cache_key] = models
            embedder, predictor, labels = models
            with self._genre_inference_lock:
                embeddings = embedder(audio)
                predictions = predictor(embeddings)
            rows = list(predictions)
            if not rows:
                return []
            width = min(len(labels), min(len(row) for row in rows))
            scores = [sum(float(row[index]) for row in rows) / len(rows) for index in range(width)]
            best_indices = sorted(range(width), key=scores.__getitem__, reverse=True)[:8]
            return [
                {"genre": labels[index], "score": max(0.0, min(1.0, scores[index]))}
                for index in best_indices
            ]
        except Exception:
            return []
