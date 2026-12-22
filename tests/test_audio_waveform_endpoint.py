import http.client
import json
import threading
import unittest
from unittest import mock

try:
    import _oa_env  # noqa: F401  (a private account folder for these tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server


class AudioWaveformEndpointTests(unittest.TestCase):
    def test_loopback_waveform_endpoint_returns_local_peak_data(self):
        local_server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        thread = threading.Thread(target=local_server.serve_forever, daemon=True)
        thread.start()
        port = local_server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        peaks = {"waveform": [0.1, 0.8, 0.2], "duration": 180.0}
        try:
            with mock.patch.object(app_server, "generate_waveform_peaks", return_value=peaks) as generator:
                connection.request(
                    "POST",
                    app_server.AUDIO_WAVEFORM_ENDPOINT,
                    body=b"audio-bytes",
                    headers={
                        "Origin": "http://127.0.0.1:" + str(port),
                        "Content-Type": "audio/mpeg",
                        "X-Audio-Extension": "mp3",
                    },
                )
                response = connection.getresponse()
                result = json.loads(response.read())

            self.assertEqual(response.status, 200)
            self.assertEqual(result, peaks)
            source_path = generator.call_args.args[0]
            self.assertFalse(source_path.exists())
        finally:
            connection.close()
            local_server.shutdown()
            thread.join(timeout=3)
            local_server.server_close()

    def test_waveform_endpoint_rejects_unknown_extensions(self):
        local_server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        thread = threading.Thread(target=local_server.serve_forever, daemon=True)
        thread.start()
        port = local_server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            connection.request(
                "POST",
                app_server.AUDIO_WAVEFORM_ENDPOINT,
                body=b"audio-bytes",
                headers={
                    "Origin": "http://127.0.0.1:" + str(port),
                    "Content-Type": "audio/aiff",
                    "X-Audio-Extension": "aiff",
                },
            )
            response = connection.getresponse()
            response.read()
            self.assertEqual(response.status, 415)
        finally:
            connection.close()
            local_server.shutdown()
            thread.join(timeout=3)
            local_server.server_close()


if __name__ == "__main__":
    unittest.main()
