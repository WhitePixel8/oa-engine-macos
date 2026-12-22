import re
import unicodedata
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any


_AUDIO_EXTENSION = re.compile(r"\.(?:mp3|wav|flac|aiff?|m4a|aac|ogg|opus|wma)$", re.I)
# "01 ", "4. ", "20-", "01_": a track number. A number joined by an underscore without a leading zero is part of the name ("50_Cent").
# (a number up to 29 joined by an underscore is a track number too: "28_Michael_Jackson"; "50_Cent" is a name)
_TRACK_NUMBER = re.compile(r"^\s*(?:\d{1,4}[\s.-]+|0\d{0,3}_+|(?:[1-9]|1\d|2\d)_+(?=[^\W\d_]))")
_QUALITY_TAG = re.compile(
    r"\b(?:\d{2,4}\s?kbps|\d{2,3}(?:\.\d+)?\s?khz|\d{2,3}\s?hz|"
    r"24\s?bit|16\s?bit|lossless|web[\s-]?dl|cdq|320\s?mp3)\b",
    re.I,
)
_MIX_TAG = re.compile(
    r"\b(?:original|extended|radio|club|vocal|dub|instrumental|short)\s+(?:mix|edit)\b"
    r"|\b(?:remix|rework|bootleg|edit)\b",
    re.I,
)
_NOISE_WORD = re.compile(r"\b(?:aiff?|wav|mp3|flac|master(?:ed)?|mst|mstr|mstrd|mstr\d+|\d{2,3}\s?khz|2448|4824|24\s?bit|16\s?bit|"
                         r"vinyl only|snippet|new master|final\d*|to play|update|updated|v\d+(?:\.\d+)?)\b", re.I)
# Leftovers that are not part of any name: the Mixed In Key ending " - 6A - 122", a vinyl side ("A1 ", "B2 "), a copy number "(1)".
_MIK_SUFFIX = re.compile(r"\s+-\s+\d{1,2}[AB]\s+-\s+\d{2,3}(?:[.,]\d+)?\s*$", re.I)
_VINYL_SIDE = re.compile(r"(?:^|(?<=\s-\s))[A-D]\d\s+(?=\S)")
_COPY_NUMBER = re.compile(r"\s*\(\d\)\s*$")
# "Luch 'Siren's Flicker' (Original Mix)": the title in quotes after the artist, with no " - " between them.
_QUOTED_TITLE = re.compile(r"^(?P<artist>[^'‘’\"“”]+?)\s+['‘\"“](?P<title>.+?)['’\"”](?=\s|$|\()(?P<rest>.*)$")
# Label / format leftovers after the mix name in messy file names: "Oh Boy Extended Mix Terms & Conditions Records".
_AFTER_MIX_JUNK = re.compile(r"\b(?:original|extended|radio|club|vocal|dub|instrumental|short)\s+(?:mix|edit)(?:\b|(?=[A-Z])).*$", re.I)  # also "Extended_MixOne_Day_Forever"
_SEPARATOR = re.compile(r"\s+(?:-|–|—|−)\s+")
_TRAILING_ARTIST_AFTER_VERSION = re.compile(
    r"^(?P<title>.+?)\s+(?P<tag>\([^)]*\)|\[[^]]*\])\s+(?P<artist>[^()[\]]+)$"
)
_VERSION_TAG = re.compile(r"\b(?:original|extended|radio|club|vocal|instrumental|short)\s+(?:mix|edit|version)\b", re.I)
_FEATURE_SEPARATOR = re.compile(r"\s+(?:feat(?:uring)?\.?|ft\.?|with)\s+", re.I)
_ARTIST_SEPARATOR = re.compile(r"\s*(?:,|;|&|\+|\bx\b|\bvs\.?\b)\s*", re.I)


_RENDER_WORDS = {
    "master", "mastered", "mstr", "premaster", "final", "bounce", "bounced", "render", "rendered", "print", "dither", "dithered",
    "demo", "wav", "aiff", "aif", "mp3", "flac", "khz", "hz", "bit", "lossless", "hq", "cdq",
}
_RENDER_TAIL_TOKEN = re.compile(r"v?\d{1,4}|[\d.]+k?hz|\d+bit|[A-Za-z]{1,3}", re.I)


def strip_render_junk(text: str) -> str:
    """Drops export leftovers at the end of a name ("... LY MASTER 2448", "... final v2 bounce 24bit").

    The cut starts at the first render word whose whole tail is render words, numbers or 1-3 letter initials,
    and also takes one stray initial in front of it ("LY"). The title itself is never emptied.
    """
    tokens = str(text or "").split()
    for index, token in enumerate(tokens):
        if index == 0 or token.casefold().strip("._-") not in _RENDER_WORDS:
            continue
        if all(rest.casefold().strip("._-") in _RENDER_WORDS or _RENDER_TAIL_TOKEN.fullmatch(rest.strip("._-")) for rest in tokens[index + 1:]):
            end = index - 1 if index > 1 and re.fullmatch(r"[A-Z]{1,3}", tokens[index - 1]) else index
            return " ".join(tokens[:end])
    return " ".join(tokens)


