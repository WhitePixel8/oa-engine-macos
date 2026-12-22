import tempfile
import unittest
import unittest.mock
from pathlib import Path

from analysis import catalog_http
from analysis.audiodb_source import AudioDbProvider
from analysis.bandcamp_source import BandcampProvider, parse_results
from analysis.lastfm_source import LastFmProvider
from analysis.query_builder import SmartQueryBuilder

_BANDCAMP = """<li class="searchresult data-search"><div class="result-info"><div class="itemtype"> TRACK </div>
<div class="heading"> <a href="x"> ANOTR - TALK TO YOU (BOUQUETS REMIX) </a> </div><div class="subhead"> by Bouquets </div>
<div class="itemurl"> <a href="x">https://bouquets.bandcamp.com/track/anotr-talk-to-you-bouquets-remix</a> </div>
<div class="tags data-search" data-search=""> tags: tribal, Afro House., House, Melodic House, </div></div></li>"""


class _Keys:
    def get(self, name):
        return "k" * 32


class CatalogSourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = catalog_http.AnswerCache(Path(folder.name) / "cache.sqlite")
        for module in ("analysis.lastfm_source", "analysis.audiodb_source", "analysis.bandcamp_source"):
            patch = unittest.mock.patch(module + ".CACHE", self.cache)
            patch.start()
            self.addCleanup(patch.stop)

    def test_bandcamp_tags_of_the_same_remix_name_its_genre(self):
        cards = parse_results(_BANDCAMP)
        self.assertEqual((cards[0]["artist"], cards[0]["title"], cards[0]["mix_name"]), ("ANOTR", "TALK TO YOU", "BOUQUETS REMIX"))
        asked = []
        provider = BandcampProvider(fetch=lambda url: asked.append(url) or _BANDCAMP)
        provider._pacer.min_gap = provider._pacer.jitter = 0
        query = SmartQueryBuilder.build("ANOTR - Talk To You (Bouquets Remix) - 6A - 122.wav")
        self.assertEqual(provider.lookup(query, tasks=["genre"]).genre, "Afro House")
        other = provider.lookup(SmartQueryBuilder.build("ANOTR - Talk To You (Faul & Wad Edit).wav"), tasks=["genre"])
        self.assertIsNotNone(other.error, "another remix's tags are not this edit's genre")
        provider.lookup(query, tasks=["genre"])
        self.assertEqual(len(asked), 1, "the same search (\"ANOTR Talk To You\") is answered from the cache")

    def test_lastfm_uses_track_tags_then_the_artists(self):
        answers = iter([{"toptags": {"tag": []}}, {"toptags": {"tag": [{"name": "seen live", "count": 90}, {"name": "afro house", "count": 40}]}}])
        provider = LastFmProvider(keys=_Keys(), fetch=lambda url: next(answers))
        result = provider.lookup(SmartQueryBuilder.build("Reinaldo Silva - Unknown Song.wav"), tasks=["genre"])
        self.assertEqual(result.genre, "Afro House")
        self.assertEqual(result.metadata["by"], "artist")
        self.assertLess(result.match_score, 0.7, "the artist's style is only a hint")

    def test_lastfm_asks_for_the_whole_credit_and_skips_the_artist_for_a_remix(self):
        asked = []

        def fetch(url):
            asked.append(url)
            return {"toptags": {"tag": [{"name": "drone", "count": 90}, {"name": "ambient", "count": 50}]}} if "artist.gettoptags" in url else {"toptags": {"tag": []}}

        provider = LastFmProvider(keys=_Keys(), fetch=fetch)
        remix = provider.lookup(SmartQueryBuilder.build("Earth, Wind & Fire - September (TUCCI Remix) - 11B - 128.wav"), tasks=["genre"])
        self.assertIsNotNone(remix.error)
        self.assertEqual(asked, [], "a remix is not asked about: Last.fm only knows the original song")
        provider.lookup(SmartQueryBuilder.build("Earth, Wind & Fire - Boogie Wonderland.wav"), tasks=["genre"])
        self.assertIn("Earth%2C+Wind", asked[0])

    def test_audiodb_needs_the_same_track(self):
        payload = {"track": [{"strTrack": "Touch It", "strArtist": "Aaron Sevilla", "strGenre": "House", "strStyle": "Afro House"}]}
        provider = AudioDbProvider(fetch=lambda url: payload)
        self.assertEqual(provider.lookup(SmartQueryBuilder.build("Aaron Sevilla - Touch It.wav"), tasks=["genre"]).genre, "Afro House")
        self.assertIsNotNone(provider.lookup(SmartQueryBuilder.build("Aaron Sevilla - Other Song.wav"), tasks=["genre"]).error)

    def test_the_precise_genre_goes_before_the_umbrella(self):
        self.assertEqual(catalog_http.known_genres(["electronic", "house", "afro house"]), ["Afro House", "House"])

    def test_an_empty_or_challenge_page_is_not_remembered(self):
        pages = iter(["<html><title>Client Challenge</title></html>", _BANDCAMP])
        provider = BandcampProvider(fetch=lambda url: next(pages))
        provider._pacer.min_gap = provider._pacer.jitter = 0
        query = SmartQueryBuilder.build("ANOTR - Talk To You (Bouquets Remix).wav")
        self.assertIsNotNone(provider.lookup(query, tasks=["genre"]).error)
        self.assertEqual(provider.lookup(query, tasks=["genre"]).genre, "Afro House", "the next try reads the page again")

    def test_only_track_results_count(self):
        album = _BANDCAMP.replace("<div class=\"itemtype\"> TRACK </div>", "<div class=\"itemtype\"> ALBUM </div>").replace("/track/", "/album/x-track-")
        self.assertEqual(parse_results(album), [])

    def test_a_lastfm_error_is_not_remembered_as_no_tags(self):
        answers = iter([{"error": 10, "message": "Invalid API key"}, {"toptags": {"tag": [{"name": "afro house", "count": 100}]}}])
        provider = LastFmProvider(keys=_Keys(), fetch=lambda url: next(answers))
        query = SmartQueryBuilder.build("Reinaldo Silva - Song.wav")
        self.assertIsNotNone(provider.lookup(query, tasks=["genre"]).error)
        self.assertEqual(provider.lookup(query, tasks=["genre"]).genre, "Afro House")

    def test_the_security_check_knows_bandcamps_challenge(self):
        from analysis.browser_search import _SECURITY_CHECK

        self.assertIn("client challenge", _SECURITY_CHECK)


