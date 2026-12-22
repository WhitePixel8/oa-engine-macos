from dataclasses import dataclass, field
from typing import Any


@dataclass
class SourceResult:
    source: str
    bpm: float | None = None
    key: str | None = None
    genre: str | None = None
    genres: list[str] = field(default_factory=list)
    genre_secondary: str | None = None
    genre_candidates: list[dict[str, Any]] = field(default_factory=list)
    confidence: float = 0.5
    match_score: float = 1.0
    error: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "bpm": self.bpm,
            "key": self.key,
            "genre": self.genre,
            "genres": self.genres,
            "genre_secondary": self.genre_secondary,
            "genre_candidates": self.genre_candidates,
            "confidence": round(max(0.0, min(1.0, self.confidence)), 3),
            "match_score": round(max(0.0, min(1.0, self.match_score)), 3),
            "error": self.error,
            "metadata": self.metadata,
        }
