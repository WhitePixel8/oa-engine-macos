"""Replacing originals from the converter: files picked in the desktop app are converted from disk and replaced in their own folder."""
import http.client
import json
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.parse import quote

try:
    import _oa_env  # noqa: F401
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server
from analysis.audio_decoder import ffmpeg_executable


def make_flac(path: Path, frequency: int) -> None:
    subprocess.run([ffmpeg_executable(), "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"sine=frequency={frequency}:duration=2",
                    "-ar", "44100", "-sample_fmt", "s16", "-c:a", "flac", str(path)], check=True)


class ConvertReplaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.recycled = []
        cls.original_recycle = app_server.move_to_recycle_bin
        app_server.move_to_recycle_bin = lambda path: (cls.recycled.append(Path(path)), Path(path).unlink(), True)[-1]

    @classmethod
    def tearDownClass(cls):
        app_server.move_to_recycle_bin = cls.original_recycle
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)

    def tearDown(self):
        self.directory.cleanup()

    def post(self, query, body=b""):
        port = self.server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        try:
            connection.request("POST", "/api/audio/convert?" + query, body=body, headers={"Origin": "http://127.0.0.1:%d" % port})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_same_name_in_two_folders_is_replaced_in_each_folder(self):
        first, second = self.root / "A" / "Track.flac", self.root / "B" / "Track.flac"
        for path, frequency in ((first, 440), (second, 880)):
            path.parent.mkdir()
            make_flac(path, frequency)
        for path in (first, second):
            token = app_server.register_desktop_import_file(path)
            status, body = self.post(f"source={token}&replace_source=1&format=wav&bits=24&rate=0&dither=tpdf")
            self.assertEqual(status, 200, body)
            answer = json.loads(body)
            produced = path.with_suffix(".wav")
            self.assertEqual(answer["saved"], "Track.wav")
            self.assertEqual(Path(answer["sourcePath"]).resolve(), produced.resolve())
            self.assertTrue(produced.is_file(), "the WAV is written next to its own original")
            self.assertFalse(path.exists(), "the FLAC original is gone (Recycle Bin)")
            header = produced.read_bytes()[:44]
            self.assertEqual(header[:4], b"RIFF")
            self.assertEqual(int.from_bytes(header[34:36], "little"), 24, "24-bit as chosen")
            self.assertTrue(answer["token"], "a fresh token for the new file")
        self.assertEqual(len(self.recycled), 2)

    def test_same_format_is_swapped_in_place(self):
        path = self.root / "Song.flac"
        make_flac(path, 440)
        token = app_server.register_desktop_import_file(path)
        status, body = self.post(f"source={token}&replace_source=1&format=flac&bits=24&rate=48000&dither=tpdf")
        self.assertEqual(status, 200, body)
        self.assertTrue(path.is_file())
        self.assertEqual([p.name for p in self.root.iterdir()], ["Song.flac"], "no staged leftovers next to the file")

    def test_a_different_file_with_the_target_name_is_never_overwritten(self):
        path, blocker = self.root / "Song.flac", self.root / "Song.wav"
        make_flac(path, 440)
        blocker.write_bytes(b"keep me")
        token = app_server.register_desktop_import_file(path)
        status, body = self.post(f"source={token}&replace_source=1&format=wav&bits=24&rate=0")
        self.assertEqual(status, 409, body)
        self.assertEqual(blocker.read_bytes(), b"keep me")
        self.assertTrue(path.is_file(), "the original stays when the result cannot take its place")

    def test_desktop_file_into_an_output_folder(self):
        path, output = self.root / "Song.flac", self.root / "out"
        output.mkdir()
        make_flac(path, 440)
        token = app_server.register_desktop_import_file(path)
        status, body = self.post(f"source={token}&format=wav&bits=16&rate=0&dither=soft&output_dir={quote(str(output), safe='')}&name=Song.wav")
        self.assertEqual(status, 200, body)
        self.assertTrue((output / "Song.wav").is_file())
        self.assertTrue(path.is_file(), "without replace the original stays")

    def test_replace_without_a_known_file_is_refused(self):
        status, body = self.post("replace_source=1&format=wav&bits=24", body=b"x" * 64)
        self.assertEqual(status, 400, body)


if __name__ == "__main__":
    unittest.main()
