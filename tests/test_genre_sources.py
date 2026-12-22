"""The genre of a track from the outside world: the shops first (Beatport, then Apple Music), the open web for what they do not carry."""
import os
import tempfile

# the user's own saved API keys must never reach the tests: no test may ask Discogs, Gemini or AcoustID for real
os.environ["THE_ROLL_KEYS_FILE"] = os.path.join(tempfile.gettempdir(), "the-roll-test-keys-none.json")

import unittest
from unittest.mock import patch

from analysis.apple_source import AppleMusicProvider
from analysis.consensus import ConsensusEngine
from analysis.engine import HybridAnalyzer
from analysis.models import SourceResult
from analysis.query_builder import SmartQueryBuilder, artist_names, is_confident_match, track_match_score
from analysis.web_search import OpenWebSearchProvider


class Silent:
    def lookup(self, *args, **kwargs):
        return None


class Fixed:
    def __init__(self, result):
        self.result = result
        self.calls = 0

    def lookup(self, *args, **kwargs):
        self.calls += 1
        return self.result


def analyzer(beatport=None, apple=None, web=None):
    return HybridAnalyzer(beatport=beatport or Silent(), spotify=Silent(), local=Silent(), web=web or Silent(), acoustid=Silent(), apple=apple or Silent(), discogs=Silent(), gemini=Silent())


class MatchingTest(unittest.TestCase):
    def test_an_ampersand_glued_to_a_name_is_part_of_the_name(self):
        self.assertEqual(artist_names("&ME, Rampa & Adam Port feat. Sofie"), ["&ME", "Rampa", "Adam Port", "Sofie"])
        query = SmartQueryBuilder.build("&ME, Rampa, Adam Port - Say What (Extended Mix).mp3")
        self.assertEqual(query["artist"], "&ME")
        self.assertEqual(query["queries"][0], "&ME Say What")
        card = {"title": "Say What", "mix_name": "Extended Mix", "artist": "Rampa, Adam Port, &ME"}  # the shop lists them in another order
        self.assertTrue(is_confident_match(query, card))
        self.assertGreaterEqual(track_match_score(query, card), 0.9)

    def test_another_plain_version_of_the_track_is_still_the_track(self):
        query = SmartQueryBuilder.build("Purple Disco Machine - Dished (Male Stripper).mp3")
        card = {"title": "Dished (Male Stripper)", "mix_name": "Short Edit", "artist": "Purple Disco Machine"}
        self.assertTrue(is_confident_match(query, card))
        self.assertGreaterEqual(track_match_score(query, card), 0.8)

    def test_somebody_elses_remix_ranks_below_the_plain_version(self):
        query = SmartQueryBuilder.build("Caiiro - The Akan.mp3")
        plain = {"title": "The Akan", "mix_name": "Original Mix", "artist": "Caiiro"}
        remix = {"title": "The Akan", "mix_name": "Enoo Napa Remix", "artist": "Caiiro"}
        self.assertGreater(track_match_score(query, plain), track_match_score(query, remix))


class SortirTwoNamesTest(unittest.TestCase):
    """File names and look-alike cards met in the SORTIR 2 folder."""

    def test_leftovers_around_the_name_are_dropped(self):
        cases = {
            "3A_Vintage_Culture_&_Elderbrook_Run_DEPARTAMENTO_Remix - 3A - 127.mp3": ("", "Vintage Culture & Elderbrook Run DEPARTAMENTO"),
            "AVIV SAB & N.O.Y  - Like That  V2 125 - 4A - 125.wav": ("AVIV SAB & N.O.Y", "Like That"),
            "Darco - Crowd Move (LMTR) 060625 126 - 2A - 126.wav": ("Darco", "Crowd Move"),
            "Hugel, Bob Sinclar, Jenn - Mi Pum Pum-1842393660 - 7A - 122.mp3": ("Hugel, Bob Sinclar, Jenn", "Mi Pum Pum"),
            "Tommy Phillips - Million Things (Original Mi - 10A - 128.wav": ("Tommy Phillips", "Million Things"),
            "Chris_Arna_,_Aristides_GR_Big_Bags_Extended_MixOne_Day_Forever.aiff - 6A - 125.aif": ("", "Chris Arna , Aristides GR Big Bags"),
        }
        for name, (artist, title) in cases.items():
            query = SmartQueryBuilder.build(name)
            self.assertEqual((query["artist_full"], query["title"]), (artist, title), name)

    def test_a_dash_followed_only_by_a_version_has_no_artist(self):
        query = SmartQueryBuilder.build("Around The World - Makobo Edit (MSTR) - 9A - 128.wav")
        self.assertEqual((query["artist"], query["title"]), ("", "Around The World"))
        self.assertIn("Makobo Edit", query["mix_tags"])

    def test_who_made_an_edit_is_guessed_when_the_name_has_no_dash(self):
        self.assertEqual(SmartQueryBuilder.build("Daft_Punk_Lose_Yourself_To_Dance_Adam_Ten_Edit_V4_final_to_play - 3A - 125.wav")["version_guesses"], ["Adam Ten", "Ten"])
        # the guesses are tried in turn by the artist profile: a two-word guess first, then the last word alone
        self.assertEqual(SmartQueryBuilder.build("Native_P_&_Drift_Franklyn_Nzimu_VS_Aria_NOVAK_PRIVATE_EDIT - 8A - 120.wav")["version_guesses"], ["Aria NOVAK", "NOVAK"])
        self.assertEqual(SmartQueryBuilder.build("28_Michael_Jackson_Beat_it_Adrian_forsén_Afrohouse_Remix - 7A - 124.wav")["version_guesses"], ["Adrian forsén", "forsén"])
        self.assertEqual(SmartQueryBuilder.build("•_5A_128_Broken_Hill_&_DvirNuns_What_is_What_V1_ - 7A - 126.wav")["title"], "Broken Hill & DvirNuns What is What")

    def test_a_similar_name_is_another_artist(self):
        query = SmartQueryBuilder.build("Kususa - Analog - 6A - 120.wav")
        self.assertFalse(is_confident_match(query, {"artist": "Kushu.", "title": "Analog", "mix_name": "Original Mix"}))
        darco = SmartQueryBuilder.build("Darco - Crowd Move.wav")
        self.assertTrue(is_confident_match(darco, {"artist": "DARCO 09", "title": "Crowd Move", "mix_name": "Original Mix"}))

    def test_a_file_title_with_an_extra_word_is_another_track(self):
        query = SmartQueryBuilder.build("Adam Ten - Love Like This - 7A - 125.wav")
        self.assertFalse(is_confident_match(query, {"artist": "Adam Ten", "title": "Like This", "mix_name": "Original Mix"}))

    def test_an_initial_of_the_card_artist_may_be_missing(self):
        query = SmartQueryBuilder.build("Adaru, Toni About Dancin - 6A - 125.wav")
        self.assertTrue(is_confident_match(query, {"artist": "Adaru, Toni B", "title": "About Dancing", "mix_name": "Original Mix"}))
        co_artist = SmartQueryBuilder.build("TOBEHONEST_&_Broken_Hill_Zero_Tolerance_Extended_Mix - 6A - 125.wav")
        self.assertTrue(is_confident_match(co_artist, {"artist": "Broken Hill", "title": "Zero Tolerance", "mix_name": "Extended"}))


