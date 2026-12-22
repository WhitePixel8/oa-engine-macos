"""Session encryption. Development stays on the external work volume."""
import os
import threading
from functools import lru_cache
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.exceptions import InvalidTag

_key_lock = threading.Lock()

def key():
    with _key_lock:
        result = _read_key(os.getenv("OA_MAC_HOME"))
        if len(result) != 32:
            raise OSError("Invalid encryption key")
        return result

@lru_cache(maxsize=1)
def _read_key(home):
    if home:
        path=Path(home)/".session-key"
        import fcntl
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (path.parent/".session-key.lock").open("ab") as guard:
            fcntl.flock(guard.fileno(), fcntl.LOCK_EX)
            if path.exists():
                return path.read_bytes()
            with path.open("xb") as f:
                os.fchmod(f.fileno(),0o600)
                f.write(os.urandom(32))
        return path.read_bytes()
    import Security as S
    from Foundation import NSData
    q={S.kSecClass:S.kSecClassGenericPassword, S.kSecAttrService:"org.oaengine.mac", S.kSecAttrAccount:"session-v1"}
    status, value=S.SecItemCopyMatching({**q,S.kSecReturnData:True},None)
    if status==S.errSecSuccess:
        return bytes(value)
    if status!=S.errSecItemNotFound:
        raise OSError("Keychain unavailable",status)
    raw=os.urandom(32)
    status,_=S.SecItemAdd({**q,S.kSecValueData:NSData.dataWithBytes_length_(raw,len(raw))},None)
    if status==S.errSecDuplicateItem:
        status,existing=S.SecItemCopyMatching({**q,S.kSecReturnData:True},None)
        if status==S.errSecSuccess:
            return bytes(existing)
        raise OSError("Keychain unavailable",status)
    if status!=S.errSecSuccess:
        raise OSError("Keychain save failed",status)
    return raw

def encrypt(data, mark):
    nonce=os.urandom(12)
    return mark+nonce+AESGCM(key()).encrypt(nonce,data,mark)

def decrypt(blob,mark):
    if not blob.startswith(mark):
        raise ValueError("Invalid session")
    body=blob[len(mark):]
    try:
        return AESGCM(key()).decrypt(body[:12],body[12:],mark)
    except InvalidTag as exc:
        raise ValueError("Invalid session") from exc
