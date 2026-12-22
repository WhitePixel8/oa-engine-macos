"""Spectral recovery for lossy / band-limited audio (MP3 128 kbit/s, old rips): find where the music is cut off and rebuild the missing top.

Not an AI model: the band just under the cutoff is copied upward with a single-sideband frequency shift (like SBR in HE-AAC), thinned out and
tilted down, so the top octave is no longer a black hole. It makes dull lossy files sound open again; it cannot bring back what was really lost.
"""
import re
import subprocess

import numpy as np

from .audio_decoder import AudioDecodeError

LEVELS = ("off", "light", "medium", "strong")
# how loud the copied band is relative to the band it came from (dB), per extra layer it drops further
_BASE_DB = {"light": -20.0, "medium": -14.0, "strong": -9.0}
_LAYER_DB = {"light": -8.0, "medium": -6.0, "strong": -5.0}
_MAX_TOP = 20000.0  # nothing is synthesised above this (also keeps clear of the Nyquist edge)


def _native_rate(ffmpeg: str, source) -> int:
    try:
        text = subprocess.run([ffmpeg, "-hide_banner", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source)], capture_output=True, text=True, errors="replace", timeout=60,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stderr
    except (OSError, subprocess.SubprocessError):
        return 44100
    match = re.search(r"(\d{4,6}) Hz", text)
    return min(int(match.group(1)), 48000) if match else 44100


def detect_cutoff(ffmpeg: str, source, seconds: int = 90) -> tuple[float | None, int]:
    """Return (cutoff in Hz or None when the file is already full band, the sample rate used for the analysis)."""
    rate = _native_rate(ffmpeg, source)
    if rate < 32000:
        return None, rate
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:a:0", "-t", str(seconds), "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"]
    try:
        raw = subprocess.run(command, capture_output=True, timeout=300, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise AudioDecodeError("Не удалось проанализировать спектр: " + str(error)[:160]) from error
    samples = np.frombuffer(raw[: len(raw) // 4 * 4], dtype="<f4")
    size = 4096
    if samples.size < size * 4:
        return None, rate
    frames = samples[: samples.size // size * size].reshape(-1, size) * np.hanning(size)
    # average power of the loud frames only: silence would hide the cutoff
    power = np.abs(np.fft.rfft(frames, axis=1)) ** 2
    loud = power.sum(axis=1) >= np.percentile(power.sum(axis=1), 40)
    spectrum = 10 * np.log10(power[loud].mean(axis=0) + 1e-20)
    hz = np.fft.rfftfreq(size, 1 / rate)
    step = hz[1]
    wide = max(2, int(400 / step))
    best, edge = 0.0, None
    for index in range(int(8000 / step), int(min(_MAX_TOP, rate / 2 * 0.97) / step) - wide):
        drop = spectrum[index - wide:index].mean() - spectrum[index:index + wide].mean()
        if drop > best:
            best, edge = drop, hz[index]
    # a real lowpass falls by tens of dB within a few hundred hertz; ordinary roll-off does not
    if edge is None or best < 18:
        return None, rate
    return float(edge), rate


def build_recovery_filter(cutoff: float, level: str, rate: int) -> str:
    """ffmpeg filter chain (single input, single output) that adds the copied bands above the cutoff."""
    if level not in _BASE_DB:
        raise ValueError("Неизвестный уровень восстановления.")
    top = min(_MAX_TOP, rate / 2 * 0.97)
    width = max(1500.0, min(top - cutoff, cutoff * 0.35))
    layers = max(1, int(np.ceil((top - cutoff) / width)))
    parts = ["aformat=sample_fmts=fltp,asplit=%d" % (layers + 1) + "".join("[s%d]" % i for i in range(layers + 1))]
    mix = "[s0]"
    for layer in range(1, layers + 1):
        low = cutoff - width * 0.9
        gain = _BASE_DB[level] + _LAYER_DB[level] * (layer - 1)
        parts.append(
            "[s%d]highpass=f=%.0f:p=2,highpass=f=%.0f:p=2,lowpass=f=%.0f:p=2,lowpass=f=%.0f:p=2,afreqshift=shift=%.0f,"
            "highpass=f=%.0f:p=2,lowpass=f=%.0f:p=2,volume=%.1fdB[r%d]" % (layer, low, low, cutoff, cutoff, width * layer * 0.9, cutoff, top, gain, layer))
        mix += "[r%d]" % layer
    parts.append("%samix=inputs=%d:normalize=0,alimiter=limit=0.98" % (mix, layers + 1))
    return ";".join(parts)
