import contextlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

import mac_library
from analysis.genre_learning import GenreLearningStore
from installer.mac_assets import audit


@unittest.skipUnless(sys.platform == "darwin", "macOS storage")
class PrivacyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        settings = patch.dict(os.environ, LOCALAPPDATA=temp.name, OA_MAC_HOME=temp.name)
        settings.start()
        self.addCleanup(settings.stop)

    def test_existing_plain_examples_are_migrated_and_tamper_rejected(self):
        store = GenreLearningStore()
        sample = {"fingerprint":"f"*64,"primary":"Tech House","secondary":"",
                  "kind":"accepted","profile":{"Tech House":1.0}}
        GenreLearningStore(store.path).upsert_many([sample])
        self.assertIn(b"Tech House", store.path.read_bytes())
        self.assertEqual(store.load()[0]["primary"], "Tech House")
        sealed = store.path.read_bytes()
        self.assertNotIn(b"Tech House", sealed)
        self.assertEqual(GenreLearningStore().load()[0]["primary"], "Tech House")
        store.path.write_bytes(sealed[:-1] + bytes([sealed[-1] ^ 1]))
        with self.assertRaises(ValueError):
            store.load()

    def test_library_migration_and_new_writes(self):
        path = self.root / "library.sqlite3"
        with contextlib.closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE records(kind TEXT,id TEXT,value TEXT NOT NULL,PRIMARY KEY(kind,id))")
            record = {"id":"track1","genre":"Future House"}
            db.execute("INSERT INTO records VALUES('tracks','track1',?)",(json.dumps(record),))
            db.commit()
            mac_library.prepare(db)
            self.assertEqual(mac_library.action(db,"tracks","read","track1",None),record)
            record["genre"]="Tech House"
            mac_library.action(db,"tracks","put","track1",record)
            self.assertEqual(mac_library.action(db,"tracks","all",None,None),[record])
        self.assertNotIn(b"House",path.read_bytes())

    def test_private_file_rejected(self):
        (self.root/"author-model.npz").touch()
        with self.assertRaises(ValueError):
            audit(self.root)
