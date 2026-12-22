import os
import tempfile

# the user's own saved API keys must never reach the tests: no test may ask Discogs, Gemini or AcoustID for real
os.environ["THE_ROLL_KEYS_FILE"] = os.path.join(tempfile.gettempdir(), "the-roll-test-keys-none.json")

import base64
import hashlib
import json
import os
import tempfile
import threading
import unittest
from io import BytesIO
from http.client import HTTPConnection
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

from analysis.consensus import ConsensusEngine
from analysis.engine import HybridAnalyzer
from analysis.models import SourceResult
from analysis.query_builder import SmartQueryBuilder, track_match_score
from analysis.sources import BeatportProvider, EssentiaLocalAnalyzer, SpotifyProvider, _BeatportSearchParser
from analysis.spotify_oauth import SpotifyAuthError, SpotifyPKCE
from analysis.web_search import OpenWebSearchProvider, _DuckDuckGoResultParser
from analysis.apple_source import AppleMusicProvider

AppleMusicProvider._search = lambda self, query: []  # unit tests never go online: Apple Music finds nothing unless a test stubs it
try:
    import _oa_env  # noqa: F401  (a private account folder for these tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server
from server import LocalAppHandler, LoopbackHTTPServer


class QueryBuilderTests(unittest.TestCase):
    def test_cleans_filename_and_builds_fuzzy_fallback_queries(self):
        query = SmartQueryBuilder.build("01_Artist_-_Track_Name_[Original_Mix]_320kbps.mp3")

        self.assertEqual(query["artist"], "Artist")
        self.assertEqual(query["title"], "Track Name")
        self.assertEqual(query["queries"][:4], [
            "Artist Track Name", "Track Name Artist", "Track Name Original Mix", "Track Name",
        ])

    def test_keeps_remix_hint_and_deduplicates_filename_and_metadata_tags(self):
        query = SmartQueryBuilder.build(
            "Like Dat (Ape Drums Remix Part 2).mp3",
            {"title": "Like Dat (Ape Drums Remix Part 2)"},
        )

        self.assertEqual(query["mix_tags"], ["Ape Drums Remix Part 2"])
        self.assertEqual(query["queries"][:2], ["Like Dat Ape Drums Remix Part 2", "Like Dat"])

    def test_parses_artist_after_mix_tag_and_builds_lead_artist_fallbacks(self):
        query = SmartQueryBuilder.build("4ME (Original Mix) Ape Drums, JAMIIE 320kbps.mp3")

        self.assertEqual(query["artist"], "Ape Drums")
        self.assertEqual(query["artist_full"], "Ape Drums, JAMIIE")
        self.assertEqual(query["title"], "4ME")
        self.assertEqual(query["queries"][0], "Ape Drums 4ME")
        self.assertIn("4ME", query["queries"][:4])
        self.assertFalse(any("320kbps" in item or "JAMIIE" in item for item in query["queries"][:2]))

    def test_featured_artist_and_technical_tags_are_removed_from_fallbacks(self):
        query = SmartQueryBuilder.build(
            "Artist - Track feat. Guest [Extended Version] 320kbps 44.1kHz.mp3"
        )

        self.assertEqual(query["artist"], "Artist")
        self.assertEqual(query["title"], "Track feat. Guest")
        self.assertIn("Artist Track", query["queries"][:4])
        self.assertNotIn("320kbps", " ".join(query["queries"]))
        self.assertNotIn("44.1kHz", " ".join(query["queries"]))

    def test_mix_name_breaks_ties_between_same_title_search_results(self):
        target = {"artist": "", "title": "Like Dat", "mix_tags": ["Ape Drums Remix Part 2"]}
        matching = {"title": "Like Dat", "mix_name": "Ape Drums Remix", "artist": ""}
        unrelated = {"title": "Like Dat", "mix_name": "Extended Mix", "artist": ""}

        self.assertGreater(track_match_score(target, matching), track_match_score(target, unrelated))


