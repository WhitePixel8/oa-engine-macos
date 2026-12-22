"""How often each source agreed with the user's own genre labels (recorded as `votes` on every saved example)."""
from typing import Any

from .genre_names import canonical_genre
from .query_builder import normalize_match_text

MIN_SAMPLES = 15  # fewer labelled tracks than this say nothing: sources are treated as equally reliable
MARGIN = 0.12


def compute_source_trust(examples: list[dict[str, Any]]) -> dict[str, dict[str, float]]:
    """{source: {"n": labelled tracks the source had an opinion on, "accuracy": share it got right}}. A match with the
    user's subgenre counts as half a hit; the Laplace smoothing keeps a few lucky guesses from looking reliable."""
    totals: dict[str, list[float]] = {}
    for example in examples:
        votes = example.get("votes")
        if not isinstance(votes, dict) or example.get("kind") == "source":
            continue
        primary = normalize_match_text(canonical_genre(example.get("primary")))
        secondary = normalize_match_text(canonical_genre(example.get("secondary")))
        for source, genre in votes.items():
            voted = normalize_match_text(canonical_genre(genre))
            if not voted or not isinstance(source, str):
                continue
            stat = totals.setdefault(source, [0.0, 0.0])
            stat[0] += 1
            stat[1] += 1.0 if voted == primary else 0.5 if secondary and voted == secondary else 0.0
    return {source: {"n": int(count), "accuracy": round((hits + 1) / (count + 2), 3)} for source, (count, hits) in totals.items()}


def trust_prefers(trust: dict[str, dict[str, float]] | None, better: str, worse: str) -> bool:
    """True only when both sources have enough labelled tracks and `better` was clearly more often right."""
    first, second = (trust or {}).get(better), (trust or {}).get(worse)
    return bool(first and second and first["n"] >= MIN_SAMPLES and second["n"] >= MIN_SAMPLES and first["accuracy"] > second["accuracy"] + MARGIN)


class LabelTrust:
    """Callable for ConsensusEngine: re-reads the genre database only when the file has changed."""

    def __init__(self, path=None) -> None:
        self._path = path
        self._stamp: tuple[float, int] | None = None
        self._value: dict[str, dict[str, float]] = {}

    def __call__(self) -> dict[str, dict[str, float]]:
        from pathlib import Path

        from .genre_learning import GenreLearningStore, default_genre_learning_path

        path = Path(self._path) if self._path else default_genre_learning_path()
        try:
            stat = path.stat()
        except OSError:
            return {}
        stamp = (stat.st_mtime, stat.st_size)
        if stamp != self._stamp:
            self._value = compute_source_trust(GenreLearningStore(path).load())
            self._stamp = stamp
        return self._value
