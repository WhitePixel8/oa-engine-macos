"""Small per-account cache. Only a digest and the duration leave the device."""
import hashlib
import json
import sqlite3
import threading
import time
from contextlib import closing

_gate = threading.BoundedSemaphore(3)
_backoff = 0.0


def lookup(agent, credit, title, mix, ms):
    global _backoff
    if not agent or getattr(agent.backend, "mode", None) != "remote":
        return None
    account = agent._session.get("account") or {}
    email = account.get("email")
    if not email or not account.get("active"):
        return None
    key = hashlib.sha256("\0".join(("oa1",credit,title.strip().casefold(),mix)).encode()).hexdigest()[:32]
    path = agent.model_file(email).with_suffix(".catalog")
    path.parent.mkdir(parents=True, exist_ok=True)
    now = int(time.time())
    with closing(sqlite3.connect(path,timeout=.5)) as db:
        db.execute("create table if not exists cache(k text,ms integer,expiry integer,body text,primary key(k,ms))")
        row = db.execute("select body from cache where k=? and ms=? and expiry>?",(key,ms,now)).fetchone()
        if row:
            return json.loads(row[0])
        if agent._session.get("offline") or time.monotonic() < _backoff:
            return None
        with _gate:
            if time.monotonic() < _backoff:
                return None
            code, data = agent._signed_in("POST","genre-catalog",{"key":key,"ms":ms})
            if code != 200 or not isinstance(data,dict) or "hit" not in data:
                _backoff = time.monotonic() + (60 if code == 429 else 15)
                return None
        hit = data["hit"]
        if hit is not None and not (isinstance(hit,list) and len(hit)==5 and
                isinstance(hit[0],str) and (hit[1] is None or isinstance(hit[1],str)) and
                type(hit[2]) is int and type(hit[3]) is int and abs(hit[3]-ms)<=1500):
            return None
        db.execute("create index if not exists expiry on cache(expiry)")
        db.execute("delete from cache where expiry<=?",(now,))
        db.execute("insert or replace into cache values(?,?,?,?)",
                   (key,ms,now+(30*86400 if hit else 86400),json.dumps(hit)))
        db.commit()
        return hit
