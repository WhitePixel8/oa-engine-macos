import time
import unittest
import json
import tempfile
import threading
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

from analysis.scanner_engine import ScannerEngineService
from analysis.scanner_supervisor import ScannerEngineSupervisor
try:
    import _oa_env  # noqa: F401  (a private account folder for these tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server as app_server
from server import LocalAppHandler, LoopbackHTTPServer


class SupervisorSlowReplyTest(unittest.TestCase):
    def test_timeout_from_live_engine_does_not_restart_it(self):
        supervisor = ScannerEngineSupervisor(tempfile.gettempdir())
        supervisor._process = type("Alive", (), {"poll": lambda self: None})()
        with patch.object(supervisor, "_stop_process_locked") as stop, patch.object(supervisor, "_start_locked"):
            supervisor._recover_locked(TimeoutError("timed out"))
            stop.assert_not_called()
            supervisor._recover_locked(ConnectionResetError())
            stop.assert_called_once()


class _FakeAnalyzer:
    def __init__(self, fail=False):
        self.fail = fail
        self.calls = 0

    def analyze_metadata(self, **payload):
        self.calls += 1
        if self.fail:
            raise RuntimeError("broken metadata")
        return {"final_genre": payload["local_result"]["genre"]}


class ScannerEngineServiceTests(unittest.TestCase):
    def test_cpu_budget_is_a_ceiling_and_respects_host_affinity(self):
        from analysis.scanner_engine import ScannerCpuBudget, ScannerEngineService
        from unittest.mock import patch
        with patch("psutil.Process") as process:
            affinity = process.return_value.cpu_affinity
            affinity.return_value = [1, 3, 5, 7]
            budget = ScannerCpuBudget()
            budget.apply(1)
            affinity.assert_called_with([1])
            budget.apply(16)
            affinity.assert_called_with([1, 3, 5, 7])
        job = ScannerEngineService._normalize_payload({
            "mode": "local", "audio_id": "a" * 32, "tasks": ["bpm"], "cpu_threads": 16, "cpu_budget": 2,
        })
        self.assertEqual(job["cpu_threads"], 2)

    def _wait_for_terminal(self, service, job_id):
        deadline = time.monotonic() + 2
        snapshot = None
        while time.monotonic() < deadline:
            snapshot = service.get_job(job_id)
            if snapshot["status"] in {"completed", "failed", "cancelled"}:
                return snapshot
            time.sleep(0.01)
        self.fail(f"Scanner job did not finish: {snapshot}")

    def test_slow_catalogue_does_not_occupy_local_worker(self):
        from threading import Event
        from unittest.mock import Mock
        started, release = Event(), Event()
        def wait_for_search(**kwargs):
            started.set()
            release.wait(5)
            return {"final_genre": "House"}
        remote, local = Mock(), Mock()
        remote.analyze_metadata.side_effect = wait_for_search
        local.analyze.return_value = {"bpm": {"bpm": 123}}
        service = ScannerEngineService(analyzer=remote, local_analyzer=local, worker_count=1)
        self.addCleanup(service.shutdown)
        self.addCleanup(release.set)
        service.submit("slow", {"filename": "one.mp3", "tasks": ["genre"], "sources": ["beatport"]})
        self.assertTrue(started.wait(2))
        service.submit("fast", {"mode": "local", "audio_id": "a"*32, "tasks": ["cues"]})
        self.assertEqual(self._wait_for_terminal(service, "fast")["status"], "completed")
        self.assertEqual(local.analyze.call_args.kwargs["tasks"], ["cues"])
        self.assertEqual(service.get_job("slow")["status"], "running")
        release.set()
        self.assertEqual(self._wait_for_terminal(service, "slow")["status"], "completed")

    def test_job_emits_monotonic_progress_and_track_result(self):
        analyzer = _FakeAnalyzer()
        service = ScannerEngineService(analyzer=analyzer, worker_count=1)
        self.addCleanup(service.shutdown)

        service.submit("job-1", {
            "filename": "Demo.mp3",
            "tasks": ["genre"],
            "sources": ["local"],
            "local_result": {"genre": "House"},
        })
        snapshot = self._wait_for_terminal(service, "job-1")

        self.assertEqual(snapshot["status"], "completed")
        self.assertEqual(snapshot["result"], {"final_genre": "House"})
        self.assertEqual(analyzer.calls, 1)
        events = snapshot["events"]
        progress = [event["percent"] for event in events if event["type"] == "progress_update"]
        self.assertEqual(progress, sorted(progress))
        self.assertEqual(events[-1]["type"], "track_done")

    def test_bad_track_fails_without_crashing_the_engine_service(self):
        analyzer = _FakeAnalyzer(fail=True)
        service = ScannerEngineService(analyzer=analyzer, worker_count=1)
        self.addCleanup(service.shutdown)
        payload = {"filename": "Broken.mp3", "tasks": ["genre"], "sources": ["local"]}

        service.submit("bad-track", payload)
        failed = self._wait_for_terminal(service, "bad-track")
        service.submit("next-track", payload)
        next_snapshot = self._wait_for_terminal(service, "next-track")

        self.assertEqual(failed["status"], "failed")
        self.assertIn("broken metadata", failed["error"])
        self.assertEqual(next_snapshot["status"], "failed")
        self.assertEqual(analyzer.calls, 2)

    def test_scanner_process_accepts_jobs_and_returns_json_events(self):
        supervisor = ScannerEngineSupervisor(Path(__file__).resolve().parents[1])
        self.addCleanup(supervisor.shutdown)
        accepted = supervisor.submit({
            "filename": "Demo.mp3",
            "metadata": {"artist": "Test Artist", "title": "Demo"},
            "tasks": ["genre"],
            "sources": ["local"],
            "local_result": {"genre": "House", "confidence": 0.95},
        })

        cursor = 0
        events = []
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            snapshot = supervisor.get_job(accepted["job_id"], cursor)
            events.extend(snapshot.get("events", []))
            cursor = max((event["event_id"] for event in events), default=cursor)
            if snapshot["status"] in {"completed", "failed", "cancelled"}:
                break
            time.sleep(0.05)

        self.assertEqual(snapshot["status"], "completed")
        self.assertIsInstance(snapshot["result"], dict)
        self.assertTrue(any(event["type"] == "progress_update" for event in events))
        self.assertTrue(any(event["type"] == "track_done" for event in events))