def soundcloud_page(title, genre, username="label", tags=""):
    import json as _json
    sound = {"hydratable": "sound", "data": {"title": title, "genre": genre, "tag_list": tags, "user": {"username": username}, "publisher_metadata": {}}}
    return "<html><script>window.__sc_hydration = " + _json.dumps([{"hydratable": "user", "data": {}}, sound]) + ";</script></html>"


class SoundCloudTest(unittest.TestCase):
    def reader(self, pages_by_url):
        from analysis.page_reader import PageReader
        reader = PageReader()
        reader._fetch = lambda url: pages_by_url[url]
        return reader

    def test_the_uploaders_genre_of_this_track_is_read(self):
        from analysis.page_reader import soundcloud_links
        pages = [{"url": "https://soundcloud.com/discover/sets/track-stations:1"}, {"url": "https://soundcloud.com/qulaqas/voodoochild-izindaba-original"}]
        self.assertEqual(soundcloud_links(pages), ["https://soundcloud.com/qulaqas/voodoochild-izindaba-original"])
        reader = self.reader({"https://soundcloud.com/qulaqas/voodoochild-izindaba-original": soundcloud_page("Voodoochild - Izindaba (Original Mix)", "Afro House", "QulaqAs")})
        result = reader.soundcloud(SmartQueryBuilder.build("Voodoochild - Izindaba.mp3"), pages)
        self.assertEqual((result.source, result.genre, result.metadata["genre_from"]), ("soundcloud", "Afro House", "genre"))

    def test_an_opened_tracklists_page_reads_like_a_snippet_that_states_the_genre(self):
        from analysis.page_reader import page_summary, tracklists_links
        from analysis.web_search import OpenWebSearchProvider

        url = "https://www.1001tracklists.com/track/vpwbmf05/zitonic-system-heaven/index.html"
        self.assertEqual(tracklists_links([{"url": "https://www.1001tracklists.com/tracklist/x/y.html"}, {"url": url}]), [url])
        html = '<head><meta content="Zitonic - System Heaven. A Tech House track released on RADIATE." name="description"><meta itemprop="genre" content="Tech House"></head>'
        summary = page_summary(html)
        self.assertIn("A Tech House track released", summary)
        pages = [{"title": "Zitonic - System Heaven - 1001Tracklists", "url": url, "snippet": summary}]
        result = OpenWebSearchProvider().lookup(SmartQueryBuilder.build("Zitonic - System Heaven.mp3"), tasks=["genre"], browser_pages=pages)
        self.assertEqual(result.genre, "Tech House")
        self.assertEqual(page_summary(None), "")
        # the Beatport tab of a 1001Tracklists page (Vinter): its player names the card the engine opens
        from analysis.sources import BeatportProvider
        player = '<iframe src="https://embed.beatport.com/?id=26924566&amp;type=track&amp;a_aid=6871a9eb0c75a"></iframe>'
        self.assertEqual(BeatportProvider._TRACK_LINK.findall(page_summary(player)), ["26924566"])
        # the real page of System Heaven: no genre of its own, only the styles of the sets that played it
        row = '<div title="musicstyle(s)"><i class="fa fa-music fa-20 spR"></i>{}</div>'
        played = "".join(row.format(text) for text in ("Tech House, Indie Dance", "House, Tech House", "House, Tech House", "Melodic House/Techno, Indie Dance"))
        hint = page_summary('<meta name="description" content="Get tracklists and DJ support info for Zitonic - System Heaven.">' + played)
        self.assertIn("Played in DJ sets of Tech House.", hint)
        pages[0]["snippet"] = hint
        self.assertEqual(OpenWebSearchProvider().lookup(SmartQueryBuilder.build("Zitonic - System Heaven.mp3"), tasks=["genre"], browser_pages=pages).genre, "Tech House")

    def test_an_umbrella_genre_falls_back_to_the_tags_and_another_track_is_ignored(self):
        url = "https://soundcloud.com/a/b"
        tagged = self.reader({url: soundcloud_page("Voodoochild - Izindaba", "Electronic", tags='deep "Afro House"')})
        self.assertEqual(tagged.soundcloud(SmartQueryBuilder.build("Voodoochild - Izindaba.mp3"), [{"url": url}]).genre, "Afro House")
        other = self.reader({url: soundcloud_page("Someone Else - Izindaba", "Afro House")})
        self.assertIsNone(other.soundcloud(SmartQueryBuilder.build("Voodoochild - Izindaba.mp3"), [{"url": url}]))

    def test_the_engine_reads_soundcloud_when_no_shop_carries_the_track(self):
        missing = SourceResult(source="beatport", error="No sufficiently close Beatport match was found.")
        url = "https://soundcloud.com/qulaqas/voodoochild-izindaba-original"
        engine = analyzer(beatport=Fixed(missing))
        engine.pages = self.reader({url: soundcloud_page("Voodoochild - Izindaba (Original Mix)", "Afro House", "QulaqAs")})
        result = engine.analyze_metadata("Voodoochild - Izindaba.mp3", tasks=["genre"], sources=["beatport", "web"], web_pages=[{"title": "x", "snippet": "", "url": url}])
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertIn("soundcloud", result["sources_used"])