class OpenWebSearchTests(unittest.TestCase):
    def test_public_search_covers_dj_promo_sources(self):
        query = OpenWebSearchProvider._search_query("Ape Drums", "4ME")

        for source in ("SoundCloud", "VK", "1001Tracklists", "MixesDB", "Bandcamp"):
            self.assertIn(source, query)

    def test_genre_detection_uses_the_application_taxonomy_and_aliases(self):
        mentions = OpenWebSearchProvider._genre_mentions("Eurodance promo, Hardgroove Techno and UKG")

        self.assertIn("Eurodance", mentions)
        self.assertIn("Hardgroove techno", mentions)
        self.assertIn("UK Garage", mentions)

        cyrillic_mentions = OpenWebSearchProvider._genre_mentions("Евродэнс промо")
        self.assertIn("Eurodance", cyrillic_mentions)
        afro_house_mentions = OpenWebSearchProvider._genre_mentions("Afro House promo")
        self.assertIn("Afro House", afro_house_mentions)
        self.assertNotIn("House", afro_house_mentions)
        self.assertNotIn("Eurodance", afro_house_mentions)

    def test_parses_public_search_snippets_and_unwraps_result_links(self):
        parser = _DuckDuckGoResultParser()
        parser.feed("""
          <div class="result results_links">
            <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fsoundcloud.com%2Fape%2F4me">Ape Drums - 4ME</a>
            <a class="result__snippet">Unreleased Afro House promo with JAMIIE.</a>
          </div>
        """)
        parser.close()

        self.assertEqual(len(parser.results), 1)
        self.assertEqual(parser.results[0]["title"], "Ape Drums - 4ME")
        self.assertEqual(parser.results[0]["url"], "https://soundcloud.com/ape/4me")
        self.assertIn("Afro House", parser.results[0]["snippet"])

    def test_repeated_relevant_pages_return_a_cautious_genre_candidate(self):
        provider = OpenWebSearchProvider(brave_api_key="")
        provider._search = lambda _key, _query: ("Test public search", [
            {
                "title": "Ape Drums - 4ME",
                "snippet": "Afro House promo featuring JAMIIE.",
                "url": "https://soundcloud.com/ape-drums/4me",
            },
            {
                "title": "Ape Drums & JAMIIE - 4ME",
                "snippet": "Unreleased Afro-House tracklist.",
                "url": "https://www.1001tracklists.com/track/4me",
            },
        ])

        result = provider.lookup({"artist": "Ape Drums", "title": "4ME"}, tasks=["genre"])

        self.assertEqual(result.source, "web")
        self.assertEqual(result.genre, "Afro House")
        self.assertEqual(result.genre_candidates[0]["votes"], 2)
        self.assertGreaterEqual(result.confidence, 0.67)
        self.assertEqual(len(result.metadata["candidate_pages"]), 2)

    def test_single_unverified_snippet_stays_low_confidence(self):
        provider = OpenWebSearchProvider(brave_api_key="")
        provider._search = lambda _key, _query: ("Test public search", [{
            "title": "Ape Drums - 4ME",
            "snippet": "Afro House promo.",
            "url": "https://soundcloud.com/ape-drums/4me",
        }])

        result = provider.lookup({"artist": "Ape Drums", "title": "4ME"}, tasks=["genre"])

        self.assertEqual(result.genre, "Afro House")
        self.assertLess(result.confidence, 0.67)

    def test_irrelevant_search_snippets_cannot_supply_a_genre(self):
        provider = OpenWebSearchProvider(brave_api_key="")
        provider._search = lambda _key, _query: ("Test public search", [{
            "title": "Afro House trends",
            "snippet": "A genre article without the searched track.",
            "url": "https://example.com/genres",
        }])

        result = provider.lookup({"artist": "Ape Drums", "title": "4ME"}, tasks=["genre"])

        self.assertIsNone(result.genre)
        self.assertIn("relevant", result.error)

    def test_search_block_is_reported_without_retry_or_bypass(self):
        blocked = HTTPError("https://html.duckduckgo.com/html/", 429, "Too Many Requests", {}, None)
        provider = OpenWebSearchProvider(brave_api_key="")
        OpenWebSearchProvider._resting.clear()
        OpenWebSearchProvider._ddg_next = 0.0
        with patch("analysis.web_search.urlopen", side_effect=blocked) as fetch:
            result = provider.lookup({"artist": "Ape Drums", "title": "4ME"}, tasks=["genre"])
            # each engine (Yahoo, then DuckDuckGo) is asked once; a refusing engine then rests instead of being asked again
            self.assertEqual(fetch.call_count, 2)
            provider.lookup({"artist": "Ape Drums", "title": "4ME Other"}, tasks=["genre"])
            self.assertEqual(fetch.call_count, 2)
        OpenWebSearchProvider._resting.clear()

        self.assertIn("HTTP 429", result.error)


class SpotifyProviderTests(unittest.TestCase):
    def test_oauth_pkce_uses_a_verifier_and_stores_a_refreshable_session(self):
        class Response:
            def __init__(self, payload):
                self.payload = json.dumps(payload).encode()

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self, _limit):
                return self.payload

        requests = []

        def fake_urlopen(request, timeout):
            requests.append((request, timeout))
            return Response({"access_token": "access-token", "refresh_token": "refresh-token", "expires_in": 3600})

        with tempfile.TemporaryDirectory() as directory:
            authorization = SpotifyPKCE("client-id", Path(directory) / "spotify-session.bin")
            redirect_uri = "http://127.0.0.1:4173/api/auth/spotify/callback"
            authorization_url = authorization.begin_authorization(redirect_uri)
            parameters = parse_qs(urlsplit(authorization_url).query)
            state = parameters["state"][0]
            verifier = authorization._pending[state][0]
            expected_challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")

            self.assertEqual(parameters["client_id"], ["client-id"])
            self.assertEqual(parameters["code_challenge_method"], ["S256"])
            self.assertEqual(parameters["code_challenge"], [expected_challenge])
            self.assertEqual(parameters["redirect_uri"], [redirect_uri])

            with patch("analysis.spotify_oauth.urlopen", side_effect=fake_urlopen):
                authorization.complete_authorization(state, "authorization-code")
                self.assertEqual(authorization.access_token(), "access-token")

            token_request = requests[0][0]
            token_body = parse_qs(token_request.data.decode("ascii"))
            self.assertEqual(token_body["grant_type"], ["authorization_code"])
            self.assertEqual(token_body["code_verifier"], [verifier])
            self.assertIsNone(token_request.get_header("Authorization"))
            if authorization.token_path.exists():
                saved = authorization.token_path.read_bytes()
                self.assertNotIn(b"access-token", saved)
                self.assertNotIn(b"refresh-token", saved)
            else:
                self.assertFalse(authorization.session_persisted)
            self.assertTrue(authorization.is_connected())
            authorization.disconnect()
            self.assertFalse(authorization.token_path.exists())

    def test_oauth_rejects_a_missing_or_expired_state(self):
        with tempfile.TemporaryDirectory() as directory:
            authorization = SpotifyPKCE("client-id", Path(directory) / "spotify-session.bin")
            with self.assertRaises(SpotifyAuthError):
                authorization.complete_authorization("wrong-state", "authorization-code")

    def test_spotify_catalog_requests_use_the_signed_in_account_token(self):
        class Response:
            def __init__(self, payload):
                self.payload = json.dumps(payload).encode()

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self, _limit):
                return self.payload

        requests = []

        def fake_urlopen(request, timeout):
            requests.append(request)
            if "/search?" in request.full_url:
                return Response({"tracks": {"items": [{
                    "name": "Track", "artists": [{"name": "Artist", "id": "artist-id"}],
                    "id": "track-id", "duration_ms": 200000,
                }]}})
            return Response({"genres": ["tech house"]})

        provider = SpotifyProvider("client-id")
        with patch.object(provider.authorization, "is_connected", return_value=True), \
                patch.object(provider.authorization, "access_token", return_value="user-access-token"), \
                patch("analysis.sources.urlopen", side_effect=fake_urlopen):
            result = provider.lookup(SmartQueryBuilder.build("Artist - Track"), tasks=["genre"])

        self.assertEqual(result.genre, "tech house")
        self.assertTrue(all(request.get_header("Authorization") == "Bearer user-access-token" for request in requests))
        self.assertTrue(any("/search?" in request.full_url for request in requests))
        search_request = next(request for request in requests if "/search?" in request.full_url)
        self.assertEqual(parse_qs(urlsplit(search_request.full_url).query)["limit"], ["10"])

    def test_spotify_api_error_includes_the_provider_reason(self):
        provider = SpotifyProvider("client-id")
        error_body = b"Active premium subscription required for the owner of the app."

        def fake_urlopen(request, timeout):
            raise HTTPError(request.full_url, 403, "Forbidden", {}, BytesIO(error_body))

        with patch.object(provider.authorization, "is_connected", return_value=True), \
                patch.object(provider.authorization, "access_token", return_value="user-access-token"), \
                patch("analysis.sources.urlopen", side_effect=fake_urlopen):
            result = provider.lookup(SmartQueryBuilder.build("Artist - Track"), tasks=["genre"])

        self.assertIn("premium subscription required", result.error.lower())


