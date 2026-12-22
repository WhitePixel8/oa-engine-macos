"""Bounded macOS cache of detected beat times. Never stores audio or file names."""
from contextlib import closing
from functools import lru_cache
import hashlib
import hmac
import json
import os
from pathlib import Path
import sqlite3
import sys
import threading

import numpy as np

_lock = threading.Lock()
_LIMIT = 1024


@lru_cache(maxsize=1)
def _model_digest(path, size, modified):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def _database(path):
    db = sqlite3.connect(path, timeout=0.2)
    db.execute("CREATE TABLE IF NOT EXISTS peaks (id BLOB UNIQUE, value BLOB NOT NULL)")
    return db


def detect(compute, pcm_digest, settings, model):
    """Reuse the expensive model pass across launches and BPM/Auto Cue requests."""
    home = os.getenv("LOCALAPPDATA")
    if sys.platform != "darwin" or not home:
        return compute()
    try:
        from payment.mac_store import key, encrypt, decrypt
        path = Path(home) / "beat-cache.sqlite"
        stat = model.stat()
        with _lock:
            digest = _model_digest(model, stat.st_size, stat.st_mtime_ns)
        identity = b"OA-beats-v1" + digest + pcm_digest + json.dumps(settings).encode()
        token = hmac.digest(key(), identity, "sha256")
        with closing(_database(path)) as db:
            row = db.execute("SELECT value FROM peaks WHERE id=?", (token,)).fetchone()
    except Exception:
        return compute()
    if row:
        try:
            beats, downbeats = json.loads(decrypt(row[0], token))
            return np.asarray(beats, dtype=float), np.asarray(downbeats, dtype=float)
        except (ValueError, TypeError, OSError):
            pass
    # Keep model execution and cancellation outside all cache error handlers.
    result = compute()
    try:
        payload = json.dumps([a.tolist() for a in result], allow_nan=False).encode()
        encrypted = encrypt(payload, token)
        with closing(_database(path)) as db, db:
            db.execute("INSERT OR REPLACE INTO peaks VALUES (?,?)", (token, encrypted))
            db.execute("DELETE FROM peaks WHERE rowid IN (SELECT rowid FROM peaks ORDER BY rowid DESC LIMIT -1 OFFSET ?)", (_LIMIT,))
    except Exception:
        pass  # cache writes are optional, including on a read-only volume
    return result