if __name__ == "__main__":
    unittest.main()


_TRAXSOURCE_ROW = """<div data-trid="14388868" class="trk-row play-trk ptk-14388868"><div class="trk-cell tnum-pos">1</div>
<div class="trk-cell title"> <a href="/track/14388868/touch-it"><img src="x" class="ai-hov ai-h">Touch It</a> <span class="adap-br"><br></span><span class="version">Original Mix <span class="duration">(5:03)</span></span> </div>
<div class="trk-cell artists"> <a href="/artist/480920/aaron-sevilla" class="com-artists">Aaron Sevilla</a>, <a href="/artist/831865/flavor-plus" class="com-artists">Flavor Plus</a> </div>
<div class="trk-cell label"> <a href="/label/1/afrodise">AFRODISE</a> </div>
<div class="trk-cell key-bpm">Fmin<br>122</div>
<div class="trk-cell genre"> <a href="/genre/27/afro-house">Afro House</a> </div>
<div class="trk-cell r-date">2026-03-20</div></div>"""


class TraxsourceTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        patch = unittest.mock.patch("analysis.traxsource_source.CACHE", catalog_http.AnswerCache(Path(folder.name) / "cache.sqlite"))
        patch.start()
        self.addCleanup(patch.stop)

    def test_the_card_is_read_and_matched(self):
        from analysis.traxsource_source import TraxsourceProvider, parse_results as parse_traxsource

        card = parse_traxsource(_TRAXSOURCE_ROW * 2)[0]
        self.assertEqual((card["title"], card["mix_name"], card["artist"], card["genre"], card["key"], card["bpm"]),
                         ("Touch It", "Original Mix", "Aaron Sevilla, Flavor Plus", "Afro House", "Fmin", 122.0))
        self.assertEqual(card["url"], "https://www.traxsource.com/track/14388868/touch-it")
        provider = TraxsourceProvider(fetch=lambda url: _TRAXSOURCE_ROW)
        provider._pacer.min_gap = provider._pacer.jitter = 0
        result = provider.lookup(SmartQueryBuilder.build("Aaron Sevilla, Flavor Plus - Touch It (Original Mix) - 4A - 122.wav"), tasks=["genre"])
        self.assertEqual((result.genre, result.source), ("Afro House", "traxsource"))
        self.assertIsNotNone(provider.lookup(SmartQueryBuilder.build("Kususa - Analog.wav"), tasks=["genre"]).error)

    def test_a_shared_shelf_names_both_genres(self):
        from analysis.traxsource_source import card_genres

        self.assertEqual(card_genres("Nu Disco / Indie Dance"), ["Nu-Disco", "Indie Dance"])
        self.assertEqual(card_genres("Afro House"), ["Afro House"])

    def test_a_server_error_page_is_an_outage_not_no_match(self):
        from analysis.traxsource_source import TraxsourceProvider

        provider = TraxsourceProvider(fetch=lambda url: "<html><head><title>traxsource.com | 502: Bad gateway</title></head></html>")
        result = provider.lookup(SmartQueryBuilder.build("Aaron Sevilla - Touch It.wav"), tasks=["genre"])
        self.assertIn("unavailable", result.error)
        self.assertIn("paused", provider.lookup(SmartQueryBuilder.build("Aaron Sevilla - Touch It.wav"), tasks=["genre"]).error)

    def test_a_cold_502_opens_the_front_page_and_searches_again(self):
        from analysis.traxsource_source import TraxsourceProvider

        asked = []
        error_page = "<html><head><title>traxsource.com | 502: Bad gateway</title></head></html>"

        def fetch(url):
            asked.append(url)
            return _TRAXSOURCE_ROW if "https://www.traxsource.com/" in asked and url != "https://www.traxsource.com/" else error_page

        provider = TraxsourceProvider(fetch=fetch)
        provider._pacer.min_gap = provider._pacer.jitter = 0
        result = provider.lookup(SmartQueryBuilder.build("Aaron Sevilla, Flavor Plus - Touch It (Original Mix).wav"), tasks=["genre"])
        self.assertEqual(result.genre, "Afro House")
        self.assertEqual(asked[1], "https://www.traxsource.com/")


