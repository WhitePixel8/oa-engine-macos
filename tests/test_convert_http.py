"""The converter endpoint with any input: a WhatsApp-style "Song.mp3.mpeg" becomes WAV or MP3."""
import http.client
import json
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

try:
    import _oa_env  # noqa: F401
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server
from analysis.audio_decoder import ffmpeg_executable


class ConvertHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.source = Path(cls.directory.name, "Around - MOTT, Eladr Stuff Remix.mp3.mpeg")
        subprocess.run([ffmpeg_executable(), "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3", str(cls.source)], check=True)
        cls.server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.directory.cleanup()

    def post(self, query):
        port = self.server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            connection.request("POST", "/api/audio/convert?" + query, body=self.source.read_bytes(),
                               headers={"X-Audio-Extension": "mpeg", "Origin": "http://127.0.0.1:%d" % port})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_mpeg_to_wav(self):
        status, body = self.post("bits=24&rate=0&format=wav")
        self.assertEqual(status, 200)
        self.assertEqual(body[:4], b"RIFF")

    def test_mpeg_to_mp3_without_recoding_keeps_the_stream(self):
        status, body = self.post("bits=24&format=mp3&mp3=copy&source_mp3=1")
        self.assertEqual(status, 200)
        self.assertTrue(body[:3] == b"ID3" or body[0] == 0xFF)
        self.assertLess(abs(len(body) - self.source.stat().st_size), 4096)

    def test_mpeg_to_mp3_320(self):
        status, body = self.post("bits=24&format=mp3&mp3=320")
        self.assertEqual(status, 200)
        self.assertGreater(len(body), self.source.stat().st_size)

    def test_spectral_recovery_fills_the_missing_top(self):
        import numpy as np
        from analysis.spectral_recover import detect_cutoff
        lowpassed = Path(self.directory.name, "dull.mp3")
        subprocess.run([ffmpeg_executable(), "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anoisesrc=d=15:c=pink:r=44100", "-af", "lowpass=f=14000:p=2,lowpass=f=14000:p=2",
                        "-c:a", "libmp3lame", "-b:a", "128k", str(lowpassed)], check=True)
        cutoff, _ = detect_cutoff(ffmpeg_executable(), lowpassed)
        self.assertIsNotNone(cutoff)
        self.assertLess(cutoff, 19500)
        out = Path(self.directory.name, "restored.wav")
        from analysis.audio_converter import convert_audio_file
        info = {}
        convert_audio_file(lowpassed, out, ".wav", 24, restore="medium", info=info)
        self.assertAlmostEqual(info["cutoff"], cutoff)
        self.assertEqual(detect_cutoff(ffmpeg_executable(), out)[0] is None or detect_cutoff(ffmpeg_executable(), out)[0] > cutoff + 500, True)
        self.assertTrue(np.isfinite(out.stat().st_size))

    def test_stft_roundtrip_is_exact(self):
        import numpy as np
        from analysis import ai_restore
        signal = (np.random.RandomState(0).randn(2, 44100) * 0.1).astype(np.float32)
        self.assertLess(float(np.abs(ai_restore.istft(ai_restore.stft(signal), signal.shape[1]) - signal).max()), 1e-5)

    def test_ai_restore_end_to_end_when_the_model_is_installed(self):
        from analysis import ai_restore
        if not ai_restore.is_available():
            self.skipTest("ai-models/apollo or onnxruntime is not available")
        from analysis.audio_converter import convert_audio_file
        out = Path(self.directory.name, "ai.wav")
        info = {}
        convert_audio_file(self.source, out, ".wav", 24, restore="ai", info=info)
        self.assertTrue(info["ai"])
        self.assertEqual(out.read_bytes()[:4], b"RIFF")

    def post_analysis(self, endpoint, query="", body=None):
        port = self.server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
        try:
            connection.request("POST", endpoint + "?" + query, body=self.source.read_bytes() if body is None else body,
                               headers={"X-Audio-Extension": "mpeg", "Origin": "http://127.0.0.1:%d" % port})
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_spectrogram_endpoint_shows_the_tone(self):
        import base64
        import numpy as np
        status, data = self.post_analysis("/api/audio/spectrum", "fft=2048&columns=200&channel=left")
        self.assertEqual(status, 200)
        image = np.frombuffer(base64.b64decode(data["data"]), np.uint8).reshape(data["bins"], data["columns"])
        loudest = int(image.mean(axis=1).argmax())
        self.assertAlmostEqual(loudest * data["rate"] / data["fft"], 440, delta=60)  # the test file is a 440 Hz sine

    def test_quality_endpoint_reads_the_mp3(self):
        status, data = self.post_analysis("/api/audio/quality")
        self.assertEqual(status, 200)
        self.assertEqual(data["codec"], "mp3")
        self.assertIn(data["verdict"], {"lossy", "lossy_full"})

    def test_bad_channel_is_refused(self):
        self.assertEqual(self.post_analysis("/api/audio/spectrum", "channel=up", body=b"")[0], 415)  # refused before any upload: no body, so no connection reset

    def test_unknown_output_format_is_refused(self):
        self.assertEqual(self.post("bits=24&format=ogg")[0], 415)

    def test_the_result_name_keeps_the_title_but_never_a_dangerous_extension_or_device_name(self):
        safe = app_server._safe_output_name
        self.assertEqual(safe("Around - MOTT.mp3.mpeg", ".wav"), "Around - MOTT.wav")
        self.assertEqual(safe("run.bat", ".mp3"), "run.mp3")
        self.assertEqual(safe("..\\..\\evil.lnk", ".aiff"), "evil.aiff")
        self.assertEqual(safe("a:hidden.txt", ".flac"), "hidden.flac")
        for odd in (".mp3", "CON.wav", "", "...", "NUL"):
            self.assertEqual(safe(odd, ".wav"), "converted.wav", odd)

    def test_results_cannot_be_saved_into_the_system_or_the_program_folder(self):
        from pathlib import Path
        self.assertTrue(app_server._forbidden_output_folder(Path(app_server.APP_ROOT)))
        windows = __import__("os").environ.get("SystemRoot")
        if windows:
            self.assertTrue(app_server._forbidden_output_folder(Path(windows) / "System32"))
        self.assertFalse(app_server._forbidden_output_folder(Path(self.directory.name)))

    def test_static_files_refuse_a_foreign_host_and_never_list_folders(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        connection.request("GET", "/vendor/")
        listing = connection.getresponse()
        listing.read()
        self.assertEqual(listing.status, 404)
        connection.request("GET", "/index.html", headers={"Host": "evil.example:80"})
        rebound = connection.getresponse()
        rebound.read()
        self.assertEqual(rebound.status, 403)


if __name__ == "__main__":
    unittest.main()
