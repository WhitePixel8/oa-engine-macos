import re
from dataclasses import replace
from typing import Iterable

from .genre_names import canonical_genre, genre_family, is_known_genre, main_list_genre, tempo_fits
from .models import SourceResult
from .query_builder import artist_names, normalize_match_text
from .trust import MIN_SAMPLES, trust_prefers


_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
_MAJOR_CAMELOT = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"]
_MINOR_CAMELOT = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"]
_NOTE_INDEX = {
    "C": 0, "B#": 0, "C#": 1, "DB": 1, "D": 2, "D#": 3, "EB": 3,
    "E": 4, "FB": 4, "E#": 5, "F": 5, "F#": 6, "GB": 6, "G": 7,
    "G#": 8, "AB": 8, "A": 9, "A#": 10, "BB": 10, "B": 11, "CB": 11,
}
# How close a shop's card must be to the file before its genre is taken as the track's genre.
STORE_RELIABLE_MATCH = 0.58
_BROAD_GENRES = {"dance", "electronic", "electronica", "house", "techno", "disco", "trance", "breaks", "breakbeat", "drumandbass", "pop"}


def store_genre_reliable(result: SourceResult | None, minimum: float = 0.7) -> bool:
    """Apple Music names a genre for every track, but often only an umbrella ("Dance", "House"): its answer stands for the
    track only when it is a real genre of the app's list and the card clearly is this track."""
    genre = main_list_genre(result.genre) if result and result.error is None else None
    return bool(genre and result.match_score >= minimum and normalize_match_text(genre) not in _BROAD_GENRES)


def same_release_card(first: SourceResult | None, second: SourceResult | None) -> bool:
    """Two shops describe the very same track: the same title and the same set of artists (in any order, "&" or ","). Used when one
    card is a weak match (a messy file name) and the other an independent sure one."""
    if not first or not second or first.error or second.error:
        return False
    first_meta, second_meta = first.metadata or {}, second.metadata or {}
    title = normalize_match_text(first_meta.get("matched_title"))
    if not title or title != normalize_match_text(second_meta.get("matched_title")):
        return False
    names = [{normalize_match_text(name) for name in artist_names(str(meta.get("matched_artist") or ""))} - {""} for meta in (first_meta, second_meta)]
    return bool(names[0]) and names[0] == names[1]


def genre_suits_sound(genre: str | None, bpm: float | None, local_genre: str | None = None, local_strength: float = 0.0,
                      personal: bool = False) -> bool:
    """Does a genre suit the track as it sounds? Its tempo must be typical for the genre. The audio model only gets a say where the
    tempo is doubtful (an R&B tag that fits a 122 BPM track only at half speed, while the model hears house), or when it is the
    user's own trained model: the plain model is wrong too often (Happy Hardcore on a 127 BPM Indie Tech track) to overrule a
    store or web genre that suits the tempo. A model genre that does not suit the tempo itself has no say at all."""
    fit = tempo_fits(genre, bpm)
    if fit == "no":
        return False
    if not local_genre or tempo_fits(local_genre, bpm) == "no":
        return True
    family = genre_family(genre)
    local_family = genre_family(local_genre)
    disagrees = bool(local_family and family and family != local_family)
    if fit == "half":
        return not (disagrees and local_strength >= 0.5)
    if fit == "unknown":
        # the tempo says nothing (Classical, Ambient, or no tempo measured): what the model hears is the only check left
        return not (disagrees and local_strength >= 0.7)
    return not (disagrees and personal and local_strength >= 0.75)


# How much each catalogue's answer weighs when they disagree (before the user's own labels have shown which is right more often).
_CATALOGUES = {"apple": ("Apple Music", 0.8), "discogs": ("Discogs", 0.7), "gemini": ("AI-поиск (Gemini)", 0.6),
               "traxsource": ("Traxsource", 0.85), "bandcamp": ("Bandcamp", 0.55), "lastfm": ("Last.fm", 0.45), "audiodb": ("TheAudioDB", 0.4)}


def spotify_key_to_camelot(key: int | None, mode: int | None) -> str | None:
    if key is None or mode not in (0, 1) or not 0 <= int(key) <= 11:
        return None
    return (_MINOR_CAMELOT if int(mode) == 0 else _MAJOR_CAMELOT)[int(key)]


