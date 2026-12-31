"""The part inside the program. It keeps the signed-in session (the web page never holds the token) and answers "may this program run?".

Local mode (config "server_url" empty): talks to the service in this folder.
Remote mode: the same requests go over HTTPS to a copy of this folder running on a server (python payment/server.py).
"""
from __future__ import annotations

import hashlib
import secrets
import tempfile
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from urllib.parse import urlsplit

from . import secure
from . import license as licence
from .config import load_config


DAY = 86400
# The public half of the key that signs licences on the server. A licence signed by anything else is worthless, so a made-up server or an edited
# session file cannot open a paid build. (The matching secret is the "license_key" of the server's config.json and never leaves it.)
LICENSE_PUBLIC_KEY = bytes.fromhex("118226fed9a5e82ee29d37beb7f33fdf52cf17c9f768e811f0be1e6ca9612aaf")
CHECK_EVERY = 60  # seconds a "yes, subscribed" answer is trusted before asking again


APP_PLATFORM = {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "")


class PlatformReporter:
    """Report a restored session once per launch, never on periodic licence checks."""
    _reported = False

    def platform_headers(self, route: str) -> dict[str, str]:
        if route in ("/api/account/verify", "/api/account/password-login", "/api/account/redeem") or (
            route == "/api/account/me" and not self._reported
        ):
            return {"X-OA-Platform": APP_PLATFORM}
        return {}

    def record_success(self, route: str, status: int) -> None:
        if status == 200 and route in ("/api/account/me", "/api/account/verify", "/api/account/password-login"):
            self._reported = True


class LocalBackend(PlatformReporter):
    mode = "local"

    def __init__(self, service: AccountService) -> None:
        self.service = service

    def call(self, method: str, route: str, payload: dict[str, Any] | None, token: str, client: str) -> tuple[int, dict[str, Any]]:
        headers = {"authorization": "Bearer " + token} if token else {}
        body = json.dumps(payload).encode() if payload is not None else b""
        from . import api
        headers.update(self.platform_headers(route))
        status, result = api.handle(self.service, method, route, headers, body, client)
        self.record_success(route, status)
        return status, result


class RemoteBackend(PlatformReporter):
    mode = "remote"

    def __init__(self, base_url: str, directory: Path | None = None) -> None:
        self.installation = ""
        self.installation_id = ""
        self.key_dir = directory
        self.key_lock = threading.Lock()
        self.base = base_url.rstrip("/")
        parts = urlsplit(self.base)
        # the token and the licence travel here: only an encrypted connection (plain http only for a server on this very computer)
        self.usable = parts.scheme == "https" or (parts.scheme == "http" and (parts.hostname or "") in {"localhost", "127.0.0.1", "::1"})

    def _load_installation(self):
        # Scope the secret to this account server. Never write an unprotected key.
        with self.key_lock:
            if self.installation or self.key_dir is None:
                return
            folder = self.key_dir / "data"
            folder.mkdir(parents=True, exist_ok=True)
            key = folder / ("installation-" + hashlib.sha256(self.base.encode()).hexdigest()[:16] + ".bin")
            if not key.exists():
                blob = secure.seal(secrets.token_hex(32))
                if not blob.startswith(secure.MARK):
                    raise OSError("Protected storage unavailable")
                with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
                    temp = Path(f.name)
                    f.write(blob)
                try:
                    os.link(temp, key)
                except FileExistsError:
                    pass
                finally:
                    temp.unlink(missing_ok=True)
            blob = key.read_bytes()
            if not blob.startswith(secure.MARK):
                raise ValueError("Unprotected installation key")
            value = secure.unseal(blob)
            if len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
                raise ValueError("Invalid installation key")
            self.installation_id = hashlib.sha256(value.encode()).hexdigest()
            self.installation = value

    def call(self, method: str, route: str, payload: dict[str, Any] | None, token: str, client: str) -> tuple[int, dict[str, Any]]:
        if not self.usable:
            return 0, {"error": "Адрес сервера аккаунтов должен начинаться с https://."}
        login = route in ("/api/account/password-login", "/api/account/verify")
        if self.key_dir is not None and (token or login):
            try:
                self._load_installation()
            except (ValueError, OSError):
                return 503, {"error": "Не удалось открыть защищённый ключ установки. Проверьте доступ к хранилищу системы."}
            if login:
                payload = {**(payload or {}), "installation": self.installation}
            if token:
                token += "." + self.installation
        request = urllib.request.Request(self.base + route, method=method, data=json.dumps(payload).encode() if payload is not None else None)
        request.add_header("Content-Type", "application/json")
        request.add_header("User-Agent", f"OA-Engine ({APP_PLATFORM})")
        for name, value in self.platform_headers(route).items():
            request.add_header(name, value)
        if token:
            request.add_header("Authorization", "Bearer " + token)
        try:
            with urllib.request.urlopen(request, timeout=90 if route.endswith(("/author-model", "/author-publish")) else 2.5 if route.endswith("/genre-catalog") else 15) as response:
                result = json.loads(response.read() or b"{}")
                self.record_success(route, response.status)
                return response.status, result
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read() or b"{}")
            except ValueError:
                return error.code, {"error": "Ответ сервера не распознан."}
        except (urllib.error.URLError, socket.timeout, OSError):
            return 0, {"error": "Нет связи с сервером аккаунтов."}


