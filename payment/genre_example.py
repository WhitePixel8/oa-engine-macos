import math
import re
import time
from typing import Any

_FINGERPRINT_PATTERN = re.compile(r"^(?:[a-z0-9-]+:)?[a-f0-9]{64}$")  # engine files carry an "engine-file-sha256-v1:" prefix
_MAX_PROFILE_ENTRIES = 256
_MAX_EMBEDDING_DIMENSIONS = 512
_GENRE_EMBEDDING_VERSION = "clap-htsat-unfused-audio-embedding-512-v1"


def validate_example(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError("Each genre example must be an object.")
    fingerprint = value.get("fingerprint")
    if not isinstance(fingerprint, str) or not _FINGERPRINT_PATTERN.fullmatch(fingerprint):
        raise ValueError("A genre example has an invalid audio fingerprint.")
    fingerprint = fingerprint.rsplit(":", 1)[-1]
    primary = value.get("primary")
    secondary = value.get("secondary", "")
    kind = value.get("kind")
    if not isinstance(primary, str) or not primary.strip() or len(primary) > 80:
        raise ValueError("A genre example needs a valid primary genre.")
    if not isinstance(secondary, str) or len(secondary) > 80:
        raise ValueError("A genre example has an invalid secondary genre.")
    if secondary.strip().casefold() == primary.strip().casefold():
        secondary = ""
    source = value.get("source")
    if kind not in {"corrected", "accepted", "source"}:
        raise ValueError("A genre example must be corrected, accepted, or sourced.")
    if kind == "source" and source not in {"beatport", "spotify"}:
        raise ValueError("A sourced genre example must identify Beatport or Spotify.")
    profile_version = value.get("profile_version", "clap-htsat-unfused-taxonomy-v2")
    if not isinstance(profile_version, str) or not profile_version or len(profile_version) > 80:
        raise ValueError("A genre example has an invalid profile version.")
    raw_profile = value.get("profile")
    if not isinstance(raw_profile, dict) or not raw_profile or len(raw_profile) > _MAX_PROFILE_ENTRIES:
        raise ValueError("A genre example needs a valid model profile.")
    profile: dict[str, float] = {}
    for name, score in raw_profile.items():
        if not isinstance(name, str) or not name.strip() or len(name) > 80:
            raise ValueError("A genre profile contains an invalid label.")
        try:
            number = float(score)
        except (TypeError, ValueError) as error:
            raise ValueError("A genre profile contains a nonnumeric score.") from error
        if not math.isfinite(number) or number < 0 or number > 1:
            raise ValueError("A genre profile score is outside the supported range.")
        profile[name] = number
    result = {
        "fingerprint": fingerprint,
        "primary": primary.strip(),
        "secondary": secondary.strip(),
        "profile_version": profile_version,
        "profile": profile,
        "kind": kind,
        "updated_at": float(value.get("updated_at") or time.time()),
    }
    if kind == "source":
        result["source"] = source
    bpm = value.get("bpm")
    if isinstance(bpm, (int, float)) and not isinstance(bpm, bool) and math.isfinite(bpm) and 40 <= bpm <= 260:
        result["bpm"] = round(float(bpm), 1)
    artist = value.get("artist")
    if isinstance(artist, str) and artist.strip():
        result["artist"] = artist.strip()[:80]
    raw_votes = value.get("votes")
    if isinstance(raw_votes, dict):
        # what each source answered when this label was made; trust.py turns it into "how often is each source right"
        votes = {str(name)[:20]: str(genre).strip()[:80] for name, genre in list(raw_votes.items())[:8]
                 if isinstance(name, str) and isinstance(genre, str) and genre.strip()}
        if votes:
            result["votes"] = votes
    features = value.get("features")
    if features is not None:
        if not isinstance(features,list) or len(features)!=38 or any(
                x is not None and (type(x) not in (int,float) or not math.isfinite(x) or abs(x)>1e7) for x in features):
            raise ValueError("Invalid acoustic features")
        result["features"] = features
    raw_embedding = value.get("embedding")
    embedding_version = value.get("embedding_version")
    if raw_embedding is not None or embedding_version is not None:
        if embedding_version != _GENRE_EMBEDDING_VERSION:
            raise ValueError("A genre example has an unsupported audio embedding version.")
        if not isinstance(raw_embedding, list) or len(raw_embedding) != _MAX_EMBEDDING_DIMENSIONS:
            raise ValueError("A genre example needs a 512-value audio embedding.")
        embedding = []
        for raw_value in raw_embedding:
            try:
                number = float(raw_value)
            except (TypeError, ValueError) as error:
                raise ValueError("An audio embedding contains a nonnumeric value.") from error
            if not math.isfinite(number) or abs(number) > 1:
                raise ValueError("An audio embedding value is outside the normalized range.")
            embedding.append(number)
        result["embedding_version"] = embedding_version
        result["embedding"] = embedding
    return result
