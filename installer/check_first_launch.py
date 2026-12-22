"""Run with the build Python and a packaged .app. Use only a disposable profile."""
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from unittest.mock import patch


def check(app):
    sys.path.insert(0, str((app / "Contents/Resources/app").resolve()))
    with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, HOME=temp), \
            patch("socket.socket.connect", side_effect=OSError("offline")):
        for name in ("OA_MAC_HOME", "OA_PAYMENT_DIR", "LOCALAPPDATA", "OA_SERVER_PORT"):
            os.environ.pop(name, None)
        old = Path(temp) / "Library/Application Support/OA Engine"
        for name in ("payment/data/session.json", "Library/library.sqlite3"):
            path = old / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"preview")
        import desktop_app
        import mac_library
        account = desktop_app.server.ACCOUNT
        assert desktop_app.SERVER_PORT != 4174
        assert account.session_path == old / "Release/payment/data/session.json"
        assert account.enforced and not account.state()["signedIn"] and not account.licensed()
        assert mac_library.root() == old / "Release/Library"
        db_path = mac_library.root() / "library.sqlite3"
        from contextlib import closing
        with closing(sqlite3.connect(db_path)) as db, db:
            mac_library.prepare(db)
            for store in ("tracks", "playlists"):
                assert not mac_library.action(db, store, "all", None, None)
        assert (old / "Library/library.sqlite3").read_bytes() == b"preview"
        assert (old / "payment/data/session.json").read_bytes() == b"preview"
        print("First launch: empty tracks and sets, sign-in required, preview untouched")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