class AccountAgent:
    def __init__(self, directory: Path | None = None) -> None:
        self.config, self.directory = load_config(directory)
        self.service: AccountService | None = None
        if self.config.get("server_url"):
            self.backend: LocalBackend | RemoteBackend = RemoteBackend(str(self.config["server_url"]), self.directory)
        else:
            from .service import AccountService
            self.service = AccountService(self.directory, self.config)
            self.backend = LocalBackend(self.service)
        self.session_path = self.directory / "data" / "session.json"
        self._author = None

        self._lock = threading.RLock()
        self._session = self._load()
        self._checked_at = 0.0
        self._config_checked = 0.0
        self._release: dict[str, Any] = {}
        self._release_at = 0.0
        self._retry_after = 0.0  # after a failed call to the server, wait before trying again: the program keeps working on what it knows
        self._stamp = self._config_stamp()

    # ---- settings changed by the owner's panel -------------------------------------------------------------------------------------
    def _config_stamp(self) -> tuple[float, ...]:
        stamp = []
        for name in ("app-config.json", "config.json"):
            try:
                stamp.append((self.directory / name).stat().st_mtime)
            except OSError:
                stamp.append(0.0)
        return tuple(stamp)

    def _reload_if_changed(self) -> None:
        """The owner's panel (another process) edits app-config.json / config.json; the switch must work without restarting the program."""
        now = time.time()
        if now - self._config_checked < 1.5:
            return
        self._config_checked = now
        stamp = self._config_stamp()
        if stamp == self._stamp:
            return
        with self._lock:
            self._stamp = stamp
            fresh, _ = load_config(self.directory)
            moved = fresh.get("server_url") != self.config.get("server_url")
            self.config.clear()
            self.config.update(fresh)  # the service shares this dict, so it sees the new values too
            if moved:
                if self.config.get("server_url"):
                    self.backend = RemoteBackend(str(self.config["server_url"]), self.directory)
                else:
                    from .service import AccountService
                    self.service = self.service or AccountService(self.directory, self.config)
                    self.backend = LocalBackend(self.service)
                self._checked_at = 0.0

    @property
    def enforced(self) -> bool:
        self._reload_if_changed()
        return bool(self.config.get("enforce"))

    # ---- session file --------------------------------------------------------------------------------------------------------------
    def _load(self) -> dict[str, Any]:
        try:
            value = json.loads(secure.unseal(self.session_path.read_bytes()))
            return value if isinstance(value, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(self) -> None:
        self.session_path.parent.mkdir(parents=True, exist_ok=True)
        self.session_path.write_bytes(secure.seal(json.dumps(self._session)))
        try:
            os.chmod(self.session_path, 0o600)
        except OSError:
            pass

    def model_file(self, email):
        import hashlib
        profile = hashlib.sha256((self.config.get("server_url","") + "|" + email).encode()).hexdigest()
        base = Path(os.environ["LOCALAPPDATA"]) / "OA Engine" if self.backend.mode=="remote" else self.directory/"data"
        return base / "models" / (profile + ".bin")

    def _forget(self) -> None:
        self._author = None
        self._session = {}
        self._checked_at = 0.0
        try:
            self.session_path.unlink()
        except OSError:
            pass

    # ---- what the program asks -----------------------------------------------------------------------------------------------------
    def refresh(self, force: bool = False) -> dict[str, Any]:
        """Asks the service about the signed-in person. Offline in remote mode: the last known answer counts for offline_grace_days."""
        with self._lock:
            token = self._session.get("token")
            if not token:
                return {}
            if not force and time.time() - self._checked_at < CHECK_EVERY and self._session.get("account"):
                return self._session
            if not force and time.time() < self._retry_after:
                return self._session
            status, data = self.backend.call("GET", "/api/account/me", None, token, "")
            if status == 200:
                self._session.update(account=data["account"], plans=data["plans"], providers=data["providers"], license=data.get("license", ""),
                                     packPlan=data.get("packPlan"), seen=time.time())
                self._session.pop("offline", None)
                self._checked_at = time.time()
                self._save()
                from .author_model import schedule_update
                schedule_update(self)
            elif status == 401:
                self._forget()
            elif status == 0 or status >= 500:  # server unreachable or broken: keep working inside the grace period
                self._retry_after = time.time() + 30
                grace = int(self.config["offline_grace_days"]) * DAY
                if time.time() - float(self._session.get("seen") or 0) > grace:
                    self._session.pop("account", None)
                self._session["offline"] = True
            return self._session

    def _signed_claims(self, session: dict[str, Any]) -> dict[str, Any] | None:
        """Remote mode: the claims of the server's signed licence, or None when there is none or it is not genuine / not for this person."""
        claims = licence.verify(session.get("license", ""), LICENSE_PUBLIC_KEY)
        account = session.get("account") or {}
        if not claims or not account.get("email") or claims.get("e") != account.get("email"):
            return None
        if isinstance(self.backend, RemoteBackend):
            try:
                self.backend._load_installation()
            except (ValueError, OSError):
                return None
            if not self.backend.installation_id or claims.get("i") != self.backend.installation_id:
                return None
        return claims

    def licensed(self) -> bool:
        if not self.enforced:
            return True
        session = self.refresh()
        if self.backend.mode != "remote":  # the owner's own folder (local mode) is trusted as it always was
            return bool((session.get("account") or {}).get("active"))
        claims = self._signed_claims(session)
        if not claims:
            return False
        now = time.time()
        if not (claims.get("l") or float(claims.get("u") or 0) > now):
            return False
        # the grace period for working without the server counts from the moment the server issued the licence (signed), not from a local note
        return now - float(claims.get("t") or 0) <= max(int(self.config["offline_grace_days"]) * DAY, CHECK_EVERY * 3)

    def state(self) -> dict[str, Any]:
        self._reload_if_changed()
        session = self.refresh()
        account = session.get("account")
        providers = session.get("providers")
        plans = session.get("plans")
        if providers is None and self.service:
            from . import api
            providers = api.providers_for_app(self.service)
            plans = self.service.plans()
        if account and self.enforced and self.backend.mode == "remote":  # what the screen shows follows the signed licence, not the editable note next to it
            account = {**account, "active": self.licensed()}
        return {
            "enforced": self.enforced,
            "mode": self.backend.mode,
            "installationId": getattr(self.backend, "installation_id", "")[:10],
            "signedIn": bool(account),
            "account": account,
            "plans": plans or [],
            "providers": providers or [],
            "packPlan": session.get("packPlan") or ({**self.service.author_pack_plan(), "currency": self.service.config["currency"]} if self.service else None),
            "packInstalled": bool(account and account.get("pack") and self.model_file(account["email"]).is_file()),
            "offline": bool(session.get("offline")),
        }

    # ---- actions -------------------------------------------------------------------------------------------------------------------
    def request_code(self, email: str, client: str = "") -> tuple[int, dict[str, Any]]:
        return self.backend.call("POST", "/api/account/request-code", {"email": email}, "", client)

    def verify(self, email: str, code: str, password: str = "") -> tuple[int, dict[str, Any]]:
        """The e-mailed code; with a password it also sets it (sign-up with a password, or a new one after "forgot password")."""
        body = {"email": email, "code": code, "device": socket.gethostname(), **({"password": password} if password else {})}
        status, data = self.backend.call("POST", "/api/account/verify", body, "", "")
        return self._open(data) if status == 200 else (status, data)

    def password_login(self, email: str, password: str) -> tuple[int, dict[str, Any]]:
        """E-mail and password: the owner's account (set in the panel) or an account whose password was chosen at sign-up."""
        status, data = self.backend.call("POST", "/api/account/password-login", {"email": email, "password": password, "device": socket.gethostname()}, "", "")
        return self._open(data) if status == 200 else (status, data)

    def _open(self, data: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        with self._lock:
            self._session = {"token": data["token"], "account": data["account"], "seen": time.time()}
            self._checked_at = 0.0
            self._save()
        self.refresh(force=True)
        return 200, self.state()

    def redeem(self, key: str) -> tuple[int, dict[str, Any]]:
        with self._lock:
            token = self._session.get("token", "")
        status, data = self.backend.call("POST", "/api/account/redeem", {"key": key}, token, "")
        if status == 200:
            self.refresh(force=True)
            return 200, self.state()
        return status, data

    def checkout(self, plan: str, provider: str) -> tuple[int, dict[str, Any]]:
        with self._lock:
            token = self._session.get("token", "")
        return self.backend.call("POST", "/api/account/checkout", {"plan": plan, "provider": provider}, token, "")

    def payment_notify(self, reference: str, txid: str) -> tuple[int, dict[str, Any]]:
        with self._lock:
            token = self._session.get("token", "")
        status, data = self.backend.call("POST", "/api/account/payment-notify", {"reference": reference, "txid": txid}, token, "")
        if status == 200 and data.get("status") == "paid":  # the transfer was found on the network: the days are already on the account
            self.refresh(force=True)
            return 200, {**self.state(), "status": "paid"}
        return status, data

    def latest_release(self, force: bool = False) -> dict[str, Any]:
        """The newest published version (set by the owner in the panel); asked at most once an hour, nothing when offline.
        force: "Check for updates" in Settings asks the server right now."""
        if not force and time.time() - self._release_at < 3600:
            return self._release
        status, data = self.backend.call("GET", "/api/account/latest", None, "", "")
        if status == 200:
            self._release, self._release_at = data.get("macos") or {}, time.time()
        else:
            self._release_at = time.time() - 3000  # offline or an older server: try again in ten minutes
        return self._release

    def _signed_in(self, method: str, route: str, payload: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        with self._lock:
            token = self._session.get("token", "")
        return self.backend.call(method, "/api/account/" + route, payload, token, "")

    def set_avatar(self, picture: str) -> tuple[int, dict[str, Any]]:
        status, data = self._signed_in("POST", "avatar", {"avatar": picture})
        if status == 200:
            self.refresh(force=True)
            return 200, self.state()
        return status, data

    def tickets(self) -> tuple[int, dict[str, Any]]:
        return self._signed_in("GET", "tickets")

    def create_ticket(self, kind: str, subject: str, body: str, log: str) -> tuple[int, dict[str, Any]]:
        return self._signed_in("POST", "tickets", {"kind": kind, "subject": subject, "body": body, "log": log, "platform": {"darwin": "macOS", "win32": "Windows"}.get(sys.platform, "")})

    def reply_ticket(self, ticket_id: int, body: str) -> tuple[int, dict[str, Any]]:
        return self._signed_in("POST", "tickets/reply", {"id": ticket_id, "body": body})

    def delete_ticket(self, ticket_id: int) -> tuple[int, dict[str, Any]]:
        return self._signed_in("POST", "tickets/delete", {"id": ticket_id})

    def test_pay(self, plan: str, client: str = "") -> tuple[int, dict[str, Any]]:
        with self._lock:
            token = self._session.get("token", "")
        return self.backend.call("POST", "/api/account/test-pay", {"plan": plan}, token, client)

    def install_pack(self):
        from .author_model import install
        return install(self)

    def has_local_pack(self) -> bool:
        with self._lock:
            email = (self._session.get("account") or {}).get("email")
            return bool(email and self.model_file(email).is_file())

    def unload_pack(self):
        # The downloaded model and its reference vectors share one sealed file.
        # Personal examples live in a separate store. No server call is needed.
        with self._lock:
            email = (self._session.get("account") or {}).get("email")
            if not email:
                return 403, {"error": "Войдите в аккаунт."}
            try:
                path = self.model_file(email)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.with_suffix(".disabled").touch()
                path.unlink(missing_ok=True)
                path.with_suffix(".version").unlink(missing_ok=True)
            except OSError:
                return 500, {"error": "Не удалось удалить локальную модель автора."}
            self._author = None
        return 200, {"packInstalled": False}

    def logout(self) -> None:
        with self._lock:
            token = self._session.get("token", "")
            if token:
                self.backend.call("POST", "/api/account/logout", {}, token, "")
            self._forget()