class ConsensusTests(unittest.TestCase):
    def test_electronic_beatport_genre_overrides_broad_spotify_genre(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", genre="Indie Dance", confidence=.9),
            SourceResult(source="spotify", genre="Dance", confidence=.8),
        ])

        self.assertEqual(result["final_genre"], "Indie Dance")
        self.assertEqual(result["sources_used"], ["beatport"])

    def test_beatport_house_is_more_specific_than_spotify_dance(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", genre="House", confidence=.9),
            SourceResult(source="spotify", genre="Dance", confidence=.8),
        ])

        self.assertEqual(result["final_genre"], "House")

    def test_specific_local_style_and_secondary_survive_broad_beatport_parent(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", genre="House", confidence=.9, match_score=.91),
            SourceResult(
                source="local", genre="Tech House", confidence=.75,
                genre_candidates=[
                    {"genre": "Tech House", "score": .42, "votes": 3, "family": "House"},
                    {"genre": "Indie Dance", "score": .34, "votes": 2, "family": "House"},
                ],
            ),
        ])

        self.assertEqual(result["final_genre"], "Tech House")
        self.assertEqual(result["final_secondary_genre"], "Indie Dance")
        self.assertEqual(result["genre_confidence"], "medium")
        self.assertIn("local", result["sources_used"])

    def test_only_exact_independent_genre_agreement_can_be_high_confidence(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", genre="Afro House", confidence=.9, match_score=.9),
            SourceResult(
                source="local", genre="Afro House", confidence=.8,
                genre_candidates=[{"genre": "Afro House", "score": .46, "votes": 3, "family": "House"}],
            ),
        ])

        self.assertEqual(result["genre_confidence"], "high")
        self.assertEqual(result["final_genre"], "Afro House")

    def test_spotify_artist_tags_do_not_override_local_track_analysis(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="spotify", genre="Dance", genres=["Dance", "Electronic"], confidence=.9),
            SourceResult(
                source="local", genre="Indie Dance", confidence=.72,
                genre_candidates=[{"genre": "Indie Dance", "score": .39, "votes": 3, "family": "House"}],
            ),
        ])

        self.assertEqual(result["final_genre"], "Indie Dance")
        self.assertEqual(result["genre_confidence"], "medium")
        self.assertEqual(result["sources_used"], ["local"])

    def test_bpm_confidence_does_not_inflate_local_genre_confidence(self):
        result = ConsensusEngine().resolve([
            SourceResult(
                source="local", bpm=122, genre="Indie Dance", confidence=.95,
                genre_candidates=[{"genre": "Indie Dance", "score": .4, "votes": 3, "family": "House"}],
                metadata={"genre_confidence": .3},
            ),
        ])

        self.assertEqual(result["final_genre"], "Indie Dance")
        self.assertEqual(result["genre_confidence"], "low")

    def test_local_key_wins_when_api_keys_disagree(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", key="8A"),
            SourceResult(source="spotify", key="9A"),
            SourceResult(source="local", key="8A", confidence=.8),
        ])

        self.assertEqual(result["final_key"], "8A")

    def test_only_requested_metrics_are_returned(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", bpm=122, key="8A", genre="House"),
        ], tasks=["bpm"])

        self.assertEqual(result["final_bpm"], 122)
        self.assertIsNone(result["final_key"])
        self.assertIsNone(result["final_genre"])

    def test_one_requested_metric_can_reach_high_confidence_by_agreement(self):
        result = ConsensusEngine().resolve([
            SourceResult(source="beatport", bpm=122, confidence=.9),
            SourceResult(source="spotify", bpm=122, confidence=.85),
        ], tasks=["bpm"])

        self.assertEqual(result["confidence"], "high")


