import sys
import unittest
from pathlib import Path
from unittest.mock import patch

with patch.object(sys, 'path', [str(Path(__file__).resolve().parents[1]/'tools'/'genre_check'), *sys.path]):
    from expand import matches
    from originals import recording


class TestBeatportMatch(unittest.TestCase):
    def test_exclude_ambiguous_fingerprints(self):
        track=dict(id='a',artists=[dict(name='Alpha')],title='Song',duration=241)
        answer=dict(score=.97,recordings=[track])
        self.assertEqual(recording([answer],'Alpha','Song',240)[0],'a')
        self.assertFalse(recording([answer],'Beta','Song',240)[0])
        self.assertFalse(recording([answer],'Alpha','Song',250)[0])
        self.assertFalse(recording([dict(answer,score=.7)],'Alpha','Song',240)[0])
        for name in ['Song (Remix)','Song (instrumental)','Song (radio edit)']:
            conflict=dict(answer,recordings=[track,dict(track,title=name)])
            self.assertFalse(recording([conflict],'Alpha','Song',240)[0])

    def test_compact_filename_and_tagged_remix(self):
        card = dict(title='Alpha - Song (Original Mix) [Records]', length='4:00',
                    bpm='128', url='https://www.beatport.com/track/song/1')
        file = 'Alpha_Song_Original_Mix_Records - 5A - 128.mp3'
        self.assertTrue(matches(file,dict(duration=240),card))
        self.assertFalse(matches(file.replace('Records','Edit'),dict(duration=240),card))
        tag = dict(duration=240,artist='Alpha',title='Song (Beta Remix)')
        remix = dict(card,title='Alpha - Song (Beta Remix) [Records]')
        self.assertTrue(matches('Song (Beta Remix) - 5A - 128.mp3',tag,remix))
        self.assertFalse(matches('Song (Gamma Remix) - 5A - 128.mp3',tag,remix))

    def test_unmarked_version_requires_tight_match(self):
        file = 'Alpha - Song - 5A - 128.mp3'
        card = dict(title='Alpha - Song (Original Mix) [Label]', length='4:00',
                    bpm='128', url='https://www.beatport.com/track/song/1')
        self.assertFalse(matches(file,dict(duration=240),card))
        self.assertTrue(matches(file,dict(duration=240.5),card,unmarked=True))
        self.assertFalse(matches(file,dict(duration=242),card,unmarked=True))
        for change in [dict(bpm='129'), dict(title='Alpha - Song (Extended Mix)')]:
            self.assertFalse(matches(file,dict(duration=240),dict(card,**change),unmarked=True))

    def test_exact_version_and_timing(self):
        name = 'Alpha & Beta - Song (Extended Mix) [Label].aiff - 7B - 125.wav'
        card = dict(title='Beta, Alpha - Song (Extended) [Label]', length='5:00',
                    bpm='125', url='https://www.beatport.com/track/song/12345')
        tag = dict(duration=300)
        self.assertTrue(matches(name, tag, card))
        for change in [dict(length='5:04'), dict(bpm='128'),
                       dict(title='Beta, Alpha - Song (Original Mix)'),
                       dict(title='Alpha - Song (Extended Mix)'),
                       dict(title='Beta, Alpha - Song (Gamma Extended Remix)')]:
            self.assertFalse(matches(name, tag, dict(card, **change)))

    def test_featured_artist_is_required(self):
        card = dict(title='Alpha, Beta - Song (feat. Beta) (Original Mix) [Label]',
                    length='4:00', bpm='128', url='https://www.beatport.com/track/song/1')
        name = 'Alpha feat. Beta - Song (Original Mix) - 5A - 128.mp3'
        self.assertTrue(matches(name, dict(duration=240), card))
        self.assertFalse(matches(name.replace('Beta', 'Gamma'), dict(duration=240), card))

    def test_version_family_requires_audio_agreement(self):
        from analysis.beatport_archive import lookup
        from types import SimpleNamespace
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as tmp:
            requests = []
            def query(method, route, payload):
                requests.append(payload)
                return 200, {"hit":None,"related":["Afro House","Afro / Latin",123,180000,124]}
            agent = SimpleNamespace(backend=SimpleNamespace(mode="remote"),
                _session={"account":{"active":True,"email":"test@example.invalid"}},
                model_file=lambda email:Path(tmp)/"model.bin", _signed_in=query)
            track = dict(artist="Artist",title="Colours (Extended Mix)",duration=330,
                         bpm=124,audioGenre="Afro House",online=True)
            path = Path(tmp)/"missing.sqlite"
            self.assertEqual(lookup(track,path,agent)["matchType"],"version-family")
            self.assertIsNone(lookup(dict(track,bpm=140),path,agent))
            self.assertIsNone(lookup(dict(track,audioGenre="Techno"),path,agent))
            self.assertIsNone(lookup(dict(track,title="Colours (DJ Remix)"),path,agent))
            self.assertEqual(len(requests),1)
            self.assertEqual(set(requests[0]),{"key","related","ms"})
