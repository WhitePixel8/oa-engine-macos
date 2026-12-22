import json
import tempfile
import unittest
import unittest.mock
from pathlib import Path

from analysis import acoustid_source
from analysis.acoustid_source import AcoustIdProvider
from analysis.consensus import ConsensusEngine
from analysis.engine import HybridAnalyzer
from analysis.genre_learning import GenreLearningStore
from analysis.models import SourceResult
from analysis.source_keys import SourceKeys
from analysis.sources import verify_against_local
from analysis.trust import compute_source_trust, trust_prefers
from analysis.apple_source import AppleMusicProvider

AppleMusicProvider._search = lambda self, query: []  # unit tests never go online: Apple Music finds nothing unless a test stubs it
from analysis import audiodb_source
audiodb_source.get_json = lambda url: {}  # nor TheAudioDB (a test that needs it passes its own fetch)


class SourceKeysTests(unittest.TestCase):
    def test_key_is_saved_validated_and_never_listed(self):
        with tempfile.TemporaryDirectory() as folder:
            keys = SourceKeys(Path(folder, "keys.json"))
            self.assertFalse(keys.status()["acoustid"])
            with self.assertRaises(ValueError):
                keys.set("acoustid", "bad key!")
            keys.set("acoustid", " AbC123xyz9 ")
            self.assertEqual(keys.get("acoustid"), "AbC123xyz9")
            self.assertEqual(keys.status(), {"acoustid": True, "discogs": False, "gemini": False, "lastfm": False})
            keys.set("acoustid", "")
            self.assertEqual(keys.get("acoustid"), "")


class VerificationTests(unittest.TestCase):
    def test_tempo_decides_whether_a_beatport_card_is_the_same_version(self):
        track = {"local_bpm": 124, "local_key": "8A"}
        same, notes = verify_against_local(track, {"bpm": 124, "key": "8A"})
        self.assertGreater(same, 0.1)
        half, _ = verify_against_local({"local_bpm": 62}, {"bpm": 124})
        self.assertGreater(half, 0, "half time counts as the same tempo")
        other, notes = verify_against_local(track, {"bpm": 135, "key": "3B"})
        self.assertLess(other, 0)
        self.assertIn("не совпал", notes["bpm"])
        self.assertEqual(verify_against_local({}, {"bpm": 124})[0], 0, "nothing to compare, nothing changes")


def _reply(payload):
    return lambda url, data=None, timeout=8.0: json.dumps(payload).encode()


class AcoustIdTests(unittest.TestCase):
    def setUp(self):
        acoustid_source._last_musicbrainz_request = 1e12  # no real pause in tests
        self._keys = SourceKeys(Path(tempfile.mkdtemp(), "k.json"))
        self._keys.set("acoustid", "TESTKEY123")

    def test_recognised_track_gives_names_and_known_genres_only(self):
        def fetch(url, data=None, timeout=8.0):
            if "acoustid" in url:
                return json.dumps({"status": "ok", "results": [{"score": 0.97, "recordings": [
                    {"id": "rec-1", "title": "Piece Of Your Heart", "artists": [{"name": "Meduza"}, {"name": "Goodboys"}]}]}]}).encode()
            return json.dumps({"genres": [{"name": "tech house", "count": 3}, {"name": "electronic", "count": 5}],
                               "tags": [{"name": "indie dance", "count": 2}, {"name": "seen live", "count": 9}]}).encode()

        with unittest.mock.patch("analysis.acoustid_source.time.sleep"):
            result = AcoustIdProvider(self._keys, fetch).lookup("AQAA", 200)
        self.assertIsNone(result.error)
        self.assertEqual(result.metadata["identified_artist"], "Meduza, Goodboys")
        self.assertEqual([item["genre"] for item in result.genre_candidates], ["Tech House", "Indie Dance"])
        self.assertEqual(result.genre, "Tech House")

    def test_no_key_low_score_and_http_errors_are_plain_errors(self):
        self.assertIn("Ключ", AcoustIdProvider(SourceKeys(Path(tempfile.mkdtemp(), "none.json")), _reply({})).lookup("x", 10).error)
        weak = AcoustIdProvider(self._keys, _reply({"status": "ok", "results": [{"score": 0.3, "recordings": [{"id": "r", "title": "t"}]}]}))
        self.assertIn("не узнал", weak.lookup("x", 10).error)


