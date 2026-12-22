import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any


from payment.genre_example import validate_example, _FINGERPRINT_PATTERN

_MAX_EXAMPLES = 5000


def _example_priority(example: dict[str, Any]) -> int:
    if example.get("kind") == "corrected":
        return 4
    if example.get("kind") == "accepted":
        return 3
    if example.get("kind") == "source" and example.get("source") == "beatport":
        return 2
    if example.get("kind") == "source" and example.get("source") == "spotify":
        return 1
    return 0


def default_genre_learning_path() -> Path:
    if getattr(sys, "frozen", False):
        from app_paths import resource  # the genre database ships inside _internal in the built app
        return resource("genre database") / "genre-learning.json"
    root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return root / "THE ROLL" / "genre-learning.json"


class GenreLearningStore:
    def __init__(self, path: str | Path | None = None) -> None:
        self.path = Path(path) if path else default_genre_learning_path()
        self._lock = threading.RLock()
        self._protected = path is None and sys.platform == "darwin" and not getattr(sys, "frozen", False)

    def load(self) -> list[dict[str, Any]]:
        with self._lock:
            if not self.path.exists():
                return []
            data = self.path.read_bytes()
            legacy = self._protected and data.lstrip().startswith(b"{")
            if self._protected and not legacy:
                from payment.mac_store import decrypt
                data = decrypt(data, b"OAGENRE1:")
            document = json.loads(data)
            if not isinstance(document, dict) or document.get("version") != 1 or not isinstance(document.get("examples"), list):
                raise ValueError("Genre learning file has an unsupported format.")
            rows = [self._validate(example) for example in document["examples"]]
            if legacy:
                self._write(rows)
            return rows

    def upsert_many(self, examples: Any) -> int:
        if not isinstance(examples, list) or not examples or len(examples) > 250:
            raise ValueError("Send between 1 and 250 genre examples.")
        return self.merge(examples)

    def merge(self, examples, *, importing=False):
        validated = [self._validate(example) for example in examples]
        with self._lock:
            current = {item["fingerprint"]: item for item in self.load()}
            changed = 0
            for example in validated:
                existing = current.get(example["fingerprint"])
                if existing and (_example_priority(existing) > _example_priority(example) or (importing and _example_priority(existing) == _example_priority(example))):
                    continue
                if existing and existing.get("embedding") and not example.get("embedding"):
                    example["embedding"] = existing["embedding"]
                    example["embedding_version"] = existing["embedding_version"]
                example["updated_at"] = time.time()
                current[example["fingerprint"]] = example
                changed += 1
            if importing and len(current) > _MAX_EXAMPLES:
                raise ValueError('В памяти больше 5000 записей. Импорт отменён без удаления правок.')
            records = sorted(current.values(), key=lambda item: item["updated_at"])[-_MAX_EXAMPLES:]
            self._write(records)
            return changed

    def remove_many(self, fingerprints: Any) -> int:
        if not isinstance(fingerprints, list) or len(fingerprints) > 250:
            raise ValueError("Send up to 250 audio fingerprints to forget.")
        if any(not isinstance(value, str) or not _FINGERPRINT_PATTERN.fullmatch(value) for value in fingerprints):
            raise ValueError("A genre-learning fingerprint is invalid.")
        requested = {value.rsplit(":", 1)[-1] for value in fingerprints}
        if not requested:
            return 0
        with self._lock:
            existing = self.load()
            retained = [example for example in existing if example["fingerprint"] not in requested]
            removed = len(existing) - len(retained)
            if removed:
                self._write(retained)
            return removed

    def remove_label(self, value: Any) -> int:
        if not isinstance(value, dict):
            raise ValueError("A genre label selection must be an object.")
        primary = value.get("primary")
        secondary = value.get("secondary", "")
        if not isinstance(primary, str) or not primary.strip() or len(primary) > 80:
            raise ValueError("A genre label selection needs a valid primary genre.")
        if not isinstance(secondary, str) or len(secondary) > 80:
            raise ValueError("A genre label selection has an invalid subgenre.")
        selected = (primary.strip().casefold(), secondary.strip().casefold())
        with self._lock:
            existing = self.load()
            retained = [
                example for example in existing
                if (example["primary"].casefold(), example["secondary"].casefold()) != selected
            ]
            removed = len(existing) - len(retained)
            if removed:
                self._write(retained)
            return removed

    def clear(self) -> int:
        with self._lock:
            removed = len(self.load())
            if removed:
                self._write([])
            return removed

    _validate = staticmethod(validate_example)

    def _write(self, examples: list[dict[str, Any]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        document = {"version": 1, "examples": examples}
        data = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode()
        if self._protected:
            from payment.mac_store import encrypt
            data = encrypt(data, b"OAGENRE1:")
        temporary_path = None
        try:
            with tempfile.NamedTemporaryFile(
                "wb", dir=self.path.parent,
                prefix=self.path.name + ".", suffix=".tmp", delete=False
            ) as temporary_file:
                temporary_path = Path(temporary_file.name)
                temporary_file.write(data)
                temporary_file.flush()
                os.fsync(temporary_file.fileno())
            os.replace(temporary_path, self.path)
        finally:
            if temporary_path and temporary_path.exists():
                temporary_path.unlink()