class SortirThreeFourTest(unittest.TestCase):
    """Patterns met in the SORTIR 3 and 4 folders."""

    def test_names_and_numbers(self):
        self.assertEqual(SmartQueryBuilder.build("50_Cent_Ayo_Technology_BRANDON_Remix_feat_Justin_Timberlake - 2A - 128.wav")["title"][:12], "50 Cent Ayo ")
        self.assertEqual(SmartQueryBuilder.build("01_Artist_-_Track_Name_[Original_Mix]_320kbps.mp3")["artist"], "Artist")
        self.assertEqual(SmartQueryBuilder.build("VANCO & Deela - Repeat (Original Mix) (1)-122 - 7A - 122.wav")["title"], "Repeat")
        self.assertEqual(SmartQueryBuilder.build("David Mackay - Baiana Baiana v4.1 [MASTER] - 7A - 124.wav")["title"], "Baiana Baiana")
        hbt = SmartQueryBuilder.build("13. HBT024 - Julian Koerndl - Tom Turbo - 5A - 124.wav")  # a catalogue number in front (SORTIR 6)
        self.assertEqual((hbt["artist_full"], hbt["title"]), ("Julian Koerndl", "Tom Turbo"))
        danzel = SmartQueryBuilder.build("Danzel - Pump It Up Rassell Khan Remix Radio Edit  - 10A - 126.wav")
        self.assertEqual((danzel["title"], danzel["mix_tags"]), ("Pump It Up", ["Rassell Khan Remix", "Radio Edit"]))

    def test_named_versions_are_somebody_elses_version(self):
        from analysis.query_builder import remix_parts, version_artists
        self.assertEqual(version_artists(SmartQueryBuilder.build("Lola Young - Messy (Chris Lake Extended) - 11B - 128.wav")["mix_tags"]), ["Chris Lake"])
        self.assertEqual(remix_parts(SmartQueryBuilder.build("ID - Poppin (SIDEPIECE Treat) - 6A - 129.wav")["mix_tags"]), ["sidepiece"])
        self.assertEqual(remix_parts(SmartQueryBuilder.build("Roger Sanchez - Again (Concorde RMX) - 7A - 126.mp3")["mix_tags"]), ["concorde"])
        for plain in ("Pierre Johnson - Khona (Extented Mix) - 2A - 118.mp3", "Aliot - Deeper (Orginal Mix) - 4A - 120.wav", "Endor - Pump It Up (Extended Mix).wav"):
            self.assertEqual(remix_parts(SmartQueryBuilder.build(plain)["mix_tags"]), [], plain)

    def test_a_page_about_another_song_is_not_relevant(self):
        relevant = OpenWebSearchProvider._is_relevant
        self.assertFalse(relevant({"title": "Morgan Wallen – Whatcha Think of Country Now", "snippet": "", "url": "https://youtube.com/x"}, "N.O.Y", "WATCHA THINK"))
        self.assertTrue(relevant({"title": "N.O.Y - Watcha Think", "snippet": "", "url": "https://soundcloud.com/noy/watcha-think"}, "N.O.Y", "Watcha Think"))
        self.assertFalse(relevant({"title": "I Got Soul - YouTube", "snippet": "I Got Soul · JDnele", "url": "https://youtube.com/x"}, "", "JATO & Toni I Got Soul"))

    def test_chords_and_remixer_names_are_not_genres(self):
        chords = [{"title": "Daft Punk - Lose Yourself To Dance (KABA Remix) chords", "snippet": "Chords: Gb, Ebm, Bbm, Ab. KABA remix", "url": "https://chordify.net/x"}]
        self.assertIsNone(OpenWebSearchProvider().lookup(SmartQueryBuilder.build("Daft Punk - Lose Yourself To Dance (KABA Remix).wav"), tasks=["genre"], browser_pages=chords).genre)
        oi = [{"title": "Hardsoul - Back Together (Oi & Mosko Maccabi Edit)", "snippet": "Oi! Mosko Maccabi edit of Hardsoul Back Together", "url": "https://hypeddit.com/x"}]
        result = OpenWebSearchProvider().lookup(SmartQueryBuilder.build("Hardsoul - Back Together (Oi & Mosko Maccabi Edit) - 9A - 128.mp3"), tasks=["genre"], browser_pages=oi)
        self.assertNotEqual(result.genre, "Oi!")


class SoundPickTest(unittest.TestCase):
    """The user's examples: the outside sources name several styles, what the track sounds like picks."""

    def test_an_ep_with_several_styles_gets_the_one_the_track_sounds_like(self):
        discogs = SourceResult(source="discogs", genre="Tech House", genres=["Tech House", "Deep House"], match_score=0.72, confidence=0.7,
                               genre_candidates=[{"genre": "Tech House", "score": 0.5, "votes": 1, "family": ""}, {"genre": "Deep House", "score": 0.5, "votes": 1, "family": ""}])
        apple = SourceResult(source="apple", genre="House", match_score=0.9)
        heard = SourceResult(source="local", genre="Deep House", confidence=0.6, genre_candidates=[
            {"genre": "Deep House", "score": 0.55, "votes": 3, "family": ""}, {"genre": "Tech House", "score": 0.2, "votes": 1, "family": ""}])
        verdict = ConsensusEngine().resolve([discogs, apple], tasks=["genre"], sound=heard)
        self.assertEqual((verdict["final_genre"], verdict["final_secondary_genre"]), ("Deep House", "House"))

    def test_two_close_web_genres_the_sound_hears_both(self):
        web = SourceResult(source="web", genre="Melodic House", match_score=0.8, confidence=0.7, genre_candidates=[
            {"genre": "Melodic House", "score": 0.7, "votes": 2, "family": ""}, {"genre": "Organic House", "score": 0.65, "votes": 2, "family": ""}])
        heard = SourceResult(source="local", genre="Organic House", confidence=0.5, genre_candidates=[
            {"genre": "Melodic House", "score": 0.4, "votes": 2, "family": ""}, {"genre": "Organic House", "score": 0.35, "votes": 2, "family": ""}])
        verdict = ConsensusEngine().resolve([web], tasks=["genre"], sound=heard)
        self.assertEqual((verdict["final_genre"], verdict["final_secondary_genre"]), ("Melodic House", "Organic House"))

    def test_a_search_is_cached_whatever_the_word_order(self):
        from analysis.sources import BeatportProvider
        self.assertEqual(BeatportProvider._cache_key("Kususa Analog", False), BeatportProvider._cache_key("Analog Kususa", False))


