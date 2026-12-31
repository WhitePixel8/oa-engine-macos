"""Private local corpus. Only an explicit publish sends the prepared inference package."""
import base64
import hashlib
import io
import os
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path

from payment.author_model import atomic_bytes
from payment.genre_database import inspect_model
from payment.genre_example import validate_example

_lock = threading.Lock()
SCHEMA = """
CREATE TABLE IF NOT EXISTS samples(
 fingerprint TEXT PRIMARY KEY, genre TEXT NOT NULL, sub TEXT NOT NULL, family TEXT NOT NULL,
 audio BLOB, dsp BLOB, source TEXT NOT NULL, priority INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history AS SELECT *, CURRENT_TIMESTAMP AS replaced FROM samples WHERE 0;
CREATE TRIGGER IF NOT EXISTS archive BEFORE UPDATE ON samples BEGIN
 INSERT INTO history SELECT *,CURRENT_TIMESTAMP FROM samples WHERE fingerprint=old.fingerprint;
END;
CREATE TABLE IF NOT EXISTS metadata(name TEXT PRIMARY KEY, value TEXT NOT NULL);
"""
UPSERT = """INSERT INTO samples VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(fingerprint) DO UPDATE SET genre=excluded.genre,sub=excluded.sub,
 family=excluded.family,audio=coalesce(excluded.audio,audio),dsp=coalesce(excluded.dsp,dsp),
 source=excluded.source,priority=excluded.priority WHERE excluded.priority>=samples.priority
 AND (samples.source<>'corrected' OR excluded.source='corrected')
 AND (samples.genre<>excluded.genre OR samples.sub<>excluded.sub OR samples.priority<>excluded.priority
 OR (samples.audio IS NULL AND excluded.audio IS NOT NULL))"""


def location():
    config = Path(os.getenv("LOCALAPPDATA",str(Path.home()))) / "OA Engine" / "author-lab.txt"
    return Path(config.read_text(encoding="utf-8-sig").strip()) if config.is_file() else None


def connect(root):
    return sqlite3.connect((root/"author.sqlite3").resolve().as_uri()+"?mode=rw", uri=True, timeout=15)


def check(agent, fresh=False):
    with agent._lock:
        token = agent._session.get("token")
        cached = getattr(agent, "_publisher_check", None)
        if not token:
            return None
        if not fresh and cached and cached[0]==token and time.monotonic()-cached[1]<120:
            return cached[2]
    status, result = agent._signed_in("GET","author-publish")
    with agent._lock:
        if agent._session.get("token")!=token:
            return None
        if status==403:
            result=None
        elif status!=200:
            raise ValueError("Не удалось проверить права автора. Проверьте подключение и подтвердите ещё раз.")
        agent._publisher_check=(token,time.monotonic(),result)
        return result


def record(root, examples):
    import numpy as np
    from .genre_names import genre_family
    records=[]
    for raw in examples:
        row=validate_example(raw)
        if row["kind"] not in ("accepted","corrected"):
            continue
        label=row["primary"]
        vec=row.get("embedding")
        dsp=row.get("features") or [row.get("bpm")]+[None]*37
        records.append((row["fingerprint"],label,row["secondary"],genre_family(label) or "Other",
                        np.asarray(vec,dtype="<f8").tobytes() if vec else None,
                        np.asarray(dsp,dtype="<f8").tobytes() if vec else None,
                        row["kind"],3 if row["kind"]=="corrected" else 2))
    with closing(connect(root)) as db, db:
        return db.executemany(UPSERT,records).rowcount


def confirm(agent, examples):
    root=location()
    if root is None or not agent:
        return None
    with agent._lock, _lock:
        if check(agent, True) is None:
            return None
        try:
            return record(root,examples)
        except (sqlite3.Error,OSError) as exc:
            raise ValueError("Личная копия сохранена. Проверьте диск авторской базы и повторите подтверждение.") from exc


def revision(db):
    return db.execute("SELECT count(*),count(audio),(SELECT count(*) FROM history) FROM samples").fetchone()