class TrustTests(unittest.TestCase):
    def test_trust_counts_agreement_with_the_users_label_and_needs_enough_labels(self):
        examples = [{"kind": "corrected", "primary": "Tech House", "secondary": "Indie Dance",
                     "votes": {"beatport": "Tech House", "web": "Deep House", "local": "Indie Dance"}}] * 20
        trust = compute_source_trust(examples)
        self.assertGreater(trust["beatport"]["accuracy"], 0.9)
        self.assertLess(trust["web"]["accuracy"], 0.1)
        self.assertEqual(trust["local"]["n"], 20)
        self.assertTrue(trust_prefers(trust, "beatport", "web"))
        self.assertFalse(trust_prefers(compute_source_trust(examples[:5]), "beatport", "web"), "too few labels to judge")

    def test_votes_survive_the_label_file(self):
        with tempfile.TemporaryDirectory() as folder:
            store = GenreLearningStore(Path(folder, "g.json"))
            store.upsert_many([{"fingerprint": "a" * 64, "primary": "House", "secondary": "", "kind": "corrected", "profile": {"House": 0.5},
                                "votes": {"beatport": "Tech House", "bad": 5}}])
            self.assertEqual(store.load()[0]["votes"], {"beatport": "Tech House"})


class ConsensusIntegrationTests(unittest.TestCase):
    def _local(self):
        return SourceResult(source="local", genre="House", genre_candidates=[{"genre": "House", "score": 0.6, "votes": 3, "family": "House"}], confidence=0.6)

    def test_acoustid_tags_and_web_mentions_add_up(self):
        web = SourceResult(source="web", genre="Tech House", genre_candidates=[{"genre": "Tech House", "score": 0.5, "votes": 2, "family": "House"}], confidence=0.55)
        acoustid = SourceResult(source="acoustid", genre="Tech House", match_score=0.95, confidence=0.7,
                                genre_candidates=[{"genre": "Tech House", "score": 0.55, "votes": 3, "family": ""}, {"genre": "Indie Dance", "score": 0.45, "votes": 2, "family": ""}])
        result = ConsensusEngine().resolve([self._local(), web, acoustid], tasks=["genre"])
        self.assertEqual(result["final_genre"], "Tech House")
        self.assertEqual(result["final_secondary_genre"], "Indie Dance")
        self.assertIn("acoustid", result["sources_used"])
        self.assertTrue(result["genre_evidence"]["pairs"], "quick-pick candidates are provided")
        self.assertEqual(result["genre_evidence"]["pairs"][0]["primary"], "Tech House")

    def test_without_acoustid_nothing_changes(self):
        web = SourceResult(source="web", genre="Tech House", genre_candidates=[{"genre": "Tech House", "score": 0.5, "votes": 2, "family": "House"}], confidence=0.55)
        plain = ConsensusEngine().resolve([self._local(), web], tasks=["genre"])
        self.assertNotIn("acoustid", plain["sources_used"])

    def test_the_users_labels_decide_when_beatport_and_local_disagree(self):
        beatport = SourceResult(source="beatport", genre="Tech House", match_score=0.9, confidence=0.9)
        local = SourceResult(source="local", genre="Melodic Techno", genre_candidates=[{"genre": "Melodic Techno", "score": 0.7, "votes": 3, "family": "Techno"}], confidence=0.7,
                             metadata={"genre_confidence": 0.7})
        default = ConsensusEngine().resolve([beatport, local], tasks=["genre"])
        trusted = ConsensusEngine(trust_provider=lambda: {"local": {"n": 40, "accuracy": 0.9}, "beatport": {"n": 40, "accuracy": 0.5}}).resolve([beatport, local], tasks=["genre"])
        self.assertEqual(default["final_genre"], "Tech House")
        self.assertEqual(trusted["final_genre"], "Melodic Techno")