def key_to_camelot(value: str | None, mode: str | None = None) -> str | None:
    if not value:
        return None
    text = str(value).strip().upper().replace("♯", "#").replace("♭", "B")
    camelot = re.fullmatch(r"(1[0-2]|[1-9])\s*([AB])", text)
    if camelot:
        return f"{int(camelot.group(1))}{camelot.group(2)}"
    note = re.fullmatch(r"([A-G])\s*([#B]?)\s*(MAJOR|MINOR|MAJ|MIN|M)?", text)
    if not note:
        return None
    key_name = note.group(1) + note.group(2)
    index = _NOTE_INDEX.get(key_name)
    key_mode = note.group(3) or str(mode or "").upper()
    if index is None or key_mode not in {"MAJOR", "MINOR", "MAJ", "MIN", "M"}:
        return None
    is_minor = key_mode in {"MINOR", "MIN", "M"}
    return (_MINOR_CAMELOT if is_minor else _MAJOR_CAMELOT)[index]


def camelot_to_standard(value: str | None) -> str | None:
    if not value:
        return None
    normalized = key_to_camelot(value)
    if not normalized:
        return None
    number, wheel = int(normalized[:-1]), normalized[-1]
    mapping = _MINOR_CAMELOT if wheel == "A" else _MAJOR_CAMELOT
    index = mapping.index(f"{number}{wheel}")
    return f"{_NOTES[index]} {'minor' if wheel == 'A' else 'major'}"


def _valid_bpm(value: float | int | None) -> float | None:
    try:
        bpm = float(value)
    except (TypeError, ValueError):
        return None
    return bpm if 40 <= bpm <= 240 else None


def _tempo_compatible(first: float, second: float) -> bool:
    return any(abs(first - candidate) <= max(2.0, candidate * 0.02) for candidate in (second, second / 2, second * 2))


