import re
from pathlib import Path
from typing import Any

from .query_builder import normalize_match_text
from .web_search import _FALLBACK_GENRE_RULES as _FALLBACK_RULES, _GENRE_RULES

# Store-specific labels (mostly Beatport) that name a genre differently from the app's own list.
_ALIASES = {
    "brazilianfunk": "Baile Funk",
    "drumbass": "Drum and Bass",
    "melodichousetechno": "Melodic House",
    "nudiscodisco": "Nu-Disco",
    "organichousedowntempo": "Organic House",
    "technopeaktimedriving": "Peak Time Techno",
    "technorawdeephypnotic": "Hypnotic Techno",
    "ukgaragebassline": "UK Garage",
    "electroclassicdetroitmodern": "Electro",
    "harddancehardcore": "Hardcore",
    "harddancehardcoreneorave": "Hardcore",  # Beatport's current name; below 135 BPM the shop's own tempo makes it Neo Rave (sources.py)
    "reggaedancehall": "Dancehall",
    "trancemainfloor": "Trance",
    "trancerawdeephypnotic": "Trance",
    "140deepdubstepgrime": "Deep Dubstep",
    "breaksbreakbeatukbass": "Breakbeat",
    "popdance": "Dance Pop",
    "danceelectropop": "Dance Pop",
    "trapfuturebass": "Future Bass",
    "reggaedancehalldub": "Dancehall",
    "reggaereggaeton": "Reggaeton",
}
_TAXONOMY = {normalize_match_text(genre): genre for genre, _, _ in _GENRE_RULES}
# Alternative spellings from the taxonomy ("Afro Latino", "Afro-Latin") resolve too; a real genre name always wins over an alias.
for _genre, _aliases, _ in _GENRE_RULES:
    for _alias in _aliases:
        _TAXONOMY.setdefault(normalize_match_text(_alias), _genre)


def canonical_genre(name: Any) -> Any:
    """One spelling per genre ("Deep-House", "deep house", "DeepHouse" -> "Deep House"); unknown names pass through."""
    if not name or not isinstance(name, str):
        return name
    key = normalize_match_text(name)
    target = _ALIASES.get(key)
    return _TAXONOMY.get(normalize_match_text(target), name) if target else _TAXONOMY.get(key, name)


def is_known_genre(name: Any) -> bool:
    """True for a genre (or alias) of the app's own list; used to drop vague tags from outside sources."""
    return bool(name) and isinstance(name, str) and normalize_match_text(name) in _TAXONOMY


# ---- The app's main genre list, genre families and their tempo -------------------------------------------------------------
# Outside sources (shops, Discogs, the AI search, web pages, Spotify) may only answer with a genre of the main list: the club
# genres the audio model knows (GENRE_ANALYSIS_TAXONOMY in src/genre-taxonomy.js) plus the store genres above. A genre of the
# big reference list ("Romantic", "Baroque", ...) is replaced by its parent of the main list, or dropped.
_GROUP = re.compile(r'genreGroup\("([^"]+)"')
_ENTRY = re.compile(r'^\s*\[\s*"([^"]*)"\s*,\s*"[^"]*"\s*(?:,\s*"([^"]*)")?')  # [name, prompt, parent?] (no escaped quotes in the file)


def _read_taxonomy() -> tuple[set[str], dict[str, str], dict[str, str]]:
    """(main list, parent of each genre, family of each genre) from src/genre-taxonomy.js."""
    main: set[str] = set()
    parents: dict[str, str] = {}
    families: dict[str, str] = {}
    for path in (Path(__file__).resolve().parents[1] / "src" / "genre-taxonomy.js", Path(__file__).resolve().parents[2] / "src" / "genre-taxonomy.js"):
        if path.is_file():
            text = path.read_text(encoding="utf-8")
            break
    else:
        return main, parents, families
    in_main = True
    family = ""
    for line in text.splitlines():
        if "GENRE_ANALYSIS_TAXONOMY" in line:
            in_main = False  # everything after the main list is the reference list
        group = _GROUP.search(line)
        if group:
            family = group.group(1)
        entry = _ENTRY.match(line)
        if not entry:
            continue
        key = normalize_match_text(entry.group(1))
        if in_main:
            main.add(key)
        if entry.group(2):
            parents.setdefault(key, entry.group(2))
        families.setdefault(key, family)
    return main, parents, families


_MAIN, _PARENTS, _FAMILIES = _read_taxonomy()
_MAIN.update(normalize_match_text(genre) for genre, _, _ in _FALLBACK_RULES)
for _genre, _, _family in _FALLBACK_RULES:
    _FAMILIES.setdefault(normalize_match_text(_genre), {"Disco": "Disco and groove", "Breaks": "Breaks and bass"}.get(_family, _family))


def main_list_genre(name: Any) -> str | None:
    """The genre as the app's main list names it; a reference-list genre becomes its nearest main-list parent; else None."""
    genre = canonical_genre(name)
    for _ in range(4):
        if not is_known_genre(genre):
            return None
        key = normalize_match_text(genre)
        if key in _MAIN:
            return genre
        parent = _PARENTS.get(key)
        if not parent:
            return None
        genre = canonical_genre(parent)
    return None


def genre_family(name: Any) -> str:
    return _FAMILIES.get(normalize_match_text(canonical_genre(name)), "") if name else ""


# Typical tempo (BPM) of each family, with the genres that differ from their family. HALF_TIME families are often counted at
# double speed by a beat tracker (70 BPM hip-hop read as 140), so the half / double tempo also fits them.
_FAMILY_TEMPO = {
    "House": (110, 135), "Techno": (118, 160), "Trance": (125, 150), "Hard dance": (140, 220), "Breaks and bass": (110, 180),
    "Disco and groove": (95, 135), "African": (95, 130), "Hip-hop and R&B": (60, 115), "R&B, soul and funk": (60, 125),
    "Pop and synth": (70, 140), "Latin and Caribbean": (80, 135), "Reggae and global": (60, 115), "Rock": (70, 200),
    "Punk and hardcore": (120, 240), "Alternative and indie": (70, 190),
}
_GENRE_TEMPO = {
    "amapiano": (100, 120), "rb": (60, 112), "soul": (60, 118), "drumandbass": (160, 180), "jungle": (155, 180), "dubstep": (135, 150), "deepdubstep": (135, 150),
    "psytrance": (135, 150), "hardtechno": (140, 165), "hardtrance": (138, 160), "uptempo": (180, 230), "footwork": (155, 165),
    "downtempo": (60, 115), "chillout": (60, 115), "triphop": (60, 110), "hardstyle": (145, 160), "hardcore": (160, 220),
}
_HALF_TIME = {"Hip-hop and R&B", "R&B, soul and funk", "Reggae and global", "Breaks and bass", "Latin and Caribbean", "Pop and synth"}


def tempo_fits(genre: Any, bpm: float | None) -> str:
    """"yes" (the tempo is typical for the genre), "half" (only at half / double speed), "no", or "unknown"."""
    if not bpm or bpm <= 0 or not genre:
        return "unknown"
    family = genre_family(genre)
    span = _GENRE_TEMPO.get(normalize_match_text(canonical_genre(genre))) or _FAMILY_TEMPO.get(family)
    if not span:
        return "unknown"  # ambient, classical, experimental...: any tempo
    low, high = span[0] - 3, span[1] + 3  # a little slack for a tempo measured slightly off
    if low <= bpm <= high:
        return "yes"
    if family in _HALF_TIME and (low <= bpm / 2 <= high or low <= bpm * 2 <= high):
        return "half"
    return "no"