class WebEvidenceTest(unittest.TestCase):
    def lookup(self, filename, pages):
        return OpenWebSearchProvider().lookup(SmartQueryBuilder.build(filename), tasks=["genre"], browser_pages=pages)

    def test_the_artists_own_name_is_not_a_genre(self):
        pages = [
            {"title": "Purple Disco Machine - Dished (Male Stripper) - YouTube", "snippet": "Purple Disco Machine Dished Male Stripper official video", "url": "https://www.youtube.com/watch?v=1"},
            {"title": "Dished (Male Stripper) by Purple Disco Machine", "snippet": "Listen to Dished Male Stripper, a song by Purple Disco Machine.", "url": "https://open.spotify.com/track/1"},
        ]
        result = self.lookup("Purple Disco Machine - Dished (Male Stripper).mp3", pages)
        self.assertIsNone(result.genre)
        self.assertIsNotNone(result.error)

    def test_a_stated_genre_beats_passing_mentions(self):
        pages = [
            {"title": "Shimza - Calling Out | disco, funk and house classics blog", "snippet": "Shimza Calling Out played between disco edits at the party", "url": "https://blog.example/1"},
            {"title": "Shimza - Calling Out on Traxsource", "snippet": "Calling Out by Shimza. Genre: Afro House. Label: Kunye.", "url": "https://www.traxsource.com/track/1/calling-out"},
            {"title": "Shimza Calling Out - disco night recap", "snippet": "the crowd loved Shimza Calling Out, a disco moment", "url": "https://other.example/2"},
        ]
        result = self.lookup("Shimza - Calling Out.mp3", pages)
        self.assertEqual(result.genre, "Afro House")
        self.assertGreaterEqual(result.confidence, 0.55)

    def test_a_sentence_about_the_track_counts_as_a_statement(self):
        pages = [{"title": "Google answer", "snippet": '"Calling Out" by Shimza is an Afro House track released on Kunye.', "url": "https://www.google.com/answer"}]
        self.assertEqual(self.lookup("Shimza - Calling Out.mp3", pages).genre, "Afro House")

    def test_a_page_about_somebody_elses_remix_does_not_speak_for_the_original(self):
        # as Bing really answered: 1001Tracklists states the genre of each version in its own sentence
        pages = [
            {"title": "Vinter - This Is Not The James Brown [HELIX (PAYDAY)]", "url": "https://www.1001tracklists.com/track/rmfd8yhf/vinter-this-is-not-the-james-brown/index.html",
             "snippet": "Get tracklists and DJ support info for Vinter - This Is Not The James Brown. A Tech House track released on HELIX."},
            {"title": "Vinter - This Is Not The James Brown (Ryan Grey Remix) HELIX", "url": "https://www.1001tracklists.com/track/5l1w6krp/vinter-this-is-not-the-james-brown-ryan-grey-remix/index.html",
             "snippet": "Get tracklists and DJ support info for Vinter - This Is Not The James Brown (Ryan Grey Remix). An Afro House track released on HELIX."},
        ]
        self.assertEqual(self.lookup("Vinter - This Is Not The James Brown.mp3", pages).genre, "Tech House")
        self.assertEqual(self.lookup("Vinter - This Is Not The James Brown (Ryan Grey Remix).mp3", pages).genre, "Afro House")

    def test_a_genre_word_inside_a_name_is_not_a_genre(self):
        pages = [
            {"title": "Around the World - Daft Punk (Makobo Edit)", "snippet": "Makobo edit of the Daft Punk classic", "url": "https://soundcloud.com/makobo/around-the-world"},
            {"title": "Makobo - Around The World (Edit)", "snippet": "Free download, Makobo edit, Daft Punk", "url": "https://hypeddit.com/x"},
        ]
        result = self.lookup("Around The World - Makobo Edit (MSTR) - 9A - 128.wav", pages)
        self.assertNotEqual(result.genre, "Punk")

    def test_pages_about_the_original_say_nothing_about_a_remix(self):
        pages = [{"title": "Rihanna - Don't Stop The Music", "snippet": "Genre: Dance-pop, electro. Rihanna Don't Stop The Music", "url": "https://en.wikipedia.org/wiki/x"}]
        result = self.lookup("Rihanna - Don't Stop The Music (Darco Remix) - 11A - 126.wav", pages)
        self.assertIsNone(result.genre)

    def test_one_passing_mention_of_an_umbrella_word_is_not_enough(self):
        pages = [{"title": "Shimza - Calling Out", "snippet": "Shimza Calling Out, great for house parties", "url": "https://blog.example/1"}]
        result = self.lookup("Shimza - Calling Out.mp3", pages)
        self.assertIsNone(result.genre)


class StagesTest(unittest.TestCase):
    name = "Shimza - Calling Out (Extended Mix).mp3"

    def test_a_lookalike_card_does_not_stop_the_search(self):
        lookalike = SourceResult(source="beatport", genre="Nu Disco / Disco", genres=["Nu Disco / Disco"], match_score=0.52)
        result = analyzer(beatport=Fixed(lookalike)).analyze_metadata(self.name, tasks=["genre"], sources=["beatport", "web"], web_deferred=True)
        self.assertTrue(result["web_wanted"])
        self.assertIsNone(result["final_genre"])

    def test_a_matching_beatport_card_ends_the_search(self):
        card = SourceResult(source="beatport", genre="Afro House", genres=["Afro House"], match_score=0.95)
        apple, web = Fixed(None), Fixed(None)
        result = analyzer(beatport=Fixed(card), apple=apple, web=web).analyze_metadata(self.name, tasks=["genre"], sources=["beatport", "web"], web_deferred=True)
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertFalse(result["web_wanted"])
        self.assertEqual((apple.calls, web.calls), (0, 0))

    def test_apple_music_answers_when_beatport_does_not_carry_the_track(self):
        missing = SourceResult(source="beatport", error="No sufficiently close Beatport match was found.")
        apple = SourceResult(source="apple", genre="Afro House", genres=["Afro House"], match_score=0.93)
        result = analyzer(beatport=Fixed(missing), apple=Fixed(apple)).analyze_metadata(self.name, tasks=["genre"], sources=["beatport", "web"], web_deferred=True)
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertEqual(result["sources_used"], ["apple"])
        self.assertFalse(result["web_wanted"])

    def test_an_umbrella_genre_from_apple_music_still_sends_the_track_to_the_web(self):
        missing = SourceResult(source="beatport", error="No sufficiently close Beatport match was found.")
        apple = SourceResult(source="apple", genre="Dance", genres=["Dance"], match_score=0.93)
        result = analyzer(beatport=Fixed(missing), apple=Fixed(apple)).analyze_metadata(self.name, tasks=["genre"], sources=["beatport", "web"], web_deferred=True)
        self.assertTrue(result["web_wanted"])

    def test_pages_from_the_app_are_read_on_the_second_pass(self):
        missing = SourceResult(source="beatport", error="No sufficiently close Beatport match was found.")
        pages = [{"title": "Shimza - Calling Out", "snippet": "Calling Out by Shimza. Genre: Afro House.", "url": "https://www.traxsource.com/track/1/calling-out"}]
        engine = HybridAnalyzer(beatport=Fixed(missing), spotify=Silent(), local=Silent(), acoustid=Silent(), apple=Silent())
        result = engine.analyze_metadata(self.name, tasks=["genre"], sources=["beatport", "web"], web_pages=pages, web_deferred=True)
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertFalse(result["web_wanted"])


