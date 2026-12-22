from __future__ import annotations

import ctypes
import os
import struct
import re
import threading
import time
from pathlib import Path


_RELATION_PROCESSOR_CORE = 0
_RELATION_ALL = 0xFFFF
_ERROR_INSUFFICIENT_BUFFER = 122
_PROCESS_METRICS_LOCK = threading.Lock()
_PREVIOUS_PROCESS_CPU = None
_PREVIOUS_CORES = ()
_PREVIOUS_PROCESS_SAMPLE_AT = None


def _count_windows_processor_cores(records: bytes) -> int | None:
    offset = 0
    count = 0
    while offset + 8 <= len(records):
        relationship, record_size = struct.unpack_from("=II", records, offset)
        if record_size < 8 or offset + record_size > len(records):
            return None
        if relationship == _RELATION_PROCESSOR_CORE:
            count += 1
        offset += record_size
    return count if offset == len(records) and count else None


def _windows_physical_core_count() -> int | None:
    if os.name != "nt":
        return None
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        query = kernel32.GetLogicalProcessorInformationEx
        query.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32))
        query.restype = ctypes.c_bool
        required = ctypes.c_uint32()
        query(_RELATION_ALL, None, ctypes.byref(required))
        if ctypes.get_last_error() != _ERROR_INSUFFICIENT_BUFFER or not required.value:
            return None
        records = ctypes.create_string_buffer(required.value)
        if not query(_RELATION_ALL, records, ctypes.byref(required)):
            return None
        return _count_windows_processor_cores(records.raw[:required.value])
    except (AttributeError, OSError, ValueError):
        return None


def _linux_physical_core_count() -> int | None:
    cpu_root = Path("/sys/devices/system/cpu")
    core_ids = set()
    for cpu_path in cpu_root.glob("cpu[0-9]*"):
        topology = cpu_path / "topology"
        try:
            package_id = (topology / "physical_package_id").read_text(encoding="ascii").strip()
            core_id = (topology / "core_id").read_text(encoding="ascii").strip()
        except OSError:
            continue
        core_ids.add((package_id, core_id))
    return len(core_ids) or None


def get_processor_counts() -> dict[str, int | bool]:
    logical_processors = max(1, os.cpu_count() or 1)
    physical_cores = _windows_physical_core_count()
    if os.sys.platform == "darwin":
        import psutil
        physical_cores = psutil.cpu_count(logical=False)
    if physical_cores is None and os.name == "posix":
        physical_cores = _linux_physical_core_count()
    detected = physical_cores is not None
    return {
        "physical_cores": physical_cores if detected else 1,
        "logical_processors": logical_processors,
        "physical_cores_detected": detected,
    }


def _calculate_process_cpu_percent(previous: dict, current: dict, elapsed: float, logical_processors: int) -> float | None:
    if not previous or elapsed <= 0 or logical_processors <= 0:
        return None
    shared_processes = previous.keys() & current.keys()
    cpu_seconds = sum(max(0.0, current[process_id] - previous[process_id]) for process_id in shared_processes)
    return round(min(100.0, cpu_seconds / elapsed / logical_processors * 100.0), 1)


def get_process_metrics() -> dict[str, int | float | None]:
    global _PREVIOUS_PROCESS_CPU, _PREVIOUS_PROCESS_SAMPLE_AT, _PREVIOUS_CORES

    try:
        import psutil
    except ImportError:
        return {"cpu_percent": None, "memory_bytes": None, "process_count": 0}

    try:
        root = psutil.Process(os.getpid())
        processes = [root, *root.children(recursive=True)]
    except psutil.Error:
        return {"cpu_percent": None, "memory_bytes": None, "process_count": 0}

    process_cpu = {}
    memory_bytes = 0
    process_count = 0
    for process in processes:
        try:
            with process.oneshot():
                identity = (process.pid, process.create_time())
                times = process.cpu_times()
                memory = process.memory_info()
            process_cpu[identity] = times.user + times.system
            memory_bytes += memory.rss
            process_count += 1
        except psutil.Error:
            continue

    sampled_at = time.monotonic()
    with _PROCESS_METRICS_LOCK:
        cpu_percent = _calculate_process_cpu_percent(
            _PREVIOUS_PROCESS_CPU or {},
            process_cpu,
            sampled_at - _PREVIOUS_PROCESS_SAMPLE_AT if _PREVIOUS_PROCESS_SAMPLE_AT is not None else 0.0,
            max(1, os.cpu_count() or 1),
        )
        _PREVIOUS_PROCESS_CPU = process_cpu
        _PREVIOUS_PROCESS_SAMPLE_AT = sampled_at

        per_core = []
        if os.sys.platform == "darwin":
            cores = psutil.cpu_times(percpu=True)
            for old, new in zip(_PREVIOUS_CORES, cores):
                total = sum(new) - sum(old)
                busy = 1 - (new.idle - old.idle) / total if total > 0 else 0
                per_core.append(round(100 * min(1, max(0, busy))))
            _PREVIOUS_CORES = cores
    return {"cpu_per_core": per_core, "cpu_percent": cpu_percent, "memory_bytes": memory_bytes, "process_count": process_count}


_GPU_CACHE: dict = {"at": 0.0, "value": None}


def get_gpu_metrics() -> dict | None:
    """System-wide GPU utilization, refreshed at most once a second."""
    import shutil
    import subprocess

    now = time.monotonic()
    if now - _GPU_CACHE["at"] < 1.0:
        return _GPU_CACHE["value"]
    _GPU_CACHE["at"] = now
    tool = shutil.which("nvidia-smi")
    value = None
    if os.sys.platform == "darwin":
        try:
            output = subprocess.check_output(
                ["/usr/sbin/ioreg", "-r", "-c", "AGXAccelerator", "-d1"], timeout=2, text=True)
            name = re.search(r'"model"\s*=\s*"([^"]+)"', output)
            load = re.search(r'"Device Utilization %"\s*=\s*(\d+)', output)
            if load:
                value = {"gpu_name": name[1] if name else "Apple GPU",
                         "gpu_percent": int(load[1]), "gpu_shared_memory": True}
        except (OSError, subprocess.SubprocessError):
            pass
    elif tool:
        try:
            output = subprocess.run([tool, "--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
                                    capture_output=True, text=True, timeout=3, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            name, load, used, total = [part.strip() for part in output.splitlines()[0].split(",")[:4]]
            value = {"gpu_name": name, "gpu_percent": float(load), "gpu_memory_used_mb": float(used), "gpu_memory_total_mb": float(total)}
        except (OSError, ValueError, IndexError, subprocess.SubprocessError):
            value = None
    _GPU_CACHE["value"] = value
    return value
