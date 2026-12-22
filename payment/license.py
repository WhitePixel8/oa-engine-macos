"""The licence the server hands to the program: a small signed statement {e: email, u: paid until, l: lifetime, t: when it was issued}.
Signed with Ed25519, so the program (which holds only the public key) can trust it without asking the server every second, and nobody can
write one by hand. `t` is part of the signed text: the offline grace period counts from it, so editing a local file cannot stretch it."""
from __future__ import annotations

import base64
import json
from typing import Any

from . import ed25519

PREFIX = b"oa-license-v2:"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def sign(seed: bytes, claims: dict[str, Any]) -> str:
    payload = _b64(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode())
    return payload + "." + _b64(ed25519.sign(seed, PREFIX + payload.encode()))


def verify(token: Any, public: bytes) -> dict[str, Any] | None:
    """The claims when the signature is genuine, else None."""
    try:
        payload, signature = str(token or "").rsplit(".", 1)
        if not ed25519.verify(public, PREFIX + payload.encode(), _unb64(signature)):
            return None
        claims = json.loads(_unb64(payload))
        return claims if isinstance(claims, dict) else None
    except (ValueError, TypeError):
        return None
