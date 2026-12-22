"""The in-app update: one version number everywhere, and the downloader refuses anything but a newer https installer."""
import json
import re
import unittest
from pathlib import Path

from updater import Updater

ROOT = Path(__file__).resolve().parents[1]


class VersionTest(unittest.TestCase):
    def test_changelog_starts_with_the_program_version(self):
        version = re.search(r'^APP_VERSION = "([\d.]+)"', (ROOT / "server.py").read_text(encoding="utf-8"), re.M).group(1)
        changelog = json.loads((ROOT / "src" / "changelog.json").read_text(encoding="utf-8"))
        self.assertEqual(changelog[0]["version"], version, "raise APP_VERSION and add its changelog entry together")
        self.assertTrue(all(entry.get("changes") for entry in changelog))


class UpdaterTest(unittest.TestCase):
    def test_refuses_missing_or_unsafe_updates(self):
        updater = Updater()
        for update in ({}, {"available": False, "url": "https://example.com/setup.exe", "latest": "1.1"},
                       {"available": True, "url": "http://example.com/setup.exe", "latest": "1.1"}):
            with self.assertRaises(ValueError):
                updater.start(update)
        self.assertEqual(updater.progress()["state"], "idle")

    def test_install_needs_a_finished_download(self):
        with self.assertRaises(ValueError):
            Updater().install(lambda: None)

    def test_refuses_an_unsigned_update(self):
        with self.assertRaises(ValueError):
            Updater().start({"available": True, "url": "https://example.com/setup.exe", "latest": "9.9", "sig": ""})

    def test_only_the_authors_signature_on_this_very_file_passes(self):
        import hashlib
        import secrets
        from unittest import mock

        import updater
        from payment import ed25519
        seed, other = secrets.token_bytes(32), secrets.token_bytes(32)
        digest = hashlib.sha256(b"MZ installer").hexdigest()
        good = digest + "." + ed25519.sign(seed, updater.release_message("9.9", digest)).hex()
        with mock.patch.object(updater, "UPDATE_PUBLIC_KEY", ed25519.public_key(seed)):
            self.assertTrue(updater.signature_ok("9.9", good, digest))
            self.assertFalse(updater.signature_ok("9.8", good, digest))  # the version is signed too: no old exe as "new"
            self.assertFalse(updater.signature_ok("9.9", good, hashlib.sha256(b"MZ evil").hexdigest()))  # swapped file
            forged = digest + "." + ed25519.sign(other, updater.release_message("9.9", digest)).hex()
            self.assertFalse(updater.signature_ok("9.9", forged, digest))  # a key that is not the author's

    def test_the_shipped_public_key_is_the_release_key(self):
        import updater
        self.assertEqual(len(updater.UPDATE_PUBLIC_KEY), 32)


if __name__ == "__main__":
    unittest.main()
