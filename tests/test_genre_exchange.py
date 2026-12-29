import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from analysis.genre_learning import GenreLearningStore
from analysis.genre_exchange import install_database, export_database
from analysis.genre_exchange import FORMAT
from payment.genre_database import encode


class GenreExchangeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.store = GenreLearningStore(self.root/"genre-learning.json")
        self.doc = dict(format=FORMAT,version=1,examples=[
            dict(fingerprint="a"*64,kind="corrected",primary="Pop",profile={"Pop":.9})])

    def test_growing_memory_preserves_oldest_and_round_trips(self):
        example = self.doc["examples"][0]
        self.doc["examples"] = [dict(example, fingerprint=f"{i:064x}") for i in range(5000)]
        install_database(self.store, self.doc)
        self.store.upsert_many([dict(example, fingerprint=f"{5000:064x}")])
        saved = json.loads(Path(export_database(self.store)["path"]).read_text("utf8"))
        other = GenreLearningStore(self.root / "restored.json")
        self.assertEqual(install_database(other, saved)["changed"], 5001)
        self.assertEqual({r["fingerprint"] for r in other.load()}, {f"{i:064x}" for i in range(5001)})

    def test_import_preserves_local_edits_and_rolls_back_bad_batch(self):
        example = self.doc["examples"][0]
        self.store.upsert_many([{**example,"primary":"Disco"}])
        self.doc["examples"].extend({**example,"fingerprint":f"{i:064x}"} for i in range(300))
        result = install_database(self.store,self.doc)
        self.assertEqual(result["changed"],300)
        self.assertEqual(self.store.load()[0]["primary"],"Disco")
        self.assertEqual(len(self.store.load()),301)
        previous = self.store.path.read_bytes()
        self.doc["examples"].append({})
        with self.assertRaises(ValueError):
            install_database(self.store,self.doc)
        self.assertEqual(previous,self.store.path.read_bytes())

    def test_personal_training_uses_same_engine(self):
        from analysis.genre_offline import personal_model, classify
        from analysis.genre_acoustics import acoustic_profile
        import numpy as np
        rows=[]
        for i,label in enumerate(["Pop","Funk","Disco"]):
            rows.append(dict(fingerprint=str(i)*64,kind="corrected",primary=label,profile={label:0.9},
                embedding_version="clap-htsat-unfused-audio-embedding-512-v1",embedding=np.eye(3,512)[i].tolist()))
        self.store.upsert_many(rows)
        profile=acoustic_profile(np.sin(np.arange(11025*12)*.1))
        result=classify(dict(embedding=rows[1]["embedding"],acousticProfile=profile),self.store,None)
        self.assertEqual(result["offlineV2"]["top"][0]["genre"],"Funk")
        self.assertEqual(result["offlineV2"]["examples"],3)
