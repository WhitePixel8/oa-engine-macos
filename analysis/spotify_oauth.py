import base64
import ctypes
import hashlib
import json
import os
import secrets
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


class SpotifyAuthError(Exception):
    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def spotify_session_path() -> Path:
    if os.name == "nt":
        root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif os.sys.platform == "darwin":
        root = Path(os.getenv("LOCALAPPDATA") or Path.home() / "Library" / "Application Support")
    else:
        root = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return root / "THE ROLL" / "spotify-session.bin"


def _crypt_windows(data: bytes, protect: bool) -> bytes:
    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    input_buffer = ctypes.create_string_buffer(data)
    input_blob = DataBlob(len(data), ctypes.cast(input_buffer, ctypes.POINTER(ctypes.c_ubyte)))
    output_blob = DataBlob()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    if protect:
        operation = crypt32.CryptProtectData
        operation.argtypes = [
            ctypes.POINTER(DataBlob), ctypes.c_wchar_p, ctypes.POINTER(DataBlob), ctypes.c_void_p,
            ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob),
        ]
        success = operation(ctypes.byref(input_blob), None, None, None, None, 1, ctypes.byref(output_blob))
    else:
        operation = crypt32.CryptUnprotectData
        operation.argtypes = [
            ctypes.POINTER(DataBlob), ctypes.POINTER(ctypes.c_wchar_p), ctypes.POINTER(DataBlob),
            ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(DataBlob),
        ]
        success = operation(ctypes.byref(input_blob), None, None, None, None, 1, ctypes.byref(output_blob))
    if not success:
        raise OSError(ctypes.get_last_error(), "Windows could not protect the Spotify session")
    try:
        return ctypes.string_at(output_blob.pbData, output_blob.cbData)
    finally:
        kernel32.LocalFree(output_blob.pbData)


def _protect_session(data: bytes) -> bytes:
    if os.name == "nt":
        return b"DPAPI\x00" + _crypt_windows(data, protect=True)
    if os.sys.platform == "darwin":
        from payment.mac_store import encrypt
        return encrypt(data,b"OASP1:")
    return b"PLAIN\x00" + data


def _unprotect_session(data: bytes) -> bytes:
    if data.startswith(b"DPAPI\x00") and os.name == "nt":
        return _crypt_windows(data[6:], protect=False)
    if os.sys.platform == "darwin":
        from payment.mac_store import decrypt
        return decrypt(data,b"OASP1:")
    if data.startswith(b"PLAIN\x00") and os.name != "nt":
        return data[6:]
    raise ValueError("Spotify session belongs to a different operating system or user.")


