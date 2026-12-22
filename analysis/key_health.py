"""Small, read-only probes for configured integrations. Only return fixed status codes."""
import hashlib
import json
import threading
import time
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .source_keys import SourceKeys, _KEY_PATTERNS


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # never forward credentials to a redirect target


def _probe(name, key):
    headers = {"Accept": "application/json", "User-Agent": "OAEngine/1.0.6 (source check)"}
    body = None
    if name == "discogs":
        url = "https://api.discogs.com/oauth/identity"
        headers["Authorization"] = "Discogs token=" + key
    elif name == "gemini":
        url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"
        headers["x-goog-api-key"] = key
    elif name == "lastfm":
        url = "https://ws.audioscrobbler.com/2.0/?" + urlencode({
            "method": "track.gettoptags", "artist": "Daft Punk", "track": "One More Time",
            "format": "json", "api_key": key})
    elif name == "acoustid":
        url = "https://api.acoustid.org/v2/lookup"
        # Chromaprint of a generated 12 s sine wave. No music from the library.
        body = urlencode({"client": key, "duration": 12, "format": "json",
                          "fingerprint": "AQAAS0mUaEkSZSoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}).encode()
    else:
        raise ValueError("Unknown source")
    req = Request(url, data=body, headers=headers)
    try:
        response = build_opener(_NoRedirect()).open(req, timeout=6)
    except HTTPError as error:
        response = error
    with response:
        try:
            data = json.loads(response.read(65536))
        except ValueError:
            data = None
        return response.code, data


def classify(name, code, data):
    if code == 429:
        return "limited"
    if code >= 500 or code in (408, 425) or not isinstance(data, dict):
        return "unavailable"
    reason = str(data.get("error", data.get("message", ""))).lower()
    if name == "lastfm":
        error = str(data.get("error"))
        if error in ("10", "26"):
            return "invalid"
        if error == "33":
            return "pro"
        if error == "29":
            return "limited"
        if error in ("8", "11", "16"):
            return "unavailable"
    if name == "gemini" and any(s in reason for s in ("resource_exhausted", "quota_exceeded", "rate_limit")):
        return "limited"
    if code == 401 or any(s in reason for s in (
        "invalid api key", "invalid application key", "api_key_invalid", "api key not valid",
        "api_key_expired", "api key expired", "invalid token", "invalid client key",
        "invalid consumer token", "api key has been suspended", "api_key_revoked",
    )):
        return "invalid"
    if code == 403 or "permission_denied" in reason or "api_key_service_blocked" in reason:
        return "denied"
    if code != 200 or data.get("error"):
        return "unavailable"
    valid = {
        "acoustid": data.get("status") == "ok" and isinstance(data.get("results"), list),
        "discogs": bool(data.get("username") and data.get("id")),
        "gemini": bool(data.get("models")) and isinstance(data.get("models"), list),
        "lastfm": isinstance(data.get("toptags"), dict),
    }
    return "ok" if valid.get(name) else "unavailable"


class KeyHealth:
    def __init__(self, probe=_probe):
        self.probe = probe
        self.locks = {name: threading.Lock() for name in SourceKeys.NAMES}
        self.cache = {}

    def check(self, keys, name, force=False):
        if not isinstance(name, str) or name not in self.locks:
            raise ValueError("Неизвестный источник ключа.")
        with self.locks[name]:
            key = keys.get(name)
            if not key:
                self.cache.pop(name, None)
                return "missing"
            if not _KEY_PATTERNS[name].fullmatch(key):
                return "invalid"
            digest = hashlib.sha256(key.encode()).digest()
            old, stamp, state = self.cache.get(name, (None, 0, None))
            ttl = 5 if force else 300 if state in ("limited", "unavailable") else 3600
            if old == digest and time.monotonic() - stamp < ttl:
                return state
            try:
                state = classify(name, *self.probe(name, key))
            except (OSError, HTTPException, ValueError, RuntimeError):
                # Provider exceptions may contain URLs with keys. Never forward their text.
                state = "unavailable"
            if key != keys.get(name):
                return "changed"
            self.cache[name] = (digest, time.monotonic(), state)
            return state
