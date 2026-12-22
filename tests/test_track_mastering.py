import http.client
import json
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from urllib.parse import quote

import numpy as np

try:
    import _oa_env  # noqa: F401  (test settings before the server is imported)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server  # noqa: E402
from analysis.audio_decoder import ffmpeg_executable  # noqa: E402
from analysis.track_mastering import decode, master_file, repair_clipping, tuning_offset  # noqa: E402

RATE = 44100


def tone(seconds=20.0, cents=0.0, drive=1.0):
    t = np.arange(int(RATE * seconds)) / RATE
    base = 440 * 2 ** (cents / 1200)
    signal = sum(np.sin(2 * np.pi * base * k * t) / k for k in (0.5, 1, 1.5, 2)) * 0.45 * drive
    return np.stack([signal, signal], axis=1).astype(np.float32)


def write_wav(path, audio):
    with wave.open(str(path), "wb") as file:
        file.setnchannels(2)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


class TrackMasteringTests(unittest.TestCase):
    def test_clipped_peaks_are_rebuilt_closer_to_the_original(self):
        clean = tone(2.0, drive=1.3)          # peaks about 2.3 dB above full scale, like a hot club master
        clipped = np.clip(clean, -1, 1)
        repaired = clipped.copy()
        self.assertGreater(repair_clipping(repaired), 1000)
        hot = np.abs(clean) > 1
        self.assertLess(np.abs(repaired - clean)[hot].mean(), np.abs(clipped - clean)[hot].mean() * 0.6)

    def test_a_clean_quiet_track_has_no_clips(self):
        self.assertEqual(repair_clipping(tone(2.0) * 0.3), 0)

    def test_tuning_offset_is_found_in_cents(self):
        offset, reliable = tuning_offset(tone(20.0, cents=20.0), RATE)
        self.assertAlmostEqual(offset, 20.0, delta=3.0)
        self.assertTrue(reliable)
        self.assertAlmostEqual(tuning_offset(tone(20.0), RATE)[0], 0.0, delta=3.0)

    def test_noise_has_no_trustworthy_tuning(self):
        noise = np.random.default_rng(1).normal(0, 0.2, (RATE * 20, 2)).astype(np.float32)
        self.assertFalse(tuning_offset(noise, RATE)[1])  # drums and noise must never trigger a pitch shift

    def test_quiet_mp3_is_lifted_and_measured_after_encoding(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "quiet.wav", Path(folder) / "out.mp3"
            write_wav(source, tone(4, drive=0.06))
            report = master_file(source, output, "mp3", -11)
            _, measured = decode(ffmpeg_executable(), output, RATE, 60)
            self.assertLess(report["lufs_before"], -20)
            self.assertEqual(report["lufs_after"], measured)
            self.assertAlmostEqual(measured, -11, delta=0.3)
            self.assertLessEqual(report["true_peak"], -1.4)
            self.assertGreater(report["eq"]["gain"], 10)
            self.assertAlmostEqual(report["eq"]["delta"][report["eq"]["hz"].index(500)], 0, delta=0.4)

    def test_silence_has_no_invented_eq_or_gain(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "silent.wav", Path(folder) / "out.wav"
            write_wav(source, np.zeros((RATE * 2, 2)))
            report = master_file(source, output, "wav")
            self.assertTrue(all(value is None for value in report["eq"]["delta"]))
            self.assertEqual(report["eq"]["gain"], 0)
            self.assertFalse(any(report["wave"]["after"]["peak"]))

    def test_master_file_hits_the_target_and_keeps_the_length(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "loud.wav", Path(folder) / "out.wav"
            write_wav(source, tone(30.0, cents=25.0, drive=1.3))
            report = master_file(source, output, "wav", -12.0, fix_pitch=True)
            self.assertGreater(report["clips"], 0)
            self.assertTrue(report["pitch_fixed"])
            self.assertAlmostEqual(report["lufs_after"], -12.0, delta=1.0)
            view = report["wave"]
            self.assertEqual(len(view["after"]["peak"]), 800)
            self.assertEqual(len(view["before"]["low"]), 800)
            self.assertGreater(sum(view["clips"]), 0)             # the repaired peaks are marked on the "before" wave
            self.assertLessEqual(max(view["after"]["peak"]), 10 ** (-1 / 20) + 1e-3)
            with wave.open(str(source)) as before, wave.open(str(output)) as after:
                self.assertEqual(before.getnframes(), after.getnframes())  # cue points stay where they were


    def test_pitch_correction_keeps_every_hit_on_the_beat(self):
        audio = tone(20.0, cents=25.0) * 0.1
        for second in range(2, 19):
            audio[second * RATE: second * RATE + 40] += (np.hanning(40) * 0.9)[:, None]
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "detuned.wav", Path(folder) / "out.wav"
            write_wav(source, audio)
            self.assertTrue(master_file(source, output, "wav", -14.0, fix_pitch=True)["pitch_fixed"])
            result, _ = decode(ffmpeg_executable(), output, RATE, 120)
        for second in (3, 9, 15):
            window = np.abs(result[second * RATE - RATE // 10: second * RATE + RATE // 10, 0])
            self.assertLess(abs(int(np.argmax(window)) - RATE // 10 - 20) / RATE * 1000, 2.0)  # a beat grid needs the hit within 2 ms


class MasterHttpTests(unittest.TestCase):
    def test_analyze_then_replace_only_same_unchanged_source(self):
        server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "audio.wav"
            write_wav(source, tone(4, drive=1.4))
            original = source.read_bytes()
            port = server.server_address[1]
            headers = {"Origin": f"http://127.0.0.1:{port}", "X-Audio-Extension": "wav",
                       "X-Import-Token": app_server.register_desktop_import_file(source)}

            def post(query, status=200):
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
                try:
                    connection.request("POST", "/api/audio/master?" + query, body=b"", headers=headers)
                    response = connection.getresponse()
                    data = json.loads(response.read())
                    self.assertEqual(response.status, status, data.get("error"))
                    return data
                finally:
                    connection.close()

            analysis = post("mode=analyze&output_dir=ignored")
            self.assertNotIn("after", analysis["report"]["wave"])
            self.assertGreater(analysis["report"]["clips"], 0)
            self.assertEqual(source.read_bytes(), original)
            post("replace=1", 422)
            headers["X-Master-Digest"] = analysis["digest"]
            post("replace=1&format=mp3", 422)
            source.write_bytes(b"changed")
            post("replace=1", 422)
            self.assertEqual(source.read_bytes(), b"changed")
            source.write_bytes(original)
            preview = post("mode=preview")
            self.assertEqual(source.read_bytes(), original)
            self.assertIn("after", preview["report"]["wave"])
            token = preview["after"]["token"]
            rendered = app_server.resolve_desktop_import_file(token).read_bytes()
            headers["X-Master-Preview"] = token
            from unittest.mock import patch
            with patch.object(app_server, "master_file", side_effect=AssertionError("rendered twice")):
                saved = post("replace=1&preview=1")
            self.assertEqual(source.read_bytes(), rendered)
            app_server._release_master_preview(token)
            before = saved["before"]["token"]
            archived = app_server.resolve_desktop_import_file(before)
            self.assertEqual(archived.read_bytes(), original)
            self.assertEqual(app_server.resolve_desktop_import_file(saved["after"]["token"]), source)
            headers["X-Import-Token"] = before
            del headers["X-Audio-Extension"]
            post("mode=release")
            self.assertFalse(archived.exists())
            self.assertEqual(source.stat().st_size, saved["size"])
            self.assertNotEqual(source.read_bytes(), original)
            self.assertEqual(list(Path(folder).iterdir()), [source])
            with wave.open(str(source)) as result:
                self.assertEqual(result.getnframes(), 4 * RATE)

    def test_endpoint_saves_into_the_chosen_folder_and_reports(self):
        server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / "in.wav"
                write_wav(source, tone(5.0))
                port = server.server_address[1]
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
                query = "format=mp3&target=-11&name=My%20Track.wav&output_dir=" + quote(folder, safe="")
                connection.request("POST", "/api/audio/master?" + query, body=source.read_bytes(),
                                   headers={"X-Audio-Extension": "wav", "Origin": "http://127.0.0.1:%d" % port})
                response = connection.getresponse()
                answer = json.loads(response.read())
                self.assertEqual(response.status, 200, answer)
                self.assertEqual(answer["saved"], "My Track.mp3")
                self.assertTrue((Path(folder) / "My Track.mp3").is_file())
                self.assertIn("lufs_after", answer["report"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