class SpotifyPKCE:
    AUTH_URL = "https://accounts.spotify.com/authorize"
    TOKEN_URL = "https://accounts.spotify.com/api/token"

    def __init__(self, client_id: str = "", token_path: str | Path | None = None, timeout: float = 8.0) -> None:
        self.client_id = client_id.strip()
        self.token_path = Path(token_path) if token_path else spotify_session_path()
        self.timeout = timeout
        self._pending: dict[str, tuple[str, str, float]] = {}
        self._session: dict[str, object] | None = None
        self._session_persisted = False
        self._lock = threading.RLock()

    @property
    def available(self) -> bool:
        return bool(self.client_id)

    def begin_authorization(self, redirect_uri: str) -> str:
        if not self.available:
            raise SpotifyAuthError("Spotify login is not configured by the application owner.")
        verifier = base64.urlsafe_b64encode(secrets.token_bytes(64)).decode("ascii").rstrip("=")
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).decode("ascii").rstrip("=")
        state = secrets.token_urlsafe(32)
        with self._lock:
            self._pending = {key: value for key, value in self._pending.items() if value[2] > time.time()}
            self._pending[state] = (verifier, redirect_uri, time.time() + 600)
        parameters = urlencode({
            "client_id": self.client_id,
            "response_type": "code",
            "redirect_uri": redirect_uri,
            "code_challenge_method": "S256",
            "code_challenge": challenge,
            "state": state,
        })
        return f"{self.AUTH_URL}?{parameters}"

    def complete_authorization(self, state: str, code: str) -> None:
        with self._lock:
            pending = self._pending.pop(state, None)
        if not pending or pending[2] <= time.time():
            raise SpotifyAuthError("Spotify sign-in expired or its security state did not match. Try again.")
        verifier, redirect_uri, _ = pending
        payload = self._request_token({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": self.client_id,
            "code_verifier": verifier,
        })
        self._save_token_response(payload)

    def access_token(self, force_refresh: bool = False) -> str:
        with self._lock:
            session = self._load_session()
            if not force_refresh and session.get("access_token") and float(session.get("expires_at", 0)) > time.time() + 30:
                return str(session["access_token"])
            refresh_token = str(session.get("refresh_token") or "")
            if not refresh_token:
                raise SpotifyAuthError("Sign in to Spotify from Sources before searching the catalog.")
            payload = self._request_token({
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": self.client_id,
            })
            self._save_token_response(payload, previous=session)
            return str(self._session["access_token"])

    def is_connected(self) -> bool:
        if not self.available:
            return False
        with self._lock:
            session = self._load_session()
            return bool(session.get("refresh_token") or (
                session.get("access_token") and float(session.get("expires_at", 0)) > time.time()
            ))

    def reload_session(self) -> None:
        with self._lock:
            self._session = None
            self._session_persisted = False
            self._load_session()

    @property
    def session_persisted(self) -> bool:
        with self._lock:
            self._load_session()
            return self._session_persisted

    def disconnect(self) -> None:
        with self._lock:
            self._session = {}
            self._session_persisted = False
            self.token_path.unlink(missing_ok=True)

    def _request_token(self, parameters: dict[str, str]) -> dict[str, object]:
        request = Request(
            self.TOKEN_URL,
            data=urlencode(parameters).encode("ascii"),
            headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
        )
        try:
            with urlopen(request, timeout=self.timeout) as response:
                payload = json.loads(response.read(1024 * 1024))
        except HTTPError as error:
            raise SpotifyAuthError(f"Spotify authorization failed (HTTP {error.code}).", error.code) from error
        except (URLError, TimeoutError, OSError) as error:
            raise SpotifyAuthError("Spotify could not be reached. Check the internet connection.") from error
        if not isinstance(payload, dict) or not payload.get("access_token"):
            raise SpotifyAuthError("Spotify returned an invalid authorization response.")
        return payload

    def _save_token_response(self, payload: dict[str, object], previous: dict[str, object] | None = None) -> None:
        access_token = str(payload.get("access_token") or "")
        refresh_token = str(payload.get("refresh_token") or (previous or {}).get("refresh_token") or "")
        if not access_token or not refresh_token:
            raise SpotifyAuthError("Spotify did not provide the tokens needed to keep the account connected.")
        try:
            expires_in = max(60, int(payload.get("expires_in") or 3600))
        except (TypeError, ValueError):
            expires_in = 3600
        self._session = {
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_at": time.time() + expires_in,
        }
        serialized = json.dumps(self._session, separators=(",", ":")).encode("utf-8")
        try:
            protected = _protect_session(serialized)
        except OSError:
            self._session_persisted = False
            self.token_path.unlink(missing_ok=True)
            return
        self.token_path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path = self.token_path.with_suffix(self.token_path.suffix + ".tmp")
        temporary_path.write_bytes(protected)
        if os.name != "nt":
            temporary_path.chmod(0o600)
        os.replace(temporary_path, self.token_path)
        self._session_persisted = True

    def _load_session(self) -> dict[str, object]:
        if self._session is not None:
            return self._session
        if not self.token_path.is_file():
            self._session = {}
            return self._session
        try:
            raw = _unprotect_session(self.token_path.read_bytes())
            value = json.loads(raw)
            self._session = value if isinstance(value, dict) else {}
            self._session_persisted = bool(self._session)
        except (OSError, ValueError, json.JSONDecodeError):
            self._session = {}
            self._session_persisted = False
        return self._session
