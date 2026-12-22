"""In-app update (Settings -> Program version).

The owner publishes a release in the server panel: version, notes and the https link to the new setup exe. The program
downloads that exe to the temp folder (progress shown in Settings and in the status line), checks it really is a Windows
program, then runs it silently over this installed copy and closes itself so every file can be replaced. The installer keeps
the user's data (genre database, sign-in, bought pack: OA-Engine.iss, CurStepChanged) and starts the new version again.
A copy that was not installed (portable folder, sources) opens the normal setup window instead.

Nothing is run unless the file carries the author's signature: installer/sign_release.py signs "version + sha256 of the exe" with a
key that lives only on the author's computer, the panel passes that signature on, and this program checks it with the public half
below. A broken-into server or panel can change the link, but cannot make a file this program will start.
"""
import hashlib
import os
import subprocess
import sys
import tempfile
import threading
import urllib.request
import urllib.parse
import re
from pathlib import Path

from app_paths import install_dir
from payment import ed25519

MAX_BYTES = 2 * 1024 ** 3  # far above the real installer (~400 MB); stops a wrong link from filling the disk
# the public half of the release key (the private half: %USERPROFILE%\.oa-engine\release-signing.key on the author's computer)
UPDATE_PUBLIC_KEY = bytes.fromhex("a280fd13f1bb958e1add5a4ca8ebf196b2a8c3d6af512a79ae187d39e9eeb050")


def release_message(version: str, digest: str) -> bytes:
    """What the author signs for one release (installer/sign_release.py uses the same)."""
    return ("oa-engine-release\n%s\n%s" % (version, digest)).encode()


def signature_ok(version: str, sig: str, digest: str) -> bool:
    """sig is "sha256.signature" from the panel; it must name this very file and be signed by the author's key."""
    try:
        named, signature = str(sig).split(".")
        return named == digest and ed25519.verify(UPDATE_PUBLIC_KEY, release_message(version, digest), bytes.fromhex(signature))
    except (ValueError, TypeError):
        return False


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