class HybridAnalyzerTests(unittest.TestCase):
    def test_local_genre_candidates_are_kept_as_structured_evidence(self):
        result = HybridAnalyzer._coerce_local_result({
            "genre": "Tech House",
            "genre_secondary": "Indie Dance",
            "genre_candidates": [
                {"genre": "Tech House", "score": .4, "votes": 3, "family": "House"},
                {"genre": "ignored", "score": 2.0, "votes": 1},
            ],
        })

        self.assertEqual(result.genre_secondary, "Indie Dance")
        self.assertEqual(result.genre_candidates, [{
            "genre": "Tech House", "score": .4, "votes": 3, "family": "House",
        }])

    def test_uses_metadata_only_inputs_and_resolves_sources(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.query = None

            def lookup(self, query, tasks=None):
                self.query = query
                return self.result

        beatport = Provider(SourceResult(source="beatport", bpm=122, genre="Indie Dance", confidence=.9))
        spotify = Provider(SourceResult(source="spotify", bpm=122, genre="Dance", confidence=.8))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=spotify, local=object())

        result = analyzer.analyze_metadata(
            "01_Artist_-_Track_[320kbps].mp3",
            metadata={"artist": "Artist", "title": "Track"},
            local_result={"bpm": 121.8, "confidence": .75},
            tasks=["bpm", "genre"],
        )

        self.assertEqual(result["final_bpm"], 122)
        self.assertEqual(result["final_genre"], "Indie Dance")
        self.assertEqual(beatport.query["queries"][0], "Artist Track")
        self.assertEqual(result["sources_used"], ["beatport", "spotify"])

    def test_open_web_runs_only_after_catalogs_return_no_genre(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.called = False

            def lookup(self, query, tasks=None):
                self.called = True
                return self.result

        beatport = Provider(SourceResult(source="beatport", error="No match"))
        spotify = Provider(SourceResult(source="spotify", error="No match"))
        web = Provider(SourceResult(
            source="web",
            genre="Afro House",
            confidence=.74,
            match_score=.8,
            genre_candidates=[{"genre": "Afro House", "score": .8, "votes": 2, "family": "House"}],
            metadata={"independent_pages": 2},
        ))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=spotify, local=object(), web=web)

        result = analyzer.analyze_metadata(
            "4ME (Original Mix) Ape Drums, JAMIIE.mp3",
            tasks=["genre"],
            sources=["beatport", "spotify", "web"],
        )

        self.assertTrue(beatport.called)
        self.assertTrue(spotify.called)
        self.assertTrue(web.called)
        self.assertEqual(web.result.source, "web")
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertEqual(result["genre_confidence"], "medium")
        self.assertEqual(result["sources_used"], ["web"])

    def test_open_web_is_skipped_when_a_catalog_supplies_a_genre(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.called = False

            def lookup(self, query, tasks=None):
                self.called = True
                return self.result

        beatport = Provider(SourceResult(source="beatport", genre="Tech House", match_score=.9))
        web = Provider(SourceResult(source="web", genre="Afro House", confidence=.8, match_score=.9))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=object(), local=object(), web=web)

        result = analyzer.analyze_metadata(
            "Artist - Track.mp3",
            tasks=["genre"],
            sources=["beatport", "web"],
        )

        self.assertFalse(web.called)
        self.assertEqual(result["final_genre"], "Tech House")
        self.assertEqual(result["sources_used"], ["beatport"])

    def test_open_web_runs_when_spotify_only_has_artist_genres(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.called = False

            def lookup(self, query, tasks=None):
                self.called = True
                return self.result

        beatport = Provider(SourceResult(source="beatport", error="No match"))
        spotify = Provider(SourceResult(source="spotify", genre="Dance", genres=["Dance"]))
        web = Provider(SourceResult(
            source="web", genre="Afro House", confidence=.74, match_score=.8,
            genre_candidates=[{"genre": "Afro House", "score": .8, "votes": 2, "family": "House"}],
        ))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=spotify, local=object(), web=web)

        result = analyzer.analyze_metadata(
            "4ME (Original Mix) Ape Drums, JAMIIE.mp3",
            tasks=["genre"],
            sources=["beatport", "spotify", "web"],
        )

        self.assertTrue(web.called)
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertEqual(result["genre_confidence"], "medium")

    def test_selected_provider_is_the_only_network_source_and_unselected_local_result_is_ignored(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.called = False

            def lookup(self, query, tasks=None):
                self.called = True
                return self.result

        beatport = Provider(SourceResult(source="beatport", genre="Afro Tech", confidence=.9))
        spotify = Provider(SourceResult(source="spotify", genre="Dance", confidence=.8))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=spotify, local=object())

        result = analyzer.analyze_metadata(
            "Artist - Track.mp3",
            metadata={"artist": "Artist", "title": "Track"},
            local_result={"genre": "House", "confidence": .99},
            tasks=["genre"],
            sources=["beatport"],
        )

        self.assertTrue(beatport.called)
        self.assertFalse(spotify.called)
        self.assertEqual(result["final_genre"], "Afro Tech")
        self.assertEqual(result["sources_used"], ["beatport"])

    def test_invalid_or_empty_source_selection_is_rejected(self):
        analyzer = HybridAnalyzer(beatport=object(), spotify=object(), local=object())
        with self.assertRaisesRegex(ValueError, "at least one analysis source"):
            analyzer.analyze_metadata("track.mp3", tasks=["genre"], sources=[])
        with self.assertRaisesRegex(ValueError, "Unsupported analysis source"):
            analyzer.analyze_metadata("track.mp3", tasks=["genre"], sources=["unknown"])

    def test_local_only_selection_never_calls_online_providers(self):
        class Provider:
            def __init__(self, result):
                self.result = result
                self.called = False

            def lookup(self, query, tasks=None):
                self.called = True
                return self.result

        beatport = Provider(SourceResult(source="beatport", genre="Tech House"))
        spotify = Provider(SourceResult(source="spotify", genre="Dance"))
        analyzer = HybridAnalyzer(beatport=beatport, spotify=spotify, local=object())
        result = analyzer.analyze_metadata(
            "Artist - Track.mp3",
            local_result={"genre": "Deep House", "confidence": .8},
            tasks=["genre"],
            sources=["local"],
        )

        self.assertEqual(result["final_genre"], "Deep House")
        self.assertEqual(result["sources_used"], ["local"])
        self.assertFalse(beatport.called)
        self.assertFalse(spotify.called)

    def test_beatport_search_parser_extracts_track_fields(self):
        markup = """
        <div class="row tracks-table">
          <div role="cell"><a href="/track/example/123">Example Track</a></div>
          <div role="cell"><a href="/artist/example/1">Example Artist</a></div>
          <div role="cell"><a href="/genre/indie-dance/37">Indie Dance</a></div>
          <div role="cell">122 BPM</div><div role="cell">A Minor</div>
        </div>
        """
        parser = _BeatportSearchParser()
        parser.feed(markup)

        self.assertEqual(parser.results[0]["title"], "Example Track")
        self.assertEqual(parser.results[0]["artist"], "Example Artist")
        self.assertEqual(parser.results[0]["genre"], "Indie Dance")
        self.assertEqual(parser.results[0]["bpm"], 122)
        self.assertEqual(parser.results[0]["key"], "8A")

    def test_beatport_parser_reads_current_next_data_search_results(self):
        payload = {
            "props": {"pageProps": {"dehydratedState": {"queries": [{"state": {"data": {"data": [{
                "track_id": 123,
                "track_name": "Like Dat",
                "mix_name": "Ape Drums Remix",
                "artists": [{"artist_name": "Ape Drums", "artist_type_name": "Remixer"}],
                "genre": [{"genre_id": 89, "genre_name": "Afro House"}],
                "bpm": 122,
                "key_name": "A Major",
            }]}}}]}}},
        }
        parser = _BeatportSearchParser()
        parser.feed('<script id="__NEXT_DATA__" type="application/json">' + json.dumps(payload) + "</script>")

        self.assertEqual(parser.results, [{
            "title": "Like Dat",
            "mix_name": "Ape Drums Remix",
            "artist": "Ape Drums",
            "genre": "Afro House",
            "genres": ["Afro House"],
            "sub_genre": "",
            "bpm": 122,
            "key": "11B",
            "url": "https://www.beatport.com/track/like-dat/123",
            "duration": None,
            "label": "",
            "released": "",
        }])

    def test_beatport_provider_returns_genre_from_current_search_data(self):
        payload = {
            "props": {"pageProps": {"dehydratedState": {"queries": [{"state": {"data": {"data": [{
                "track_id": 123,
                "track_name": "Like Dat",
                "mix_name": "Ape Drums Remix",
                "artists": [{"artist_name": "Ape Drums"}],
                "genre": [{"genre_name": "Afro House"}],
                "bpm": 122,
                "key_name": "A Major",
            }]}}}]}}},
        }
        provider = BeatportProvider(max_queries=1)
        track = SmartQueryBuilder.build("Like Dat (Ape Drums Remix Part 2).mp3")
        markup = '<script id="__NEXT_DATA__" type="application/json">' + json.dumps(payload) + "</script>"
        with patch.object(provider, "_fetch", return_value=markup):
            result = provider.lookup(track, tasks=["genre"])

        self.assertEqual(result.genre, "Afro House")
        self.assertEqual(result.genres, ["Afro House"])
        self.assertEqual(result.metadata["matched_mix"], "Ape Drums Remix")


    def test_beatport_is_not_asked_again_after_it_refuses_this_computer(self):
        from urllib.error import HTTPError
        provider = BeatportProvider(max_queries=1)
        calls = []

        def refuse(request, timeout=None):
            calls.append(request.full_url)
            raise HTTPError(request.full_url, 403, "Forbidden", None, None)

        with patch("analysis.sources.urlopen", side_effect=refuse):
            for title in ("Artist - One.mp3", "Artist - Two.mp3", "Artist - Three.mp3"):
                result = provider.lookup(SmartQueryBuilder.build(title), tasks=["genre"])
                self.assertIn("403", result.error)
        self.assertEqual(len(calls), 1)

    def test_after_a_403_beatport_pages_are_read_in_the_app_window(self):
        from urllib.error import HTTPError
        from analysis import sources
        provider = BeatportProvider(max_queries=1)
        plain, window = [], []

        def refuse(request, timeout=None):
            plain.append(request.full_url)
            raise HTTPError(request.full_url, 403, "Forbidden", None, None)

        def in_window(url):
            window.append(url)
            return "<html>page</html>"

        with patch("analysis.sources.urlopen", side_effect=refuse), patch.object(sources, "PAGE_FETCHER", in_window):
            self.assertEqual(provider._fetch("Artist One"), "<html>page</html>")
            self.assertEqual(provider._fetch("Artist Two"), "<html>page</html>")
        self.assertEqual(len(plain), 1, "after the window worked, plain requests are not tried again")
        self.assertEqual(len(window), 2)

    def test_a_security_check_not_passed_in_the_window_pauses_beatport(self):
        from urllib.error import HTTPError
        from analysis import sources
        provider = BeatportProvider(max_queries=1)
        window = []

        def refuse(request, timeout=None):
            raise HTTPError(request.full_url, 403, "Forbidden", None, None)

        with patch("analysis.sources.urlopen", side_effect=refuse), patch.object(sources, "PAGE_FETCHER", lambda url: window.append(url)):
            with self.assertRaises(HTTPError):
                provider._fetch("Artist One")
            with self.assertRaises(HTTPError):
                provider._fetch("Artist Two")
        self.assertEqual(len(window), 1, "the window closed without passing the check: Beatport rests, no new window per track")