class ConsensusEngine:
    def __init__(self, trust_provider=None) -> None:
        # trust_provider() -> {source: {"n", "accuracy"}}: how often each source matched the user's own labels (see trust.py)
        self.trust_provider = trust_provider
        self._trust: dict = {}

    @staticmethod
    def _canonical(result: SourceResult) -> SourceResult:
        """Same genre, same spelling across sources, so their votes add up instead of splitting. Outside sources may only name a
        genre of the app's main list: a reference-list genre ("Romantic") becomes its main-list parent, anything else is dropped."""
        if result.source != "local":
            candidates: dict[str, dict] = {}
            for item in result.genre_candidates:
                genre = main_list_genre(item.get("genre"))
                if not genre:
                    continue
                known = candidates.get(normalize_match_text(genre))
                if known is None:
                    candidates[normalize_match_text(genre)] = {**item, "genre": genre}
                else:
                    known["score"] = max(float(known.get("score") or 0), float(item.get("score") or 0))
                    known["votes"] = int(known.get("votes") or 0) + int(item.get("votes") or 0)
            genres = [genre for genre in dict.fromkeys(main_list_genre(genre) for genre in result.genres) if genre]
            return replace(result, genre=main_list_genre(result.genre) or (genres[0] if genres else None), genres=genres,
                           genre_secondary=main_list_genre(result.genre_secondary), genre_candidates=list(candidates.values()))
        return replace(
            result,
            genre=canonical_genre(result.genre),
            genres=[canonical_genre(genre) for genre in result.genres],
            genre_secondary=canonical_genre(result.genre_secondary),
            genre_candidates=[{**item, "genre": canonical_genre(item.get("genre"))} for item in result.genre_candidates],
        )

    def resolve(self, sources: Iterable[SourceResult], tasks: Iterable[str] | None = None, sound: SourceResult | None = None) -> dict:
        """`sound`: the app's own analysis of the file, used to check outside genres even when it is not a genre source itself."""
        source_list = list(sources)
        try:
            self._trust = self.trust_provider() if self.trust_provider else {}
        except Exception:  # a broken label file must never break an analysis
            self._trust = {}
        usable = {
            result.source: self._canonical(result)
            for result in source_list
            if result.error is None
        }
        selected_tasks = set(tasks or ("bpm", "key", "genre"))
        bpm, bpm_sources, bpm_agreement = self._choose_bpm(usable)
        key, key_sources, key_agreement = self._choose_key(usable)
        genre_decision = self._choose_genre(usable, bpm, sound)
        if "bpm" not in selected_tasks:
            bpm, bpm_sources, bpm_agreement = None, set(), False
        if "key" not in selected_tasks:
            key, key_sources, key_agreement = None, set(), False
        if "genre" not in selected_tasks:
            genre_decision = {"genre": None, "secondary": None, "sources": set(), "agreement": False, "confidence": "low", "evidence": {"summary": ""}}
        used = bpm_sources | key_sources | genre_decision["sources"]

        metric_agreement = []
        if bpm is not None:
            metric_agreement.append(bpm_agreement)
        if key is not None:
            metric_agreement.append(key_agreement)
        if genre_decision["genre"] is not None:
            metric_agreement.append(genre_decision["agreement"])
        if len(used) >= 2 and metric_agreement and all(metric_agreement):
            confidence = "high"
        elif used:
            confidence = "medium"
        else:
            confidence = "low"
        if used and confidence != "high":
            best_source_confidence = max((usable[name].confidence for name in used if name in usable), default=0.5)  # a hint merged into the web evidence is not a source of its own
            confidence = "medium" if best_source_confidence >= 0.65 else "low"
        return {
            "final_bpm": round(bpm) if bpm is not None else None,
            "final_key": key,
            "final_key_note": camelot_to_standard(key),
            "final_genre": genre_decision["genre"],
            "final_secondary_genre": genre_decision["secondary"],
            "genre_confidence": genre_decision["confidence"],
            "genre_evidence": genre_decision["evidence"],
            "sources_used": [name for name in ("beatport", "apple", "traxsource", "discogs", "gemini", "bandcamp", "lastfm", "audiodb", "spotify", "web", "soundcloud", "profile", "acoustid", "local") if name in used],
            "confidence": confidence,
            "source_results": [result.as_dict() for result in source_list],
        }

    @staticmethod
    def _choose_bpm(sources: dict[str, SourceResult]) -> tuple[float | None, set[str], bool]:
        candidates = {
            name: _valid_bpm(result.bpm)
            for name, result in sources.items()
        }
        candidates = {name: value for name, value in candidates.items() if value is not None}
        if not candidates:
            return None, set(), False
        local = candidates.get("local")
        beatport = candidates.get("beatport")
        spotify = candidates.get("spotify")
        if beatport is not None and spotify is not None and _tempo_compatible(beatport, spotify):
            value = beatport if sources["beatport"].match_score >= sources["spotify"].match_score else spotify
            return value, {"beatport", "spotify"}, True
        if local is not None:
            agreeing = {name for name, value in candidates.items() if name != "local" and _tempo_compatible(local, value)}
            if agreeing:
                preferred = "beatport" if "beatport" in agreeing else "spotify"
                return candidates[preferred], {"local", preferred}, True
            if beatport is not None or spotify is not None:
                return local, {"local"}, False
            return local, {"local"}, False
        if beatport is not None:
            return beatport, {"beatport"}, False
        return spotify, {"spotify"}, False

    @staticmethod
    def _choose_key(sources: dict[str, SourceResult]) -> tuple[str | None, set[str], bool]:
        normalized = {
            name: key_to_camelot(result.key, result.metadata.get("key_mode"))
            for name, result in sources.items()
        }
        normalized = {name: value for name, value in normalized.items() if value}
        if not normalized:
            return None, set(), False
        local = normalized.get("local")
        beatport = normalized.get("beatport")
        spotify = normalized.get("spotify")
        if beatport and spotify and beatport == spotify:
            return beatport, {"beatport", "spotify"}, True
        if beatport and spotify and local:
            return local, {"local"}, False
        if beatport and spotify:
            return beatport, {"beatport"}, False
        api_key = beatport or spotify
        if local and api_key:
            if local == api_key:
                return local, {"local", "beatport" if beatport else "spotify"}, True
            return local, {"local"}, False
        if local:
            return local, {"local"}, False
        source = "beatport" if beatport else "spotify"
        return normalized[source], {source}, False

    @classmethod
    def _web_secondary(cls, candidates: list[dict], primary: str) -> str | None:
        """Second most-mentioned genre online (e.g. Tech House + Deep House): only one of the same family and with real support,
        so an Afro House track does not get "Disco" as its sub-genre from a passing mention."""
        top = float(candidates[0].get("score") or 0) if candidates else 0.0
        for item in candidates[1:4]:
            genre = item.get("genre")
            if not genre or normalize_match_text(genre) == normalize_match_text(primary):
                continue
            if top and float(item.get("score") or 0) < top * 0.5:
                continue
            if set(item.get("from") or []) <= {"profile"} and item.get("from"):
                continue  # only the artist's other usual style: a guess, not this track's sub-genre
            if cls._same_genre_family(primary, "", genre, item.get("family", "")):
                return genre
        return None

    @staticmethod
    def _sound_scores(heard: SourceResult | None) -> dict[str, float]:
        """How strongly the app's own audio model hears each genre (its candidates' scores)."""
        scores: dict[str, float] = {}
        for item in (heard.genre_candidates if heard else []) or []:
            key = normalize_match_text(main_list_genre(item.get("genre")) or item.get("genre"))
            if key:
                scores[key] = max(scores.get(key, 0.0), float(item.get("score") or 0))
        if heard and heard.genre and not scores:
            scores[normalize_match_text(main_list_genre(heard.genre) or heard.genre)] = 0.5
        return scores

    @classmethod
    def _pick_by_sound(cls, result: SourceResult | None, scores: dict[str, float], umbrellas: list[str]) -> SourceResult | None:
        """A catalogue that names several styles almost equally (a Discogs EP: "Tech House, Deep House") gets the one the track sounds
        like; the runner-up of the same family becomes the sub-genre, or else an umbrella genre another source named ("House")."""
        if result is None or result.error is not None:
            return result
        ranked = sorted((item for item in result.genre_candidates if main_list_genre(item.get("genre"))), key=lambda item: float(item.get("score") or 0), reverse=True)
        primary, secondary = result.genre, result.genre_secondary
        if len(ranked) >= 2 and scores:
            top = float(ranked[0].get("score") or 0)
            close = [item for item in ranked if float(item.get("score") or 0) >= top * 0.8]
            if len(close) >= 2:
                best = max(close, key=lambda item: (scores.get(normalize_match_text(main_list_genre(item["genre"])), 0.0), float(item.get("score") or 0)))
                primary = main_list_genre(best["genre"])
                heard_best = scores.get(normalize_match_text(primary), 0.0)
                # the runner-up is the sub-genre only when the track sounds like it too; otherwise the umbrella genre below is safer
                runner = next((item["genre"] for item in close if item is not best and cls._same_genre_family(primary, "", item["genre"], "")
                               and scores.get(normalize_match_text(main_list_genre(item["genre"])), 0.0) >= heard_best * 0.5), None)
                secondary = secondary or runner
        if not secondary and primary:
            secondary = next((genre for genre in umbrellas if normalize_match_text(genre) != normalize_match_text(primary)
                              and cls._same_genre_family(primary, "", genre, "")), None)
        if primary == result.genre and secondary == result.genre_secondary:
            return result
        return replace(result, genre=primary, genre_secondary=secondary)

    def _choose_genre(self, sources: dict[str, SourceResult], bpm: float | None = None, sound: SourceResult | None = None) -> dict:
        # what the track sounds like decides between styles a catalogue names almost equally
        scores = self._sound_scores(sources.get("local") or sound)
        umbrellas = [main_list_genre(item.genre) for item in sources.values()
                     if item.error is None and item.genre and normalize_match_text(main_list_genre(item.genre) or "") in _BROAD_GENRES and item.source != "local"]
        sources = {name: (self._pick_by_sound(item, scores, [genre for genre in umbrellas if genre]) if name in (*_CATALOGUES, "beatport") else item)
                   for name, item in sources.items()}
        beatport = sources.get("beatport")
        spotify = sources.get("spotify")
        web = sources.get("web")
        local = sources.get("local")
        web, acoustid_contributed = self._merge_internet(web, sources.get("acoustid"))
        # the style the remixer / artist usually releases in (Beatport): a weak hint that joins the internet evidence
        web, profile_contributed = self._merge_internet(web, sources.get("profile"))
        web, soundcloud_contributed = self._merge_internet(web, sources.get("soundcloud"))
        spotify_genres = list(dict.fromkeys(
            [genre.strip() for genre in (spotify.genres if spotify else []) if isinstance(genre, str) and genre.strip()]
            + ([spotify.genre.strip()] if spotify and isinstance(spotify.genre, str) and spotify.genre.strip() else [])
        ))
        local_candidates = sorted(
            (candidate for candidate in (local.genre_candidates if local else []) if candidate.get("genre")),
            key=lambda candidate: float(candidate.get("score") or 0),
            reverse=True,
        )
        if local and not local_candidates and local.genre:
            local_candidates = [{
                "genre": local.genre,
                "score": float(local.metadata.get("genre_confidence", local.confidence) or 0),
                "votes": 1,
                "family": "",
            }]
        local_top = local_candidates[0] if local_candidates else None
        local_genre = local_top["genre"] if local_top else local.genre if local else None
        web_candidates = sorted(
            (candidate for candidate in (web.genre_candidates if web else []) if candidate.get("genre")),
            key=lambda candidate: float(candidate.get("score") or 0),
            reverse=True,
        )
        if web and not web_candidates and web.genre:
            web_candidates = [{
                "genre": web.genre,
                "score": web.confidence,
                "votes": int(web.metadata.get("independent_pages") or 1),
                "family": "",
            }]
        heard = local or sound
        heard_genre = local_genre or (sound.genre if sound else None)
        heard_strength = self._local_genre_confidence(heard) if heard and heard_genre else 0.0
        heard_bpm = bpm or (sound.bpm if sound else None)
        rejected: list[str] = []

        def suits(genre: str | None) -> bool:
            ok = genre_suits_sound(genre, heard_bpm, heard_genre, heard_strength, bool(heard and heard.metadata.get("personal_model")))
            if not ok and genre and genre not in rejected:
                rejected.append(genre)
            return ok

        web_candidates = [item for item in web_candidates if suits(item["genre"])]
        if scores and len(web_candidates) >= 2:
            top_score = float(web_candidates[0].get("score") or 0)
            close = [item for item in web_candidates if float(item.get("score") or 0) >= top_score * 0.8]
            rest = [item for item in web_candidates if item not in close]
            close.sort(key=lambda item: (scores.get(normalize_match_text(main_list_genre(item["genre"]) or item["genre"]), 0.0), float(item.get("score") or 0)), reverse=True)
            web_candidates = close + rest
        web_top = web_candidates[0] if web_candidates else None
        web_genre = web_top["genre"] if web_top else None
        beatport_genre = beatport.genre if beatport else None
        beatport_match = beatport.match_score if beatport else 0.0
        # a weak Beatport match (an odd file name: "Mr_Polska,_..._POLSKA_JUMPSTYLE_BRANDON") counts when another shop surely found the
        # same card: the same title and artists from two independent catalogues identify the track
        confirmed = beatport_match >= 0.5 and any(
            same_release_card(beatport, sources.get(name)) and sources[name].match_score >= 0.8 for name in ("apple", "discogs"))
        beatport_reliable = bool(beatport_genre and (beatport_match >= STORE_RELIABLE_MATCH or confirmed))
        # The shop that answers for the track: Beatport, and when it does not carry the track, Apple Music's own genre of the track.
        store, store_name, store_label = beatport, "beatport", "Beatport"
        catalogues = {name: sources[name] for name in _CATALOGUES if store_genre_reliable(sources.get(name))}
        if beatport_reliable:
            agreeing = {"beatport"} | {name for name, item in catalogues.items() if normalize_match_text(item.genre) == normalize_match_text(beatport_genre)}
        else:
            # Beatport does not carry the track: the catalogues that found it vote, each with its weight (or, once the user's labels
            # say how often it is right, that share), and only for genres that suit the sound. Agreeing catalogues add up.
            def weight(name: str) -> float:
                learned = (self._trust or {}).get(name)
                return float(learned["accuracy"]) if learned and learned.get("n", 0) >= MIN_SAMPLES else _CATALOGUES[name][1]

            votes: dict[str, float] = {}
            for name, item in catalogues.items():
                if suits(item.genre):
                    votes[normalize_match_text(item.genre)] = votes.get(normalize_match_text(item.genre), 0.0) + weight(name) * item.match_score
            agreeing = set()
            if votes:
                winner = max(votes, key=votes.get)
                agreeing = {name for name, item in catalogues.items() if normalize_match_text(item.genre) == winner}
                name = max(agreeing, key=weight)
                store, store_name, store_label = catalogues[name], name, _CATALOGUES[name][0]
                beatport_genre, beatport_match, beatport_reliable = store.genre, store.match_score, True
        shops_agree = len(agreeing) >= 2
        if not beatport_reliable or store_name != "beatport":
            for name in _CATALOGUES:
                candidate = sources.get(name)
                if candidate is store or name in agreeing or not (candidate and candidate.error is None and candidate.genre and candidate.match_score >= 0.6):
                    continue
                if not suits(candidate.genre):
                    continue
                # an umbrella genre ("House", "Techno") or a less certain answer only says which family the track is in: it joins the internet evidence
                hint = replace(candidate, genre_candidates=[{"genre": canonical_genre(candidate.genre), "score": 0.45, "votes": 1, "family": ""}], confidence=0.45)
                web, _ = self._merge_internet(web, hint)
                web_candidates = sorted((item for item in web.genre_candidates if item.get("genre") and suits(item["genre"])), key=lambda item: float(item.get("score") or 0), reverse=True)
                web_top = web_candidates[0] if web_candidates else None
                web_genre = web_top["genre"] if web_top else None
        primary = None
        secondary = None
        genre_sources: set[str] = set()
        confidence = "low"
        agreement = False
        summary = ""

        if beatport_reliable and local_genre:
            genre_sources.update({store_name, "local"})
            if normalize_match_text(beatport_genre) == normalize_match_text(local_genre):
                primary = beatport_genre
                agreement = True
                confidence = "high" if shops_agree or (beatport_match >= 0.82 and self._local_genre_confidence(local) >= 0.65 and int(local_top.get("votes") or 0) >= 2) else "medium"
                summary = "Жанр карточки " + store_label + " совпал с локальным аудиоанализом."
            elif self._same_genre_family(beatport_genre, "", local_genre, local_top.get("family", "")):
                if self._genre_specificity(local_genre) > self._genre_specificity(beatport_genre):
                    primary = local_genre
                else:
                    primary = beatport_genre
                confidence = "medium"
                summary = "Источники расходятся по поджанру одной семьи; сохранены основной вариант и сильная локальная альтернатива."
            elif shops_agree:
                # two shops name the same genre for the track: that outweighs what the model hears
                primary = beatport_genre
                genre_sources = set(agreeing)
                agreement = True
                confidence = "high"
                summary = ("Beatport и Apple Music указывают один и тот же жанр трека; локальная модель предложила другой стиль."
                           if agreeing == {"beatport", "apple"} else "Несколько независимых источников указывают один и тот же жанр трека; локальная модель предложила другой стиль.")
            elif trust_prefers(self._trust, "local", store_name) and self._local_genre_confidence(local) >= 0.5:
                primary = local_genre
                genre_sources = {"local"}
                confidence = "medium"
                summary = "По твоим меткам локальная модель ошибалась реже, чем " + store_label + ", поэтому её жанр выбран при расхождении."
            elif beatport_match >= 0.7 or trust_prefers(self._trust, store_name, "local") or not (local and local.metadata.get("personal_model")):
                # The shop's card of this very track outranks the audio model; only a personal model trained on the user's own labels may
                # overrule a card that matched loosely.
                primary = beatport_genre
                genre_sources = {store_name}
                confidence = "medium"
                summary = "Выбрана совпавшая карточка " + store_label + "; локальная модель предложила другой музыкальный стиль."
            else:
                primary = local_genre
                genre_sources = {"local"}
                confidence = "medium" if self._local_genre_confidence(local) >= 0.65 and int(local_top.get("votes") or 0) >= 2 else "low"
                summary = "Слабое совпадение " + store_label + " не перебило локальный аудиоанализ."
            secondary = self._store_secondary(store, primary) or self._choose_local_secondary(primary, local, local_candidates)
        elif beatport_reliable:
            primary = beatport_genre
            genre_sources.add(store_name)
            secondary = self._store_secondary(store, primary)
            if shops_agree:
                genre_sources.update(agreeing)
                agreement = True
            confidence = "high" if shops_agree else "medium" if beatport_match >= 0.7 else "low"
            summary = "Использован жанр из совпавшей карточки " + store_label + "; теги Spotify относятся к артисту, а не к этому треку."
        elif web_genre and local_genre:
            web_family = web_top.get("family", "") if web_top else ""
            if self._same_genre_family(web_genre, web_family, local_genre, local_top.get("family", "") if local_top else ""):
                primary = web_genre if self._genre_specificity(web_genre) >= self._genre_specificity(local_genre) else local_genre
                genre_sources.update({"web", "local"})
                confidence = "medium"
                summary = "Локальный сигнал совпал с повторяющимися жанровыми упоминаниями в открытых веб-источниках."
                # the subgenre is what the internet mentions next to the main genre (Tech House + Indie Dance), else the model's own second guess
                secondary = self._web_secondary(web_candidates, primary) or self._choose_local_secondary(primary, local, local_candidates)
            elif (local and local.metadata.get("personal_model")) or trust_prefers(self._trust, "local", "web"):
                # Trained on the user's own labels and passed its exam (or beat the web on those labels): it outranks a web guess.
                primary = local_genre
                genre_sources.add("local")
                confidence = "medium"
                secondary = self._choose_local_secondary(primary, local, local_candidates)
                summary = "Личная модель, обученная на твоих метках, определила жанр; интернет предложил другой стиль."
            else:
                # The internet answer is authoritative; the local model is only the fallback when nothing was found online.
                primary = web_genre
                secondary = self._web_secondary(web_candidates, web_genre)
                genre_sources.add("web")
                confidence = "medium" if web and web.confidence >= 0.55 else "low"
                summary = "Жанр найден в интернете (поиск по названию трека); локальная модель предложила другой стиль. Проверь результат вручную."
        elif local_genre:
            primary = local_genre
            genre_sources.add("local")
            confidence = "medium" if self._local_genre_confidence(local) >= 0.65 and int(local_top.get("votes") or 0) >= 2 else "low"
            secondary = self._choose_local_secondary(primary, local, local_candidates)
            summary = "Основной сигнал — локальный анализ аудио; жанровые теги Spotify используются только как слабый ориентир по артисту."
        elif web_genre:
            primary = web_genre
            secondary = self._web_secondary(web_candidates, web_genre)
            genre_sources.add("web")
            confidence = "medium" if web and web.confidence >= 0.55 and web.match_score >= 0.5 else "low"
            summary = "Beatport и Spotify не подтвердили жанр; он предложен по нескольким релевантным веб-сниппетам. Проверь результат вручную."
        elif spotify_genres:
            primary = spotify_genres[0]
            genre_sources.add("spotify")
            confidence = "low"
            summary = "Доступны только теги Spotify на уровне артиста, поэтому жанр оставлен с низкой уверенностью."

        if acoustid_contributed and "web" in genre_sources:
            genre_sources.add("acoustid")
        if soundcloud_contributed and "web" in genre_sources:
            genre_sources.add("soundcloud")
        if profile_contributed and "web" in genre_sources:
            genre_sources.add("profile")
        if sources.get("web") is None and "web" in genre_sources and (profile_contributed or soundcloud_contributed):
            genre_sources.discard("web")  # only the artist's usual style / the SoundCloud page answered: no web snippet was read
        evidence = {
            "summary": summary,
            "pairs": self._candidate_pairs(primary, secondary, genre_sources, store if beatport_reliable else None, web_candidates, local, local_candidates, store_name),
            "identified": self._identified(sources.get("acoustid")),
            "beatport": ({"genre": beatport.genre, "match_score": round(beatport.match_score, 3)} if beatport and beatport.genre else None),
            **{name: ({"genre": item.genre, "match_score": round(item.match_score, 3)} if item and item.genre else None)
               for name, item in ((name, sources.get(name)) for name in _CATALOGUES)},
            "rejected_by_sound": rejected,  # genres an outside source named that do not suit the track's tempo / sound
            "local_candidates": [
                {key: candidate.get(key) for key in ("genre", "score", "votes", "family")}
                for candidate in local_candidates[:5]
            ],
            "spotify_artist_genres": spotify_genres[:8],
            "web_genre_candidates": [
                {key: candidate.get(key) for key in ("genre", "score", "votes", "family")}
                for candidate in web_candidates[:5]
            ],
            "web_pages": (web.metadata.get("candidate_pages", [])[:5] if web else []),
        }
        return {
            "genre": primary,
            "secondary": secondary,
            "sources": genre_sources,
            "agreement": agreement,
            "confidence": confidence,
            "evidence": evidence,
        }

    @staticmethod
    def _store_secondary(store: SourceResult | None, primary: str | None) -> str | None:
        """The sub-genre printed on the shop's card (Beatport: "Afro House" / "3Step"), when the app knows it as a genre."""
        value = store.genre_secondary if store else None
        return value if value and is_known_genre(value) and normalize_match_text(value) != normalize_match_text(primary) else None

    @staticmethod
    def _merge_internet(web: SourceResult | None, acoustid: SourceResult | None) -> tuple[SourceResult | None, bool]:
        """Web mentions and the AcoustID/MusicBrainz tags are the same kind of evidence ("what do people call this track"):
        their candidates are merged so independent agreement adds up and neither source is a separate special case."""
        if acoustid is None or not (acoustid.genre_candidates or acoustid.genre):
            return web, False

        def candidates_of(result: SourceResult) -> list[dict]:
            # each candidate remembers which kind of source named it ("from"): a sub-genre needs more than the artist's usual style
            if result.genre_candidates:
                return [{**item, "from": sorted(set(item.get("from") or [result.source]))} for item in result.genre_candidates]
            return [{"genre": result.genre, "score": result.confidence, "votes": 1, "family": "", "from": [result.source]}] if result.genre else []

        if web is None:
            return replace(acoustid, genre_candidates=candidates_of(acoustid)), True

        merged: dict[str, dict] = {}
        for item in candidates_of(web) + candidates_of(acoustid):
            key = normalize_match_text(item.get("genre"))
            if not key:
                continue
            known = merged.get(key)
            if known is None:
                merged[key] = dict(item)
            else:  # noisy-or: two independent weak signals make a stronger one
                known["score"] = round(1 - (1 - float(known.get("score") or 0)) * (1 - float(item.get("score") or 0)), 3)
                known["votes"] = int(known.get("votes") or 0) + int(item.get("votes") or 0)
                known["from"] = sorted(set(known.get("from") or []) | set(item.get("from") or []))
        ranked = sorted(merged.values(), key=lambda item: float(item.get("score") or 0), reverse=True)
        return replace(web, genre=ranked[0]["genre"] if ranked else web.genre, genre_candidates=ranked,
                       confidence=max(web.confidence, acoustid.confidence)), True

    @staticmethod
    def _identified(acoustid: SourceResult | None) -> dict | None:
        if acoustid is None or not acoustid.metadata.get("identified_title"):
            return None
        return {key: acoustid.metadata.get(key) for key in ("identified_artist", "identified_title", "url", "acoustid_score")}

    @classmethod
    def _candidate_pairs(cls, primary, secondary, sources, beatport, web_candidates, local, local_candidates, store_name="beatport") -> list[dict]:
        """Up to four (genre, subgenre) answers for the quick-pick buttons: the verdict first, then what each kind of source says."""
        pairs: list[dict] = []

        def add(first, second, names):
            if not first:
                return
            key = (normalize_match_text(first), normalize_match_text(second))
            for pair in pairs:
                if (normalize_match_text(pair["primary"]), normalize_match_text(pair["secondary"])) == key:
                    pair["sources"] = list(dict.fromkeys(pair["sources"] + list(names)))
                    return
            if len(pairs) < 4:
                pairs.append({"primary": first, "secondary": second or "", "sources": list(names)})

        add(primary, secondary, sorted(sources))
        if beatport is not None and beatport.genre:
            same = normalize_match_text(beatport.genre) == normalize_match_text(primary)
            add(beatport.genre, secondary if same else cls._web_secondary(web_candidates, beatport.genre), [store_name])
        if web_candidates:
            add(web_candidates[0]["genre"], cls._web_secondary(web_candidates, web_candidates[0]["genre"]), ["web"])
        if local is not None and local_candidates:
            top = local_candidates[0]["genre"]
            add(top, cls._choose_local_secondary(top, local, local_candidates), ["local"])
        return pairs

    @staticmethod
    def _genre_specificity(genre: str | None) -> int:
        broad_genres = {"dance", "electronic", "electronica", "house", "techno", "disco", "trance", "breaks", "breakbeat", "drumandbass"}
        return 0 if normalize_match_text(genre) in broad_genres else 1

    @staticmethod
    def _local_genre_confidence(local: SourceResult) -> float:
        value = local.metadata.get("genre_confidence", local.confidence)
        try:
            confidence = float(value)
        except (TypeError, ValueError):
            return 0.0
        return max(0.0, min(1.0, confidence))

    @staticmethod
    def _genre_family(genre: str | None, family: str = "") -> str:
        if family.strip():
            return normalize_match_text(family)
        normalized = normalize_match_text(genre)
        families = {
            "house": {"house", "afrohouse", "afrotech", "techhouse", "deephouse", "indiedance", "melodichouse", "progressivehouse", "organichouse", "basshouse", "soulfulhouse", "minimaldeeptech"},
            "techno": {"techno", "melodictechno", "progressivetechno", "darktechno", "deeptechno", "hardtechno", "minimaltechno", "peaktimetechno"},
            "breaks and bass": {"breaks", "breakbeat", "ukgarage", "2stepgarage", "drumandbass", "jungle", "dubstep", "bassline"},
            "trance": {"trance", "psytrance", "progressivetrance", "upliftingtrance", "hardtrance"},
            "disco and groove": {"disco", "nudisco", "discohouse", "funkyhouse", "indiedisco"},
        }
        return next((family for family, labels in families.items() if normalized in labels), "")

    @classmethod
    def _same_genre_family(cls, first: str | None, first_family: str, second: str | None, second_family: str) -> bool:
        if normalize_match_text(first) == normalize_match_text(second):
            return True
        first_value = cls._genre_family(first, first_family)
        second_value = cls._genre_family(second, second_family)
        return bool(first_value and first_value == second_value)

    @classmethod
    def _choose_local_secondary(cls, primary: str | None, local: SourceResult | None, candidates: list[dict]) -> str | None:
        if not primary or not local or not candidates:
            return None
        top_score = float(candidates[0].get("score") or 0)
        for candidate in candidates:
            genre = candidate.get("genre")
            votes = int(candidate.get("votes") or 0)
            score = float(candidate.get("score") or 0)
            if not genre or normalize_match_text(genre) == normalize_match_text(primary) or votes < 2:
                continue
            if top_score and score < top_score * 0.72:
                continue
            if cls._same_genre_family(primary, "", genre, candidate.get("family", "")):
                return genre
        explicit = local.genre_secondary
        if explicit and normalize_match_text(explicit) != normalize_match_text(primary) and cls._same_genre_family(primary, "", explicit, ""):
            return explicit
        return None