class ScannerEndpointTests(unittest.TestCase):
    def setUp(self):
        self.previous_scanner = app_server.SCANNER_ENGINE
        self.scanner = ScannerEngineSupervisor(app_server.APP_ROOT, app_server.SCANNER_STAGING_DIRECTORY)
        app_server.SCANNER_ENGINE = self.scanner
        self.server = LoopbackHTTPServer(("127.0.0.1", 0), LocalAppHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.thread.join(timeout=2)
        self.server.server_close()
        self.scanner.shutdown()
        app_server.SCANNER_ENGINE = self.previous_scanner

    def test_audio_upload_uses_opaque_id_and_same_origin_delete(self):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/scanner/audio", body=b"private audio fixture", headers={
            "Content-Type": "application/octet-stream",
            "Origin": "http://" + host,
            "Sec-Fetch-Site": "same-origin",
        })
        response = connection.getresponse()
        uploaded = json.loads(response.read())
        connection.close()

        self.assertEqual(response.status, 201)
        self.assertRegex(uploaded["audio_id"], r"^[0-9a-f]{32}$")
        staged_path = app_server.SCANNER_STAGING_DIRECTORY / f"{uploaded['audio_id']}.audio"
        self.assertEqual(staged_path.read_bytes(), b"private audio fixture")

        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("DELETE", f"/api/scanner/audio/{uploaded['audio_id']}", headers={
            "Origin": "http://" + host,
            "Sec-Fetch-Site": "same-origin",
        })
        response = connection.getresponse()
        removed = json.loads(response.read())
        connection.close()

        self.assertEqual(response.status, 200)
        self.assertTrue(removed["removed"])
        self.assertFalse(staged_path.exists())

    def test_audio_upload_rejects_cross_origin_request(self):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/scanner/audio", body=b"audio", headers={
            "Content-Type": "application/octet-stream",
            "Origin": "http://example.invalid",
            "Sec-Fetch-Site": "cross-site",
        })
        try:
            response = connection.getresponse()
            response.read()
            status = response.status
        except ConnectionError:  # refused so early that Windows reset the connection over the unread body: still a refusal
            status = 403
        connection.close()

        self.assertEqual(status, 403)

    def test_native_file_import_token_allows_retry_then_expires_when_released(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "Ape Drums - 4ME.mp3"
            path.write_bytes(b"local audio payload")
            token = app_server.register_desktop_import_file(path)
            host = f"127.0.0.1:{self.server.server_address[1]}"
            headers = {
                "Content-Type": "application/json",
                "Origin": "http://" + host,
                "Sec-Fetch-Site": "same-origin",
            }
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
            connection.request("POST", "/api/desktop/import-file", body=json.dumps({"token": token}), headers=headers)
            response = connection.getresponse()
            body = response.read()
            connection.close()

            self.assertEqual(response.status, 200)
            self.assertEqual(body, b"local audio payload")
            self.assertEqual(response.getheader("Cache-Control"), "no-store")

            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
            connection.request("POST", "/api/desktop/import-file", body=json.dumps({"token": token}), headers=headers)
            response = connection.getresponse()
            self.assertEqual(response.read(), b"local audio payload")
            connection.close()
            self.assertEqual(response.status, 200)

            self.assertEqual(app_server.release_desktop_import_files([token]), 1)
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
            connection.request("POST", "/api/desktop/import-file", body=json.dumps({"token": token}), headers=headers)
            response = connection.getresponse()
            response.read()
            connection.close()
            self.assertEqual(response.status, 404)

    @patch("server.locate_audio_file", return_value=None)
    @patch("server.open_filename_search_in_explorer")
    def test_windows_file_search_is_same_origin_and_uses_original_filename(self, open_search, _locate):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        body = json.dumps({"filename": "Ape Drums - 4ME [VIP].flac"})
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/windows/find-file", body=body, headers={
            "Content-Type": "application/json",
            "Origin": "http://" + host,
            "Sec-Fetch-Site": "same-origin",
        })
        response = connection.getresponse()
        result = json.loads(response.read())
        connection.close()

        self.assertEqual(response.status, 200)
        self.assertTrue(result["opened"])
        open_search.assert_called_once_with("Ape Drums - 4ME [VIP].flac")

    @patch("server.reveal_audio_file_in_explorer")
    @patch("server.locate_audio_file")
    def test_windows_file_search_selects_the_real_file_when_it_is_found(self, locate, reveal):
        locate.return_value = Path(r"C:\Music\House\Track.wav")
        host = f"127.0.0.1:{self.server.server_address[1]}"
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/windows/find-file", body=json.dumps({"filename": "Track.wav", "size": 7, "library_root": "Music", "relative_path": "House/Track.wav"}), headers={
            "Content-Type": "application/json", "Origin": "http://" + host, "Sec-Fetch-Site": "same-origin",
        })
        response = connection.getresponse()
        result = json.loads(response.read())
        connection.close()
        self.assertEqual(response.status, 200)
        self.assertEqual(result["selected"], r"C:\Music\House\Track.wav")
        locate.assert_called_once_with("Track.wav", 7, "Music", "House/Track.wav")
        reveal.assert_called_once()

    @patch("server.open_filename_search_in_explorer")
    def test_windows_file_search_rejects_cross_origin_request(self, open_search):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/windows/find-file", body=json.dumps({"filename": "track.mp3"}), headers={
            "Content-Type": "application/json",
            "Origin": "http://example.invalid",
            "Sec-Fetch-Site": "cross-site",
        })
        response = connection.getresponse()
        response.read()
        connection.close()

        self.assertEqual(response.status, 403)
        open_search.assert_not_called()

    def test_ui_can_submit_and_poll_a_process_isolated_track_job(self):
        host = f"127.0.0.1:{self.server.server_address[1]}"
        body = json.dumps({
            "filename": "Demo.mp3",
            "tasks": ["genre"],
            "sources": ["local"],
            "local_result": {"genre": "House", "confidence": 0.95},
        })
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
        connection.request("POST", "/api/scanner/jobs", body=body, headers={
            "Content-Type": "application/json",
            "Origin": "http://" + host,
            "Sec-Fetch-Site": "same-origin",
        })
        response = connection.getresponse()
        accepted = json.loads(response.read())
        connection.close()
        self.assertEqual(response.status, 202)

        cursor = 0
        events = []
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=4)
            connection.request("GET", f"/api/scanner/jobs/{accepted['job_id']}?after={cursor}", headers={
                "Sec-Fetch-Site": "same-origin",
            })
            response = connection.getresponse()
            snapshot = json.loads(response.read())
            connection.close()
            self.assertEqual(response.status, 200)
            events.extend(snapshot.get("events", []))
            cursor = max((event["event_id"] for event in events), default=cursor)
            if snapshot["status"] in {"completed", "failed", "cancelled"}:
                break
            time.sleep(0.05)

        self.assertEqual(snapshot["status"], "completed")
        self.assertTrue(any(event["type"] == "track_done" for event in events))


if __name__ == "__main__":
    unittest.main()