class BeatportCacheTests(unittest.TestCase):
    def test_cards_are_kept_on_disk_and_one_search_runs_once_for_many_tracks(self):
        import threading
        import time

        from analysis.sources import BeatportProvider

        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        cache = catalog_http.AnswerCache(Path(folder.name) / "cache.sqlite")
        asked = []
        card = {"title": "Touch It", "mix_name": "Original Mix", "artist": "Aaron Sevilla", "genre": "Afro House", "bpm": 122, "key": "", "url": "u"}

        class Parser:
            def __init__(self):
                self.results = [card]

            def feed(self, _):
                pass

        def slow_fetch(query, raw_url=False):
            asked.append(query)
            time.sleep(0.3)
            return "<html></html>"

        provider = BeatportProvider(disk_cache=cache)
        with unittest.mock.patch("analysis.sources._BeatportSearchParser", Parser), \
                unittest.mock.patch.object(provider, "_fetch_locked", side_effect=slow_fetch):
            # Original, Instrumental and a copy of one song analysed side by side ask the same search at once
            threads = [threading.Thread(target=provider._search_results, args=("Aaron Sevilla Touch It",)) for _ in range(3)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual(len(asked), 1, "one request for the same words asked at the same time")
            # the program restarted: a new provider, the same disk
            again = BeatportProvider(disk_cache=cache)
            with unittest.mock.patch.object(again, "_fetch_locked", side_effect=slow_fetch):
                self.assertEqual(again._search_results("Touch It Aaron Sevilla")[0]["genre"], "Afro House")
        self.assertEqual(len(asked), 1, "the cards come from the disk, Beatport is not asked again")
