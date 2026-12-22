"""SSD-backed desktop library. Only the authenticated local window calls this handler."""
import contextlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
import threading
from payment.mac_store import encrypt, decrypt
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

lock = threading.Lock()


def root():
    folder = Path(os.environ["LOCALAPPDATA"]) / "Library"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    return folder


def save_set(name, contents):
    if not isinstance(contents, str) or not contents.lstrip("\ufeff").startswith("#EXTM3U"):
        raise ValueError("Expected M3U8")
    folder = root() / "Playlists"
    folder.mkdir(exist_ok=True)
    base = re.sub(r'[/\\:\x00-\x1f]', "_", str(name)).strip(" .")[:55] or "Set"
    for i in range(1, 10001):
        target = folder / (base + (f" ({i})" if i > 1 else "") + ".m3u8")
        try:
            with target.open("x", encoding="utf-8") as stream:
                stream.write(contents)
            return str(target)
        except FileExistsError:
            continue
    raise ValueError("Too many playlists with this name")


def _mark(kind, key):
    return b"OALIB1:" + kind.encode() + b":" + key.encode() + b"\0"


def _read(kind, key, value):
    return json.loads(decrypt(value, _mark(kind, key)))


def prepare(db):
    db.execute("CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))")
    if db.execute("PRAGMA user_version").fetchone()[0] == 0:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("BEGIN IMMEDIATE")
        for kind, key, value in db.execute("SELECT kind,id,value FROM records WHERE typeof(value)='text'"):
            json.loads(value)
            db.execute("UPDATE records SET value=? WHERE kind=? AND id=?",
                       (encrypt(value.encode(), _mark(kind, key)), kind, key))
        db.execute("PRAGMA user_version=1")


def action(db, store, op, key, record):
    if store not in ("tracks", "playlists", "media"):
        raise ValueError("Unknown store")
    if store == "tracks" and op == "batch":
        if not isinstance(record,list) or not 1 <= len(record) <= 64:
            raise ValueError("Invalid batch size")
        for row in record:
            if not isinstance(row,dict):
                raise ValueError("Invalid track")
            action(db, store, "put", row.get("id"), row)
        return True
    if op in ("all", "keys"):
        rows = db.execute("SELECT id, value FROM records WHERE kind=? ORDER BY rowid", (store,))
        return [k if op == "keys" else _read(store,k,v) for k,v in rows]
    if not isinstance(key,str) or not key or len(key)>512:
        raise ValueError("Invalid key")
    if op == "read":
        row = db.execute("SELECT value FROM records WHERE kind=? AND id=?", (store,key)).fetchone()
        return _read(store,key,row[0]) if row else None
    if op == "delete":
        db.execute("DELETE FROM records WHERE kind=? AND id=?", (store,key))
        return True
    if op != "put" or not isinstance(record,dict) or record.get("id") != key:
        raise ValueError("Invalid record")
    if store == "tracks":
        for name in ("importToken","sourceRootHandle","sourceFileHandle","file"):
            record.pop(name,None)
    db.execute("INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value",
               (store,key,encrypt(json.dumps(record,ensure_ascii=False,allow_nan=False).encode(), _mark(store,key))))
    return True


def handle(handler):
    try:
        size = int(handler.headers.get("Content-Length","0"))
        parts = parse_qs(urlsplit(handler.path).query)
        key = parts.get("media",[""])[0]
        if key:
            if not re.fullmatch(r"[a-zA-Z0-9.-]{1,100}",key):
                raise ValueError("Invalid media id")
            path = root() / ("media-" + key + ".bin")
            mode = parts.get("op",[""])[0]
            if mode == "read":
                with path.open("rb") as f:
                    handler.send_response(200)
                    handler.send_header("Content-Type","application/octet-stream")
                    handler.send_header("Content-Length",str(os.fstat(f.fileno()).st_size))
                    handler.end_headers()
                    shutil.copyfileobj(f, handler.wfile)
                return
            if mode == "delete":
                path.unlink(missing_ok=True)
            elif mode == "put" and 0 < size <= 4*1024**3:
                with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as tmp:
                    try:
                        while size:
                            chunk = handler.rfile.read(min(size,1024**2))
                            if not chunk:
                                raise ValueError("Incomplete audio")
                            tmp.write(chunk)
                            size -= len(chunk)
                        tmp.close()
                        os.replace(tmp.name,path)
                    finally:
                        Path(tmp.name).unlink(missing_ok=True)
            else:
                raise ValueError("Invalid media request")
            handler._send_json(200, True)
            return
        if not 0 < size <= 16*1024**2:
            raise ValueError("Invalid library request")
        req = json.loads(handler.rfile.read(size))
        if not isinstance(req,dict):
            raise ValueError("Invalid library request")
        with lock, contextlib.closing(sqlite3.connect(root()/"library.sqlite3")) as db, db:
            prepare(db)
            result = action(db,req.get("store"),req.get("op"),req.get("id"),req.get("record"))
        handler._send_json(200,result)
    except (ValueError,TypeError,OSError,sqlite3.Error) as e:
        handler._send_json(400,{"error":str(e)})