class ShopVerdictTest(unittest.TestCase):
    def test_a_beatport_card_outranks_the_audio_model(self):
        beatport = SourceResult(source="beatport", genre="Afro House", match_score=0.62)
        local = SourceResult(source="local", genre="Disco", genre_candidates=[{"genre": "Disco", "score": 0.6, "votes": 3, "family": "Disco"}], confidence=0.7)
        verdict = ConsensusEngine().resolve([beatport, local], tasks=["genre"])
        self.assertEqual(verdict["final_genre"], "Afro House")

    def test_the_artists_other_usual_style_is_not_a_sub_genre(self):
        profile = SourceResult(source="profile", genre="Tech House", match_score=0.6, confidence=0.4, genre_candidates=[
            {"genre": "Tech House", "score": 0.4, "votes": 6, "family": ""}, {"genre": "Progressive House", "score": 0.3, "votes": 4, "family": ""}])
        verdict = ConsensusEngine().resolve([profile], tasks=["genre"])
        self.assertEqual((verdict["final_genre"], verdict["final_secondary_genre"]), ("Tech House", None))

    def test_two_shops_naming_the_same_genre_are_a_sure_answer(self):
        beatport = SourceResult(source="beatport", genre="Afro House", match_score=0.9)
        apple = SourceResult(source="apple", genre="Afro House", match_score=0.9)
        verdict = ConsensusEngine().resolve([beatport, apple], tasks=["genre"])
        self.assertEqual((verdict["final_genre"], verdict["genre_confidence"]), ("Afro House", "high"))


class AppleMusicTest(unittest.TestCase):
    def test_the_card_of_the_track_gives_its_genre(self):
        class Catalogue(AppleMusicProvider):
            def _search(self, query):
                return [self._record(item) for item in (
                    {"trackName": "Calling Out (Radio Edit)", "artistName": "Someone Else", "primaryGenreName": "Pop"},
                    {"trackName": "Calling Out (Extended Mix)", "artistName": "Shimza", "primaryGenreName": "Afro House", "trackViewUrl": "https://music.apple.com/x"},
                )]
        result = Catalogue().lookup(SmartQueryBuilder.build("Shimza - Calling Out (Extended Mix).mp3"), tasks=["genre"])
        self.assertEqual((result.genre, result.metadata["matched_artist"]), ("Afro House", "Shimza"))
        self.assertGreaterEqual(result.match_score, 0.9)


if __name__ == "__main__":
    unittest.main()


class KeyedSourcesTest(unittest.TestCase):
    """Discogs and the AI search (each with the user's own key) come after the shops and before the browser search."""

    class Keys:
        def __init__(self, **values):
            self.values = values

        def get(self, name):
            return self.values.get(name, "")

    def discogs(self, releases):
        from analysis.discogs_source import DiscogsProvider
        return DiscogsProvider(keys=self.Keys(discogs="t" * 40), fetch=lambda url, token: {"results": releases})

    def test_discogs_styles_vote_for_the_genre(self):
        provider = self.discogs([
            {"title": "Caiiro - The Akan", "style": ["Afro House", "Deep House"], "year": 2019, "uri": "/release/1"},
            {"title": "Various - Afro Sessions", "style": ["Afro House"], "uri": "/release/2"},
            {"title": "Someone Else - The Akan", "style": ["Techno"], "uri": "/release/3"},
        ])
        result = provider.lookup(SmartQueryBuilder.build("Caiiro - The Akan.mp3"))
        self.assertIsNone(result.error)
        self.assertEqual(result.genre, "Afro House")
        self.assertNotIn("Techno", result.genres)  # another artist's release does not vote
        self.assertGreaterEqual(result.match_score, 0.7)

    def test_discogs_without_a_token_is_skipped(self):
        from analysis.discogs_source import DiscogsProvider
        self.assertIsNone(DiscogsProvider(keys=self.Keys()).lookup(SmartQueryBuilder.build("Caiiro - The Akan.mp3")))

    def gemini_reply(self, text, pages=1):
        return {"candidates": [{"content": {"parts": [{"text": text}]},
                                "groundingMetadata": {"groundingChunks": [{"web": {"uri": "https://x", "title": "beatport.com"}}] * pages}}]}

    def test_gemini_answer_is_read(self):
        from analysis.gemini_source import GeminiSearchProvider
        result = GeminiSearchProvider.parse(self.gemini_reply("GENRE: Melodic House & Techno | SUBGENRE: none | CONFIDENCE: high | SOURCE: Beatport"))
        self.assertIsNone(result.error)
        self.assertTrue(result.genre)
        self.assertGreaterEqual(result.match_score, 0.7)

    def test_gemini_answer_without_searched_pages_is_not_trusted_as_a_store(self):
        from analysis.gemini_source import GeminiSearchProvider
        result = GeminiSearchProvider.parse(self.gemini_reply("GENRE: Tech House | SUBGENRE: none | CONFIDENCE: high | SOURCE: Beatport", pages=0))
        self.assertLess(result.match_score, 0.7)
        unknown = GeminiSearchProvider.parse(self.gemini_reply("GENRE: unknown | SUBGENRE: none | CONFIDENCE: low | SOURCE: none"))
        self.assertIsNotNone(unknown.error)

    def test_ai_search_answers_before_the_browser_search(self):
        gemini = Fixed(SourceResult(source="gemini", genre="Tech House", genres=["Tech House"], confidence=0.75, match_score=0.8))
        gemini.key_available = True
        web = Fixed(None)
        engine = HybridAnalyzer(beatport=Silent(), spotify=Silent(), local=Silent(), web=web, acoustid=Silent(), apple=Silent(),
                                discogs=Silent(), gemini=gemini)
        result = engine.analyze_metadata("Artist - Promo Track.mp3", tasks=["genre"], sources=["beatport", "web"], web_deferred=True)
        self.assertEqual(result["final_genre"], "Tech House")
        self.assertIn("gemini", result["sources_used"])
        self.assertFalse(result["web_wanted"])
        self.assertEqual(web.calls, 0)


