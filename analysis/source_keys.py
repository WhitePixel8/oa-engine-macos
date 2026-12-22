"""The user's own free API keys (AcoustID and friends), kept in a small local file that both the app server and the scanner engine read."""
import json
import os
import re
import tempfile
import threading
from pathlib import Path

_KEY_PATTERNS = {
    "acoustid": re.compile(r"[A-Za-z0-9]{6,40}"),
    "discogs": re.compile(r"[A-Za-z0-9]{20,60}"),
    "gemini": re.compile(r"[A-Za-z0-9_.\-]{30,120}"),  # "AIza…" and the newer "AQ.…" keys of Google AI Studio
    "lastfm": re.compile(r"[0-9a-fA-F]{32}"),
}
_ENVIRONMENT_NAMES = {"acoustid": "ACOUSTID_API_KEY", "discogs": "DISCOGS_TOKEN", "gemini": "GEMINI_API_KEY", "lastfm": "LASTFM_API_KEY"}


def default_keys_path() -> Path:
    override = os.getenv("THE_ROLL_KEYS_FILE")
    if override:
        return Path(override)
    root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    return root / "THE ROLL" / "source-keys.json"


class SourceKeys:
    NAMES = tuple(_KEY_PATTERNS)

    def __init__(self, path: str | Path | None = None) -> None:
        self.path = Path(path) if path else default_keys_path()
        self._lock = threading.Lock()

    def _load(self) -> dict[str, str]:
        from payment import secure  # the user's keys are encrypted for this Windows user, like the sign-in (older plain files still read)

        try:
            document = json.loads(secure.unseal(self.path.read_bytes()))
        except (OSError, ValueError):
            return {}
        return {name: value for name, value in document.items() if name in _KEY_PATTERNS and isinstance(value, str)} if isinstance(document, dict) else {}

    def get(self, name: str) -> str:
        """The saved key, else the matching environment variable (a `.env` file works too), else an empty string."""
        if name not in _KEY_PATTERNS:
            return ""
        with self._lock:
            saved = self._load().get(name, "")
        return saved or os.getenv(_ENVIRONMENT_NAMES[name], "").strip()

    def set(self, name: str, value: str) -> None:
        if name not in _KEY_PATTERNS:
            raise ValueError("Неизвестный источник ключа.")
        value = str(value or "").strip()
        if value and not _KEY_PATTERNS[name].fullmatch(value):
            raise ValueError("Ключ выглядит неверно: проверь, что он скопирован целиком, без пробелов.")
        with self._lock:
            keys = self._load()
            if value:
                keys[name] = value
            else:
                keys.pop(name, None)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            handle, temporary = tempfile.mkstemp(dir=self.path.parent, prefix=self.path.name + ".", suffix=".tmp")
            try:
                from payment import secure

                with os.fdopen(handle, "wb") as file:
                    file.write(secure.seal(json.dumps(keys)))  # not readable by other programs or another Windows account
                os.replace(temporary, self.path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)

    def status(self) -> dict[str, bool]:
        """Which keys are present. The keys themselves never leave this class through the API."""
        return {name: bool(self.get(name)) for name in _KEY_PATTERNS}