class EssentiaModelCacheTests(unittest.TestCase):
    def test_discogs_models_load_once_and_keep_top_genre_candidates(self):
        calls = {"embedder": 0, "predictor": 0}

        class Standard:
            @staticmethod
            def TensorflowPredictEffnetDiscogs(**_options):
                calls["embedder"] += 1
                return lambda audio: [audio]

            @staticmethod
            def TensorflowPredict2D(**_options):
                calls["predictor"] += 1
                return lambda _embeddings: [[.2, .8], [.4, .6]]

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            genre_model = root / "genre.pb"
            effnet_model = root / "effnet.pb"
            labels_file = root / "labels.json"
            for path in (genre_model, effnet_model):
                path.write_bytes(b"model")
            labels_file.write_text(json.dumps({"classes": ["House", "Tech House"]}), encoding="utf-8")
            genre_model.with_suffix(".json").write_text(json.dumps({"output": "scores"}), encoding="utf-8")
            analyzer = EssentiaLocalAnalyzer(str(genre_model), str(effnet_model), str(labels_file))

            first = analyzer._predict_genre(Standard, [0.0])
            second = analyzer._predict_genre(Standard, [1.0])

        self.assertEqual(calls, {"embedder": 1, "predictor": 1})
        self.assertEqual(first[0]["genre"], "Tech House")
        self.assertEqual(first[1]["genre"], "House")
        self.assertEqual(second[0]["genre"], "Tech House")

    def test_analyze_track_runs_the_local_fallback(self):
        class EmptyProvider:
            def lookup(self, query, tasks=None):
                return None

        class LocalAnalyzer:
            def analyze(self, filepath, tasks=None):
                return SourceResult(source="local", bpm=126, confidence=.8)

        analyzer = HybridAnalyzer(EmptyProvider(), EmptyProvider(), LocalAnalyzer())
        with tempfile.NamedTemporaryFile(suffix=".wav") as audio_file:
            result = analyzer.analyze_track(audio_file.name, tasks=["bpm"])

        self.assertEqual(result["final_bpm"], 126)
        self.assertEqual(result["sources_used"], ["local"])