class SoundCheckTest(unittest.TestCase):
    """Outside answers are checked against the track itself, and only the app's main genre list is used."""

    @staticmethod
    def local(genre="Afro House", bpm=122.0, strength=0.8):
        return SourceResult(source="local", bpm=bpm, genre=genre, confidence=strength, metadata={"genre_confidence": strength},
                            genre_candidates=[{"genre": genre, "score": strength, "votes": 3, "family": ""}])

    @staticmethod
    def found(source, genre, match=0.8):
        return SourceResult(source=source, genre=genre, genres=[genre], confidence=0.7, match_score=match)

    def test_a_reference_list_genre_never_comes_out(self):
        result = ConsensusEngine().resolve([self.local(), self.found("web", "Romantic")], tasks=["genre"])
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertNotIn("Romantic", str(result["genre_evidence"]))

    def test_a_wrong_tag_in_one_catalogue_loses_to_the_right_one(self):
        sources = [self.local(), self.found("apple", "R&B", 0.9), self.found("discogs", "Afro House", 0.75)]
        result = ConsensusEngine().resolve(sources, tasks=["genre"])
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertIn("R&B", result["genre_evidence"]["rejected_by_sound"])

    def test_two_catalogues_that_agree_outvote_one(self):
        sources = [self.local(strength=0.3), self.found("apple", "Tech House", 0.9),
                   self.found("discogs", "Afro House", 0.75), self.found("gemini", "Afro House", 0.8)]
        result = ConsensusEngine().resolve(sources, tasks=["genre"])
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertEqual(result["genre_confidence"], "high")

    def test_a_wrong_answer_sends_the_track_on_to_the_next_catalogue(self):
        apple = Fixed(self.found("apple", "R&B", 0.9))
        discogs = Fixed(self.found("discogs", "Afro House", 0.75))
        engine = HybridAnalyzer(beatport=Silent(), spotify=Silent(), local=Silent(), web=Silent(), acoustid=Silent(), apple=apple,
                                discogs=discogs, gemini=Silent())
        result = engine.analyze_metadata("Artist - Track.mp3", local_result=self.local(), tasks=["genre"], sources=["beatport", "web"])
        self.assertEqual(discogs.calls, 1)
        self.assertEqual(result["final_genre"], "Afro House")


class NoArtistInFileTest(unittest.TestCase):
    """A file name without " - " keeps its artist inside the title; a same-titled card by another artist must not match."""

    def test_the_artist_inside_the_title_picks_the_right_card(self):
        query = SmartQueryBuilder.build("Brunello Science Fiction Original Mix Mellow Circus Records.mp3",
                                        {"artist": "Brunello Science Fiction", "title": "Brunello Science Fiction"})
        self.assertEqual(query["artist"], "")  # the whole name copied into both fields is not an artist
        right = {"title": "Science Fiction", "mix_name": "Original Mix", "artist": "Brunello"}
        wrong = {"title": "Science Fiction", "mix_name": "Original Mix", "artist": "Science Fiction"}
        self.assertTrue(is_confident_match(query, right))
        self.assertFalse(is_confident_match(query, wrong))
        self.assertGreater(track_match_score(query, right), track_match_score(query, wrong))
        self.assertLessEqual(track_match_score(query, wrong), 0.5)

    def test_a_hint_without_web_evidence_does_not_break_the_verdict(self):
        apple = SourceResult(source="apple", genre="Dance", genres=["Dance"], confidence=0.7, match_score=0.9)
        result = ConsensusEngine().resolve([apple], tasks=["genre"])  # used to fail with "max() iterable argument is empty"
        self.assertIn("final_genre", result)


class NamedEditTest(unittest.TestCase):
    def test_a_named_edit_is_not_the_original_track(self):
        query = SmartQueryBuilder.build("Alok, Bruno Martini feat Zeeba - Hear Me Now (PA NGU's Cape Town Summer Edit)24bit-MASTER 122.wav")
        original = {"title": "Hear Me Now", "mix_name": "Original Mix", "artist": "Alok, Bruno Martini, Zeeba"}
        edit = {"title": "Hear Me Now", "mix_name": "PA NGU Edit", "artist": "Alok, Bruno Martini, Zeeba"}
        self.assertFalse(is_confident_match(query, original))
        self.assertTrue(is_confident_match(query, edit))

    def test_a_radio_edit_is_still_the_track(self):
        query = SmartQueryBuilder.build("Purple Disco Machine - Dished (Radio Edit).mp3")
        self.assertTrue(is_confident_match(query, {"title": "Dished", "mix_name": "Original Mix", "artist": "Purple Disco Machine"}))


class WrongModelTest(unittest.TestCase):
    """The plain audio model is often wrong; it must not throw out a store or web genre that suits the tempo."""

    def test_a_web_genre_that_suits_the_tempo_beats_a_wrong_model(self):
        local = SourceResult(source="local", bpm=127.0, genre="Happy Hardcore", confidence=0.9, metadata={"genre_confidence": 0.9},
                             genre_candidates=[{"genre": "Happy Hardcore", "score": 0.9, "votes": 3, "family": ""}])
        web = SourceResult(source="web", genre="Indie Tech", confidence=0.7, match_score=0.7,
                           genre_candidates=[{"genre": "Indie Tech", "score": 0.7, "votes": 2, "family": ""}])
        self.assertEqual(ConsensusEngine().resolve([local, web], tasks=["genre"])["final_genre"], "Indie Tech")

    def test_a_mashup_is_its_own_version(self):
        query = SmartQueryBuilder.build("Uwee x Indaba Ka Bani (DMario Mashup).mp3")
        self.assertFalse(is_confident_match(query, {"title": "Uwee x Indaba Ka Bani", "mix_name": "Original Mix", "artist": "Someone"}))

    def test_a_slash_name_matches_the_file_name_without_it(self):
        query = SmartQueryBuilder.build("Trixon 'WORKOUT' (Original Mix) [Innervisions].mp3")
        self.assertEqual((query["artist"], query["title"]), ("Trixon", "WORKOUT"))  # "Artist 'Title'" is read as such
        self.assertTrue(is_confident_match(query, {"title": "WORK/OUT", "mix_name": "Original Mix", "artist": "Tri/xon, Dixon, Trikk"}))


