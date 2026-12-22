import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from analysis.catalog_http import AnswerCache, cached_match
from analysis.models import SourceResult
from analysis.sources import BeatportProvider


class CatalogueReuse(unittest.TestCase):
    def test_parallel_and_restart_and_mix(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "answers.sqlite"
            query = {"title": "Track", "mix": "original"}
            fetch = Mock(return_value=SourceResult("beatport", genre="House", genre_secondary="Latin House"))
            def lookup(_):
                return cached_match("beatport", query, fetch, AnswerCache(path))
            with ThreadPoolExecutor(5) as pool:
                results = list(pool.map(lookup, range(8)))
            self.assertTrue(all(row.genre_secondary == "Latin House" for row in results))
            self.assertEqual(lookup(0).genre, "House")
            self.assertEqual(fetch.call_count, 1)
            query["mix"] = "remix"
            lookup(0)
            self.assertEqual(fetch.call_count, 2)
            with patch("analysis.catalog_http.time.time", return_value=time.time()+31*86400):
                lookup(0)
            self.assertEqual(fetch.call_count, 3)

    def test_failures_not_persistent(self):
        with tempfile.TemporaryDirectory() as folder:
            cache = AnswerCache(Path(folder) / "answers.sqlite")
            fetch = Mock(side_effect=[SourceResult("apple", error="timeout"), SourceResult("apple", genre="Pop")])
            for _ in range(2):
                result = cached_match("apple", "song", fetch, cache)
            self.assertEqual(result.genre, "Pop")

    def test_pause_blocks_another_query(self):
        provider = BeatportProvider()
        error = HTTPError("https://www.beatport.com/", 429, "slow down", {"Retry-After": "123"}, None)
        with patch("analysis.sources.urlopen", side_effect=error) as network:
            for query in ("one","two"):
                with self.assertRaises(HTTPError):
                    provider._fetch(query)
            self.assertEqual(network.call_count, 1)
            self.assertGreater(provider._busy_until-time.monotonic(), 120)

    def test_200_challenge_opens_window(self):
        provider = BeatportProvider()
        with patch("analysis.sources.urlopen") as network, patch("analysis.sources.PAGE_FETCHER",return_value="results") as window:
            network.return_value.__enter__.return_value.read.return_value = b"<title>Just a moment...</title>"
            self.assertEqual(provider._fetch("song"), "results")
            window.assert_called_once()


class WebContinuationTests(unittest.TestCase):
    def setUp(self):
        from analysis.engine import HybridAnalyzer
        class Missing:
            def __init__(self):
                self.calls = 0
            def lookup(self, *args, **kwargs):
                self.calls += 1
                return None
        self.shop = Missing()
        self.engine = HybridAnalyzer(beatport=self.shop, apple=Missing(), web=Missing(),
                                     **{key: Missing() for key in ("traxsource","bandcamp","audiodb","lastfm","discogs","gemini")})
        self.job = dict(filename="Artist - Song.mp3", tasks=["genre"], sources=["beatport", "web"])
        self.pages = [{"title":"Song", "snippet":"", "url":"https://example.org/"}]

    def test_resume_once_only_and_keep_reversed_filename(self):
        self.assertTrue(self.engine.analyze_metadata(**self.job, web_deferred=True)["web_wanted"])
        self.assertEqual(self.shop.calls, 2)
        self.engine.analyze_metadata(**self.job, web_pages=self.pages)
        self.assertEqual(self.shop.calls, 2)
        self.engine.analyze_metadata(**self.job, web_pages=self.pages)
        self.assertEqual(self.shop.calls, 4)

    def test_different_track_and_expired_reply(self):
        self.engine.analyze_metadata(**self.job, web_deferred=True)
        self.engine.analyze_metadata(**self.job, duration=220, web_pages=self.pages)
        self.assertEqual(self.shop.calls, 4)
        with patch('analysis.engine.time.monotonic', return_value=time.monotonic()+100):
            self.engine.analyze_metadata(**self.job, web_pages=self.pages)
        self.assertEqual(self.shop.calls, 6)

    def test_explicit_collaboration_remix(self):
        self.engine.analyze_metadata(**self.job, metadata={"artist":"First, Second", "title":"Song (Third Remix)"}, web_deferred=True)
        self.assertEqual(self.shop.calls, 1)
