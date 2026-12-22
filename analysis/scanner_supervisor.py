from __future__ import annotations

import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from .scanner_engine import ScannerQueueFullError


class ScannerEngineUnavailableError(RuntimeError):
    pass


class ScannerEngineHTTPError(ScannerEngineUnavailableError):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class ScannerEngineSupervisor:
    def __init__(self, app_root: str | Path, staging_directory: str | Path | None = None) -> None:
        self.app_root = Path(app_root).resolve()
        self.staging_directory = Path(staging_directory or (Path(tempfile.gettempdir()) / "oa-scanner-staging")).resolve()
        self.staging_directory.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._process: subprocess.Popen | None = None
        self._port: int | None = None
        self._token = ""
        self._jobs: dict[str, dict[str, Any]] = {}
        self._closed = False

    def submit(self, payload: dict[str, Any]) -> dict[str, Any]:
        job_id = str(uuid.uuid4())
        with self._lock:
            if self._closed:
                raise ScannerEngineUnavailableError("Scanner engine is shutting down.")
            self._ensure_started_locked()
            entry = {"payload": payload, "snapshot": {"job_id": job_id, "status": "queued", "percent": 0, "label": "В очереди движка", "events": [], "result": None, "error": ""}}
            self._jobs[job_id] = entry
            self._prune_jobs_locked()
            try:
                self._request_locked("POST", "/jobs", {"job_id": job_id, "payload": payload})
            except ScannerEngineHTTPError as error:
                self._jobs.pop(job_id, None)
                if error.status == 429:
                    raise ScannerQueueFullError(str(error)) from error
                raise ValueError(str(error)) from error
            except Exception as error:
                self._recover_locked(error)
                try:
                    self._request_locked("POST", "/jobs", {"job_id": job_id, "payload": payload})
                except ScannerEngineHTTPError as retry_error:
                    self._jobs.pop(job_id, None)
                    if retry_error.status == 429:
                        raise ScannerQueueFullError(str(retry_error)) from retry_error
                    raise ValueError(str(retry_error)) from retry_error
                except Exception as retry_error:
                    self._jobs.pop(job_id, None)
                    raise ScannerEngineUnavailableError(f"Не удалось передать задачу движку: {retry_error}") from retry_error
        return {"job_id": job_id, "status": "queued"}

    def get_job(self, job_id: str, after_event_id: int = 0) -> dict[str, Any]:
        with self._lock:
            if self._closed:
                raise ScannerEngineUnavailableError("Scanner engine is shutting down.")
            entry = self._jobs.get(job_id)
            if not entry:
                raise KeyError(job_id)
            if entry["snapshot"].get("status") in {"completed", "failed", "cancelled"}:
                return self._snapshot_after(entry["snapshot"], after_event_id)
            try:
                snapshot = self._request_locked("GET", f"/jobs/{job_id}?after={max(0, int(after_event_id))}")
                previous = self._jobs[job_id]["snapshot"]
                events_by_id = {event["event_id"]: event for event in previous.get("events", [])}
                events_by_id.update({event["event_id"]: event for event in snapshot.get("events", [])})
                self._jobs[job_id]["snapshot"] = {**snapshot, "events": [events_by_id[key] for key in sorted(events_by_id)][-32:]}
                return snapshot
            except ScannerEngineHTTPError as error:
                if error.status == 404:
                    raise KeyError(job_id) from error
                self._recover_locked(error)
                return self._snapshot_after(self._jobs[job_id]["snapshot"], after_event_id)
            except Exception as error:
                self._recover_locked(error)
                return self._snapshot_after(self._jobs[job_id]["snapshot"], after_event_id)

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            if self._closed:
                raise ScannerEngineUnavailableError("Scanner engine is shutting down.")
            entry = self._jobs.get(job_id)
            if not entry:
                raise KeyError(job_id)
            if entry["snapshot"].get("status") in {"completed", "failed", "cancelled"}:
                return dict(entry["snapshot"])
            try:
                snapshot = self._request_locked("DELETE", f"/jobs/{job_id}")
                self._jobs[job_id]["snapshot"] = snapshot
                return snapshot
            except ScannerEngineHTTPError as error:
                if error.status == 404:
                    raise KeyError(job_id) from error
                self._recover_locked(error)
                return dict(self._jobs[job_id]["snapshot"])
            except Exception as error:
                self._recover_locked(error)
                return dict(self._jobs[job_id]["snapshot"])

    def health(self) -> dict[str, Any]:
        with self._lock:
            if self._closed:
                return {"status": "stopped"}
            try:
                return self._request_locked("GET", "/health")
            except Exception as error:
                self._recover_locked(error)
                return self._request_locked("GET", "/health")

    def shutdown(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            process = self._process
            if process and process.poll() is None:
                try:
                    self._request_locked("POST", "/shutdown", timeout=1.5)
                    process.wait(timeout=2)
                except Exception:
                    process.terminate()
                    try:
                        process.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        process.kill()
            self._process = None

    def _ensure_started_locked(self) -> None:
        if self._process and self._process.poll() is None and self._port:
            return
        self._start_locked()

    def _start_locked(self) -> None:
        port = self._find_free_port()
        token = secrets.token_urlsafe(36)
        environment = os.environ.copy()
        # Track parallelism and ONNX own the budget. Do not start another BLAS pool per FFT/feature matrix.
        environment.update(OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1", OMP_NUM_THREADS="1")
        environment["THE_ROLL_SCANNER_TOKEN"] = token
        environment["THE_ROLL_PARENT_PID"] = str(os.getpid())
        environment["THE_ROLL_SCANNER_STAGING_DIR"] = str(self.staging_directory)
        environment["THE_ROLL_APP_ROOT"] = str(self.app_root)
        python_path = environment.get("PYTHONPATH", "")
        runtime_path = self.app_root / "python-runtime"
        search_paths = [str(self.app_root)]
        if runtime_path.is_dir():
            search_paths.append(str(runtime_path))
        if python_path:
            search_paths.append(python_path)
        environment["PYTHONPATH"] = os.pathsep.join(search_paths)
        if getattr(sys, "frozen", False):
            command = [sys.executable, "--scanner-engine", "--scanner-port", str(port)]
        else:
            command = [sys.executable, "-m", "analysis.scanner_engine", "--scanner-port", str(port)]
        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            process = subprocess.Popen(
                command,
                cwd=str(self.app_root),
                env=environment,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                close_fds=True,
                creationflags=creation_flags,
            )
        except OSError as error:
            raise ScannerEngineUnavailableError(f"Не удалось запустить Scanner Engine: {error}") from error
        self._process = process
        self._port = port
        self._token = token
        deadline = time.monotonic() + 8
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            if process.poll() is not None:
                break
            try:
                health = self._request_locked("GET", "/health", timeout=0.5)
                if health.get("status") == "ready":
                    return
            except Exception as error:
                last_error = error
                time.sleep(0.05)
        self._stop_process_locked()
        raise ScannerEngineUnavailableError(f"Scanner Engine не запустился: {last_error or 'процесс завершился'}")

    def _recover_locked(self, cause: Exception) -> None:
        timed_out = isinstance(cause, TimeoutError) or isinstance(getattr(cause, "reason", None), TimeoutError)
        if timed_out and self._process and self._process.poll() is None:
            return  # a slow reply from a live engine (e.g. busy loading the genre model) is not a crash: keep it and its jobs
        self._stop_process_locked()
        self._start_locked()
        for job_id, entry in list(self._jobs.items()):
            snapshot = entry["snapshot"]
            state = snapshot.get("status", "queued")
            if state == "running":
                error = "Scanner Engine перезапустился во время обработки этого трека. Повтори анализ трека."
                snapshot.update({"status": "failed", "error": error, "label": "Движок перезапущен · трек требует повтора"})
                event_id = max((event.get("event_id", 0) for event in snapshot.get("events", [])), default=0) + 1
                snapshot["events"] = list(snapshot.get("events", [])) + [{
                    "event_id": event_id,
                    "type": "track_done",
                    "job_id": job_id,
                    "percent": int(snapshot.get("percent") or 0),
                    "label": snapshot["label"],
                    "status": "failed",
                    "error": error,
                }]
                continue
            if state not in {"queued", "unknown"}:
                continue
            try:
                self._request_locked("POST", "/jobs", {"job_id": job_id, "payload": entry["payload"]})
                entry["snapshot"].update({"status": "queued", "label": "Очередь восстановлена после перезапуска движка"})
            except Exception as error:
                entry["snapshot"].update({"status": "failed", "error": f"Очередь не удалось восстановить: {error or cause}"})

    def _request_locked(self, method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 4.0) -> dict[str, Any]:
        if not self._port or not self._token:
            raise ScannerEngineUnavailableError("Scanner Engine не запущен.")
        data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8") if body is not None else None
        request = urllib.request.Request(
            f"http://127.0.0.1:{self._port}{path}",
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self._token,
                "Accept": "application/json",
                **({"Content-Type": "application/json"} if data is not None else {}),
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                value = json.loads(response.read(256 * 1024))
        except urllib.error.HTTPError as error:
            detail = error.read(8192).decode("utf-8", errors="replace")
            try:
                message = json.loads(detail).get("error", detail)
            except (ValueError, AttributeError):
                message = detail
            raise ScannerEngineHTTPError(error.code, f"Scanner Engine returned HTTP {error.code}: {message}") from error
        if not isinstance(value, dict):
            raise ScannerEngineUnavailableError("Scanner Engine returned invalid JSON.")
        return value

    @staticmethod
    def _snapshot_after(snapshot: dict[str, Any], after_event_id: int) -> dict[str, Any]:
        result = dict(snapshot)
        result["events"] = [event for event in snapshot.get("events", []) if event.get("event_id", 0) > after_event_id]
        return result

    def _stop_process_locked(self) -> None:
        process = self._process
        self._process = None
        self._port = None
        self._token = ""
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()

    def _prune_jobs_locked(self) -> None:
        if len(self._jobs) <= 512:
            return
        terminal = [
            job_id for job_id, entry in self._jobs.items()
            if entry["snapshot"].get("status") in {"completed", "failed", "cancelled"}
        ]
        for job_id in terminal[: len(self._jobs) - 512]:
            self._jobs.pop(job_id, None)

    @staticmethod
    def _find_free_port() -> int:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            return int(listener.getsockname()[1])