def normalize_match_text(value: str | None) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).casefold()
    return "".join(
        character for character in text
        if unicodedata.category(character)[0] in {"L", "N"}
    )


def similarity(first: str | None, second: str | None) -> float:
    normalized_first = normalize_match_text(first)
    normalized_second = normalize_match_text(second)
    if not normalized_first or not normalized_second:
        return 0.0
    direct = SequenceMatcher(None, normalized_first, normalized_second).ratio()
    first_tokens = set(re.findall(r"\w+", str(first or "").casefold()))
    second_tokens = set(re.findall(r"\w+", str(second or "").casefold()))
    overlap = len(first_tokens & second_tokens) / max(1, len(first_tokens | second_tokens))
    return max(direct, overlap)


_GLUED_AMPERSAND = re.compile(r"(?:^|(?<=[\s,;+]))&(?=[^\W_])")


def artist_names(value: str | None) -> list[str]:
    """"Rampa, Adam Port & &ME feat. Sofie" -> ["Rampa", "Adam Port", "&ME", "Sofie"]. An ampersand glued to the front of a word
    ("&ME", "&lez") is part of the name, not a separator: splitting on it used to lose the artist altogether."""
    text = _FEATURE_SEPARATOR.sub(", ", " " + str(value or "") + " ")
    text = _GLUED_AMPERSAND.sub("", text)
    names = [part.replace("", "&").strip(" ._-–—") for part in _ARTIST_SEPARATOR.split(text)]
    return [name for name in names if name]


