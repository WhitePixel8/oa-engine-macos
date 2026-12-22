import http.client
import json
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

try:
    import _oa_env  # noqa: F401  (a private account folder for these tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server


class DesktopImportEndpointTests(unittest.TestCase):
    def _request_range(self, path: Path, range_value: str | None = None, start: int | None = None, end: int | None = None):
        token = app_server.register_desktop_import_file(path)
        local_server = app_server.LoopbackHTTPServer(("127.0.0.1", 0), app_server.LocalAppHandler)
        thread = threading.Thread(target=local_server.serve_forever, daemon=True)
        thread.start()
        port = local_server.server_address[1]
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        try:
            payload = {"token": token}
            if start is not None:
                payload["start"] = start
            if end is not None:
                payload["end"] = end
            headers = {
                "Origin": "http://127.0.0.1:" + str(port),
                "Content-Type": "application/json",
            }
            if range_value:
                headers["Range"] = range_value
            connection.request(
                "POST",
                "/api/desktop/import-file",
                body=json.dumps(payload),
                headers=headers,
            )
            response = connection.getresponse()
            body = response.read()
            return response.status, response.getheader("Content-Range"), body
        finally:
            connection.close()
            app_server.release_desktop_import_files([token])
            local_server.shutdown()
            thread.join(timeout=3)
            local_server.server_close()

    def test_import_endpoint_serves_requested_byte_range(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "mix.wav"
            path.write_bytes(b"0123456789abcdef")

            status, content_range, body = self._request_range(path, "bytes=5-10")

        self.assertEqual(status, 206)
        self.assertEqual(content_range, "bytes 5-10/16")
        self.assertEqual(body, b"56789a")

    def test_import_endpoint_serves_byte_range_from_json_offsets(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "mix.wav"
            path.write_bytes(b"0123456789abcdef")

            status, content_range, body = self._request_range(path, start=5, end=10)

        self.assertEqual(status, 206)
        self.assertEqual(content_range, "bytes 5-10/16")
        self.assertEqual(body, b"56789a")

    def test_import_endpoint_serves_a_large_file_in_one_response(self):
        file_size = 20 * 1024 * 1024
        with TemporaryDirectory() as directory:
            path = Path(directory) / "large-mix.wav"
            path.write_bytes(b"a" * file_size)

            status, content_range, body = self._request_range(path)

        self.assertEqual(status, 200)
        self.assertIsNone(content_range)
        self.assertEqual(len(body), file_size)
        self.assertEqual(body[:4], b"aaaa")
        self.assertEqual(body[-4:], b"aaaa")

    def test_import_endpoint_serves_small_ranges_after_the_eight_megabyte_boundary(self):
        file_size = 20 * 1024 * 1024
        start = 8 * 1024 * 1024
        end = start + 4 * 1024 * 1024 - 1
        with TemporaryDirectory() as directory:
            path = Path(directory) / "large-mix.wav"
            path.write_bytes(b"a" * file_size)

            status, content_range, body = self._request_range(path, start=start, end=end)

        self.assertEqual(status, 206)
        self.assertEqual(content_range, f"bytes {start}-{end}/{file_size}")
        self.assertEqual(len(body), 4 * 1024 * 1024)
        self.assertEqual(body[:4], b"aaaa")
        self.assertEqual(body[-4:], b"aaaa")

    def test_import_endpoint_rejects_oversized_byte_ranges(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "mix.wav"
            path.write_bytes(b"0123456789abcdef")

            status, content_range, body = self._request_range(
                path,
                "bytes=0-" + str(app_server.MAX_DESKTOP_IMPORT_RANGE_BYTES),
            )

        self.assertEqual(status, 416)
        self.assertEqual(content_range, "bytes */16")
        self.assertEqual(body, b"")


if __name__ == "__main__":
    unittest.main()
