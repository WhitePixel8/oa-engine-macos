"""Optional local Beatport metadata. A catalog match is never a fingerprint."""
import math
import os
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from app_paths import resource
from .genre_names import canonical_genre, is_known_genre

_SUFFIX = re.compile(r"(?i)\s*[\[(]?((?:original|extended|radio|club) (?:mix|edit)|extended|[^()[\]]{1,90} remix)[\])]?$")
_VERSION = re.compile(r"(?i)\b(remix|rmx|rework|bootleg|edit|intro|outro|mashup|acapella|instrumental|extended|dub|flip|vip|live)\b")
_SUB = {"Latin Tech": "Latin Tech House", "Afro / Latin": "Afro Latin", "Acid": "Acid House"}


def _key(text):
    return "".join(c for c in text.casefold() if c.isalnum())


def _identity(artist, title):
    if " - " in title:
        prefix, rest = title.split(" - ", 1)
        if not artist or _key(artist) == _key(prefix):
            artist, title = prefix, rest
    match = _SUFFIX.search(title)
    mix = match[1] if match else "Original Mix"
    if match:
        title = title[:match.start()].strip()
    if mix.lower() == "extended":
        mix = "Extended Mix"
    return _key(artist), title, _key(mix)


def lookup(data, path=None, agent=None):
    """Return one unambiguous pair or leave the sound prediction untouched."""
    path = Path(path or os.getenv("OA_BEATPORT_INDEX") or resource("Genre Lab/beatport.sqlite"))
    try:
        duration = float(data.get("duration") or 0)
        if not math.isfinite(duration) or not 0 < duration < 86400:
            return None
        artist, title, filename = (str(data.get(k) or "").strip()[:512] for k in ("artist", "title", "fileName"))
        stem = re.sub(r"(?i)\.(mp3|wav|flac|aiff?|m4a|ogg|opus|aac)$", "", filename)
        stem = re.sub(r"\s+-\s+\d{1,2}[aAbB]\s+-\s+\d{2,3}$", "", stem)
        credit, song, mix = _identity(artist, title or stem)
        if len(credit) < 3 or len(_key(song)) < 3 or _VERSION.search(song):
            return None
        if stem and _VERSION.search(stem):
            if _identity("", stem)[2] != mix or mix == "originalmix":
                return None
        ms = round(duration * 1000)
        if agent is not None and data.get("online") is True:
            from payment.catalog_client import lookup as remote
            try:
                hit = remote(agent, credit, song, mix, ms)
            except (OSError, sqlite3.Error, ValueError, TypeError):
                hit = None
            if hit:
                return _result(*hit, ms)
        if not path.is_file():
            return None
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=.25)) as db:
            if db.execute("pragma user_version").fetchone()[0] != 1:
                return None
            rows = db.execute("""select artist,mix,genre,secondary,id,ms,bpm from tracks
                where title=? collate nocase and ms between ? and ? limit 101""",
                (song, ms - 1500, ms + 1500)).fetchall()
        if len(rows) > 100:
            return None
        hits = [r for r in rows if _key(r[0]) == credit and _key(r[1] or "") == mix]
        if len({r[2:4] for r in hits}) != 1:
            return None
        _, _, raw, sub, uid, length, bpm = min(hits, key=lambda r: (abs(r[5]-ms), r[4]))
        return _result(raw, sub, uid, length, bpm, ms)
    except (OSError, sqlite3.Error, TypeError, ValueError, OverflowError):
        return None


def _result(raw, sub, uid, length, bpm, ms):
    if "/" in raw or "&" in raw:
        # A broad category cannot decide between two styles on its own.
        if not sub or sub.casefold() not in raw.casefold():
            return None
        raw, sub = sub, ""
    genre = canonical_genre(raw)
    secondary = canonical_genre(_SUB.get(sub, sub) or "")
    if not is_known_genre(genre):
        return None
    return dict(genre=genre, secondary=secondary if secondary != genre else "",
                trackId=uid, bpm=bpm, deltaMs=abs(length-ms), source="Beatport archive")