class MessyNameTest(unittest.TestCase):
    """Real DJ folder names: Mixed In Key endings, vinyl sides, render leftovers, quotes, "Title - Artist"."""

    def parsed(self, name):
        query = SmartQueryBuilder.build(name)
        return query["artist"], query["title"]

    def test_leftovers_are_not_part_of_the_name(self):
        self.assertEqual(self.parsed("Born Slippy (BARBIERI BR Edit)_mstr - 6A - 124.wav"), ("", "Born Slippy"))
        self.assertEqual(self.parsed("OLSVANGER - A1 Magmastika VINYL ONLY  [VBX] - 6A - 130.aiff"), ("OLSVANGER", "Magmastika"))
        self.assertEqual(self.parsed("B2 Paul Cut - The Mission VINYL ONLY  [AirFunk] - 4A - 127.aiff"), ("Paul Cut", "The Mission"))
        self.assertEqual(self.parsed("Alt Control, Millero - Fragments Of Time (Extended Mix).aiff - 3A - 125.aif"), ("Alt Control", "Fragments Of Time"))
        self.assertEqual(self.parsed("Brunello - Ghost Dance (Original Mix) (1) - 5A - 125.wav"), ("Brunello", "Ghost Dance"))
        self.assertEqual(self.parsed("Letta Mbulu- Nomalizo (Shimza Remix) - 7A - 120.wav"), ("Letta Mbulu", "Nomalizo"))
        self.assertEqual(self.parsed("Unknown Artist - Untitled B [STE001] - 12A - 128.wav")[0], "")

    def test_title_and_artist_the_other_way_round(self):
        swapped = SmartQueryBuilder.swapped(SmartQueryBuilder.build("NO FLOWERS (NEW MASTER) - JERI - 7A - 121.wav"))
        self.assertEqual((swapped["artist"], swapped["title"]), ("JERI", "NO FLOWERS"))

    def test_who_made_the_version(self):
        from analysis.query_builder import version_artists
        self.assertEqual(version_artists(["Reinaldo Silva & Xtremo Soul Remix"]), ["Reinaldo Silva", "Xtremo Soul"])
        self.assertEqual(version_artists(["PA NGU's Cape Town Summer Edit"]), ["PA NGU"])
        self.assertEqual(version_artists(["DMario Mashup"]), ["DMario"])
        self.assertEqual(version_artists(["Extended Mix"]), [])

    def test_the_remixers_own_card_is_the_remix(self):
        query = SmartQueryBuilder.build("Madonna - Vogue (Chambord Remix) - 7B - 123.mp3")
        self.assertTrue(is_confident_match(query, {"title": "Vogue", "mix_name": "Extended Mix", "artist": "Chambord"}))
        self.assertFalse(is_confident_match(query, {"title": "Vogue", "mix_name": "Extended Mix", "artist": "Noizu"}))
        # a pop song the remixers sing on with someone else is not their remix (SORTIR test: it gave a rework "Dance / Pop")
        rework = SmartQueryBuilder.build("Alex Wann - Ordinary (The Twinz & TBS Rework) - 10A - 118.aiff")
        self.assertFalse(is_confident_match(rework, {"title": "Ordinary", "mix_name": "Original Mix", "artist": "TBS, Oslo Soul Children, The Twinz"}))
        self.assertTrue(is_confident_match(rework, {"title": "Ordinary", "mix_name": "Extended Mix", "artist": "The Twinz, TBS"}))

    def test_one_shared_word_is_not_the_title(self):
        query = SmartQueryBuilder.build("UNKNWN - LOST N' ALONE v3 - 4A - 124.wav")
        self.assertFalse(is_confident_match(query, {"title": "Alone", "mix_name": "Original Mix", "artist": "Sylum Unknown"}))

    def test_a_namesake_artist_is_not_the_artist(self):
        query = SmartQueryBuilder.build("Malkin , Bess , Sufis Ft. Vinci Tommy T - ONE THING - 7A - 120.wav")
        self.assertFalse(is_confident_match(query, {"title": "One Thing", "mix_name": "Original Mix", "artist": "MISHQA, Papa Marlin"}))


class ArtistProfileTest(unittest.TestCase):
    def test_the_artists_usual_genre_is_a_hint_for_an_unreleased_edit(self):
        from analysis.sources import BeatportProvider
        provider = BeatportProvider()
        rows = [{"artist": "Reinaldo Silva", "title": f"T{i}", "genre": "Afro House"} for i in range(4)] + [{"artist": "Someone", "title": "X", "genre": "Techno (Peak Time / Driving)"}]

        class Parser:
            def __init__(self):
                self.results = rows

            def feed(self, _):
                pass

        with patch("analysis.sources._BeatportSearchParser", Parser), patch.object(provider, "_fetch", return_value=""):
            profile = provider.artist_profile("Reinaldo Silva")
        self.assertEqual(profile.genre, "Afro House")
        self.assertEqual(profile.source, "profile")
        result = ConsensusEngine().resolve([profile], tasks=["genre"])
        self.assertEqual(result["final_genre"], "Afro House")
        self.assertIn("profile", result["sources_used"])

    def test_the_plain_release_of_an_unsold_edit_is_kept_as_a_hint(self):
        from analysis.query_builder import SmartQueryBuilder
        from analysis.sources import BeatportProvider
        provider = BeatportProvider()
        rows = [{"artist": "ANOTR, 54 Ultra", "title": "Talk To You", "mix_name": "Extended Mix", "genre": "House", "bpm": 132,
                 "key": "G Minor", "url": "https://www.beatport.com/track/talk-to-you/24508685"}]

        class Parser:
            def __init__(self):
                self.results = rows

            def feed(self, _):
                pass

        query = SmartQueryBuilder.build("ANOTR - TALK TO YOU (Faul & Wad, NO ONE EDIT) - 6A - 120.wav")
        with patch("analysis.sources._BeatportSearchParser", Parser), patch.object(provider, "_fetch", return_value=""):
            result = provider.lookup(query, tasks=["genre"])
        self.assertIsNotNone(result.error, "the original is not this edit")
        self.assertEqual(result.metadata["original"]["genre"], "House")
        # another remix of the song, or a pop original, says nothing about a club edit
        rows[:] = [{**rows[0], "mix_name": "Bouquets Remix", "genre": "Afro House"},
                   {"artist": "Rihanna", "title": "Don't Stop The Music", "mix_name": "Original Mix", "genre": "Pop", "bpm": 123, "key": "", "url": "u"}]
        with patch("analysis.sources._BeatportSearchParser", Parser), patch.object(provider, "_fetch", return_value=""):
            self.assertNotIn("original", provider.lookup(query, tasks=["genre"]).metadata)
            remix = SmartQueryBuilder.build("Rihanna - Don't Stop The Music (Darco Remix) - 11A - 126.wav")
            self.assertNotIn("original", provider.lookup(remix, tasks=["genre"]).metadata)
        plain = SmartQueryBuilder.build("ANOTR - TALK TO YOU - 6A - 132.wav")
        with patch("analysis.sources._BeatportSearchParser", Parser), patch.object(provider, "_fetch", return_value=""):
            self.assertNotIn("original", provider.lookup(plain, tasks=["genre"]).metadata)