class LocalTechnicalScanTests(unittest.TestCase):
    def test_tempo_and_key_do_not_contact_catalogues(self):
        from unittest.mock import Mock
        remote = Mock()
        engine = HybridAnalyzer(beatport=remote, spotify=remote, acoustid=remote, web=remote)
        for tasks in (["bpm"], ["key"], ["bpm", "key"]):
            result = engine.analyze_metadata(
                "Artist - Song.mp3", tasks=tasks,
                sources=["local", "beatport", "spotify", "web", "acoustid"],
                local_result=SourceResult("local", bpm=122, key="8A", confidence=.95),
                acoustid={"fingerprint":"test", "duration":120},
            )
            self.assertFalse(result["web_wanted"])
            self.assertEqual(result["sources_used"], ["local"])
            if "bpm" in tasks:
                self.assertEqual(result["final_bpm"], 122)
        self.assertEqual(remote.mock_calls, [])


class HybridEndpointTests(unittest.TestCase):
    def setUp(self):
        self.server = LoopbackHTTPServer(("127.0.0.1", 0), LocalAppHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.thread.join(timeout=2)
        self.server.server_close()

    def test_security_policy_allows_local_blob_audio_and_blocks_remote_assets(self):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
        connection.request("GET", "/")
        response = connection.getresponse()
        response.read()
        policy = response.getheader("Content-Security-Policy")
        connection.close()

        self.assertIn("connect-src 'self' blob:", policy)
        self.assertNotIn("cdn.jsdelivr.net", policy)
        self.assertNotIn("huggingface.co", policy)

    def test_windowed_runtime_serves_http_when_stderr_is_unavailable(self):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
        with patch("server.sys.stderr", None):
            connection.request("GET", "/")
            response = connection.getresponse()
            body = response.read()
        connection.close()

        self.assertEqual(response.status, 200)
        self.assertIn(b"<!doctype html>", body.lower())

    def test_accepts_same_origin_metadata_and_rejects_other_origins(self):
        class Analyzer:
            def __init__(self):
                self.payload = None

            def analyze_metadata(self, **payload):
                self.payload = payload
                return {"final_bpm": 122, "sources_used": ["local"]}

        analyzer = Analyzer()
        body = json.dumps({"filename": "track.mp3", "metadata": {"artist": "Artist"}, "tasks": ["bpm"], "sources": ["beatport"]})
        host = f"127.0.0.1:{self.server.server_address[1]}"
        with patch("server.HYBRID_ANALYZER", analyzer):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("POST", "/api/hybrid/analyze", body=body, headers={
                "Content-Type": "application/json",
                "Origin": "http://" + host,
                "Sec-Fetch-Site": "same-origin",
            })
            response = connection.getresponse()
            payload = json.loads(response.read())
            connection.close()
            self.assertEqual(response.status, 200)
            self.assertEqual(payload["final_bpm"], 122)
            self.assertEqual(analyzer.payload["filename"], "track.mp3")
            self.assertEqual(analyzer.payload["sources"], ["beatport"])
            self.assertNotIn("audio", analyzer.payload)

            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("POST", "/api/hybrid/analyze", body=body, headers={
                "Content-Type": "application/json",
                "Origin": "https://attacker.example",
            })
            response = connection.getresponse()
            response.read()
            connection.close()
            self.assertEqual(response.status, 403)

    def test_spotify_status_only_reports_login_state(self):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        spotify = SimpleNamespace(auth_available=True, auth_connected=False, auth_persisted=False)
        with patch("server.HYBRID_ANALYZER", SimpleNamespace(spotify=spotify)):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("GET", "/api/settings/sources", headers={"Host": host, "Sec-Fetch-Site": "same-origin"})
            response = connection.getresponse()
            body = response.read().decode()
            connection.close()

        self.assertEqual(response.status, 200)
        self.assertIn('"spotify_auth_available": true', body)
        self.assertIn('"spotify_connected": false', body)
        self.assertNotIn("client_id", body)
        self.assertNotIn("client_secret", body)

    def test_spotify_callback_reports_confirmed_session_without_returning_to_browser_home(self):
        class Spotify:
            auth_available = True
            auth_persisted = True

            def __init__(self):
                self.connected = False

            @property
            def auth_connected(self):
                return self.connected

            def complete_authorization(self, state, code):
                self.asserted = (state, code)
                self.connected = True

        host = f"127.0.0.1:{self.server.server_address[1]}"
        spotify = Spotify()
        with patch("server.HYBRID_ANALYZER", SimpleNamespace(spotify=spotify)):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request(
                "GET",
                "/api/auth/spotify/callback?state=expected-state&code=authorization-code",
                headers={"Host": host},
            )
            response = connection.getresponse()
            page = response.read().decode("utf-8")
            self.assertEqual(response.status, 200)
            self.assertIn("Spotify подключён", page)
            self.assertIn("статус обновится автоматически", page)
            self.assertNotIn('href="/"', page)
            self.assertEqual(spotify.asserted, ("expected-state", "authorization-code"))

            connection.request(
                "GET",
                "/api/settings/sources",
                headers={"Host": host, "Sec-Fetch-Site": "same-origin"},
            )
            response = connection.getresponse()
            payload = json.loads(response.read())
            connection.close()

        self.assertEqual(response.status, 200)
        self.assertTrue(payload["spotify_connected"])
        self.assertEqual(payload["spotify_auth_flow_state"], "connected")
        self.assertNotIn("authorization-code", json.dumps(payload))

    def test_system_resources_endpoint_reports_core_topology_only_to_local_app(self):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        resources = {
            "physical_cores": 16,
            "logical_processors": 32,
            "physical_cores_detected": True,
        }
        with patch("server.get_processor_counts", return_value=resources):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("GET", "/api/system/resources", headers={"Host": host, "Sec-Fetch-Site": "same-origin"})
            response = connection.getresponse()
            payload = json.loads(response.read())
            connection.close()

            self.assertEqual(response.status, 200)
            self.assertEqual(payload, resources)

            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("GET", "/api/system/resources", headers={"Host": host, "Sec-Fetch-Site": "cross-site"})
            response = connection.getresponse()
            response.read()
            connection.close()

            self.assertEqual(response.status, 403)

    def test_application_loads_spotify_client_id_from_its_local_environment_file(self):
        client_id = "0123456789abcdef0123456789abcdef"
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / ".env").write_text(f"SPOTIFY_CLIENT_ID={client_id}\n", encoding="utf-8")
            # the built app keeps .env inside _internal: the program finds it through app_paths.resource
            with patch("server.resource", lambda name: Path(directory) / name), patch.dict(os.environ, {}, clear=True):
                server._load_environment_file()
                self.assertEqual(os.environ.get("SPOTIFY_CLIENT_ID"), client_id)

    def test_genre_learning_api_reads_and_writes_only_same_origin_examples(self):
        example = {
            "fingerprint": "a" * 64,
            "primary": "Tech House",
            "secondary": "Indie Dance",
            "profile": {"Tech House": 0.7, "Indie Dance": 0.3},
            "kind": "corrected",
        }

        class Store:
            def __init__(self):
                self.examples = []

            def load(self):
                return self.examples

            def upsert_many(self, examples):
                self.examples.extend(examples)
                return len(examples)

            def remove_label(self, selection):
                matching = [item for item in self.examples if item["primary"] == selection["primary"] and item.get("secondary", "") == selection.get("secondary", "")]
                self.examples = [item for item in self.examples if item not in matching]
                return len(matching)

            def clear(self):
                removed = len(self.examples)
                self.examples.clear()
                return removed

        store = Store()
        host = f"127.0.0.1:{self.server.server_address[1]}"
        with patch("server.GENRE_LEARNING_STORE", store):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("POST", "/api/genre-learning", body=json.dumps({"examples": [example]}), headers={
                "Content-Type": "application/json",
                "Origin": "http://" + host,
                "Sec-Fetch-Site": "same-origin",
            })
            response = connection.getresponse()
            saved = json.loads(response.read())
            connection.close()
            self.assertEqual(response.status, 200)
            self.assertEqual(saved["saved"], 1)

            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("GET", "/api/genre-learning", headers={"Host": host, "Sec-Fetch-Site": "same-origin"})
            response = connection.getresponse()
            document = json.loads(response.read())
            connection.close()
            self.assertEqual(response.status, 200)
            self.assertEqual(document["examples"][0]["primary"], "Tech House")

            for body, key, expected in (({"remove_label": {"primary": "Tech House", "secondary": "Indie Dance"}}, "removed", 1), ({"clear": True}, "removed", 0)):
                connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
                connection.request("POST", "/api/genre-learning", body=json.dumps(body), headers={
                    "Content-Type": "application/json",
                    "Origin": "http://" + host,
                    "Sec-Fetch-Site": "same-origin",
                })
                response = connection.getresponse()
                result = json.loads(response.read())
                connection.close()
                self.assertEqual(response.status, 200)
                self.assertEqual(result[key], expected)

            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("GET", "/api/genre-learning", headers={"Host": host, "Sec-Fetch-Site": "cross-site"})
            response = connection.getresponse()
            response.read()
            connection.close()
            self.assertEqual(response.status, 403)

    def test_spotify_login_start_uses_the_local_callback_uri(self):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        class Spotify:
            def __init__(self):
                self.redirect_uri = None

            def begin_authorization(self, redirect_uri):
                self.redirect_uri = redirect_uri
                return "https://accounts.spotify.com/authorize?state=one-time"

        spotify = Spotify()
        with patch("server.HYBRID_ANALYZER", SimpleNamespace(spotify=spotify)):
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
            connection.request("POST", "/api/auth/spotify/start", body="{}", headers={
                "Content-Type": "application/json",
                "Origin": "http://" + host,
                "Sec-Fetch-Site": "same-origin",
            })
            response = connection.getresponse()
            payload = json.loads(response.read())
            connection.close()

        self.assertEqual(response.status, 200)
        self.assertEqual(payload["authorization_url"], "https://accounts.spotify.com/authorize?state=one-time")
        self.assertEqual(
            spotify.redirect_uri,
            f"http://127.0.0.1:{self.server.server_address[1]}/api/auth/spotify/callback",
        )

    def test_spotify_health_version_marks_the_oauth_capable_server(self):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=3)
        connection.request("GET", "/api/health")
        response = connection.getresponse()
        payload = json.loads(response.read())
        connection.close()

        self.assertEqual(response.status, 200)
        self.assertEqual(payload["api_version"], 3)


