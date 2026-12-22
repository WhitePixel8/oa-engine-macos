"""Bounded Metal FFT batches. Keep MLX streams on a single worker across scans."""
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from functools import lru_cache
import sys
import numpy as np

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="oa-metal")
active = ContextVar("metal_dsp", default=False)


def _compute(frames, window, filters, power):
    import mlx.core as mx
    if not mx.metal.is_available():
        raise RuntimeError("Metal unavailable")
    with mx.stream(mx.gpu):
        data = mx.array(np.ascontiguousarray(frames, dtype=np.float32))
        mag = mx.abs(mx.fft.rfft(data * mx.array(window.astype(np.float32))))
        if filters is not None:
            bank = mx.array(filters.astype(np.float32))
            if power:
                mag = 10 * mx.log10(mx.maximum((mag * mag) @ bank, 1e-10))
            else:
                mag = mx.log1p((mag @ bank) * (1000 / len(window)**0.5))
        return np.array(mag, copy=True)


@lru_cache(maxsize=1)
def available():
    if sys.platform != "darwin":
        return False
    try:
        test = _worker.submit(_compute, np.ones((1, 1024)), np.ones(1024), None, False).result()
        return bool(test[0, 0] == 1024)
    except Exception:
        return False


def spectra(frames, window, filters=None, power=False):
    width = len(window) // 2 + 1 if filters is None else filters.shape[1]
    output = np.empty((len(frames), width), dtype=np.float32)
    batch = 1048576 // len(window)
    for start in range(0, len(frames), batch):
        output[start:start + batch] = _worker.submit(
            _compute, frames[start:start + batch], window, filters, power
        ).result()
    return output