class FileNameAndTagTests(unittest.TestCase):
    def test_render_and_catalogue_leftovers_are_not_versions(self):
        cases = {
            "Discip - Mind Games (MSTR V1) - 4A - 128.wav": ("Mind Games", []),
            "Spacho & Lamor - Tudeo (Final MSTR) - 7A - 125.wav": ("Tudeo", []),
            "White Boy Beats - Micah Simmons (mstr) - 4A - 130.wav": ("Micah Simmons", []),
            "ZARO- Hey (Extended Mix) [PHR.48kHz] - 11A - 126.wav": ("Hey", ["Extended Mix"]),
            "Dodi - Scream For What (24) v3 - 2A - 127.wav": ("Scream For What", []),
            "Gabss & Knorst - The light (Original Mix)MST - 2B - 130.wav": ("The light", ["Original Mix"]),
            "&me - In your eyes (Pampa032) In your eyes.aiff - 9A - 120.aif": ("In your eyes", []),
            "Dor Danino - Hi [Extended Mix V5] - 10A - 124.wav": ("Hi", ["Extended Mix"]),
            "Liva K - Didnt Miss You [Master Correct] - 4A - 122.wav": ("Didnt Miss You", []),
            "Baron, Mballa - WLD [MSTR03_EXT_48k_24bit] - 6A - 125.wav": ("WLD", []),
            "Letta Mbulu - Nomalizo (Shimza Remix) - 7A - 120.wav": ("Nomalizo", ["Shimza Remix"]),
        }
        for name, (title, tags) in cases.items():
            query = SmartQueryBuilder.build(name)
            self.assertEqual((query["title"], query["mix_tags"]), (title, tags), name)

    def test_country_code_after_the_artist_is_part_of_the_name(self):
        query = SmartQueryBuilder.build("JOSEPH (CH) - Tridipi - 3A - 120.wav")
        self.assertEqual((query["artist"], query["title"], query["mix_tags"]), ("JOSEPH CH", "Tridipi", []))
        self.assertEqual(SmartQueryBuilder.build("Artist (VIP) - Title.wav")["mix_tags"], ["VIP"])  # a version stays a version

    def test_letters_swapped_by_a_typo_still_match_the_same_artist(self):
        query = SmartQueryBuilder.build("JOSEPH (CH) - Tridipi - 3A - 120.wav")
        card = {"artist": "JOSEPH (CH)", "title": "Tripidi", "mix_name": "Original Mix"}
        self.assertTrue(is_confident_match(query, card))
        self.assertFalse(is_confident_match(query, {**card, "artist": "Somebody Else"}))

    def test_messy_tags_are_cleaned_before_the_search(self):
        build = SmartQueryBuilder.build
        query = build("x.wav", {"title": "ACCIDENTAL WAVES - TRUST ME (Extended Mix)"})
        self.assertEqual((query["artist"], query["title"]), ("ACCIDENTAL WAVES", "TRUST ME"))
        self.assertEqual(build("x.wav", {"artist": "TÃ˜M", "title": "Song"})["artist"], "TØM")
        self.assertEqual(build("Drop G x Binnay - Summer Jam.mp3", {"artist": "Sexy Secrets Records", "title": "Drop G x Binnay - Summer Jam"})["artist"], "Drop G")
        self.assertEqual(build("x.aiff", {"artist": "A1 Tourman", "title": "Simulation"})["artist"], "Tourman")

    def test_a_weak_beatport_card_counts_when_another_shop_surely_found_the_same_track(self):
        from analysis.consensus import same_release_card
        beatport = SourceResult(source="beatport", genre="Dance / Pop", match_score=0.56,
                                metadata={"matched_title": "POLSKA JUMPSTYLE", "matched_artist": "Vieze Asbak, Natte Visstick, Mr. Polska"})
        apple = SourceResult(source="apple", genre="Dance", match_score=0.86,
                             metadata={"matched_title": "POLSKA JUMPSTYLE", "matched_artist": "Mr. Polska, Natte Visstick & Vieze Asbak"})
        self.assertTrue(same_release_card(beatport, apple))
        self.assertFalse(same_release_card(beatport, SourceResult(source="apple", match_score=0.9, metadata={"matched_title": "Other", "matched_artist": "Mr. Polska"})))

    def test_tag_mojibake_and_key_prefix_are_fixed_but_real_accents_stay(self):
        query = SmartQueryBuilder.build("Kotiēr - Smalltown Boy v3 - 5A - 125.wav", {"artist": "KotieÌ„r", "title": "5A Smalltown Boy v3"})
        self.assertEqual((query["artist"], query["title"]), ("Kotiēr", "Smalltown Boy"))
        self.assertEqual(SmartQueryBuilder.build("x.wav", {"artist": "Café Del Mar", "title": "Energía"})["artist"], "Café Del Mar")

    def test_neo_rave_and_a_bare_hyphen_after_a_numbered_name(self):
        from analysis.sources import _umbrella_genre
        self.assertEqual(_umbrella_genre({"genre": "Hard Dance / Hardcore / Neo Rave", "bpm": 124}), "Neo Rave")
        self.assertEqual(_umbrella_genre({"genre": "Hard Dance / Hardcore / Neo Rave", "bpm": 160}), "Hard Dance / Hardcore / Neo Rave")
        query = SmartQueryBuilder.build("Beetee 4071-Django's Whip - 4A - 119.wav")
        self.assertEqual((query["artist"], query["title"]), ("Beetee 4071", "Django's Whip"))
        self.assertEqual(SmartQueryBuilder.build("Jay-Z - Run This Town.wav")["artist"], "Jay-Z")