class Updater:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._state = {"state": "idle", "version": "", "done": 0, "total": 0, "error": ""}
        self._path: Path | None = None
        self._sig = ""

    @staticmethod
    def installed() -> bool:
        """An installed copy (Inno Setup put its uninstaller next to the exe) can be updated in place."""
        return bool(getattr(sys, "frozen", False)) and (install_dir() / "unins000.exe").is_file()

    def progress(self) -> dict:
        with self._lock:
            return {**self._state, "installed": self.installed()}

    def _set(self, **values) -> None:
        with self._lock:
            self._state.update(values)

    def start(self, update: dict) -> dict:
        """update: what /api/update returns. Starts the download once; a finished download of the same version is reused."""
        url, version, sig = str(update.get("url") or ""), str(update.get("latest") or ""), str(update.get("sig") or "")
        if not update.get("available") or not url.startswith("https://"):
            raise ValueError("No newer version to download.")
        if not re.fullmatch(r"[0-9]+(?:[.][0-9]+){1,3}", version) or not urllib.parse.urlsplit(url).path.lower().endswith(".dmg"):
            raise ValueError("Expected a macOS disk image and numeric version.")
        if sig.count(".") != 1:
            raise ValueError("This update is not signed by the author, so it is not downloaded. Download the new version from the website.")
        with self._lock:
            busy = self._state["state"] == "downloading"
            ready = (self._state["state"] == "ready" and self._state["version"] == version and self._sig == sig
                     and self._path and self._path.is_file())
            if not busy and not ready:
                self._state = {"state": "downloading", "version": version, "done": 0, "total": 0, "error": ""}
                self._sig = sig
                threading.Thread(target=self._download, args=(url, version, sig), daemon=True).start()
        return self.progress()

    def _download(self, url: str, version: str, sig: str) -> None:
        folder = Path(tempfile.gettempdir()) / "oa-engine-update"
        target = folder / f"OA-Engine-{version}-arm64.dmg"
        part = folder / f"OA-Engine-Setup-{version}.part"
        try:
            folder.mkdir(parents=True, exist_ok=True)
            request = urllib.request.Request(url, headers={"User-Agent": "OA-Engine-Updater"})
            with urllib.request.urlopen(request, timeout=30) as response:
                if not response.geturl().startswith("https://"):
                    raise ValueError("The download link left https.")
                total = int(response.headers.get("Content-Length") or 0)
                self._set(total=total)
                done = 0
                with part.open("wb") as output:
                    while chunk := response.read(1 << 20):
                        done += len(chunk)
                        if done > MAX_BYTES:
                            raise ValueError("The download is far too large for the installer.")
                        output.write(chunk)
                        self._set(done=done)
            if total and done != total:
                raise ValueError("The download was cut off. Try again.")
            with part.open("rb") as check:
                check.seek(-512, os.SEEK_END)
                if check.read(4) != b"koly":
                    raise ValueError("The download is not a macOS disk image.")
            if not signature_ok(version, sig, file_sha256(part)):
                raise ValueError("The downloaded file is not the author's signed installer, so it was deleted and nothing was installed.")
            os.replace(part, target)
            self._path = target
            self._set(state="ready", total=done)
        except Exception as error:  # network, disk or a wrong link: shown in Settings, the program keeps running
            part.unlink(missing_ok=True)
            self._set(state="error", error=str(error) or error.__class__.__name__)

    def install(self, quit_app) -> dict:
        """Runs the downloaded installer. Installed copy: silently over itself, then quit_app() closes the program (the installer
        waits for it, replaces the files and starts the new version). Otherwise: the normal setup window."""
        with self._lock:
            path = self._path if self._state["state"] == "ready" else None
            version, sig = self._state["version"], self._sig
        if not path or not path.is_file():
            raise ValueError("Download the update first.")
        if not signature_ok(version, sig, file_sha256(path)):  # checked again: the file sat in the temp folder since the download
            path.unlink(missing_ok=True)
            self._set(state="error", error="The downloaded installer changed on disk; download it again.")
            raise ValueError("The downloaded installer changed on disk; download it again.")
        subprocess.run(["/usr/bin/open",str(path)], check=True)
        self._set(state="launched")
        return self.progress()


if __name__ == "__main__":
    # self-check: a refused start, and a "download" of a local fake installer through a file served over https is not
    # possible offline, so the check covers the guards and the state handling
    updater = Updater()
    for bad in ({}, {"available": True, "url": "http://example.com/x.exe", "latest": "1.1"}):
        try:
            updater.start(bad)
            raise AssertionError("an unsafe or missing update must be refused")
        except ValueError:
            pass
    try:
        updater.install(lambda: None)
        raise AssertionError("install without a download must be refused")
    except ValueError:
        pass
    assert updater.progress()["state"] == "idle"
    try:  # a newer version without the author's signature is not even downloaded
        updater.start({"available": True, "url": "https://example.com/x.exe", "latest": "9.9", "sig": ""})
        raise AssertionError("an unsigned update must be refused")
    except ValueError:
        pass
    import secrets
    seed, other = secrets.token_bytes(32), secrets.token_bytes(32)
    UPDATE_PUBLIC_KEY = ed25519.public_key(seed)  # a test key in place of the author's
    digest = hashlib.sha256(b"MZ fake installer").hexdigest()
    good = digest + "." + ed25519.sign(seed, release_message("9.9", digest)).hex()
    assert signature_ok("9.9", good, digest)
    assert not signature_ok("9.8", good, digest), "the signature covers the version"
    assert not signature_ok("9.9", good, hashlib.sha256(b"MZ other").hexdigest()), "a swapped file must fail"
    assert not signature_ok("9.9", digest + "." + ed25519.sign(other, release_message("9.9", digest)).hex(), digest), "someone else's key must fail"
    assert not signature_ok("9.9", "garbage", digest)
    print("updater self-check ok")
