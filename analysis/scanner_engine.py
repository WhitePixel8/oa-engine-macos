from __future__ import annotations

import argparse
import hmac
import json
import os
import queue
import re
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from .engine import HybridAnalyzer
from .local_audio import LocalAudioAnalyzer


_JOB_ID_PATTERN = re.compile(r"[A-Za-z0-9-]{1,80}\Z")
_MAX_JOB_BODY = 64 * 1024
_MAX_EVENTS_PER_JOB = 32
_MAX_RETAINED_JOBS = 512
_MAX_WORKERS = 16


class ScannerQueueFullError(RuntimeError):
    pass


class ScannerJobNotFoundError(KeyError):
    pass


class ScannerCpuBudget:
    """Restrict only the dedicated scanner process, never the UI or its HTTP host."""
    def __init__(self):
        import psutil
        self.process = psutil.Process()
        self.allowed = sorted(self.process.cpu_affinity()) if hasattr(self.process, "cpu_affinity") else []
        self.current = len(self.allowed)
        self.lock = threading.Lock()

    def apply(self, requested):
        if not self.allowed:
            return
        count = min(len(self.allowed), max(1, requested))
        with self.lock:
            if count != self.current:
                self.process.cpu_affinity(self.allowed[:count])
                self.current = count


class ScannerEngineService:
    def __init__(
        self,
        analyzer: Any | None = None,
        worker_count: int | None = None,
        queue_capacity: int = 128,
        local_analyzer: Any | None = None,
        cpu_budget: ScannerCpuBudget | None = None,
    ) -> None:
        self.cpu_budget = cpu_budget
        self.analyzer = analyzer or HybridAnalyzer()
        app_root = Path(os.getenv("THE_ROLL_APP_ROOT") or Path(__file__).resolve().parents[1])
        staging_directory = os.getenv("THE_ROLL_SCANNER_STAGING_DIR") or (Path(tempfile.gettempdir()) / "oa-scanner-staging")
        self.local_analyzer = local_analyzer or LocalAudioAnalyzer(app_root, staging_directory)
        cpu_count = max(1, os.cpu_count() or 1)
        configured_workers = worker_count or min(cpu_count, _MAX_WORKERS)
        self.worker_count = max(1, min(_MAX_WORKERS, int(configured_workers)))
        self._queue: queue.Queue[dict[str, Any] | None] = queue.Queue(maxsize=max(1, int(queue_capacity)))
        self._jobs: dict[str, dict[str, Any]] = {}
        self._lock = threading.RLock()
        self._closed = False
        self._executor = ThreadPoolExecutor(max_workers=self.worker_count, thread_name_prefix="scanner-track")
        self._catalogue_queue = queue.Queue(maxsize=self._queue.maxsize)
        self._catalogue_executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="scanner-catalogue")
        self._workers = [self._executor.submit(self._worker_loop, self._queue) for _ in range(self.worker_count)]
        self._workers.extend(self._catalogue_executor.submit(self._worker_loop, self._catalogue_queue) for _ in range(3))

    def submit(self, job_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not _JOB_ID_PATTERN.fullmatch(str(job_id)):
            raise ValueError("Invalid scanner job ID.")
        normalized = self._normalize_payload(payload)
        with self._lock:
            existing = self._jobs.get(job_id)
            if existing:
                return {"job_id": job_id, "status": existing["status"]}
            if self._closed:
                raise RuntimeError("Scanner engine is shutting down.")
            job = {
                "job_id": job_id,
                "payload": normalized,
                "status": "queued",
                "percent": 0,
                "label": "В очереди движка",
                "result": None,
                "error": "",
                "cancel_event": threading.Event(),
                "events": [],
                "next_event_id": 1,
                "created_at": time.time(),
                "updated_at": time.time(),
            }
            self._jobs[job_id] = job
            self._append_event_locked(job, "progress_update", 0, "В очереди движка")
            self._prune_jobs_locked()
            try:
                target = self._queue if normalized["mode"] == "local" else self._catalogue_queue
                target.put_nowait(job)
            except queue.Full as error:
                self._jobs.pop(job_id, None)
                raise ScannerQueueFullError("Очередь движка заполнена. Повтори запрос позже.") from error
        return {"job_id": job_id, "status": "queued"}

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise ScannerJobNotFoundError(job_id)
            if job["status"] in {"completed", "failed", "cancelled"}:
                return self._snapshot_locked(job, 0)
            job["cancel_event"].set()
            if job["status"] == "queued":
                if job["payload"].get("mode") == "local":
                    self.local_analyzer.remove_staged_audio(job["payload"].get("audio_id", ""))
                job["status"] = "cancelled"
                job["label"] = "Задача отменена"
                job["updated_at"] = time.time()
                self._append_event_locked(job, "progress_update", job["percent"], job["label"])
                self._append_event_locked(job, "track_done", job["percent"], job["label"], status="cancelled")
            else:
                job["label"] = "Останавливаю сверку"
                job["updated_at"] = time.time()
                self._append_event_locked(job, "progress_update", job["percent"], job["label"])
            return self._snapshot_locked(job, 0)

    def get_job(self, job_id: str, after_event_id: int = 0) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise ScannerJobNotFoundError(job_id)
            return self._snapshot_locked(job, after_event_id)

    def health(self) -> dict[str, Any]:
        with self._lock:
            active = sum(job["status"] == "running" for job in self._jobs.values())
            queued = sum(job["status"] == "queued" for job in self._jobs.values())
        local_status = self.local_analyzer.health()
        return {
            "service": "O.A. Scanner Engine",
            "status": "ready" if not self._closed else "stopping",
            "worker_count": self.worker_count,
            "active_jobs": active,
            "queued_jobs": queued,
            "persistent_analyzer": True,
            **local_status,
        }

    def shutdown(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            for job in self._jobs.values():
                if job["status"] in {"queued", "running"}:
                    job["cancel_event"].set()
        self._executor.shutdown(wait=False, cancel_futures=True)
        self._catalogue_executor.shutdown(wait=False, cancel_futures=True)

    def _worker_loop(self, jobs) -> None:
        while True:
            try:
                job = jobs.get(timeout=0.25)
            except queue.Empty:
                with self._lock:
                    if self._closed:
                        return
                continue
            try:
                if job is None:
                    return
                self._run_job(job)
            finally:
                jobs.task_done()

    def _run_job(self, job: dict[str, Any]) -> None:
        with self._lock:
            if job["cancel_event"].is_set():
                if job["status"] != "cancelled":
                    job["status"] = "cancelled"
                    job["label"] = "Задача отменена"
                    self._append_event_locked(job, "track_done", job["percent"], job["label"], status="cancelled")
                return
            job["status"] = "running"
            self._set_progress_locked(job, 5, "Движок принял трек")

        try:
            payload = job["payload"]
            if payload["mode"] == "local":
                if self.cpu_budget:
                    self.cpu_budget.apply(payload["cpu_budget"])
                result = self.local_analyzer.analyze(
                    audio_id=payload["audio_id"],
                    tasks=payload["tasks"],
                    taxonomy=payload["taxonomy"],
                    compute_mode=payload["compute_mode"],
                    cpu_threads=payload["cpu_threads"],
                    cancel_event=job["cancel_event"],
                    on_progress=lambda percent, label: self._set_job_progress(job, percent, label),
                )
            else:
                with self._lock:
                    self._set_progress_locked(job, 25, "Поиск метаданных в выбранных источниках")
                authorization = getattr(getattr(self.analyzer, "spotify", None), "authorization", None)
                reload_session = getattr(authorization, "reload_session", None)
                if callable(reload_session):
                    reload_session()
                result = self.analyzer.analyze_metadata(**payload["metadata_payload"])
            with self._lock:
                if job["cancel_event"].is_set():
                    job["status"] = "cancelled"
                    job["label"] = "Задача отменена"
                    self._append_event_locked(job, "track_done", job["percent"], job["label"], status="cancelled")
                    return
                job["result"] = result
                job["status"] = "completed"
                self._set_progress_locked(job, 95, "Сверка готова · сохраняю результат")
                self._append_event_locked(job, "track_done", 95, "Сверка готова · сохраняю результат", status="completed", result=result)
        except Exception as error:
            with self._lock:
                if job["cancel_event"].is_set():
                    job["status"] = "cancelled"
                    job["label"] = "Задача отменена"
                    self._append_event_locked(job, "progress_update", job["percent"], job["label"])
                    self._append_event_locked(job, "track_done", job["percent"], job["label"], status="cancelled")
                else:
                    job["status"] = "failed"
                    job["error"] = f"{type(error).__name__}: {str(error)[:300]}"
                    job["label"] = "Ошибка движка · сохранена для этого трека"
                    self._append_event_locked(job, "progress_update", job["percent"], job["label"], error=job["error"])
                    self._append_event_locked(job, "track_done", job["percent"], job["label"], status="failed", error=job["error"])
        finally:
            if job["payload"].get("mode") == "local":
                self.local_analyzer.remove_staged_audio(job["payload"].get("audio_id", ""))

    def _set_job_progress(self, job: dict[str, Any], percent: int, label: str) -> None:
        with self._lock:
            if job["status"] == "running" and not job["cancel_event"].is_set():
                self._set_progress_locked(job, percent, label)

    def _set_progress_locked(self, job: dict[str, Any], percent: int, label: str) -> None:
        job["percent"] = max(job["percent"], min(95, max(0, int(percent))))
        job["label"] = label
        job["updated_at"] = time.time()
        self._append_event_locked(job, "progress_update", job["percent"], label)

    @staticmethod
    def _append_event_locked(job: dict[str, Any], event_type: str, percent: int, label: str, **details: Any) -> None:
        event = {
            "event_id": job["next_event_id"],
            "type": event_type,
            "job_id": job["job_id"],
            "percent": max(0, min(95, int(percent))),
            "label": label,
            "created_at": time.time(),
            **details,
        }
        job["next_event_id"] += 1
        job["events"].append(event)
        del job["events"][:-_MAX_EVENTS_PER_JOB]
        job["updated_at"] = event["created_at"]

    @staticmethod
    def _snapshot_locked(job: dict[str, Any], after_event_id: int) -> dict[str, Any]:
        return {
            "job_id": job["job_id"],
            "status": job["status"],
            "percent": job["percent"],
            "label": job["label"],
            "events": [event for event in job["events"] if event["event_id"] > max(0, after_event_id)],
            "next_event_id": job["next_event_id"],
            "result": job["result"],
            "error": job["error"],
        }

    def _prune_jobs_locked(self) -> None:
        if len(self._jobs) < _MAX_RETAINED_JOBS:
            return
        terminal = [
            job_id for job_id, job in self._jobs.items()
            if job["status"] in {"completed", "failed", "cancelled"}
        ]
        for job_id in terminal[: max(1, len(self._jobs) - _MAX_RETAINED_JOBS + 1)]:
            self._jobs.pop(job_id, None)

    @staticmethod
    def _normalize_payload(payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Scanner job must be a JSON object.")
        mode = str(payload.get("mode") or "metadata").strip().lower()
        if mode == "local":
            audio_id = str(payload.get("audio_id") or "")
            if not re.fullmatch(r"[0-9a-f]{32}", audio_id):
                raise ValueError("Invalid staged audio identifier.")
            raw_tasks = payload.get("tasks")
            if not isinstance(raw_tasks, list) or not raw_tasks:
                raise ValueError("Local scanner tasks are missing.")
            tasks = list(dict.fromkeys(str(task) for task in raw_tasks))
            if any(task not in {"bpm", "key", "energy", "genre", "waveform", "cues"} for task in tasks):
                raise ValueError("Local scanner received unsupported audio tasks.")
            taxonomy = payload.get("taxonomy") if isinstance(payload.get("taxonomy"), list) else []
            if "genre" in tasks:
                taxonomy = LocalAudioAnalyzer._normalize_taxonomy(taxonomy)
            else:
                taxonomy = []
            compute_mode = str(payload.get("compute_mode") or "auto").strip().lower()
            if compute_mode not in {"auto", "gpu", "cpu"}:
                compute_mode = "auto"
            try:
                cpu_threads = max(1, min(256, int(payload.get("cpu_threads") or 1)))
                budget = max(1, min(256, int(payload.get("cpu_budget") or cpu_threads)))
            except (TypeError, ValueError) as error:
                raise ValueError("Invalid CPU thread count.") from error
            return {
                "mode": "local",
                "audio_id": audio_id,
                "filename": str(payload.get("filename") or "track").strip()[:512],
                "tasks": tasks,
                "taxonomy": taxonomy,
                "compute_mode": compute_mode,
                "cpu_threads": min(cpu_threads, budget),
                "cpu_budget": budget,
            }
        if mode != "metadata":
            raise ValueError("Unsupported Scanner Engine job mode.")
        filename = str(payload.get("filename") or "track").strip()[:512]
        metadata = payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
        safe_metadata = {
            name: str(metadata.get(name) or "").strip()[:256]
            for name in ("artist", "title")
            if metadata.get(name)
        }
        tasks = HybridAnalyzer._normalize_tasks(payload.get("tasks"))
        sources = HybridAnalyzer._normalize_sources(payload.get("sources"))
        local_result = payload.get("local_result")
        if local_result is not None and not isinstance(local_result, dict):
            raise ValueError("Local analysis result must be a JSON object.")
        raw_pages = payload.get("web_pages") if isinstance(payload.get("web_pages"), list) else []
        web_pages = [
            {key: str(page.get(key) or "")[:900] for key in ("title", "snippet", "url")}
            for page in raw_pages[:16] if isinstance(page, dict)
        ]
        acoustid = None
        raw_acoustid = payload.get("acoustid")
        if isinstance(raw_acoustid, dict):
            try:
                length = int(raw_acoustid.get("duration"))
            except (TypeError, ValueError):
                length = 0
            if 0 < length <= 86400:
                if isinstance(raw_acoustid.get("result"), dict):
                    acoustid = {"result": raw_acoustid["result"], "duration": length}
                elif isinstance(raw_acoustid.get("fingerprint"), str) and 0 < len(raw_acoustid["fingerprint"]) <= 12000:
                    acoustid = {"fingerprint": raw_acoustid["fingerprint"], "duration": length}
        try:
            file_duration = float(payload.get("duration"))
        except (TypeError, ValueError):
            file_duration = None
        if file_duration is not None and not 0 < file_duration <= 86400:
            file_duration = None
        metadata_payload = {
            "filename": filename,
            "metadata": safe_metadata,
            "tasks": tasks,
            "sources": sources,
            "local_result": local_result,
            "web_pages": web_pages,
            "acoustid": acoustid,
            "duration": file_duration,
            # the desktop app searches the web itself, in a real browser window, and only for tracks the shops do not carry
            "web_deferred": payload.get("web_deferred") is True and not web_pages,
        }
        return {"mode": "metadata", "filename": filename, "metadata_payload": metadata_payload}


class _ScannerRequestHandler(BaseHTTPRequestHandler):
    server: "ScannerHTTPServer"

    def do_GET(self) -> None:
        if not self._authorized():
            self._send_json(403, {"error": "Scanner engine authentication failed."})
            return
        parsed = urlsplit(self.path)
        if parsed.path == "/health":
            self._send_json(200, self.server.service.health())
            return
        match = re.fullmatch(r"/jobs/([A-Za-z0-9-]{1,80})", parsed.path)
        if not match:
            self._send_json(404, {"error": "Scanner route not found."})
            return
        try:
            after = int((parse_qs(parsed.query).get("after") or ["0"])[0])
            if after < 0:
                raise ValueError
            self._send_json(200, self.server.service.get_job(match.group(1), after))
        except ValueError:
            self._send_json(400, {"error": "Invalid event cursor."})
        except ScannerJobNotFoundError:
            self._send_json(404, {"error": "Scanner job not found."})

    def do_POST(self) -> None:
        if not self._authorized():
            self._send_json(403, {"error": "Scanner engine authentication failed."})
            return
        parsed = urlsplit(self.path)
        if parsed.path == "/shutdown":
            self._send_json(200, {"status": "stopping"})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if parsed.path != "/jobs":
            self._send_json(404, {"error": "Scanner route not found."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid content length."})
            return
        if size <= 0 or size > _MAX_JOB_BODY:
            self._send_json(413, {"error": "Scanner job is empty or too large."})
            return
        try:
            body = json.loads(self.rfile.read(size))
            accepted = self.server.service.submit(str(body.get("job_id") or ""), body.get("payload"))
            self._send_json(202, accepted)
        except (json.JSONDecodeError, UnicodeDecodeError, AttributeError, ValueError) as error:
            self._send_json(400, {"error": str(error)})
        except ScannerQueueFullError as error:
            self._send_json(429, {"error": str(error)})
        except RuntimeError as error:
            self._send_json(503, {"error": str(error)})

    def do_DELETE(self) -> None:
        if not self._authorized():
            self._send_json(403, {"error": "Scanner engine authentication failed."})
            return
        match = re.fullmatch(r"/jobs/([A-Za-z0-9-]{1,80})", urlsplit(self.path).path)
        if not match:
            self._send_json(404, {"error": "Scanner route not found."})
            return
        try:
            self._send_json(200, self.server.service.cancel(match.group(1)))
        except ScannerJobNotFoundError:
            self._send_json(404, {"error": "Scanner job not found."})

    def _authorized(self) -> bool:
        provided = self.headers.get("Authorization", "")
        expected = "Bearer " + self.server.token
        return bool(self.server.token) and hmac.compare_digest(provided, expected)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        try:
            encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        except (TypeError, ValueError):
            encoded = b'{"error":"Scanner engine returned a non-JSON result."}'
            status = 500
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, _format: str, *_args: Any) -> None:
        return


class ScannerHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, address: tuple[str, int], service: ScannerEngineService, token: str) -> None:
        self.service = service
        self.token = token
        super().__init__(address, _ScannerRequestHandler)


def _exit_when_parent_dies() -> None:
    """The engine is a child of the app: if the app is killed or crashes, do not linger in Task Manager."""
    try:
        parent_pid = int(os.environ.get("THE_ROLL_PARENT_PID", "0"))
    except ValueError:
        return
    if parent_pid > 0 and os.sys.platform == "darwin":
        def monitor_parent():
            while os.getppid() == parent_pid:
                time.sleep(2)
            os._exit(0)
        threading.Thread(target=monitor_parent, daemon=True, name="parent-watch").start()
        return
    if parent_pid <= 0 or os.name != "nt":
        return
    import ctypes

    synchronize = 0x00100000
    handle = ctypes.windll.kernel32.OpenProcess(synchronize, False, parent_pid)
    if not handle:
        os._exit(0)  # the parent is already gone

    def watch() -> None:
        while ctypes.windll.kernel32.WaitForSingleObject(handle, 2000) == 0x102:  # WAIT_TIMEOUT: parent still running
            pass
        os._exit(0)

    threading.Thread(target=watch, daemon=True, name="parent-watch").start()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="O.A. Engine background scanner process")
    parser.add_argument("--scanner-port", type=int, required=True)
    args = parser.parse_args(argv)
    token = os.environ.get("THE_ROLL_SCANNER_TOKEN", "")
    if not token:
        return 2
    _exit_when_parent_dies()
    bridge = os.environ.get("THE_ROLL_PAGE_BRIDGE", "")
    if bridge:  # the app's window, for sites that refuse this process's plain requests (Beatport's Cloudflare)
        from . import sources
        from .browser_search import page_bridge_fetcher

        sources.PAGE_FETCHER = page_bridge_fetcher(bridge, os.environ.get("THE_ROLL_PAGE_BRIDGE_TOKEN", ""))
    service = ScannerEngineService(cpu_budget=ScannerCpuBudget())
    server = ScannerHTTPServer(("127.0.0.1", args.scanner_port), service, token)
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
        service.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