if __name__ == "__main__":
    unittest.main()


class BrowserPagesWebSearchTests(unittest.TestCase):
    def test_browser_pages_skip_network_and_ignore_filename_noise(self):
        from analysis.web_search import OpenWebSearchProvider

        pages = [{
            "title": "Raul Vidal - Oh Boy [Terms & Conditions Records] | Beatport",
            "snippet": "Raul Vidal brings serious attitude with 'Oh Boy', a fierce Indie Dance cut.",
            "url": "https://www.beatport.com/track/oh-boy/1",
        }]
        result = OpenWebSearchProvider().lookup(
            {"artist": "Raul Vidal", "title": "Oh Boy Extended Mix Terms Conditions Records aiff"},
            ["genre"],
            browser_pages=pages,
        )
        self.assertEqual(result.genre, "Indie Dance")


class MessyNameQueryTests(unittest.TestCase):
    def test_label_and_format_junk_is_dropped_from_queries(self):
        from analysis.query_builder import SmartQueryBuilder, is_confident_match

        query = SmartQueryBuilder.build("x.aiff", {"artist": "Raul Vidal", "title": "Oh Boy Extended Mix Terms & Conditions Records aiff"})
        self.assertEqual(query["queries"][0], "Raul Vidal Oh Boy")
        query = SmartQueryBuilder.build("x.wav", {"artist": "Ciza", "title": "Isaka 6AM Ape Drums Remix Master 48kHz"})
        self.assertNotIn("Master", query["queries"][0])
        self.assertNotIn("48kHz", query["queries"][0])
        target = {"artist": "Adam Ten", "title": "Nu Dance v3"}
        self.assertFalse(is_confident_match(target, {"artist": "Adam Ten", "title": "Bonedance V3"}))
        self.assertTrue(is_confident_match(target, {"artist": "Adam Ten", "title": "Nu Dance"}))


