import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from analysis.genre_learning import GenreLearningStore, default_genre_learning_path


class GenreLearningStoreTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "genre-learning.json"
        self.store = GenreLearningStore(self.path)

    def tearDown(self):
        self.directory.cleanup()

    def test_default_path_is_portable_in_frozen_application(self):
        executable = Path(self.directory.name) / "THE ROLL.exe"
        local_app_data = Path(self.directory.name) / "AppData"
        with patch("analysis.genre_learning.sys.frozen", True, create=True), \
                patch("analysis.genre_learning.sys.executable", str(executable)), \
                patch.dict(os.environ, {"LOCALAPPDATA": str(local_app_data)}):
            expected_path = executable.resolve().parent / "genre database" / "genre-learning.json"
            store = GenreLearningStore()
            self.assertEqual(
                default_genre_learning_path(), expected_path,
            )
            self.assertEqual(store.path, expected_path)
            self.assertEqual(store.upsert_many([self.example()]), 1)
            self.assertTrue(expected_path.is_file())
            self.assertFalse((local_app_data / "THE ROLL" / "genre-learning.json").exists())

    def test_default_path_stays_in_user_data_during_development(self):
        local_app_data = Path(self.directory.name) / "AppData"
        with patch("analysis.genre_learning.sys.frozen", False, create=True), \
                patch.dict(os.environ, {"LOCALAPPDATA": str(local_app_data)}):
            self.assertEqual(
                default_genre_learning_path(),
                local_app_data / "THE ROLL" / "genre-learning.json",
            )

    @staticmethod
    def example(kind="accepted", primary="Tech House", source=None):
        value = {
            "fingerprint": "a" * 64,
            "primary": primary,
            "secondary": "Indie Dance",
            "profile": {"House": 0.55, "Tech House": 0.35, "Indie Dance": 0.1},
            "kind": kind,
        }
        if source is not None:
            value["source"] = source
        return value

    def test_upserts_examples_to_versioned_local_json(self):
        self.assertEqual(self.store.upsert_many([self.example()]), 1)
        self.assertEqual(self.store.upsert_many([self.example()]), 1)
        self.assertEqual(len(self.store.load()), 1)
        document = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(document["version"], 1)
        self.assertEqual(document["examples"][0]["primary"], "Tech House")

    def test_unedited_export_cannot_overwrite_a_manual_correction(self):
        self.store.upsert_many([self.example("corrected", "Indie Dance")])
        self.store.upsert_many([self.example("accepted", "House")])
        example = self.store.load()[0]
        self.assertEqual(example["primary"], "Indie Dance")
        self.assertEqual(example["kind"], "corrected")

    def test_manual_examples_outrank_sources_and_beatport_outranks_spotify(self):
        self.store.upsert_many([self.example("source", "House", "spotify")])
        self.store.upsert_many([self.example("source", "Tech House", "beatport")])
        beatport = self.store.load()[0]
        self.assertEqual(beatport["source"], "beatport")
        self.store.upsert_many([self.example("corrected", "Indie Dance")])
        manual = self.store.load()[0]
        self.assertEqual(manual["kind"], "corrected")
        self.assertEqual(manual["primary"], "Indie Dance")

    def test_user_confirmed_examples_outrank_later_source_guesses(self):
        self.store.upsert_many([self.example("source", "House", "spotify")])
        self.store.upsert_many([self.example("accepted", "Tech House")])
        accepted = self.store.load()[0]
        self.assertEqual(accepted["kind"], "accepted")
        self.assertEqual(accepted["primary"], "Tech House")

    def test_validates_source_provenance(self):
        with self.assertRaises(ValueError):
            self.store.upsert_many([self.example("source", "Tech House")])
        self.store.upsert_many([self.example("source", "Tech House", "beatport")])
        self.assertEqual(self.store.load()[0]["source"], "beatport")

    def test_forgets_the_selected_audio_example_without_touching_other_tracks(self):
        first = self.example("corrected", "Indie Dance")
        second = self.example("accepted", "House")
        second["fingerprint"] = "b" * 64
        self.store.upsert_many([first, second])

        self.assertEqual(self.store.remove_many([first["fingerprint"]]), 1)
        self.assertEqual([item["fingerprint"] for item in self.store.load()], [second["fingerprint"]])
        self.assertEqual(self.store.remove_many([first["fingerprint"]]), 0)

    def test_removes_only_the_exact_primary_and_subgenre_pair(self):
        first = self.example("corrected", "Tech House")
        second = self.example("accepted", "Tech House")
        first["secondary"] = "Indie Dance"
        second["secondary"] = "Afro house"
        second["fingerprint"] = "b" * 64
        self.store.upsert_many([first, second])

        self.assertEqual(self.store.remove_label({"primary": "tech house", "secondary": "indie dance"}), 1)
        remaining = self.store.load()
        self.assertEqual(len(remaining), 1)
        self.assertEqual(remaining[0]["secondary"], "Afro house")

    def test_clears_all_genre_examples_and_is_idempotent(self):
        first = self.example()
        second = self.example()
        second["fingerprint"] = "b" * 64
        self.store.upsert_many([first, second])

        self.assertEqual(self.store.clear(), 2)
        self.assertEqual(self.store.load(), [])
        self.assertEqual(self.store.clear(), 0)

    def test_rejects_invalid_forgotten_fingerprint(self):
        with self.assertRaises(ValueError):
            self.store.remove_many(["not-a-hash"])

    def test_rejects_invalid_fingerprints_and_profiles(self):
        invalid_fingerprint = self.example()
        invalid_fingerprint["fingerprint"] = "not-a-hash"
        with self.assertRaises(ValueError):
            self.store.upsert_many([invalid_fingerprint])

        invalid_profile = self.example()
        invalid_profile["profile"]["House"] = 1.5
        with self.assertRaises(ValueError):
            self.store.upsert_many([invalid_profile])

    def test_stores_validated_audio_embedding_and_preserves_it_on_legacy_update(self):
        example = self.example("accepted")
        example["embedding_version"] = "clap-htsat-unfused-audio-embedding-512-v1"
        example["embedding"] = [0.0] * 512
        self.store.upsert_many([example])

        legacy = self.example("accepted")
        self.store.upsert_many([legacy])
        stored = self.store.load()[0]
        self.assertEqual(len(stored["embedding"]), 512)
        self.assertEqual(stored["embedding_version"], example["embedding_version"])

    def test_rejects_malformed_audio_embeddings(self):
        invalid = self.example()
        invalid["embedding_version"] = "clap-htsat-unfused-audio-embedding-512-v1"
        invalid["embedding"] = [0.0] * 511
        with self.assertRaises(ValueError):
            self.store.upsert_many([invalid])


if __name__ == "__main__":
    unittest.main()


class EngineFingerprintTests(unittest.TestCase):
    def test_engine_prefixed_fingerprint_is_accepted_and_stored_bare(self):
        from analysis.genre_learning import GenreLearningStore

        digest = "b" * 64
        example = {"fingerprint": "engine-file-sha256-v1:" + digest, "primary": "Deep House", "kind": "corrected", "profile": {"Deep House": 0.9}}
        self.assertEqual(GenreLearningStore._validate(example)["fingerprint"], digest)
