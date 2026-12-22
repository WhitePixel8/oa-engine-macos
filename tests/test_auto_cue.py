"""Auto Cue: the grid, the cue rules, the Rekordbox file, and (when the model is there) the whole chain on a made-up track."""
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree

import numpy as np

try:
    import _oa_env  # noqa: F401  (the sandbox defaults of the tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

from analysis import auto_cue


def synthetic_track(bpm=128.0, layout=(("hats", 32), ("kick", 32), ("hats", 16), ("kick", 32), ("hats", 16))):
    """Hi-hats on every beat throughout, a kick and bass only in the "kick" parts: the shape of a club track."""
    sr = auto_cue.SAMPLE_RATE
    beat = 60 / bpm
    total_bars = sum(bars for _, bars in layout)
    audio = np.zeros(int((total_bars * 4 * beat + 1) * sr), dtype=np.float32)
    rng = np.random.default_rng(1)
    hat = rng.standard_normal(int(0.03 * sr)).astype(np.float32) * np.exp(-np.linspace(0, 8, int(0.03 * sr))).astype(np.float32) * 0.15
    t = np.arange(int(0.25 * sr)) / sr
    crash = rng.standard_normal(int(0.6 * sr)).astype(np.float32) * np.exp(-np.linspace(0, 5, int(0.6 * sr))).astype(np.float32) * 0.2
    kick = (np.sin(2 * np.pi * (55 + 90 * np.exp(-t * 30)) * t) * np.exp(-t * 9)).astype(np.float32) * 0.9
    bar_index = 0
    for part, bars in layout:
        for _ in range(bars):
            for step in range(4):
                at = int((bar_index * 4 + step) * beat * sr) + int(0.5 * sr)
                audio[at:at + hat.size] += hat * (3 if step == 0 else 1)  # "one" is accented, as in real music
                if step == 0 and bar_index % 4 == 0:
                    audio[at:at + crash.size] += crash[:audio.size - at]
                if part == "kick":
                    audio[at:at + kick.size] += kick[:audio.size - at]
            bar_index += 1
    return audio


class GridAndCueRules(unittest.TestCase):
    def test_the_grid_has_decimals_and_starts_on_the_first_beat(self):
        period = 60 / 124.5
        beats = 0.37 + period * np.arange(400) + np.random.default_rng(0).normal(0, 0.004, 400)
        grid = auto_cue.fit_grid(beats, beats[2::4])
        self.assertAlmostEqual(grid["bpm"], 124.5, delta=0.02)
        sound = np.ones((int(beats[-1] * 50) + 50, 16), np.float32)
        grid = auto_cue.first_downbeat(grid, beats, sound)  # "one" is the first beat, whatever the downbeat votes say
        self.assertAlmostEqual(grid["firstBeat"], 0.37 - auto_cue.MODEL_LAG, delta=0.005)  # the model marks beats 12 ms late: the grid sits on the attack
        sound[:int((0.37 + 4 * period) * 50)] = 0  # a beat marked in the silence before the music is not the first beat
        self.assertAlmostEqual(auto_cue.first_downbeat(auto_cue.fit_grid(beats, beats[2::4]), beats, sound)["firstBeat"], 0.37 + 4 * period - auto_cue.MODEL_LAG, delta=0.005)
        self.assertIsNone(auto_cue.fit_grid(np.array([1.0, 2.0]), np.array([])))  # too few beats: no grid
        offbeats = np.sort(np.concatenate([beats, beats[5::7] + period / 2]))  # stray hits between the beats
        self.assertAlmostEqual(auto_cue.fit_grid(offbeats, beats[2::4])["bpm"], 124.5, delta=0.02)

    def test_up_to_eight_cues_a_on_the_first_beat_all_on_bar_lines(self):
        bar = 4 * 60 / 125
        for bars in (160, 40, 20):  # a long track, a short one, a very short one: no padding
            levels = np.zeros((bars, 16), np.float32)
            levels[16:48] += 1.0  # the beat comes in at bar 16 and drops out for a break at bar 48
            levels[64:] += 1.2
            starts = 0.5 + bar * np.arange(bars)
            cues = auto_cue.place_cues(starts, levels, starts[-1] + bar)
            self.assertLessEqual(len(cues), auto_cue.MAX_CUES, bars)
            self.assertEqual((cues[0]["kind"], cues[0]["time"]), ("intro", 0.5))
            self.assertEqual([cue["num"] for cue in cues], list(range(len(cues))))
            self.assertTrue(all(abs((cue["time"] - 0.5) / bar - round((cue["time"] - 0.5) / bar)) < 1e-6 for cue in cues))
            self.assertEqual(len({cue["time"] for cue in cues}), len(cues))


