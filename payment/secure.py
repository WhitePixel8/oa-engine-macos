"""Protects the sign-in session file: on Windows it is encrypted for the current user (DPAPI), so another program or another Windows
account cannot just copy the token out of it. Elsewhere it stays a plain file with owner-only permissions."""
from __future__ import annotations

import base64
import os

MARK = b"OAMAC1:" if os.sys.platform == "darwin" else b"DPAPI1:"


def _crypt(data: bytes, protect: bool) -> bytes:
    import ctypes

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    buffer = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
    result = Blob()
    crypt32, kernel32 = ctypes.WinDLL("crypt32", use_last_error=True), ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    operation = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    operation.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob)]
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise OSError(ctypes.get_last_error(), "DPAPI failed")
    try:
        return ctypes.string_at(result.pbData, result.cbData)
    finally:
        kernel32.LocalFree(result.pbData)


def seal(text: str) -> bytes:
    data = text.encode("utf-8")
    if os.sys.platform == "darwin":
        from .mac_store import encrypt
        return encrypt(data,MARK)
    if os.name != "nt":
        return data
    try:
        return MARK + base64.b64encode(_crypt(data, True))
    except OSError:  # no DPAPI in this profile: keep working with a plain file
        return data


def unseal(blob: bytes) -> str:
    if os.sys.platform == "darwin":
        from .mac_store import decrypt
        return decrypt(blob,MARK).decode()
    if blob.startswith(MARK):
        return _crypt(base64.b64decode(blob[len(MARK):]), False).decode("utf-8")
    return blob.decode("utf-8")  # a file written before the session was encrypted
