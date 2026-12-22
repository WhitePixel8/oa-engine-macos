"""Settings of the account system: payment/config.json (created on first start, edit it by hand)."""
from __future__ import annotations

import json
import os
import secrets
import sys
from pathlib import Path
from typing import Any

PACKAGE_DIR = Path(__file__).resolve().parent


def default_payment_directory() -> Path:
    """Where config.json and data/ live: next to the program (portable), or this folder when run from the sources."""
    if os.getenv("OA_PAYMENT_DIR"):  # lets a test or a second copy use its own settings and database
        return Path(os.environ["OA_PAYMENT_DIR"])
    if getattr(sys, "frozen", False):
        from app_paths import resource  # the payment folder ships inside _internal in the built app
        return resource("payment")
    return PACKAGE_DIR


def write_private(path: Path, text: str) -> None:
    """Writes a file that holds secrets (config.json, session): readable by its owner only (on systems that know about modes)."""
    path.write_text(text, encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


DEFAULTS: dict[str, Any] = {
    # False: the program works as before and the account screen never appears (keys and users can still be prepared).
    "enforce": False,
    # empty: accounts live in this folder (local mode). A URL (https://accounts.example.com): the app talks to a copy of this folder on a server.
    "server_url": "",
    "code_ttl_minutes": 10,
    "session_days": 90,
    # how long a signed-in program keeps working without reaching a remote server
    "offline_grace_days": 7,
    # Local mode has no mail server, so the sign-in code can be shown on the sign-in screen and is written to data/outbox/.
    # Off by default. Even when on, it is shown only to a caller on this very computer (never to a client that came through a reverse proxy).
    "dev_show_code": False,
    "smtp": {"host": "", "port": 587, "user": "", "password": "", "from": "", "starttls": True},
    "currency": "USD",
    "plans": [
        {"id": "month", "title": "1 месяц", "days": 30, "price": 15.0}
    ],
    # payment systems offered in the app, in order: "crypto" (USDT to the owner's wallet, confirmed by hand) and "manual" (agree with the owner in Telegram)
    "providers": ["crypto", "manual"],
    "manual": {
        "instructions": "Напишите владельцу программы в Telegram, чтобы договориться об оплате. После оплаты доступ откроется на 30 дней.",
        "contact": "@Okan_Azizli"
    },
    "crypto": {"asset": "USDT", "network": "TRON (TRC20)", "address": ""},
    # the newest program the owner has published: installed copies older than "version" show "update available" with a link to "url"
    # "sig": checksum.signature of the setup exe, made on the owner's computer by installer/sign_release.py (the program refuses an
    # update without it, so a broken-into server cannot hand out its own exe)
    "release": {"version": "", "url": "", "notes": "", "sig": ""},
    # the assistant in the website chat: a language model that answers from the site and from payment/knowledge/ (see assistant.py).
    # Without "api_key" the website keeps answering from its built-in answers.
    "assistant": {"enabled": True, "api_key": "", "model": "claude-opus-5-5", "daily_limit": 2000, "site_root": "/var/www/oa-site"},
    # secrets are generated once and kept here; do not publish this file
    "secret": "",
    "admin_token": "",
    # the Ed25519 seed that signs licences (64 hex characters). Only the server needs it; the program carries the matching public key.
    "license_key": ""
}


def _merge(base: dict[str, Any], extra: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for key, value in extra.items():
        out[key] = _merge(base[key], value) if isinstance(value, dict) and isinstance(base.get(key), dict) else value
    return out


def shipped_settings() -> dict[str, Any] | None:
    """The program people install: whether it is locked and which server it trusts were fixed when the exe was built
    (payment/shipped.py, written by Build-Test-Application.ps1 into the compiled code only, never into the project).
    None when running from the sources or on the owner's server, where the files below decide as before."""
    try:
        from . import shipped
    except ImportError:
        return None
    return {"enforce": bool(shipped.ENFORCE), "server_url": str(shipped.SERVER_URL), "offline_grace_days": int(shipped.OFFLINE_GRACE_DAYS)}


def load_config(directory: Path | None = None) -> tuple[dict[str, Any], Path]:
    directory = Path(directory) if directory else default_payment_directory()
    directory.mkdir(parents=True, exist_ok=True)
    built = shipped_settings()
    if built is not None:
        # Nothing next to the installed exe is read: an edited app-config.json / config.json there cannot switch the lock off,
        # point the program at another server, or stretch the time it works offline. The secrets below only serve the local
        # mode, which a shipped build never uses; they stay in memory.
        config = _merge(DEFAULTS, built)
        config.update(secret=secrets.token_urlsafe(32), admin_token=secrets.token_urlsafe(32), license_key=secrets.token_hex(32))
        return config, directory
    path = directory / "config.json"
    stored: dict[str, Any] = {}
    shipped: dict[str, Any] = {}
    # app-config.json travels with every build (what this build is: enforce on/off, which server) -- no secrets in it;
    # config.json is the owner's own file on a machine / server and wins over it
    for source, target in ((directory / "app-config.json", shipped), (path, stored)):
        if source.is_file():
            try:
                loaded = json.loads(source.read_text(encoding="utf-8"))
                target.update(loaded if isinstance(loaded, dict) else {})
            except (OSError, ValueError):
                pass
    config = _merge(_merge(DEFAULTS, shipped), stored)
    changed = not path.is_file()
    for name in ("secret", "admin_token", "license_key"):
        if not config.get(name):
            config[name] = secrets.token_hex(32) if name == "license_key" else secrets.token_urlsafe(32)
            changed = True
    if changed:  # only what the owner set plus the generated secrets: settings he never touched keep following app-config.json and the defaults
        write_private(path, json.dumps({**stored, "secret": config["secret"], "admin_token": config["admin_token"], "license_key": config["license_key"]}, ensure_ascii=False, indent=2))
    override = os.getenv("OA_ACCOUNT_ENFORCE")  # for one run only, never written back; it can switch the lock ON but never off (a variable must not open a paid build)
    if override is not None and override.strip().lower() in {"1", "true", "yes", "on"}:
        config["enforce"] = True
    return config, directory