class SmartQueryBuilder:
    @staticmethod
    def _clean_component(value: str) -> str:
        text = unicodedata.normalize("NFKC", _AUDIO_EXTENSION.sub("", str(value or "")))
        text = re.sub(r"[\u200b-\u200f\uFEFF]", " ", text)
        # quotes around a name ('WORKOUT', "Song") are not part of it; an apostrophe inside a word (Don't, PA NGU's) stays
        text = re.sub(r"(?<!\w)['\"\u2018\u2019\u201C\u201D\u00AB\u00BB]+|['\"\u2018\u2019\u201C\u201D\u00AB\u00BB]+(?!\w)", " ", text)
        text = _QUALITY_TAG.sub(" ", text)
        text = re.sub(r"\([^)]*\)|\[[^\]]*\]|\{[^}]*\}", " ", text)
        text = _AFTER_MIX_JUNK.sub(" ", text)
        text = strip_render_junk(text)
        text = _NOISE_WORD.sub(" ", text)
        text = _MIX_TAG.sub(" ", text)
        text = re.sub(r"[()\[\]{}]", " ", text)  # a bracket left over from nested ones: "(BARBIERI (BR) Edit)"
        text = re.sub(r"[_\s]+", " ", text)
        text = re.sub(r"\s+", " ", text).strip(" ._-–—")
        return "" if re.fullmatch(r"(?:unknown|various)(?: artists?)?|va|n/?a", text, re.I) else text

    @staticmethod
    def _primary_artist(value: str) -> str:
        names = artist_names(_FEATURE_SEPARATOR.split(value, maxsplit=1)[0])
        return names[0] if names else ""

    @classmethod
    def parse_filename(cls, filename: str) -> dict[str, Any]:
        stem = Path(str(filename or "")).name
        stem = _AUDIO_EXTENSION.sub("", stem)
        mik = _MIK_SUFFIX.search(stem)
        tempo = re.search(r"(\d{2,3})(?:[.,]\d+)?\s*$", mik.group(0)).group(1) if mik else ""
        stem = _MIK_SUFFIX.sub("", stem)
        stem = _AUDIO_EXTENSION.sub("", stem.strip())  # "Name.aiff - 3A - 125.aif": an extension left inside the name
        stem = _COPY_NUMBER.sub("", stem)
        stem = re.sub(r"\s*[(\[][^)\]]*$", "", stem)  # a bracket the name was cut off in: "Million Things (Original Mi"
        stem = _TRACK_NUMBER.sub("", stem)
        # "HBT024 - Julian Koerndl - Tom Turbo": a catalogue number in front of "Artist - Title" is not the artist
        stem = re.sub(r"^[A-Z]{2,6}-?\d{2,5}\s+[-–—]\s+(?=.+\s[-–—]\s)", "", stem)
        stem = _VINYL_SIDE.sub("", stem)
        # "3A_Vintage_Culture...", "1A - 128 Track", "•_5A_128_Broken_Hill": a bullet, the key and the tempo in front
        stem = re.sub(r"^(?:[^\w(\[]|_)*\d{1,2}[AB](?:[\s_]+-?[\s_]*|_)(?:\d{2,3}[\s_]+-?[\s_]*)?(?=\S)", "", stem)
        if stem.count("_") >= 2:
            stem = re.sub(r"_+", " ", stem)  # "Adam_Ten_&_Mita_Gami": underscores stand for spaces
        stem = re.sub(r"-\d{6,}(?=\s|$)", "", stem)  # "Mi Pum Pum-1842393660": a download number
        # the tempo or a date written after the title: "Like That  V2 125", "Crowd Move (LMTR) 060625 126", "Private Show V2.126"
        stem = re.sub(r"\s*\(\d\)\s*(?=-|$)", " ", stem).rstrip()  # "Repeat (Original Mix) (1)-122": a copy number in the middle
        stem = re.sub(r"(?:\s+v\d+)?(?:[\s.]+\d{6})?[\s.\-]+(?:" + (re.escape(tempo) + "|" if tempo else "") + r"\d{6})\s*$", "", stem, flags=re.I)
        stem = re.sub(r"\bvinyl only\b", " ", stem, flags=re.I)
        if not _SEPARATOR.search(stem):
            quoted = _QUOTED_TITLE.match(stem)
            if quoted:
                stem = f"{quoted['artist']} - {quoted['title']}{quoted['rest']}"
            else:
                stem = re.sub(r"(?<=\w)\s*[-–]\s+(?=\w)", " - ", stem, count=1)  # "Letta Mbulu- Nomalizo"
                # "Beetee 4071-Django's Whip": a name ending in a number, then the title right after a bare hyphen
                # (only after a number, so "Hip-Hop" or "Jay-Z" inside a name are never cut)
                if not _SEPARATOR.search(stem):
                    stem = re.sub(r"^((?:\S+\s+)+\d+)-(?=[A-Z])", r"\1 - ", stem, count=1)
        # a country code inside a bracket: "(BARBIERI (BR) Edit)" -> "(BARBIERI BR Edit)", so the outer bracket stays whole
        stem = re.sub(r"\((\w{2,3})\)(?=[^()]*\))", r"\1", stem)
        # a version written without brackets at the end: "illusion Drega Edit" -> "illusion (Drega Edit)"
        # Without a dash, where the title ends is unknown ("Daft Punk Lose Yourself To Dance Adam Ten Edit"): the last one or two words
        # before "Edit" / "Remix" are kept as guesses of who made the version (the artist profile tries them; a wrong guess finds no one).
        version_guesses = []
        if not _SEPARATOR.search(stem):
            made_by = re.search(r"(?:^|\s)((?:[^\s()\[\]]+\s+){0,2}[^\s()\[\]]+)\s+(?:edit|remix|rework|bootleg|mashup)\b(?!.*\b(?:edit|remix|rework|bootleg|mashup)\b)", stem, re.I)
            if made_by:
                # "NOVAK PRIVATE EDIT": a word that describes the edit is not a name
                words = [word for word in made_by.group(1).split() if word.casefold() not in {"private", "special", "own", "new", "my", "club", "dj", "extended", "original", "radio", "vip", "final", "&", "x", "and", "feat", "ft",
                         # a style named next to "Remix" ("Afrohouse Remix", "GQOM TECH BOOTLEG") is not who made it
                         "afrohouse", "afro", "house", "techno", "tech", "deep", "melodic", "organic", "gqom", "amapiano", "disco", "dance", "dub"}]
                # "Vintage Culture, Volkoder Remix": a comma ends the previous name, so only "Volkoder" is guessed
                joined = re.split(r"\s*,\s*", " ".join(words))[-1].strip()
                words = joined.split()[-2:]  # at most a two-word name right before "Remix"
                version_guesses = ([" ".join(words)] if words else []) + ([words[-1]] if len(words) > 1 else [])
        if _SEPARATOR.search(stem):
            stem = re.sub(r"(?<=[^\s\-–(\[])\s+((?:[^\s()\[\]\-–]+\s+){1,2}(?:remix|rework|bootleg|mashup))(?:\s+((?:radio|extended|club|original|short)\s+(?:edit|mix)))?\s*$",
                          lambda found: " (" + found.group(1) + ")" + (" (" + found.group(2) + ")" if found.group(2) else ""), stem, flags=re.I)
            stem = re.sub(r"(?<=[^\s\-–(\[])\s+((?:[^\s()\[\]\-–]+\s+){1,3}edit)\s*$", r" (\1)", stem, flags=re.I)
        only_version = re.match(r"^(?P<title>.+?)\s+(?:-|–|—)\s+(?P<tag>(?:[^\s()\[\]\-–]+\s+){1,3}(?:edit|remix|rework|bootleg|mashup))\s*(?P<rest>(?:\([^)]*\)|\[[^\]]*\]|\s)*)$", stem, re.I)
        if only_version and not _SEPARATOR.search(only_version["title"]):
            stem = f"{only_version['title']} ({only_version['tag']}){only_version['rest']}"
        # "JOSEPH (CH) - Tripidi", "BARBIERI (BR) - Submerge": a country code right after an artist's name is part of the name (shops
        # write it so), not a version of the track; kept without the brackets, which name matching ignores anyway ("joseph ch")
        artist_side = _SEPARATOR.split(stem, maxsplit=1)
        if len(artist_side) == 2:
            named = re.sub(r"(?<=\w)\s*\((?!VIP\)|DUB\)|RMX\)|MIX\))([A-Z]{2,3})\)", r" \1", artist_side[0])
            if named != artist_side[0]:
                stem = stem.replace(artist_side[0], named, 1)
        qualifiers = cls._extract_qualifiers(stem)
        trailing_artist = _TRAILING_ARTIST_AFTER_VERSION.match(stem)
        if trailing_artist and _VERSION_TAG.search(trailing_artist.group("tag")):
            full_artist = cls._clean_component(trailing_artist.group("artist"))
            title = cls._clean_component(trailing_artist.group("title"))
            if full_artist and not _SEPARATOR.search(trailing_artist.group("title")):
                return {
                    "artist": cls._primary_artist(full_artist),
                    "artist_full": full_artist,
                    "title": title,
                    "mix_tags": qualifiers,
                    "version_guesses": version_guesses,
                }

        cleaned = _QUALITY_TAG.sub(" ", stem)
        cleaned = re.sub(r"\([^)]*\)|\[[^\]]*\]|\{[^}]*\}", " ", cleaned)
        cleaned = re.sub(r"[_\s]+", " ", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._-–—")
        parts = _SEPARATOR.split(cleaned, maxsplit=1)
        if len(parts) == 2:
            full_artist, title = (cls._clean_component(part) for part in parts)
        else:
            full_artist, title = "", cls._clean_component(cleaned)
        return {
            "artist": cls._primary_artist(full_artist),
            "artist_full": full_artist,
            "title": title,
            "mix_tags": qualifiers,
            "version_guesses": version_guesses,
        }

    @classmethod
    def _clean_tags(cls, metadata: dict[str, Any]) -> dict[str, str]:
        """Tags as people's files really carry them (seen in the user's library): "TÃ˜M" (UTF-8 read as Windows-1252), a label in
        the artist tag ("Sexy Secrets Records"), the vinyl side in front ("A1 Tourman"), and the whole "Artist - Title" in the title
        tag. Cleaned so they help the search instead of steering it to the wrong card."""
        artist, title = str(metadata.get("artist") or "").strip(), str(metadata.get("title") or "").strip()

        def repaired(text: str) -> str:
            # UTF-8 read as Windows-1252 ("TÃ˜M", "KotieÌ„r"): it decodes back cleanly; real accented text ("Café", "Kotiēr") does not
            if text.isascii():
                return text
            try:
                return unicodedata.normalize("NFC", text.encode("cp1252").decode("utf-8"))
            except (UnicodeEncodeError, UnicodeDecodeError):
                return text

        artist, title = repaired(artist), repaired(title)
        # "5A Smalltown Boy v3", "8A 124 Title": the key / tempo in front and the version number at the end, as in file names
        title = re.sub(r"\s+v\d{1,2}$", "", re.sub(r"^\d{1,2}[AB]\s+(?:\d{2,3}\s+)?(?=\S)", "", title), flags=re.I)
        website = re.compile(r"(?:www\.|\b[\w-]+\.(?:com|net|org|ru|info|io|me|club|biz|top|to|cc)\b)", re.I)
        # the download site written into the tags ("thatpeopleplay.com", "Try To Box Me [thatpeopleplay.com]") is not the track
        title = re.sub(r"\s*[(\[][^)\]]*(?:www\.|\.(?:com|net|org|ru|info|io|me|club|biz|top|to|cc)\b)[^)\]]*[)\]]", "", title, flags=re.I).strip()
        if website.search(artist):
            artist = ""
        artist = re.sub(r"^[A-D][1-9]\s+(?=\S)", "", artist)  # "A1 Tourman": the side of the record
        artist = re.sub(r"(?<=\w)\s*\(([A-Z]{2,3})\)", r" \1", artist)  # "JOSEPH (CH)": the country code is part of the name
        if re.search(r"\b(?:records?|recordings|rec\.|label)\s*$", artist, re.I):
            artist = ""  # a label, not who made the track: the file name's artist is used instead
        if _SEPARATOR.search(title):
            left = _SEPARATOR.split(title, maxsplit=1)[0]
            if not artist or normalize_match_text(left) == normalize_match_text(artist) or normalize_match_text(artist) in normalize_match_text(left):
                # the whole "Artist - Title" sits in the title tag: read it like a file name (country codes, MASTER_16 Bit, versions)
                parsed = cls.parse_filename(title)
                artist = artist or parsed["artist_full"]
                title = parsed["title"] + "".join(f" ({tag})" for tag in parsed["mix_tags"])
        return {name: value for name, value in (("artist", artist), ("title", title)) if value}

    @classmethod
    def build(cls, filename: str, metadata: dict[str, Any] | None = None) -> dict[str, Any]:
        metadata = cls._clean_tags(metadata or {})
        parsed = cls.parse_filename(filename)
        artist_full = cls._clean_component(metadata.get("artist") or parsed["artist_full"] or parsed["artist"])
        artist = cls._primary_artist(artist_full)
        title = cls._clean_component(metadata.get("title") or parsed["title"])
        # "In your eyes In your eyes": a phrase written twice; one word twice is a real title ("Baiana Baiana", "Bang Bang")
        title = re.sub(r"^(\S+(?:\s+\S+)+?)\s+\1$", r"\1", title, flags=re.I)
        if artist and normalize_match_text(artist_full) == normalize_match_text(title):
            # the whole name written into both fields says nothing about who the artist is
            artist_full = artist = ""
        qualifiers = list(parsed["mix_tags"])
        supplied_title = str(metadata.get("title") or "")
        qualifiers.extend(cls._extract_qualifiers(supplied_title))
        unique_qualifiers = []
        seen_qualifiers = set()
        for qualifier in qualifiers:
            normalized = normalize_match_text(qualifier)
            if normalized and normalized not in seen_qualifiers:
                seen_qualifiers.add(normalized)
                unique_qualifiers.append(qualifier)
        qualifiers = unique_qualifiers

        candidates = []
        if artist and title:
            candidates.extend((f"{artist} {title}", f"{title} {artist}"))
        title_without_feature = _FEATURE_SEPARATOR.split(title, maxsplit=1)[0].strip(" ._-–—")
        if title_without_feature and normalize_match_text(title_without_feature) != normalize_match_text(title):
            if artist:
                candidates.append(f"{artist} {title_without_feature}")
            candidates.append(title_without_feature)
            if artist:
                candidates.append(f"{title_without_feature} {artist}")
        if title and qualifiers:
            candidates.append(f"{title} {' '.join(qualifiers)}")
        if title:
            candidates.append(title)
        if artist_full and artist and normalize_match_text(artist_full) != normalize_match_text(artist) and title:
            candidates.append(f"{artist_full} {title}")
        if artist and qualifiers:
            candidates.append(f"{artist} {' '.join(qualifiers)} {title}".strip())

        queries = []
        seen = set()
        for candidate in candidates:
            normalized = normalize_match_text(candidate)
            if normalized and normalized not in seen:
                seen.add(normalized)
                queries.append(candidate)
        return {
            "filename": Path(str(filename or "")).name,
            "artist": artist,
            "artist_full": artist_full,
            "title": title,
            "mix_tags": qualifiers,
            "queries": queries[:8],
            "version_guesses": parsed.get("version_guesses", []),
        }

    @classmethod
    def swapped(cls, query: dict[str, Any]) -> dict[str, Any] | None:
        """The same name with artist and title the other way round: many files are named "Title - Artist" ("Bad Romance - Lady
        Gaga", "NO FLOWERS - JERI"). None when the name has no artist / title pair to swap."""
        artist, title = str(query.get("artist_full") or query.get("artist") or ""), str(query.get("title") or "")
        if not artist or not title or normalize_match_text(artist) == normalize_match_text(title):
            return None
        tags = "".join(f" ({tag})" for tag in query.get("mix_tags") or [])
        swapped = cls.build(f"{title} - {artist}{tags}")
        for name in ("local_bpm", "local_key", "local_duration"):
            if name in query:
                swapped[name] = query[name]
        return swapped

    @staticmethod
    def _extract_qualifiers(value: str) -> list[str]:
        extracted = []
        for groups in re.findall(r"\(([^)]*)\)|\[([^\]]*)\]|\{([^}]*)\}", value):
            raw = next((item for item in groups if item), "")
            # an export note is not a version of the track: "(MSTR V1)", "(Final MSTR)", "[PHR.48kHz]", "(24)", "(Pampa032)" (a
            # catalogue number); what stays of "[Extended Mix V5]" is "Extended Mix"
            if _QUALITY_TAG.search(raw) or re.search(r"\d\s*k?hz\b", raw, re.I):
                continue
            qualifier = _NOISE_WORD.sub(" ", raw)
            if qualifier != raw:  # next to an export word, "Correct" / "Fixed" describe the export too: "[Master Correct]"
                qualifier = re.sub(r"\b(?:correct(?:ed)?|fix(?:ed)?)\b", " ", qualifier, flags=re.I)
            qualifier = re.sub(r"[_\s]+", " ", qualifier).strip(" ._-–—")
            if qualifier and not qualifier.isdigit() and not re.fullmatch(r"[A-Za-z]{2,}\d{3,}", qualifier):
                extracted.append(qualifier)
        return extracted


def normalize_title_words(value: str | None) -> str:
    return unicodedata.normalize("NFKD", str(value or "")).casefold()


# (with the usual typos of "Extended" / "Original": "Extented Mix", "Orginal Mix" are no remixer's name)
_VERSION_FILLER = r"\b(?:mashup|mash-up|remix|rmx|rework|bootleg|flip|vip|edit|re-?edit|treat|extended|exten?t\w*|extnd\w*|ext|original|orig\w*|org[ia]n\w*|radio|club|mix|version|short|album|single|main|full|dub|instrumental|vocal|acapella|acoustic|deep|piano|by|part|pt|s|v\d+|\d+)\b"


def _is_named_edit(tag: Any) -> bool:
    """"PA NGU's Cape Town Summer Edit" is somebody's own version, unlike "Radio Edit" or "Extended Edit"."""
    text = str(tag or "")
    # also "Chris Lake Extended", "SIDEPIECE Treat", "Rameen Afro Dub Mix", "Extended Mix By Fuvi Clan": a name next to a version word
    return bool(re.search(r"\b(?:(?:re-?)?edit|extended|treat|rmx|dub|mix|version)\b", text, re.I)) and bool(re.findall(r"[^\W_]+", re.sub(_VERSION_FILLER, " ", text, flags=re.I)))


def remix_parts(mix_tags: Any) -> list[str]:
    """Remixer name pieces to look for: "A M R Remix" -> ["amr"], "Ape Drums Remix Part 2" -> ["ape", "drums"];
    a named edit counts too: "PA NGU's Cape Town Summer Edit" -> ["pa", "ngu", "cape", "town", "summer"]."""
    for tag in mix_tags or []:
        if re.search(r"\b(?:remix|rework|bootleg|flip|vip|mashup|mash-up)\b", str(tag), re.I) or _is_named_edit(tag):
            words = re.findall(r"[^\W_]+", re.sub(_VERSION_FILLER, " ", str(tag), flags=re.I))
            words = [normalize_match_text(word) for word in words if normalize_match_text(word)]
            if words and all(len(word) == 1 for word in words):
                words = ["".join(words)]
            return [word for word in words if len(word) >= 2]
    return []


_REMIX_WORD = re.compile(r"\b(?:remix|rmx|rework|bootleg|flip|vip|mashup|mash-up)\b", re.I)
_PLAIN_VERSION = re.compile(r"^(?:(?:original|extended|radio|club|short|album|single|main|full)\s*)*(?:mix|edit|version)?$", re.I)


def _is_remix_text(value: Any) -> bool:
    return bool(_REMIX_WORD.search(str(value or ""))) or _is_named_edit(value)


def title_similarity(target: dict[str, Any], candidate: dict[str, Any]) -> float:
    """The title as written in the file against the card's title. Words the file keeps in brackets that are not a version
    ("Dished (Male Stripper)") belong to the title; the card's own bracketed part may be missing from the file."""
    title = str(target.get("title") or "")
    extras = [str(tag) for tag in target.get("mix_tags") or [] if not _is_remix_text(tag) and not _PLAIN_VERSION.match(str(tag).strip())]
    mine = [title] + [f"{title} {extra}" for extra in extras] + ([f"{title} {' '.join(extras)}"] if len(extras) > 1 else [])
    card = str(candidate.get("title") or "")
    theirs = [card, re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", card)]
    return max((similarity(first, second) for first in mine for second in theirs if first.strip() and second.strip()), default=0.0)


def same_artist_name(first: str, second: str) -> bool:
    """One artist under two spellings: "Darco" / "DARCO 09", "Fisher" / "FISHER (OZ)", "AIKON" / "Aikon". Merely similar names are
    other people: "Kususa" is not "Kushu.", "Malkin" is not "Marlin"."""
    a, b = normalize_match_text(first), normalize_match_text(second)
    if not a or not b:
        return False
    if a == b or SequenceMatcher(None, a, b).ratio() >= 0.9:
        return True
    shorter, longer = sorted((a, b), key=len)
    # the longer one only adds a tag the shorter lacks: a country, a number, an initial
    return len(shorter) >= 4 and longer.startswith(shorter) and len(longer) - len(shorter) <= 3


def artist_similarity(target: dict[str, Any], candidate: dict[str, Any]) -> float:
    """Collaborations are listed in any order and any length: "&ME, Rampa, Adam Port" is "Rampa, Adam Port, &ME"."""
    card = str(candidate.get("artist") or "")
    full = str(target.get("artist_full") or target.get("artist") or "")
    direct = max(similarity(target.get("artist"), card), similarity(full, card))
    mine, theirs = artist_names(full), artist_names(card)
    if not mine or not theirs:
        return direct
    found = sum(1 for name in mine if any(same_artist_name(name, other) for other in theirs))
    coverage = found / len(mine)
    first_found = any(same_artist_name(mine[0], other) for other in theirs)
    # spelling closeness of the whole credit only counts when it is near-identical: a look-alike name is another artist
    return max(direct if direct >= 0.85 else min(direct, 0.5), coverage, 0.9 if first_found else 0.0)


def _artist_in_title(target: dict[str, Any], candidate: dict[str, Any]) -> dict[str, Any] | None:
    """A file without an artist ("Brunello Science Fiction Original Mix") usually has the artist inside its title. A card fits only
    when its artist is among the title's words and the words left over are its title: "Brunello" + "Science Fiction" fits, while a
    track called "Science Fiction" by an artist called "Science Fiction" leaves "Brunello", which is not its title."""
    remaining = re.findall(r"\w+", normalize_title_words(target.get("title")))
    # the remixer in brackets ("Like Dat (Ape Drums Remix)") is often the card's artist too
    version_words = set(re.findall(r"\w+", normalize_title_words(" ".join(str(tag) for tag in target.get("mix_tags") or []))))
    card_artist = str(candidate.get("artist") or "")
    found = False
    for name in artist_names(card_artist) or [card_artist]:
        words = re.findall(r"\w+", normalize_title_words(name))
        if len(words) > 1 and words[-1] not in remaining and len(words[-1]) <= 2:
            words = words[:-1]  # "Toni B", "Yasha F", "Skuro (IT)": the initial or country may be left out of the file name
        if words and all(word in remaining for word in words):
            for word in words:
                if word in remaining:  # a word twice in the card's credit ("Kool & The Gang", "Jackie (IT)") is in the file once
                    remaining.remove(word)
            found = True
        elif words and all(word in version_words for word in words):
            found = True
    if not found:
        # names written with a slash or dots ("Tri/xon - WORK/OUT") are one word in the file ("Trixon WORKOUT"): compare letters only
        compact_title = normalize_match_text(target.get("title"))
        for name in artist_names(card_artist) or [card_artist]:
            compact = normalize_match_text(name)
            if len(compact) >= 3 and compact_title.startswith(compact):
                remaining = [compact_title[len(compact):]]
                found = True
                break
    if found:
        card_version = set(re.findall(r"\w+", normalize_title_words(candidate.get("mix_name")))) | {"remix", "edit", "rework", "bootleg", "mix", "extended", "original"}
        kept = [word for word in remaining if word not in card_version]
        remaining = kept or remaining
    if not found or not "".join(remaining):
        return None
    return {**target, "artist": card_artist, "artist_full": card_artist, "title": " ".join(remaining)}


def version_artists(mix_tags: Any) -> list[str]:
    """Who made this version, as written: "Reinaldo Silva & Xtremo Soul Remix" -> ["Reinaldo Silva", "Xtremo Soul"],
    "PA NGU's Cape Town Summer Edit" -> ["PA NGU"], "DMario Mashup" -> ["DMario"]."""
    for tag in mix_tags or []:
        text = str(tag)
        if not (_REMIX_WORD.search(text) or _is_named_edit(text)):
            continue
        text = re.sub(r"['’]s\b.*$", "", text)
        text = re.sub(_VERSION_FILLER, " ", text, flags=re.I)
        names = [name.strip() for name in artist_names(re.sub(r"\s+", " ", text)) if len(normalize_match_text(name)) >= 2]
        if names:
            return names
    return []


def _as_remixer_card(target: dict[str, Any], candidate: dict[str, Any]) -> dict[str, Any]:
    """The remixer's own card ("Chambord - Vogue (Extended Mix)") is the file "Madonna - Vogue (Chambord Remix)": the remixer is
    then the artist to compare, and the card's plain version is that remix."""
    remixers = remix_parts(target.get("mix_tags"))
    card_artist = normalize_match_text(candidate.get("artist"))
    # ...only when the card is theirs alone: "TBS, Oslo Soul Children, The Twinz - Ordinary" is a pop song the remixers sang on,
    # not "Alex Wann - Ordinary (The Twinz & TBS Rework)"
    version = normalize_match_text(" ".join(map(str, target.get("mix_tags") or [])))
    theirs = all(normalize_match_text(name) in version for name in artist_names(candidate.get("artist")))
    if remixers and target.get("artist") and theirs and all(part in card_artist for part in remixers[:2]):
        return {**target, "artist": candidate.get("artist"), "artist_full": candidate.get("artist"), "mix_tags": []}
    return target


def is_confident_match(target: dict[str, Any], candidate: dict[str, Any]) -> bool:
    """Reject look-alikes: the title must really match, and the artist too when both sides have one."""
    own_artist = bool(target.get("artist"))
    if not target.get("artist") and candidate.get("artist") and target.get("title"):
        target = _artist_in_title(target, candidate)
        if target is None:
            return False  # same title, but nothing in the file names this card's artist
    first = set(re.findall(r"\w+", normalize_title_words(target.get("title"))))
    second = set(re.findall(r"\w+", normalize_title_words(candidate.get("title"))))
    # one shared word is not the same title: "Alone" is not "Lost N' Alone", "Detroit" is not "Lwc Detroit"
    # ...unless the extra words are only the version ("Reunite - Alex Lowen Remix" on a card for "Reunite (Alex Lowen Remix)")
    version_words = set(re.findall(r"\w+", normalize_title_words(" ".join([*map(str, target.get("mix_tags") or []), str(candidate.get("mix_name") or "")]))))
    version_words |= {"remix", "edit", "mix", "extended", "original", "radio", "version", "rework", "feat", "ft"}
    first_core, second_core = first - (version_words - second), second - (version_words - first)
    if first and second and (first <= second or second <= first) and not (first ^ second) - version_words:
        first_core = second_core = first & second
    shorter_inside_longer = bool(first_core and second_core) and (first_core == second_core or min(len(first_core), len(second_core)) >= 2) and (first_core <= second_core or second_core <= first_core)
    # (a file without its own artist may keep a co-artist the card does not list: "TOBEHONEST & Broken Hill Zero Tolerance")
    if own_artist and shorter_inside_longer and second_core < first_core and any(not word.isdigit() for word in first_core - second_core):
        # the card may add a subtitle or a guest ("Lose Yourself to Dance (feat. Pharrell)"), but the file naming more words than the
        # card means another title
        shorter_inside_longer = False
    target = _as_remixer_card(target, candidate)
    # letters swapped by a typo in the file name ("Tridipi" for the card's "Tripidi"): the same letters, the same artist exactly
    letters = [sorted(re.sub(r"\W", "", normalize_title_words(value.get("title")))) for value in (target, candidate)]
    swapped_letters = own_artist and len(letters[0]) >= 5 and letters[0] == letters[1] and artist_similarity(target, candidate) >= 0.95
    if not shorter_inside_longer and not swapped_letters and title_similarity(target, candidate) < 0.85:
        return False
    # a name without a dash that ends in "<someone> Edit / Remix" is that person's version: the card must name them
    guesses = target.get("version_guesses") or []
    if guesses and normalize_match_text(guesses[-1]) not in normalize_match_text(f"{candidate.get('mix_name', '')} {candidate.get('title', '')} {candidate.get('artist', '')}"):
        return False
    haystack = normalize_match_text(f"{candidate.get('mix_name', '')} {candidate.get('title', '')}")
    parts = remix_parts(target.get("mix_tags"))
    # a different version (original / other remixer) has a different genre: the remixer's name (its first words) must be on the
    # card; the rest may be a description ("PA NGU Edit" is the card of "PA NGU's Cape Town Summer Edit")
    if any(part not in haystack for part in parts[:2]):
        return False
    if target.get("artist") and candidate.get("artist"):
        # 0.6, not lower: "Malkin" must not pass for "Papa Marlin" (a namesake title by other artists has another genre)
        if artist_similarity(target, candidate) < 0.6:
            return False
    return True


def track_match_score(target: dict[str, Any], candidate: dict[str, Any]) -> float:
    target = _as_remixer_card(target, candidate)
    if not target.get("artist") and candidate.get("artist") and target.get("title"):
        split = _artist_in_title(target, candidate)
        if split is None:
            return min(0.5, title_similarity(target, candidate))  # stays below the "this is the track" line
        target = split
    title_score = title_similarity(target, candidate)
    target_artist = target.get("artist")
    artist_score = artist_similarity(target, candidate) if target_artist else 0.5
    mix_tags = [str(value).strip() for value in target.get("mix_tags", []) if str(value).strip()]
    candidate_mix = str(candidate.get("mix_name") or "").strip()
    target_is_remix = bool(remix_parts(mix_tags))
    # Somebody's remix of the track is another release with its own genre: when the file is not that remix, the plain versions go first.
    foreign_remix = not target_is_remix and _is_remix_text(candidate_mix)
    if mix_tags and candidate_mix:
        mix_score = similarity(" ".join(mix_tags), candidate_mix)
        if not target_is_remix and not foreign_remix:
            # Original / Extended / Radio / Short Edit of the same track share the genre: a different plain version is still the track.
            mix_score = max(mix_score, 0.7)
        title_weight = 0.58 if target_artist else 0.76
        artist_weight = 0.22 if target_artist else 0.0
        score = title_score * title_weight + artist_score * artist_weight + mix_score * 0.20
    elif target_artist and candidate.get("artist"):
        score = title_score * 0.72 + artist_score * 0.28
    else:
        score = title_score
    if target_artist and candidate.get("artist") and artist_score < 0.6:
        # Same title, another artist: thousands of tracks are called "Move". Such a card stays below the "this is the track" line
        # unless the file's own tempo and length confirm it (verify_against_local adds to the score).
        score = min(score, 0.5)
    return max(0.0, score - 0.15) if foreign_remix else score
