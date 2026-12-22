import math
import http.client
import io
import json
import struct
import subprocess
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from unittest import mock

from analysis.audio_decoder import AudioDecodeCancelled, AudioDecodeError, decode_audio_file, ffmpeg_executable
try:
    import _oa_env  # noqa: F401  (a private account folder for these tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server


class AudioDecoderTests(unittest.TestCase):
    def test_cancel_event_terminates_running_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            source = Path(temporary_directory) / "source.mp3"
            source.write_bytes(b"audio")
            output = Path(temporary_directory) / "decoded.wav"
            cancel_event = threading.Event()

            class BlockingProcess:
                returncode = None
                terminated = False

                def communicate(self, timeout=None):
                    if timeout == .1:
                        cancel_event.set()
                        raise subprocess.TimeoutExpired("ffmpeg", timeout)
                    self.returncode = -1
                    return "", ""

                def poll(self):
                    return self.returncode

                def terminate(self):
                    self.terminated = True

                def kill(self):
                    self.returncode = -9

            process = BlockingProcess()
            with mock.patch("analysis.audio_decoder.ffmpeg_executable", return_value="ffmpeg"), mock.patch(
                "analysis.audio_decoder.subprocess.Popen", return_value=process
            ):
                with self.assertRaises(AudioDecodeCancelled):
                    decode_audio_file(source, output, cancel_event=cancel_event)

            self.assertTrue(process.terminated)
            self.assertFalse(output.exists())

    def test_ffmpeg_runs_without_opening_a_console_window(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            source = root / "source.mp3"
            source.write_bytes(b"audio")
            output = root / "decoded.wav"
            with wave.open(str(output), "wb") as decoded:
                decoded.setnchannels(1)
                decoded.setsampwidth(2)
                decoded.setframerate(22050)
                decoded.writeframes(b"\x00\x00")

            with mock.patch("analysis.audio_decoder.ffmpeg_executable", return_value="ffmpeg"), mock.patch(
                "analysis.audio_decoder.subprocess.run",
                return_value=subprocess.CompletedProcess([], 0, "", ""),
            ) as run:
                decode_audio_file(source, output, sample_rate=22050, channels=1)

            self.assertEqual(run.call_args.kwargs["creationflags"], getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def test_locally_decodes_all_requested_formats(self):
        try:
            ffmpeg = ffmpeg_executable()
        except AudioDecodeError as error:
            self.skipTest(str(error))

        with tempfile.TemporaryDirectory() as temporary_directory:
            root = Path(temporary_directory)
            source = root / "tone.wav"
            with wave.open(str(source), "wb") as output:
                output.setnchannels(1)
                output.setsampwidth(2)
                output.setframerate(22050)
                samples = b"".join(
                    struct.pack("<h", round(math.sin(2 * math.pi * 440 * frame / 22050) * 16000))
                    for frame in range(22050)
                )
                output.writeframes(samples)

            encoders = {
                "mp3": ["-c:a", "libmp3lame", "-q:a", "4"],
                "ogg": ["-c:a", "libvorbis", "-q:a", "3"],
                "flac": ["-c:a", "flac"],
                "wav": ["-c:a", "pcm_s16le"],
                "aiff": ["-c:a", "pcm_s16be"],
                "aif": ["-c:a", "pcm_s16be"],
            }
            for extension, codec in encoders.items():
                if extension == "wav":
                    encoded_path = source
                else:
                    encoded_path = root / ("tone." + extension)
                    encoded = subprocess.run(
                        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source), *codec, str(encoded_path)],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    if encoded.returncode != 0:
                        self.skipTest("FFmpeg build does not include the " + extension + " encoder.")

                decoded_path = root / ("decoded-" + extension + ".wav")
                decode_audio_file(encoded_path, decoded_path, sample_rate=11025, channels=1, threads=1)
                with wave.open(str(decoded_path), "rb") as decoded:
                    self.assertEqual(decoded.getnchannels(), 1, extension)
                    self.assertEqual(decoded.getsampwidth(), 2, extension)
                    self.assertEqual(decoded.getframerate(), 11025, extension)
                    self.assertGreater(decoded.getnframes(), 10000, extension)

    def test_rejects_unsupported_pcm_shape(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            source = Path(temporary_directory) / "source.wav"
            source.write_bytes(b"not audio")
            with self.assertRaises(AudioDecodeError):
                decode_audio_file(source, source.with_name("decoded.wav"), sample_rate=8000)

    def test_loopback_decode_endpoint_returns_local_pcm_without_saving_source(self):
        try:
            ffmpeg_executable()
        except AudioDecodeError as error:
            self.skipTest(str(error))

        with tempfile.TemporaryDirectory() as temporary_directory:
            source = Path(temporary_directory) / "synthetic.wav"
            with wave.open(str(source), "wb") as output:
                output.setnchannels(1)
                output.setsampwidth(2)
                output.setframerate(22050)
                output.writeframes(b"\x10\x00" * 22050)

            local_server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
            thread = threading.Thread(target=local_server.serve_forever, daemon=True)
            thread.start()
            connection = http.client.HTTPConnection("127.0.0.1", local_server.server_address[1], timeout=15)
            try:
                port = local_server.server_address[1]
                with mock.patch.object(app_server, "get_processor_counts", return_value={
                    "physical_cores": 10,
                    "logical_processors": 16,
                    "physical_cores_detected": True,
                }), mock.patch.object(app_server, "decode_audio_file", wraps=decode_audio_file) as decoder:
                    connection.request(
                        "POST",
                        "/api/audio/decode?sample_rate=11025&channels=1",
                        body=source.read_bytes(),
                        headers={
                            "Origin": "http://127.0.0.1:" + str(port),
                            "Content-Type": "audio/wav",
                            "X-Audio-Threads": "16",
                        },
                    )
                    response = connection.getresponse()
                    decoded = response.read()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(decoder.call_args.args[4], 16)
                    self.assertEqual(response.getheader("Content-Type"), "audio/wav")
                    self.assertEqual(response.getheader("Cross-Origin-Opener-Policy"), "same-origin")
                    self.assertEqual(response.getheader("Cross-Origin-Embedder-Policy"), "require-corp")
                    with wave.open(io.BytesIO(decoded), "rb") as audio:
                        self.assertEqual(audio.getframerate(), 11025)
                        self.assertEqual(audio.getnchannels(), 1)
                        self.assertGreater(audio.getnframes(), 10000)
            finally:
                connection.close()
                local_server.shutdown()
                thread.join(timeout=3)
                local_server.server_close()

    def test_decode_cancel_endpoint_interrupts_active_decoder(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            source = Path(temporary_directory) / "synthetic.wav"
            with wave.open(str(source), "wb") as output:
                output.setnchannels(1)
                output.setsampwidth(2)
                output.setframerate(22050)
                output.writeframes(b"\x10\x00" * 100)

            local_server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
            server_thread = threading.Thread(target=local_server.serve_forever, daemon=True)
            server_thread.start()
            port = local_server.server_address[1]
            started = threading.Event()
            first_response = {}

            def stalled_decode(_source, _output, *_args, cancel_event=None, **_kwargs):
                started.set()
                if not cancel_event.wait(3):
                    raise AssertionError("Decode cancellation was not received.")
                raise AudioDecodeCancelled("cancelled")

            def run_decode_request():
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    connection.request(
                        "POST",
                        "/api/audio/decode?sample_rate=11025&channels=1",
                        body=source.read_bytes(),
                        headers={
                            "Origin": "http://127.0.0.1:" + str(port),
                            "Content-Type": "audio/wav",
                            "X-Audio-Threads": "1",
                            "X-Audio-Decode-Job-ID": "cancel-test-1",
                        },
                    )
                    response = connection.getresponse()
                    first_response["status"] = response.status
                    first_response["body"] = response.read()
                finally:
                    connection.close()

            try:
                with mock.patch.object(app_server, "decode_audio_file", side_effect=stalled_decode):
                    request_thread = threading.Thread(target=run_decode_request)
                    request_thread.start()
                    self.assertTrue(started.wait(3))
                    cancel_connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    try:
                        cancel_connection.request(
                            "POST",
                            app_server.AUDIO_DECODE_CANCEL_ENDPOINT,
                            body=b'{"job_id":"cancel-test-1"}',
                            headers={
                                "Origin": "http://127.0.0.1:" + str(port),
                                "Content-Type": "application/json",
                            },
                        )
                        cancel_response = cancel_connection.getresponse()
                        self.assertEqual(cancel_response.status, 200)
                        self.assertTrue(json.loads(cancel_response.read())["cancelled"])
                    finally:
                        cancel_connection.close()
                    request_thread.join(timeout=5)
                    self.assertFalse(request_thread.is_alive())
                    self.assertEqual(first_response["status"], 409)
            finally:
                local_server.shutdown()
                server_thread.join(timeout=3)
                local_server.server_close()


if __name__ == "__main__":
    unittest.main()
