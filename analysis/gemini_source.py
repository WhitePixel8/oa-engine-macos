"""AI web search: Google's Gemini API with Google Search grounding (free daily quota; the user's own API key).

The model searches Google itself through the official API - no browser window, no robot check - and answers with the genre
the stores and DJ sites give this exact track. It is asked only when Beatport, Apple Music and Discogs do not carry the track.
"""
import json
import re
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .genre_names import canonical_genre, is_known_genre
from .models import SourceResult
from .source_keys import SourceKeys

_API = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
# the rolling alias first (it always points at the current Flash model), a fixed model as the fallback
_MODELS = ("gemini-flash-latest", "gemini-2.5-flash")
_ANSWER = re.compile(r"GENRE:\s*(?P<genre>[^|\n]+?)\s*\|\s*SUBGENRE:\s*(?P<sub>[^|\n]+?)\s*\|\s*CONFIDENCE:\s*(?P<conf>high|medium|low)", re.I)
_MATCH = {"high": 0.8, "medium": 0.66, "low": 0.0}  # 0.7+ lets the answer stand as the track's genre; medium only joins the web evidence

_PROMPT = """Find the music genre of this exact track as music stores (Beatport, Traxsource, Juno Download, Bandcamp) or DJ sites list it.
Track: {track}
Use only results about this exact track: same artist, same title and the same version (a remix by someone else is another track).
Answer in exactly one line, nothing else:
GENRE: <genre> | SUBGENRE: <genre or none> | CONFIDENCE: <high|medium|low> | SOURCE: <site name>
CONFIDENCE is high only when a store page of this exact track names the genre. If you cannot find this track, answer:
GENRE: unknown | SUBGENRE: none | CONFIDENCE: low | SOURCE: none"""


class GeminiSearchProvider:
    MIN_INTERVAL = 6.5   # the free tier allows about 10 requests a minute
    MAX_WAIT = 20.0

    def __init__(self, keys: SourceKeys | None = None, timeout: float = 30.0, fetch: Any | None = None) -> None:
        self.keys = keys or SourceKeys()
        self.timeout = timeout
        self._fetch = fetch or self._http
        self._lock = threading.Lock()
        self._next_request = 0.0
        self._paused_until = 0.0
        self._model = _MODELS[0]
        self._cache: dict[str, tuple[float, SourceResult]] = {}

    @property
    def key_available(self) -> bool:
        return bool(self.keys.get("gemini"))

    def lookup(self, track: dict[str, Any], tasks: list[str] | None = None) -> SourceResult | None:
        if "genre" not in set(tasks or ("genre",)):
            return None
        key = self.keys.get("gemini")
        if not key:
            return None
        name = " - ".join(part for part in (str(track.get("artist") or "").strip(), str(track.get("title") or "").strip()) if part)
        mix = " ".join(str(tag) for tag in track.get("mix_tags") or [] if str(tag).strip())
        if mix:
            name += f" ({mix})"
        if not name:
            return None
        cache_key = name.casefold()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and time.monotonic() - cached[0] < 3600:
                return cached[1]
            now = time.monotonic()
            if now < self._paused_until:
                return SourceResult(source="gemini", error="Лимит Gemini на сейчас исчерпан; AI-поиск на паузе.")
            wait = self._next_request - now
            if wait > self.MAX_WAIT:
                return SourceResult(source="gemini", error="Слишком много запросов к Gemini в очереди.")
            self._next_request = max(now, self._next_request) + self.MIN_INTERVAL
        if wait > 0:
            time.sleep(wait)
        body = {"contents": [{"parts": [{"text": _PROMPT.format(track=name)}]}], "tools": [{"google_search": {}}],
                "generationConfig": {"temperature": 0}}
        try:
            reply = self._ask(body, key)
        except HTTPError as error:
            if error.code == 429:
                with self._lock:
                    self._paused_until = time.monotonic() + 120
            hint = " (проверь ключ)" if error.code in (400, 401, 403) else " (дневной лимит)" if error.code == 429 else ""
            return SourceResult(source="gemini", error=f"Gemini вернул ошибку {error.code}{hint}.")
        except (URLError, TimeoutError, OSError, ValueError) as error:
            return SourceResult(source="gemini", error="Gemini недоступен: " + str(error)[:120])
        result = self.parse(reply)
        with self._lock:
            if len(self._cache) >= 300:
                self._cache.pop(min(self._cache, key=lambda item: self._cache[item][0]), None)
            self._cache[cache_key] = (time.monotonic(), result)
        return result

    def _ask(self, body: dict[str, Any], key: str) -> dict[str, Any]:
        for model in dict.fromkeys((self._model, *_MODELS)):
            try:
                reply = self._fetch(_API.format(model=model), body, key)
                self._model = model
                return reply
            except HTTPError as error:
                if error.code != 404:  # 404: this model name is gone, try the next one
                    raise
        raise ValueError("ни одна модель Gemini не ответила")

    @staticmethod
    def parse(reply: dict[str, Any]) -> SourceResult:
        candidate = (reply.get("candidates") or [{}])[0]
        text = " ".join(str(part.get("text") or "") for part in (candidate.get("content") or {}).get("parts") or [])
        grounding = candidate.get("groundingMetadata") or {}
        pages = [chunk.get("web") or {} for chunk in grounding.get("groundingChunks") or []]
        found = _ANSWER.search(text)
        if not found:
            return SourceResult(source="gemini", error="Gemini ответил не по форме.")
        genre = canonical_genre(found["genre"].strip())
        if not is_known_genre(genre):
            return SourceResult(source="gemini", error="Gemini не нашёл этот трек." if found["genre"].strip().lower() == "unknown" else f"Gemini назвал незнакомый жанр «{found['genre'].strip()[:40]}».")
        confidence = found["conf"].lower()
        if not pages and confidence == "high":
            confidence = "medium"  # an answer without a single searched page is the model's memory, not a lookup
        if confidence == "low":
            return SourceResult(source="gemini", error="Gemini не уверен в жанре этого трека.")
        secondary = canonical_genre(found["sub"].strip())
        secondary = secondary if is_known_genre(secondary) and secondary != genre else None
        source = re.search(r"SOURCE:\s*([^\n|]+)", text)
        return SourceResult(
            source="gemini",
            genre=genre,
            genres=[genre] + ([secondary] if secondary else []),
            genre_secondary=secondary,
            confidence=0.75 if confidence == "high" else 0.55,
            match_score=_MATCH[confidence],
            metadata={"site": source.group(1).strip()[:60] if source else "", "pages": [page.get("title", "") for page in pages[:5]],
                      "url": str(pages[0].get("uri") or "")[:300] if pages else ""},
        )

    def _http(self, url: str, body: dict[str, Any], key: str) -> dict[str, Any]:
        request = Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                          headers={"Content-Type": "application/json", "x-goog-api-key": key})
        with urlopen(request, timeout=self.timeout) as response:  # noqa: S310 - fixed https endpoint
            return json.loads(response.read(2 * 1024 * 1024))
