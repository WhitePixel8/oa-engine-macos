"""Authenticated delivery of a single inference model. No training data or plaintext response."""
import base64
import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

from .genre_database import inspect_model, decode, encode


def atomic_bytes(path, data):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp,path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def derive(secret, nonce):
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives import hashes
    return HKDF(algorithm=hashes.SHA256(),length=32,salt=nonce,info=b"oa-author-model-v1").derive(secret)


def install(agent, automatic_for=None):
    from cryptography.hazmat.primitives.asymmetric import x25519
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from . import secure
    from analysis.genre_offline import read_model
    account=agent.refresh(force=automatic_for is None).get("account") or {}
    email=account.get("email")
    if not email or not account.get("pack"):
        return 403, {"error":"Войдите в аккаунт с доступом к модели."}
    key=x25519.X25519PrivateKey.generate()
    pub=key.public_key().public_bytes(Encoding.Raw,PublicFormat.Raw)
    status,data=agent._signed_in("POST","author-model",{"key":base64.b64encode(pub).decode("ascii")})
    if status!=200:
        return status,data
    try:
        blob=base64.b64decode(data["envelope"],validate=True)
        peer=x25519.X25519PublicKey.from_public_bytes(blob[:32])
        nonce=blob[32:44]
        raw=AESGCM(derive(key.exchange(peer),nonce)).decrypt(nonce,blob[44:],email.encode())
        inspect_model(raw)
        model=read_model(io.BytesIO(raw))
        sealed=secure.seal(json.dumps({"email":email,"model":encode(raw)}))
        if not sealed.startswith(secure.MARK):
            raise ValueError("Session protection unavailable")
        with agent._lock:
            if (agent._session.get("account") or {}).get("email")!=email:
                raise ValueError("Account changed")
            path = agent.model_file(email)
            disabled = path.with_suffix(".disabled")
            if automatic_for and (email != automatic_for or disabled.exists()):
                return 409, {"error": "Automatic update cancelled"}
            atomic_bytes(path,sealed)
            if not automatic_for:
                disabled.unlink(missing_ok=True)
            atomic_bytes(path.with_suffix(".version"),hashlib.sha256(raw).hexdigest().encode("ascii"))
            agent._author=(email,model)
        return 200,agent.state()
    except Exception:
        return 400, {"error":"Не удалось проверить или защитить модель. Предыдущая версия сохранена."}


def current(agent):
    from . import secure
    from analysis.genre_offline import read_model
    if not agent or not getattr(agent,"_session",{}).get("account"):
        return None
    with agent._lock:
        account=agent.refresh().get("account") or {}
        email=account.get("email")
        if not email or not account.get("pack") or not agent.licensed():
            agent._author=None
            return None
        path=agent.model_file(email)
        if not path.is_file():
            agent._author=None
            return None
        if agent._author and agent._author[0]==email:
            return agent._author[1]
        try:
            sealed=path.read_bytes()
            if not sealed.startswith(secure.MARK):
                return None
            data=json.loads(secure.unseal(sealed))
            if data["email"]!=email:
                return None
            raw=decode(data["model"])
            inspect_model(raw)
            model=read_model(io.BytesIO(raw))
            agent._author=(email,model)
            return model
        except Exception:
            return None

def schedule_update(agent):
    """Check the published digest in the background after a licensed refresh."""
    import threading
    import time
    account = agent._session.get("account") or {}
    email = account.get("email")
    if (agent.backend.mode != "remote" or not email
            or not account.get("pack") or not account.get("active")):
        return
    path = agent.model_file(email)
    disabled = path.with_suffix(".disabled")
    if disabled.exists() or getattr(agent, "_sync_running", False):
        return
    if getattr(agent, "_sync_email", None) == email and time.monotonic() < agent._sync_next:
        return
    agent._sync_running = True
    agent._sync_email = email
    agent._sync_next = time.monotonic()+900

    def run():
        try:
            status, data = agent._signed_in("POST","genre-catalog",{"manifest": True})
            version = data.get("version","")
            if status != 200 or len(version)!=64:
                return
            marker = path.with_suffix(".version")
            if not path.is_file() or not marker.exists() or marker.read_text("ascii") != version:
                status, _ = install(agent, automatic_for=email)
                if status != 200:
                    return
            agent._sync_next = time.monotonic()+21600
        except Exception:
            # A failed optional sync must not invalidate an existing offline model.
            return
        finally:
            agent._sync_running = False

    threading.Thread(target=run, name="author-sync", daemon=True).start()