class Sections(unittest.TestCase):
    def test_the_cues_follow_the_bass_and_the_drums(self):
        bars, bar = 120, 4 * 60 / 125
        roles = np.zeros((bars, 3), np.float32)  # [kick, bass, hit] per bar
        roles[:16] = [1.0, 0.0, 1.0]       # a drum intro without bass
        roles[16:48] = [0.3, 1.0, 1.0]     # the groove: bass under the drums
        roles[47] = [0.0, 1.0, 0.0]        # a one-bar fill before the break is not the break
        roles[48:64] = [0.0, 0.0, 0.0]     # a 16-bar break
        roles[64:104] = [0.3, 1.0, 1.0]    # the groove is back
        roles[104:] = [1.0, 0.0, 1.0]      # the bass leaves: a beat to mix out on
        found = {kind: at for at, kind, _ in auto_cue.structure(roles)}
        self.assertEqual(found, {"intro": 0, "bassin": 16, "break": 48, "build": 56, "drop": 64, "outro": 104})
        levels = np.zeros((bars, 16), np.float32)
        levels[16:48] += 1.0
        levels[64:104] += 1.2
        starts = 0.5 + bar * np.arange(bars)
        cues = auto_cue.place_cues(starts, levels, starts[-1] + bar, roles)
        self.assertLessEqual(len(cues), auto_cue.MAX_CUES)
        named = {cue["name"]: round((cue["time"] - 0.5) / bar) for cue in cues}
        self.assertEqual({name: named[name] for name in ("Intro", "Bass In", "Break", "Drop", "Outro")},
                         {"Intro": 0, "Bass In": 16, "Break": 48, "Drop": 64, "Outro": 104})
        self.assertTrue(all(cue["kind"] in ("lift", "down", "phrase") for cue in cues if cue["name"] not in ("Intro", "Bass In", "Break", "Drop", "Outro")))

    def test_irregular_bass_arrival_is_not_rounded_to_a_phrase(self):
        for bar in (16, 17, 19, 22):
            levels = np.zeros((120, 16))
            roles = np.tile([1., 0., 1.], (120, 1))
            levels[bar:48] = 1
            roles[bar:48] = [.3, 1., 1.]
            roles[48:64] = 0
            levels[64:104] = 1.2
            roles[64:104] = [.3, 1., 1.]
            cues = auto_cue.place_cues(np.arange(120), levels, 120, roles)
            self.assertIn(("bassin", bar), [(c["kind"], c["time"]) for c in cues])
            self.assertFalse(any(abs(c["time"] - bar) in (1, 2) for c in cues))

    def test_sustained_lead_entry_with_constant_rhythm(self):
        lead = np.zeros(96)
        lead[24:48] = 2
        cues = auto_cue.place_cues(np.arange(96), np.ones((96, 16)), 96, np.ones((96, 3)), lead)
        self.assertIn(("lead", 24), [(c["kind"], c["time"]) for c in cues])

    def test_pcm_recovers_early_and_late_kicks_ignoring_bar_pickups(self):
        grid = dict(firstBeat=.1, bpm=120., beatsPerBar=4)
        for shift in (-.015, .011):
            samples = np.zeros(32 * 22050, dtype=np.float32)
            for beat in range(64):
                time = .1 + beat * .5 + (shift if beat % 4 else -.02)
                at = round(time * 22050)
                samples[at:at + 440] = .6
            refined = auto_cue.refine_grid(samples, grid, 16)
            self.assertAlmostEqual(refined["firstBeat"], .1 + shift, delta=.0011)
            self.assertEqual(refined["bpm"], 120.)
        for level in (0., .4):
            samples.fill(level)
            self.assertEqual(auto_cue.refine_grid(samples, grid, 16), grid)

    def test_pcm_follows_linear_drift_but_rejects_inconsistent_hits(self):
        grid = dict(firstBeat=.1, bpm=124.99, beatsPerBar=4)
        samples = np.zeros(192 * 22050, dtype=np.float32)
        for stable in (True, False):
            samples.fill(0)
            for beat in range(400):
                time = .1 + beat * 60 / 125 if stable else .1 + beat * 60 / 124.99 + (.012 if beat % 8 < 4 else -.012)
                at = round(time * 22050)
                samples[at:at + 440] = .6
            refined = auto_cue.refine_grid(samples, grid, 100)
            if stable:
                self.assertAlmostEqual(refined["bpm"], 125., delta=.0011)
                self.assertAlmostEqual(refined["firstBeat"], .1, delta=.0011)
            else:
                self.assertEqual(refined, grid)

    def test_unstable_pulse_has_no_straight_grid(self):
        beats = np.cumsum(np.random.default_rng(42).uniform(.35, .65, 320))
        self.assertIsNone(auto_cue.fit_grid(beats, beats[::4]))

    def test_missed_first_kick_is_recovered_but_silence_is_not(self):
        beats = .512 + .5 * np.arange(80)
        grid = auto_cue.fit_grid(beats, beats[3::4])
        spect = np.zeros((2100, 16))
        for frame in range(25, 2100, 25):
            spect[frame:frame + 4] = 4
        self.assertEqual(auto_cue.first_downbeat(grid, beats, spect)["firstBeat"], .5)
        spect[:4] = 4
        self.assertEqual(auto_cue.first_downbeat(grid, beats, spect)["firstBeat"], 0)

    def test_soft_first_kick_survives_a_missing_beat_and_a_louder_groove(self):
        beats = .512 + .5 * np.arange(80)
        grid = auto_cue.fit_grid(beats, beats[::4])
        spect = np.zeros((2100, 128), np.float32)
        for frame in range(25, 2100, 25):
            if frame != 50:
                spect[frame:frame + 5, :8] = 7
        spect[:5, :8] = 3.9
        self.assertEqual(auto_cue.first_downbeat(grid, beats, spect)["firstBeat"], 0)
        spect[:25, :8] = 3.9  # sustained pickup without a transient
        self.assertEqual(auto_cue.first_downbeat(grid, beats, spect)["firstBeat"], .5)
        spect[:25] = 0
        spect[:3, 50:] = 7  # a click with no kick underneath
        self.assertEqual(auto_cue.first_downbeat(grid, beats, spect)["firstBeat"], .5)

    def test_phrase_map_has_no_gaps_and_is_independent_of_the_eight_pad_limit(self):
        starts = .15 + 2 * np.arange(192)
        levels = np.repeat(np.arange(12) % 2, 16)[:, None] * np.ones((192, 16))
        phrases = auto_cue.phrase_map(starts, levels, 384.7)
        self.assertGreater(len(phrases), 8)
        self.assertEqual(phrases[0]["start"], .15)
        self.assertEqual(phrases[-1]["end"], 384.7)
        self.assertEqual(sum(p["bars"] for p in phrases), 192)
        self.assertTrue(all(a["end"] == b["start"] for a, b in zip(phrases, phrases[1:])))
        cues = auto_cue.cues_from_phrases(phrases)
        self.assertEqual([c["num"] for c in cues], list(range(len(cues))))
        self.assertEqual([c["time"] for c in cues], [p["start"] for p in phrases if p["pad"]])

    def test_bass_before_full_drums_and_no_second_beat_in(self):
        roles = np.tile([1., .05, .8], (100, 1))
        roles[30:33] = [.1, .05, .05]
        roles[40] = [.5, .9, .1]
        roles[41:] = [.7, .9, .8]
        levels = np.ones((100, 16))
        levels[40:] += .8
        cues = auto_cue.place_cues(.15 + np.arange(100)*2, levels, 200.15, roles)
        self.assertFalse(any(c["kind"] == "beatin" for c in cues))
        self.assertIn(("bassin", 80.15), [(c["kind"], c["time"]) for c in cues])

    def test_a_track_with_no_sections_leaves_free_pads(self):
        bars, bar = 64, 4 * 60 / 125
        starts = bar * np.arange(bars)
        cues = auto_cue.place_cues(starts, np.ones((bars, 16), np.float32), bars * bar, np.ones((bars, 3), np.float32))
        self.assertEqual((len(cues), cues[0]["kind"]), (1, "intro"))

    def test_repeated_four_bar_passage_is_recognized_in_either_direction(self):
        rng = np.random.default_rng(12)
        bands, roles, lead = rng.random((64, 16)), rng.random((64, 3)), rng.random(64)
        for values in (bands, roles, lead):
            values[40:44] = values[8:12]
        features = auto_cue._pad_features(bands, roles, lead, 2.)
        self.assertTrue(np.isfinite(features).all())
        self.assertEqual(features[8, -2], 0)
        self.assertEqual(features[40, -2], 0)
        self.assertGreater(features[41, -2], 0)

    def test_low_confidence_transition_remains_visible_without_taking_a_pad(self):
        starts = .23 + np.arange(64) * 2.
        bands = np.ones((64, 16))
        bands[32:] += .5
        roles = np.ones((64, 3))
        scores = np.zeros(64)
        scores[32] = (auto_cue.PHRASE_MIN + auto_cue.PAD_MIN) / 2
        with mock.patch.object(auto_cue, "_pad_scores", return_value=scores):
            sections = auto_cue.phrase_map(starts, bands, 128.23, roles, np.zeros(64))
        self.assertIn(64.23, [s["start"] for s in sections])
        self.assertEqual([c["time"] for c in auto_cue.cues_from_phrases(sections)], [.23])

    def test_bass_entry_uses_a_spare_pad_without_displacing_a_stronger_phrase(self):
        starts = np.arange(144) * 2.
        roles = np.tile([1., 0., 1.], (144, 1))
        roles[16:, 1] = 1.
        levels = (np.arange(144) // 16 % 2)[:, None] * np.ones((144, 16))
        scores = np.zeros(144)
        scores[32::16] = .35
        with mock.patch.object(auto_cue, "_pad_scores", return_value=scores):
            sections = auto_cue.phrase_map(starts, levels, 288., roles, np.zeros(144))
            bass = next(s for s in sections if s["kind"] == "bassin")
            self.assertEqual((bass["start"], bass["pad"]), (32., False))
            self.assertEqual([c["time"] for c in auto_cue.cues_from_phrases(sections)],
                             [0., *starts[32::16]])
            scores[128] = 0.
            cues = auto_cue.place_cues(starts, levels, 288., roles, np.zeros(144))
            self.assertIn(("bassin", 32.), [(c["kind"], c["time"]) for c in cues])

    def test_low_confidence_break_and_drop_keep_their_phrase_boundaries(self):
        roles = np.ones((96, 3))
        roles[32:48] = 0.
        levels = np.repeat(roles[:, :1], 16, axis=1)
        with mock.patch.object(auto_cue, "_pad_scores", return_value=np.zeros(96)):
            sections = auto_cue.phrase_map(np.arange(96), levels, 96., roles, np.zeros(96))
        events = [(s["kind"], s["start"], s["pad"]) for s in sections if s["kind"] in ("break", "drop")]
        self.assertEqual(events, [("break", 32., False), ("drop", 48., False)])

    def test_ranker_never_fills_pads_on_constant_audio(self):
        levels = np.ones((96, 16))
        roles = np.ones((96, 3))
        lead = np.zeros(96)
        scores = auto_cue._pad_scores(levels, roles, lead, 2.)
        self.assertTrue(np.isfinite(scores).all())
        cues = auto_cue.place_cues(np.arange(96)*2., levels, 192., roles, lead)
        self.assertEqual([cue["time"] for cue in cues], [0.])

    def test_sequence_uses_adjacent_bars_without_wrapping_track_edges(self):
        rows = np.zeros((96, 111), dtype=np.float32)
        before = auto_cue._sequence_logits(rows)
        rows[0] = 1.
        after = auto_cue._sequence_logits(rows)
        self.assertTrue(np.isfinite(after).all())
        self.assertTrue(np.any(after[1:8] != before[1:8]))
        # The five convolutions see at most 1+2+4+8+16 bars on each side.
        np.testing.assert_allclose(after[32:], before[32:], atol=1e-5)


class RekordboxFile(unittest.TestCase):
    def test_grid_keeps_thousandths_of_bpm(self):
        xml, _, _ = auto_cue.update_rekordbox_xml(None, [{"path": __file__, "bpm": 125.001, "firstBeat": .1}])
        track = ElementTree.fromstring(xml).find("COLLECTION/TRACK")
        self.assertEqual(track.get("AverageBpm"), "125.001")
        self.assertEqual(track.find("TEMPO").get("Bpm"), "125.001")

    def test_a_new_collection_has_grid_cues_bpm_key_genre_and_energy(self):
        xml, updated, added = auto_cue.update_rekordbox_xml(None, [{
            "path": __file__, "size": 10, "title": "Track", "artist": "DJ", "key": "8A", "genre": "Tech House", "energy": 6, "duration": 300,
            "bpm": 124.97, "firstBeat": 0.51,
            "cues": [{"num": 0, "name": "Intro", "time": 0.51, "color": [40, 226, 20]}, {"num": 3, "name": "Drop", "time": 92.3, "color": [230, 40, 40]}]}])
        self.assertEqual((updated, added), (0, 1))
        root = ElementTree.fromstring(xml)
        self.assertEqual(root.find("PLAYLISTS/NODE").get("Name"), "ROOT")
        track = root.find("COLLECTION/TRACK")
        self.assertTrue(track.get("Location").startswith("file://localhost/"))
        self.assertNotIn("\\", track.get("Location"))
        self.assertEqual((track.get("AverageBpm"), track.get("Tonality"), track.get("Genre"), track.get("Comments")), ("124.97", "Am", "Tech House", "8A - Energy 6"))  # Rekordbox keeps the key as a note
        self.assertEqual((track.find("TEMPO").get("Bpm"), track.find("TEMPO").get("Inizio")), ("124.97", "0.510"))
        marks = track.findall("POSITION_MARK")
        self.assertEqual([mark.get("Num") for mark in marks], ["0", "-1", "3", "-1"])  # each hot cue has a memory cue at the same place
        self.assertEqual((marks[2].get("Red"), marks[2].get("Start"), marks[2].get("Name")), ("230", "92.300", "Drop"))
        no_memory, _, _ = auto_cue.update_rekordbox_xml(None, [{"path": __file__, "bpm": 120, "firstBeat": 0, "cues": [{"num": 0, "time": 1}]}], memory_cues=False)
        self.assertNotIn('Num="-1"', no_memory.decode())

    def test_a_collection_rekordbox_exported_is_updated_in_place(self):
        exported = ('<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="3">'
                    '<TRACK TrackID="1" Name="By path" Location="file://localhost/C:/Music/My%20Track.mp3" Size="111" Comments="7A - Energy 5 - from the shop">'
                    '<TEMPO Inizio="0.025" Bpm="125.00" Metro="4/4" Battito="1"/>'
                    '<POSITION_MARK Name="" Type="0" Start="10.0" Num="0"/><POSITION_MARK Name="mine" Type="0" Start="20.0" Num="-1"/></TRACK>'
                    '<TRACK TrackID="2" Name="Copy" Location="file://localhost/D:/USB/copy.wav" Size="222"/>'
                    '<TRACK TrackID="7" Name="Other" Location="file://localhost/D:/USB/other.wav" Size="333"><POSITION_MARK Type="0" Start="5" Num="1"/></TRACK>'
                    '</COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="1"/></PLAYLISTS></DJ_PLAYLISTS>').encode()
        ours = [{"path": r"C:\Music\my track.mp3", "size": 999, "key": "8A", "energy": 6, "genre": "Techno", "bpm": 126, "firstBeat": 0.3,
                 "cues": [{"num": 0, "name": "Intro", "time": 0.5, "color": [40, 226, 20]}, {"num": 3, "name": "Drop", "time": 61.9}]},
                {"path": r"E:\Prepared\Techno\song.wav", "size": 222, "cues": [{"num": 0, "name": "Intro", "time": 1.2}]},
                {"path": r"E:\New\fresh.wav", "size": 444, "bpm": 122, "key": "5A"}]
        merged, updated, added = auto_cue.update_rekordbox_xml(exported, ours, memory_cues=False)
        self.assertEqual((updated, added), (2, 1))
        root = ElementTree.fromstring(merged)
        tracks = {node.get("TrackID"): node for node in root.iter("TRACK")}
        first = [(mark.get("Num"), mark.get("Start")) for mark in tracks["1"].findall("POSITION_MARK")]
        self.assertEqual(first, [("-1", "20.0"), ("0", "0.500"), ("3", "61.900")])  # the old hot cue is replaced, the DJ's memory cue stays
        self.assertEqual(tracks["1"].find("TEMPO").get("Bpm"), "125.00")              # Rekordbox's own grid is left alone
        self.assertEqual((tracks["1"].get("Tonality"), tracks["1"].get("Genre"), tracks["1"].get("Comments")), ("Am", "Techno", "8A - Energy 6 - from the shop"))
        self.assertEqual([mark.get("Start") for mark in tracks["2"].findall("POSITION_MARK")], ["1.200"])  # found by size and format
        self.assertEqual([mark.get("Start") for mark in tracks["7"].findall("POSITION_MARK")], ["5"])      # not ours: untouched
        self.assertEqual((tracks["8"].get("AverageBpm"), tracks["8"].get("Tonality")), ("122.00", "Cm"))     # a new track is added
        self.assertEqual(root.find("COLLECTION").get("Entries"), "4")
        self.assertEqual(root.find("PLAYLISTS/NODE").get("Count"), "1")                                    # playlists stay
        with self.assertRaises(ValueError):
            auto_cue.update_rekordbox_xml(b"<other/>", ours)

    def test_the_program_writes_it_for_real_files_only(self):
        import server
        with tempfile.TemporaryDirectory() as folder:
            audio = Path(folder) / "song.wav"
            with wave.open(str(audio), "wb") as writer:
                writer.setnchannels(1), writer.setsampwidth(2), writer.setframerate(22050), writer.writeframes(b"\0\0" * 2205)
            with mock.patch.object(server.DJ_BASE, "get_path", return_value=""), mock.patch.object(server, "default_data_directory", return_value=Path(folder)),                     mock.patch.object(server.subprocess, "Popen"):
                saved = server.rekordbox_sync("", [{"path": str(audio), "bpm": 125, "firstBeat": 0.2, "cues": [{"num": 0, "name": "Intro", "time": 0.2}]}])
                self.assertEqual((saved["added"], saved["created"]), (1, True))
                again = server.rekordbox_sync("", [{"path": str(audio), "bpm": 125, "key": "8A"}])  # the same file is updated, not doubled
                self.assertEqual((again["updated"], again["added"], again["created"]), (1, 0, False))
                chosen = Path(folder) / "collection.xml"
                chosen.write_bytes(Path(saved["path"]).read_bytes())
                into = server.rekordbox_sync(str(chosen), [{"path": str(audio), "genre": "House"}])
                self.assertEqual((into["path"], into["updated"]), (str(chosen.resolve()), 1))
                self.assertTrue((Path(folder) / "collection.xml.bak").is_file())  # the state before is kept
                for bad in ([{"path": str(audio), "bpm": "nan", "firstBeat": 0}],
                            [{"path": str(audio), "bpm": 125, "firstBeat": 0, "cues": [{"num": 9, "time": 1}]}],
                            [{"path": __file__}],  # not an audio file
                            []):
                    with self.assertRaises((ValueError, OSError)):
                        server.rekordbox_sync("", bad)


@unittest.skipUnless((auto_cue.model_directory() / "beat_this.onnx").is_file(), "the Beat This! model is not in ai-models/beat-this")
class WholeChain(unittest.TestCase):
    def test_a_made_up_club_track(self):
        from analysis.local_audio import LocalAudioAnalyzer
        analyzer = LocalAudioAnalyzer(Path(__file__).resolve().parent.parent, tempfile.gettempdir())
        ort = analyzer._load_onnxruntime()
        options = ort.SessionOptions()
        options.log_severity_level = 3
        session = ort.InferenceSession(str(auto_cue.model_directory() / "beat_this.onnx"), options, providers=["CPUExecutionProvider"])
        result = auto_cue.analyze(session, synthetic_track())
        self.assertAlmostEqual(result["bpm"], 128.0, delta=0.1)
        bar = 4 * 60 / 128
        times = [cue["time"] for cue in result["cues"]]
        self.assertLessEqual(len(times), 8)
        self.assertAlmostEqual(times[0], 0.5, delta=0.05)  # A: the first beat of the track
        for change in (32, 64, 80, 112):  # kick in, break, drop, outro: each gets a cue on its bar line
            self.assertTrue(any(abs(time - (0.5 + change * bar)) < 0.1 for time in times), (change, times))


if __name__ == "__main__":
    unittest.main()