def _blend_secondary(model, rows):
    """Reproduce the published conditional secondary ranking on full training sets."""
    import numpy as np
    from collections import Counter
    from .genre_names import canonical_genre
    from .genre_offline import kernel

    if len(rows) != len(model["ref"]):
        # The bounded-memory solver uses a subset of anchors, not one per sample.
        return
    labels = [canonical_genre(r[2].strip()) or "" for r in rows]
    names = sorted(s for s, count in Counter(labels).items() if s and count >= 3)
    if not names:
        return
    keep = np.isin(labels, names)
    genres = np.asarray([r[1] for r in rows])[keep]
    targets = np.equal.outer(np.asarray(labels)[keep], names).astype(float)
    v, z = model["ref"][keep], model["aux"][keep]
    gram = kernel(v, z, v, z) * (1 + np.equal.outer(genres, genres).astype(float))
    weights = np.linalg.solve(gram + np.eye(len(v)) * .96, targets)
    parents = np.equal.outer(genres, model["classes"]).astype(float)
    pairs = parents.T @ targets
    prior = pairs / np.maximum(1, pairs.sum(0))
    block = np.zeros((len(rows), len(names)))
    block[keep] = (1 + parents @ prior) * weights
    old = list(model["second"])
    offset = len(model["classes"])
    coef = model["coef"]
    for j, name in enumerate(names):
        if name in old:
            block[:, j] = .5 * (block[:, j] + coef[:, offset + old.index(name)])
    model.update(second=np.array(names), pairs=pairs,
                 coef=np.hstack((coef[:, :offset], block, coef[:, offset + len(old):])))


def build(root, db):
    import numpy as np
    from .genre_offline import fit, unit, read_model
    rows=db.execute("SELECT * FROM samples ORDER BY rowid").fetchall()
    if any(row[4] is None for row in rows):
        raise ValueError("Есть треки без аудиопрофиля. Завершите анализ и подтвердите их снова.")
    audio=unit(np.array([np.frombuffer(r[4],dtype="<f8") for r in rows]))
    dsp=np.array([np.frombuffer(r[5],dtype="<f8") for r in rows])
    model=fit(audio,dsp,[r[1] for r in rows],[r[2] for r in rows],np.ones(len(rows)),[r[3] for r in rows])
    _blend_secondary(model, rows)
    template=read_model(root/"reference.npz")
    known=dict(zip(template["fingerprints"],zip(template["known"],template["knownSub"],template["sources"])))
    for h,y,s,_,_,_,source,priority in rows:
        if priority>1 or h not in known:
            known[h]=(y,s,source)
    model.update(fingerprints=list(known),known=[v[0] for v in known.values()],
                 knownSub=[v[1] for v in known.values()],sources=[v[2] for v in known.values()])
    for key in ("contrasts","pairsText","contrastMean","contrastStd"):
        model[key]=template[key]
    buf=io.BytesIO()
    np.savez_compressed(buf,**model)
    raw=buf.getvalue()
    read_model(io.BytesIO(raw))
    info,_=inspect_model(raw)
    digest=hashlib.sha256(raw).hexdigest()
    atomic_bytes(root/"versions"/(digest+".npz"),raw)
    info['training'] = len(rows)
    return digest,info


def action(agent, op, payload):
    root=location()
    if root is None or not agent:
        return 403, {"error":"Нет локальной авторской базы."}
    with agent._lock:
        return _authorized_action(root, agent, op, payload)


def _authorized_action(root, agent, op, payload):
    rights=check(agent,True)
    if rights is None:
        return 403, {"error":"Только для владельца."}
    try:
        with _lock, closing(connect(root)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            rev=revision(db)
            if op=="status":
                return 200,dict(total=rev[0],pending=rev[0]-rev[1])
            if op=="prepare":
                digest,info=build(root,db)
                db.execute("INSERT OR REPLACE INTO metadata VALUES('draft',?)",(digest+str(rev),))
                return 200,dict(info,digest=digest)
            if op!="publish":
                raise ValueError("Неизвестное действие.")
            digest=payload.get("digest","")
            meta=dict(db.execute("SELECT name,value FROM metadata"))
            if not digest or meta.get("draft")!=digest+str(rev):
                raise ValueError("Подготовьте актуальную модель заново.")
            if rights["version"]==digest:
                db.execute("INSERT OR REPLACE INTO metadata VALUES('base',?)",(digest,))
                return 200,dict(version=digest)
            if rights["version"]!=meta.get("base"):
                raise ValueError("Серверная версия изменилась. Сначала объедините изменения.")
            raw=(root/"versions"/(digest+".npz")).read_bytes()
            if hashlib.sha256(raw).hexdigest()!=digest:
                raise ValueError("Повреждён файл модели.")
            step=512*1024
            for i in range(0,len(raw),step):
                block=dict(sha256=digest,offset=i,total=len(raw),base=rights["version"],
                           data=base64.b64encode(raw[i:i+step]).decode("ascii"))
                status,result=agent._signed_in("POST","author-publish",block)
                if status!=200:
                    raise ValueError(result.get("error") or "Ошибка загрузки. Проверьте соединение.")
            if result.get("version")!=digest:
                raise ValueError("Сервер не подтвердил публикацию.")
            db.execute("INSERT OR REPLACE INTO metadata VALUES('base',?)",(digest,))
            return 200,result
    except (MemoryError,OSError,sqlite3.Error) as exc:
        raise ValueError("Проверьте доступность диска и свободную память. Авторская база сохранена.") from exc
