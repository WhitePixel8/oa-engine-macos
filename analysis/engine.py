import json
import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor, wait
from pathlib import Path
from typing import Any, Iterable

from .acoustid_source import AcoustIdProvider
from .apple_source import AppleMusicProvider
from .catalog_http import CACHE, cached_match
from .audiodb_source import AudioDbProvider
from .bandcamp_source import BandcampProvider
from .lastfm_source import LastFmProvider
from .traxsource_source import TraxsourceProvider
from .discogs_source import DiscogsProvider
from .gemini_source import GeminiSearchProvider
from .genre_names import main_list_genre
from .page_reader import PageReader
from .consensus import STORE_RELIABLE_MATCH, ConsensusEngine, genre_suits_sound, store_genre_reliable
from .models import SourceResult
from .query_builder import SmartQueryBuilder, artist_names, artist_similarity, version_artists
from .sources import BeatportProvider, EssentiaLocalAnalyzer, SpotifyProvider
from .trust import LabelTrust
from .web_search import OpenWebSearchProvider


_ANALYSIS_TASKS = {"bpm", "key", "genre"}
_ANALYSIS_SOURCES = {"local", "beatport", "spotify", "web", "acoustid"}


class HybridAnalyzer:
    def __init__(
        self,
        beatport: Any | None = None,
        spotify: Any | None = None,
        local: Any | None = None,
        consensus: ConsensusEngine | None = None,
        source_timeout: float = 22.0,
        web: Any | None = None,
        acoustid: Any | None = None,
        apple: Any | None = None,
        discogs: Any | None = None,
        gemini: Any | None = None,
        bandcamp: Any | None = None,
        lastfm: Any | None = None,
        audiodb: Any | None = None,
        traxsource: Any | None = None,
    ) -> None:
        self.traxsource = traxsource or TraxsourceProvider()
        self.bandcamp = bandcamp or BandcampProvider()
        self.lastfm = lastfm or LastFmProvider()
        self.audiodb = audiodb or AudioDbProvider()
        self.discogs = discogs or DiscogsProvider()
        self.gemini = gemini or GeminiSearchProvider()
        self.apple = apple or AppleMusicProvider()
        self.pages = PageReader()
        self.beatport = beatport or BeatportProvider(disk_cache=CACHE)
        self.spotify = spotify or SpotifyProvider()
        self.web = web or OpenWebSearchProvider()
        self.local = local or EssentiaLocalAnalyzer()
        self.acoustid = acoustid or AcoustIdProvider()
        self.consensus = consensus or ConsensusEngine(trust_provider=LabelTrust())
        self.source_timeout = source_timeout
        self._pending_web = {}
        self._pending_lock = threading.Lock()

    @staticmethod
    def _catalogue(provider, source, query, tasks):
        def fetch():
            return provider.lookup(query, tasks=tasks)
        if not type(provider).__module__.startswith("analysis.") or (source == "spotify" and not provider.auth_connected()):
            return fetch()
        return cached_match(source, [query, sorted(tasks)], fetch)


    def analyze_track(
        self,
        filepath: str | Path,
        tasks: Iterable[str] | None = None,
        sources: Iterable[str] | None = None,
    ) -> dict[str, Any]:
        path = Path(filepath).expanduser()
        if not path.is_file():
            raise FileNotFoundError(f"Audio file does not exist: {path}")
        metadata = self._read_embedded_metadata(path)
        return self._analyze(
            filename=path.name,
            metadata=metadata,
            tasks=tasks,
            sources=sources,
            local_call=lambda selected: self.local.analyze(path, tasks=selected),
        )

    def analyze_metadata(
        self,
        filename: str,
        metadata: dict[str, Any] | None = None,
        local_result: SourceResult | dict[str, Any] | None = None,
        tasks: Iterable[str] | None = None,
        sources: Iterable[str] | None = None,
        web_pages: list[dict[str, str]] | None = None,
        acoustid: dict[str, Any] | None = None,
        duration: float | None = None,
        web_deferred: bool = False,
    ) -> dict[str, Any]:
        return self._analyze(
            filename=Path(str(filename or "track")).name,
            metadata=metadata or {},
            tasks=tasks,
            sources=sources,
            local_result=self._coerce_local_result(local_result),
            web_pages=web_pages,
            acoustid=acoustid,
            duration=duration,
            web_deferred=web_deferred,
        )

    def _analyze(
        self,
        filename: str,
        metadata: dict[str, Any],
        tasks: Iterable[str] | None,
        sources: Iterable[str] | None,
        local_call: Any | None = None,
        local_result: SourceResult | None = None,
        web_pages: list[dict[str, str]] | None = None,
        acoustid: dict[str, Any] | None = None,
        duration: float | None = None,
        web_deferred: bool = False,
    ) -> dict[str, Any]:
        selected = self._normalize_tasks(tasks)
        selected_sources = self._normalize_sources(sources)
        if "genre" not in selected:
            # Even older clients may pass every enabled provider for a BPM-only scan.
            selected_sources = ["local"]
        safe_metadata = {
            name: str(metadata.get(name) or "").strip()[:256]
            for name in ("artist", "title")
            if metadata.get(name)
        }
        query = SmartQueryBuilder.build(str(filename)[:512], safe_metadata)
        # What the app measured itself lets Beatport matches be checked against the real file (same tempo = same version).
        local_hints = {"local_bpm": local_result.bpm, "local_key": local_result.key} if local_result is not None else {}
        file_length = duration or (acoustid.get("duration") if isinstance(acoustid, dict) else None)
        if file_length:
            local_hints["local_duration"] = file_length
        query.update(local_hints)

        # AcoustID first: if it recognises the recording, its artist/title are a second, cleaner way to search the catalogues.
        acoustid_result = None
        identified_query = None
        if "acoustid" in selected_sources and isinstance(acoustid, dict) and (acoustid.get("fingerprint") or acoustid.get("result")):
            if acoustid.get("result"):
                acoustid_result = self._coerce_acoustid_result(acoustid["result"])  # the app already asked AcoustID (to improve its web search)
            else:
                try:
                    acoustid_result = self.acoustid.lookup(str(acoustid["fingerprint"]), int(acoustid.get("duration") or 0))
                except Exception as error:
                    acoustid_result = SourceResult(source="acoustid", error=f"AcoustID failed: {str(error)[:160]}")
            if acoustid_result is not None and acoustid_result.error is None and acoustid_result.metadata.get("identified_title"):
                name = [acoustid_result.metadata.get("identified_artist"), acoustid_result.metadata["identified_title"]]
                found = {"artist": str(name[0] or ""), "title": str(name[1])[:256]}
                identified_query = SmartQueryBuilder.build(" - ".join(part for part in name if part), {k: v for k, v in found.items() if v})
                identified_query.update(local_hints)

        # A confident AcoustID recognition knows the real artist and title, so its names are tried first; the file name is the fallback.
        recognised_first = identified_query is not None and acoustid_result.match_score >= 0.85

        # "Title - Artist" file names: the swapped name is the last way to ask each catalogue
        swapped_query = SmartQueryBuilder.swapped(query)

        # An explicit collaboration with a named remixer is already ordered.
        # Keep the title-first fallback for ambiguous filenames.
        if (safe_metadata.get("artist") and safe_metadata.get("title")
                and len(artist_names(query.get("artist_full"))) > 1
                and version_artists(query.get("mix_tags"))):
            swapped_query = None

        # The desktop submits the same job a second time with browser snippets.
        # Reuse even negative replies only for that continuation, never on a fresh scan.
        key = json.dumps([query, identified_query, selected, selected_sources], sort_keys=True)
        prior = {}
        if web_pages:
            with self._pending_lock:
                expiry, replies = self._pending_web.pop(key, (0, {}))
            if time.monotonic() < expiry:
                prior = replies
        captured = {}

        def catalogue(provider, source, name, tasks):
            if not web_deferred and not prior:
                return self._catalogue(provider, source, name, tasks)
            request = (source, json.dumps(name, sort_keys=True))
            if request in prior:
                return prior[request]
            answer = self._catalogue(provider, source, name, tasks)
            if web_deferred:
                captured[request] = answer
            return answer

        def beatport_call():
            first, second = (identified_query, query) if recognised_first else (query, identified_query)
            result = catalogue(self.beatport, "beatport", first, selected)
            for retry_query in (second, swapped_query):
                if retry_query is None or not (result is None or result.error or not result.genre):
                    continue
                retry = catalogue(self.beatport, "beatport", retry_query, selected)
                if retry is not None and not retry.error:
                    # the swapped name is a guess: its card must carry exactly that artist ("ADREO" is not "Drove")
                    if retry_query is swapped_query and artist_similarity(retry_query, {"artist": retry.metadata.get("matched_artist")}) < 0.85:
                        continue
                    return retry
            return result

        calls = {}
        if "beatport" in selected_sources:
            calls["beatport"] = beatport_call
        if "spotify" in selected_sources:
            calls["spotify"] = lambda: catalogue(self.spotify, "spotify", query, selected)
        if "local" in selected_sources and local_call:
            calls["local"] = lambda: local_call(selected)

        results: list[SourceResult] = []
        if "local" in selected_sources and local_result is not None:
            results.append(local_result)
        if acoustid_result is not None:
            results.append(acoustid_result)
        # Stage 1: the shops. A released track is on Beatport, and its card names the genre of this very track.
        official_results = self._run_sources(calls)
        wants_genre = "genre" in selected
        names = [item for item in ((identified_query, query) if recognised_first else (query, identified_query)) if item is not None]
        if swapped_query is not None:
            names.append(swapped_query)

        def card_found(result: SourceResult | None) -> bool:
            # only a card that really is this track counts: a look-alike by another artist must not stop the search
            return bool(result and result.error is None and result.genre and result.match_score >= STORE_RELIABLE_MATCH)

        beatport_result = next((result for result in official_results if result.source == "beatport"), None)
        # A search engine often finds the Beatport card that Beatport's own search missed: a link to it among the pages is opened and read.
        if wants_genre and "beatport" in selected_sources and web_pages and not card_found(beatport_result):
            for name in names:
                try:
                    linked = self.beatport.lookup_pages(name, web_pages, tasks=selected)
                except Exception:
                    linked = None
                if card_found(linked):
                    official_results = [result for result in official_results if result.source != "beatport"] + [linked]
                    beatport_result = linked
                    break
        results.extend(official_results)
        store_found = card_found(beatport_result)
        # An answer of the other catalogues ends the search only when it suits the track as it sounds (tempo, what the model hears);
        # a wrong tag in one catalogue sends the track on to the next one.
        sound_bpm = local_result.bpm if local_result is not None else None
        sound_genre = local_result.genre if local_result is not None else None
        sound_strength = ConsensusEngine._local_genre_confidence(local_result) if local_result is not None and local_result.genre else 0.0

        def answered(result: SourceResult | None) -> bool:
            if not store_genre_reliable(result):
                return False
            return genre_suits_sound(main_list_genre(result.genre), sound_bpm, sound_genre, sound_strength,
                                     bool(local_result is not None and local_result.metadata.get("personal_model")))
        # Stage 2: Beatport does not carry it - Apple Music's catalogue names a genre for every track it sells.
        if wants_genre and not store_found and ("beatport" in selected_sources or "web" in selected_sources):
            apple_result = None
            for name in names:
                try:
                    apple_result = catalogue(self.apple, "apple", name, selected)
                except Exception as error:
                    apple_result = SourceResult(source="apple", error=f"Apple Music failed: {str(error)[:160]}")
                if apple_result is not None and apple_result.error is None:
                    break
            if apple_result is not None:
                results.append(apple_result)
                store_found = answered(apple_result)
        # Stage 2b/2c (each only with the user's own key): Discogs styles, then the AI search (Gemini searching Google through its API).
        # Traxsource (a DJ shop), then Bandcamp, Last.fm and TheAudioDB (free); each answer that suits the sound ends the cascade.
        for provider in (self.traxsource, self.bandcamp, self.lastfm, self.audiodb, self.discogs, self.gemini):
            if not (wants_genre and not store_found and "web" in selected_sources and getattr(provider, "key_available", True)):
                continue
            extra = None
            for name in names:
                try:
                    extra = catalogue(provider, getattr(provider, "name", "discogs" if provider is self.discogs else "gemini"), name, selected)
                except Exception as error:
                    extra = SourceResult(source=getattr(provider, "name", "discogs" if provider is self.discogs else "gemini"), error=f"Source failed: {str(error)[:160]}")
                if extra is not None and extra.error is None:
                    break
            if extra is not None:
                results.append(extra)
                store_found = answered(extra)
        # No shop carries this version (an edit, a bootleg remix, an unreleased master): the style the remixer - or else the artist -
        # usually releases in joins the evidence as a hint.
        profile_of = getattr(self.beatport, "artist_profile", None)
        if wants_genre and not store_found and "beatport" in selected_sources and callable(profile_of):
            # everyone who made this version votes: the remixers in full, the original artist at half weight (one name can be a
            # namesake - "Da Capo" - the others outvote it)
            makers = version_artists(query.get("mix_tags"))[:2]
            if not makers:
                # a name without a dash: who made the edit is only guessed from the words before "Edit"; the first guess that is a known
                # artist counts
                for guess in query.get("version_guesses") or []:
                    try:
                        if profile_of(guess) is not None:
                            makers = [guess]
                            break
                    except Exception:
                        continue
            who = [(name, 1.0) for name in makers] + [(name, 0.5 if makers else 1.0) for name in artist_names(str(query.get("artist_full") or query.get("artist") or ""))[:2]]
            votes: dict[str, float] = {}
            found_for = []
            for name, weight in who:
                if makers and not found_for and name not in makers:
                    break  # a remix of a pop / rock song is a club track: the original artist alone says nothing about it
                try:
                    profile = None
                    # "Dor Danino Maccabi Edit", "DEFLEE HEADONISM Edit": words after the name describe the edit, so a shorter name is tried
                    words = str(name).split()
                    for size in range(len(words), 0, -1):
                        if size < len(words) and len("".join(words[:size])) < 3:
                            break
                        profile = profile_of(" ".join(words[:size]))
                        if profile is not None:
                            break
                except Exception:
                    profile = None
                if profile is None:
                    continue
                found_for.append(name)
                for item in profile.genre_candidates:
                    votes[item["genre"]] = votes.get(item["genre"], 0.0) + weight * float(item.get("votes") or 0)
            # the plain release of this edit is on Beatport: its genre votes like a third of the makers' styles (an edit often
            # changes the genre, so it never outweighs them)
            original = (beatport_result.metadata.get("original") if beatport_result is not None else None) or {}
            if original.get("genre"):
                votes[original["genre"]] = votes.get(original["genre"], 0.0) + max(1.0, 0.5 * sum(votes.values()))
                found_for.append(f"{original.get('artist', '')} - {original.get('title', '')} (оригинал)")
            if votes:
                total = sum(votes.values())
                ranked = sorted(votes.items(), key=lambda pair: pair[1], reverse=True)
                share = ranked[0][1] / total
                results.append(SourceResult(
                    source="profile", genre=ranked[0][0], genres=[genre for genre, _ in ranked[:3]],
                    genre_candidates=[{"genre": genre, "score": round(0.55 * value / total, 3), "votes": max(1, round(value)), "family": ""} for genre, value in ranked[:3]],
                    confidence=round(0.3 + 0.2 * share, 3), match_score=0.6, metadata={"artist": ", ".join(found_for), "share": round(share, 2)},
                ))
        # Stage 3: not in the shops (a promo, an edit, an unreleased track) - the open web. The desktop app searches in a real browser
        # window and sends the pages with a second request; `web_wanted` tells it that this track needs that search.
        web_wanted = False
        if "web" in selected_sources and wants_genre and not store_found:
            pages = web_pages
            if not pages and not web_deferred:
                # no pages from the app's browser window: the engine searches the public web itself (DuckDuckGo, or Brave with a key)
                try:
                    pages = self.web.search_pages(names[0])
                except Exception:
                    pages = []
                # the search often finds the track's Beatport card that Beatport's own search missed
                if pages and "beatport" in selected_sources and not card_found(beatport_result):
                    for name in names:
                        try:
                            linked = self.beatport.lookup_pages(name, pages, tasks=selected)
                        except Exception:
                            linked = None
                        if card_found(linked):
                            results = [result for result in results if result.source != "beatport"] + [linked]
                            beatport_result = linked
                            store_found = True
                            break
            # a SoundCloud page of the track states the genre its uploader gave it
            if pages and not store_found:
                for name in names:
                    try:
                        uploaded = self.pages.soundcloud(name, pages)
                    except Exception:
                        uploaded = None
                    if uploaded is not None:
                        results.append(uploaded)
                        break
            if store_found:
                pass
            elif pages or not web_deferred:
                web_pages = pages or web_pages
                web_result = None
                # pages brought by the app are read under both names of the track (as recognised by sound, as written in the file)
                for name in (names if web_pages else names[:1]):
                    try:
                        web_result = self.web.lookup(name, tasks=selected, **({"browser_pages": web_pages} if web_pages else {}))
                    except Exception as error:
                        web_result = SourceResult(source="web", error=f"Public web search failed: {str(error)[:180]}")
                    if web_result is not None and web_result.error is None:
                        break
                if web_result is not None:
                    results.append(web_result)
            else:
                web_wanted = True
        if web_wanted and captured:
            now = time.monotonic()
            with self._pending_lock:
                self._pending_web = {k: v for k, v in self._pending_web.items() if v[0] > now}
                if len(self._pending_web) >= 64:
                    self._pending_web.pop(next(iter(self._pending_web)))
                self._pending_web[key] = (now + 90, captured.copy())
        resolved = self.consensus.resolve(results, tasks=selected, sound=local_result)
        resolved["query"] = {key: value for key, value in query.items() if key not in ("queries", "local_bpm", "local_key")}
        resolved["queries_attempted"] = query["queries"]
        resolved["web_wanted"] = web_wanted
        return resolved

    def _run_sources(self, calls: dict[str, Any]) -> list[SourceResult]:
        if not calls:
            return []
        executor = ThreadPoolExecutor(max_workers=len(calls), thread_name_prefix="track-analysis")
        futures = {executor.submit(call): name for name, call in calls.items()}
        timeout = self.source_timeout
        if "beatport" in calls:
            # Beatport read through the app's window: one page at a time for every track, and the user may have a check to pass
            timeout = max(timeout, float(getattr(self.beatport, "time_budget", lambda: 0.0)() or 0.0))
        done, pending = wait(futures, timeout=timeout)
        results = []
        for future in done:
            name = futures[future]
            try:
                result = future.result()
                if result is not None:
                    results.append(result)
            except Exception as error:
                results.append(SourceResult(source=name, error=f"{name.title()} provider failed: {error}"))
        for future in pending:
            name = futures[future]
            future.cancel()
            results.append(SourceResult(source=name, error=f"{name.title()} analysis timed out."))
        executor.shutdown(wait=False, cancel_futures=True)
        return results

    @staticmethod
    def _normalize_tasks(tasks: Iterable[str] | None) -> list[str]:
        if tasks is None:
            return ["bpm", "key", "genre"]
        if isinstance(tasks, str):
            tasks = [tasks]
        selected = list(dict.fromkeys(str(task).strip().lower() for task in tasks))
        unknown = set(selected) - _ANALYSIS_TASKS
        if unknown:
            raise ValueError("Unsupported analysis task(s): " + ", ".join(sorted(unknown)))
        if not selected:
            raise ValueError("Select at least one analysis task.")
        return selected

    @staticmethod
    def _normalize_sources(sources: Iterable[str] | None) -> list[str]:
        if sources is None:
            return ["local", "beatport", "spotify"]
        if isinstance(sources, str):
            sources = [sources]
        elif not isinstance(sources, (list, tuple, set)):
            raise ValueError("Analysis sources must be a list of source names.")
        selected = list(dict.fromkeys(str(source).strip().lower() for source in sources))
        unknown = set(selected) - _ANALYSIS_SOURCES
        if unknown:
            raise ValueError("Unsupported analysis source(s): " + ", ".join(sorted(unknown)))
        if not selected:
            raise ValueError("Select at least one analysis source.")
        return selected

    @staticmethod
    def _coerce_acoustid_result(value: Any) -> SourceResult | None:
        """An AcoustID answer that came back from the app (already looked up there), checked field by field."""
        if not isinstance(value, dict):
            return None
        base = HybridAnalyzer._coerce_local_result({**value, "bpm": None, "key": None, "genre_secondary": None})
        result = base or SourceResult(source="acoustid")
        result.source = "acoustid"
        try:
            result.match_score = max(0.0, min(1.0, float(value.get("match_score") or 0)))
        except (TypeError, ValueError):
            result.match_score = 0.0
        raw = value.get("metadata") if isinstance(value.get("metadata"), dict) else {}
        result.metadata = {key: str(raw.get(key) or "")[:300] for key in ("identified_artist", "identified_title", "recording_id", "url")}
        result.metadata["acoustid_score"] = result.match_score
        result.error = str(value["error"])[:200] if value.get("error") else None
        return result

    @staticmethod
    def _coerce_local_result(value: SourceResult | dict[str, Any] | None) -> SourceResult | None:
        if isinstance(value, SourceResult):
            return value
        if not isinstance(value, dict):
            return None
        safe_metadata = value.get("metadata") if isinstance(value.get("metadata"), dict) else {}
        result = SourceResult(
            source="local",
            bpm=value.get("bpm"),
            key=value.get("key"),
            genre=value.get("genre"),
            genre_secondary=value.get("genre_secondary"),
            confidence=value.get("confidence", 0.55),
            match_score=value.get("match_score", 1.0),
            metadata=safe_metadata,
        )
        result.genres = [str(item) for item in value.get("genres", []) if item]
        candidates = value.get("genre_candidates")
        if isinstance(candidates, list):
            for candidate in candidates[:12]:
                if not isinstance(candidate, dict):
                    continue
                name = str(candidate.get("genre") or "").strip()[:80]
                try:
                    score = float(candidate.get("score"))
                except (TypeError, ValueError):
                    continue
                if not name or not math.isfinite(score) or not 0 <= score <= 1:
                    continue
                try:
                    votes = max(0, min(12, int(candidate.get("votes") or 0)))
                except (TypeError, ValueError):
                    votes = 0
                result.genre_candidates.append({
                    "genre": name,
                    "score": score,
                    "votes": votes,
                    "family": str(candidate.get("family") or "")[:80],
                })
        return result if any((result.bpm is not None, result.key, result.genre, result.genres, result.genre_candidates)) else None

    @staticmethod
    def _read_embedded_metadata(path: Path) -> dict[str, str]:
        try:
            from mutagen import File as MutagenFile
        except ImportError:
            return {}
        try:
            audio = MutagenFile(path, easy=True)
            if not audio:
                return {}
            def first_tag(name: str) -> str:
                values = audio.get(name) or []
                return str(values[0]).strip() if values else ""
            return {name: first_tag(name) for name in ("artist", "title") if first_tag(name)}
        except Exception:
            return {}