class EngineTests(unittest.TestCase):
    def test_recognised_names_give_beatport_a_second_chance(self):
        queries = []

        class FakeBeatport:
            def lookup(self, track, tasks=None):
                queries.append(track["queries"][0] if track.get("queries") else "")
                if "Meduza" in str(track.get("artist")):
                    return SourceResult(source="beatport", genre="Tech House", match_score=0.9, confidence=0.9)
                return SourceResult(source="beatport", error="No sufficiently close Beatport match was found.")

        class FakeAcoustId:
            def lookup(self, fingerprint, duration):
                return SourceResult(source="acoustid", match_score=0.95, metadata={"identified_artist": "Meduza", "identified_title": "Piece Of Your Heart"})

        class Silent:
            def lookup(self, *args, **kwargs):
                return None

        analyzer = HybridAnalyzer(beatport=FakeBeatport(), spotify=Silent(), web=Silent(), local=Silent(), acoustid=FakeAcoustId())
        result = analyzer.analyze_metadata("track07 final.wav", {}, tasks=["genre"], sources=["beatport", "acoustid"], acoustid={"fingerprint": "AQAA", "duration": 200})
        self.assertEqual(result["final_genre"], "Tech House")
        self.assertEqual(len(queries), 1, "a confident recognition is searched first and the file name is not needed")
        self.assertIn("Meduza", queries[0])
        self.assertEqual(result["genre_evidence"]["identified"]["identified_artist"], "Meduza")

    def test_a_weaker_recognition_only_backs_up_the_file_name(self):
        queries = []

        class FakeBeatport:
            def lookup(self, track, tasks=None):
                queries.append(track["queries"][0] if track.get("queries") else "")
                return SourceResult(source="beatport", error="No sufficiently close Beatport match was found.") if len(queries) == 1                     else SourceResult(source="beatport", genre="Tech House", match_score=0.9, confidence=0.9)

        class Weak:
            def lookup(self, fingerprint, duration):
                return SourceResult(source="acoustid", match_score=0.82, metadata={"identified_artist": "Meduza", "identified_title": "Piece Of Your Heart"})

        class Silent:
            def lookup(self, *args, **kwargs):
                return None

        analyzer = HybridAnalyzer(beatport=FakeBeatport(), spotify=Silent(), web=Silent(), local=Silent(), acoustid=Weak())
        result = analyzer.analyze_metadata("Meduza - Piece.wav", {}, tasks=["genre"], sources=["beatport", "acoustid"], acoustid={"fingerprint": "AQAA", "duration": 200})
        self.assertEqual(len(queries), 2)
        self.assertNotIn("Piece Of Your Heart", queries[0])
        self.assertEqual(result["final_genre"], "Tech House")

    def test_an_already_made_recognition_is_used_without_asking_again(self):
        asked = []

        class NeverCalled:
            def lookup(self, *args, **kwargs):
                asked.append(1)
                return None

        analyzer = HybridAnalyzer(beatport=NeverCalled(), spotify=NeverCalled(), web=NeverCalled(), local=NeverCalled(), acoustid=NeverCalled())
        done = {"genre": "Tech House", "genre_candidates": [{"genre": "Tech House", "score": 0.6, "votes": 3}], "match_score": 0.95,
                "metadata": {"identified_artist": "Meduza", "identified_title": "Piece Of Your Heart", "junk": "x" * 900}}
        result = analyzer.analyze_metadata("x.wav", {}, tasks=["genre"], sources=["acoustid"], acoustid={"result": done, "duration": 200})
        self.assertEqual(asked, [])
        self.assertEqual(result["genre_evidence"]["identified"]["identified_title"], "Piece Of Your Heart")
        self.assertNotIn("junk", result["source_results"][0]["metadata"])

    def test_the_files_length_picks_the_right_beatport_version(self):
        from analysis.sources import verify_against_local

        track = {"local_duration": 430}
        extended, notes = verify_against_local(track, {"duration": 428.0})
        radio, radio_notes = verify_against_local(track, {"duration": 195.0})
        self.assertGreater(extended, 0)
        self.assertLess(radio, 0)
        self.assertIn("другая версия", radio_notes["duration"])


if __name__ == "__main__":
    unittest.main()