class RenderJunkTests(unittest.TestCase):
    def test_export_leftovers_are_not_part_of_the_title(self):
        from analysis.query_builder import strip_render_junk

        self.assertEqual(strip_render_junk("Cheri Cheri Lady LY MASTER 2448"), "Cheri Cheri Lady")
        self.assertEqual(strip_render_junk("Song Name FINAL v2 bounce 24bit"), "Song Name")
        self.assertEqual(strip_render_junk("Master Of Puppets"), "Master Of Puppets")


class PersonalModelConsensusTests(unittest.TestCase):
    def _resolve(self, personal, strength=0.6):
        from analysis.consensus import ConsensusEngine
        from analysis.models import SourceResult

        local = SourceResult(source="local", genre="Deep House", confidence=strength, genre_candidates=[
            {"genre": "Deep House", "score": strength, "votes": 5, "family": "House"}], metadata={"personal_model": personal, "genre_confidence": strength})
        web = SourceResult(source="web", genre="Baile Funk", confidence=0.7, match_score=0.7, genre_candidates=[
            {"genre": "Baile Funk", "score": 0.7, "votes": 2, "family": "Latin and Caribbean"}], metadata={"independent_pages": 2})
        return ConsensusEngine().resolve([local, web], tasks=["genre"])

    def test_trained_personal_model_outranks_the_web_but_a_plain_local_guess_does_not(self):
        self.assertEqual(self._resolve(True)["final_genre"], "Deep House")
        self.assertEqual(self._resolve(False)["final_genre"], "Baile Funk")

    def test_a_model_that_clearly_hears_another_family_rejects_the_web_genre(self):
        result = self._resolve(False, strength=0.9)
        self.assertEqual(result["final_genre"], "Deep House")
        self.assertIn("Baile Funk", result["genre_evidence"]["rejected_by_sound"])


class GenreNameUnificationTests(unittest.TestCase):
    def test_spellings_and_store_labels_map_to_one_name(self):
        from analysis.genre_names import canonical_genre

        self.assertEqual(canonical_genre("deep-house"), "Deep House")
        self.assertEqual(canonical_genre("DeepHouse"), "Deep House")
        self.assertEqual(canonical_genre("Dance / Pop"), canonical_genre("Dance pop"))
        self.assertEqual(canonical_genre("Drum & Bass"), "Drum and Bass")
        self.assertEqual(canonical_genre("Techno (Peak Time / Driving)"), "Peak Time Techno")
        self.assertEqual(canonical_genre("Some Unknown Style"), "Some Unknown Style")

    def test_sources_that_spell_a_genre_differently_still_agree(self):
        from analysis.consensus import ConsensusEngine
        from analysis.models import SourceResult

        beatport = SourceResult(source="beatport", genre="Deep-House", genres=["Deep-House"], confidence=0.9, match_score=0.9)
        local = SourceResult(source="local", genre="Deep House", confidence=0.8, genre_candidates=[
            {"genre": "Deep House", "score": 0.8, "votes": 5, "family": "House"}])
        result = ConsensusEngine().resolve([beatport, local], tasks=["genre"])
        self.assertEqual(result["final_genre"], "Deep House")
        self.assertEqual(result["genre_confidence"], "high")


class ExtendedWindowTests(unittest.TestCase):
    def test_eight_windows_keep_the_three_classic_ones_for_the_stored_embedding(self):
        import numpy as np

        from analysis.local_audio import choose_analysis_windows, choose_extended_windows

        samples = np.random.default_rng(3).standard_normal(11025 * 240).astype(np.float32)
        windows, classic = choose_extended_windows(samples, 11025, 10)
        old = choose_analysis_windows(samples, 11025, 10)
        self.assertEqual(len(windows), 8)
        self.assertEqual(len(classic), 3)
        for index, expected in zip(classic, old):
            np.testing.assert_array_equal(windows[index], expected)
        short, short_classic = choose_extended_windows(samples[: 11025 * 5], 11025, 10)
        self.assertEqual((len(short), short_classic), (1, [0]))
