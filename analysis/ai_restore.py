"""AI spectral restoration with Apollo (Kai Li, Yi Luo; band-sequence music restoration trained on MP3 24-128 kbit/s), run through onnxruntime.

The model lives in `ai-models/apollo/apollo_core.onnx` (see ai-models/README.md): only the neural part is exported, the STFT / inverse STFT
are done here with numpy (identical to torch.stft with center=True, hann window, n_fft=882, hop=441). Works on 44.1 kHz stereo.
"""
import os
import subprocess
import sys
from pathlib import Path

import numpy as np

from .audio_decoder import AudioDecodeError

SAMPLE_RATE = 44100
WINDOW = 882
HOP = 441
CHUNK_SECONDS = 10
OVERLAP_SECONDS = 1


def model_directory() -> Path:
    """`ai-models/apollo` next to the program (OA_AI_MODELS overrides the `ai-models` folder, e.g. for the installer)."""
    base = os.environ.get("OA_AI_MODELS")
    if base:
        return Path(base) / "apollo"
    if getattr(sys, "frozen", False):
        from app_paths import resource  # ai-models ships inside _internal in the built app
        return resource("ai-models") / "apollo"
    return Path(__file__).resolve().parent.parent / "ai-models" / "apollo"


def model_path() -> Path:
    return model_directory() / "apollo_core.onnx"


_dll_handles = []


def _onnxruntime():
    """Import onnxruntime; in the packaged program its DLL folder has to be registered first (same as the CLAP genre model does)."""
    root = Path(sys.executable).resolve().parent
    if hasattr(os, "add_dll_directory") and not _dll_handles:
        for folder in (root / "python-runtime" / "onnxruntime" / "capi", Path(getattr(sys, "_MEIPASS", root)) / "onnxruntime" / "capi", root / "onnxruntime" / "capi"):
            if folder.is_dir():
                _dll_handles.append(os.add_dll_directory(str(folder)))
    import onnxruntime
    return onnxruntime


def is_available() -> bool:
    try:
        _onnxruntime()
    except ImportError:
        return False
    return model_path().is_file()


_WINDOW = np.hanning(WINDOW + 1)[:-1].astype(np.float32)  # periodic hann, like torch.hann_window


def stft(signal: np.ndarray) -> np.ndarray:
    """(channels, samples) -> complex (channels, 442, frames); torch.stft(center=True, reflect)."""
    padded = np.pad(signal, ((0, 0), (WINDOW // 2, WINDOW // 2)), mode="reflect")
    frames = 1 + (padded.shape[1] - WINDOW) // HOP
    index = np.arange(WINDOW)[None, :] + HOP * np.arange(frames)[:, None]
    return np.fft.rfft(padded[:, index] * _WINDOW, axis=-1).transpose(0, 2, 1)


def istft(spectrum: np.ndarray, length: int) -> np.ndarray:
    channels, _, frames = spectrum.shape
    pieces = np.fft.irfft(spectrum.transpose(0, 2, 1), n=WINDOW, axis=-1).astype(np.float32) * _WINDOW
    total = WINDOW + HOP * (frames - 1)
    output = np.zeros((channels, total), np.float32)
    envelope = np.zeros(total, np.float32)
    for frame in range(frames):
        start = frame * HOP
        output[:, start:start + WINDOW] += pieces[:, frame]
        envelope[start:start + WINDOW] += _WINDOW ** 2
    output = output[:, WINDOW // 2:WINDOW // 2 + length] / np.maximum(envelope[WINDOW // 2:WINDOW // 2 + length], 1e-11)
    return output


_session = None


def _load_session():
    global _session
    if _session is None:
        ort = _onnxruntime()
        options = ort.SessionOptions()
        options.log_severity_level = 3
        providers = [name for name in ("DmlExecutionProvider", "CPUExecutionProvider") if name in ort.get_available_providers()]
        try:
            _session = ort.InferenceSession(str(model_path()), options, providers=providers)
        except Exception:  # a driver that cannot run the model: the CPU always can
            _session = ort.InferenceSession(str(model_path()), options, providers=["CPUExecutionProvider"])
    return _session


def _run_chunk(chunk: np.ndarray) -> np.ndarray:
    spectrum = stft(chunk)
    real, imag = _load_session().run(None, {"re": np.ascontiguousarray(spectrum.real, np.float32), "im": np.ascontiguousarray(spectrum.imag, np.float32)})
    return istft(real + 1j * imag, chunk.shape[1])


def restore(audio: np.ndarray, progress=None) -> np.ndarray:
    """(channels, samples) float32 at 44.1 kHz -> restored audio of the same shape (chunks of 10 s crossfaded over 1 s)."""
    total = audio.shape[1]
    size, overlap = CHUNK_SECONDS * SAMPLE_RATE, OVERLAP_SECONDS * SAMPLE_RATE
    if total <= size:
        return _run_chunk(audio)
    starts = [0]
    while starts[-1] + size < total:
        starts.append(starts[-1] + size - overlap)
    result = np.zeros_like(audio)
    weight = np.zeros(total, np.float32)
    for number, start in enumerate(starts):
        end = min(start + size, total)
        piece = _run_chunk(audio[:, start:end])
        fade = np.ones(end - start, np.float32)
        if number > 0:
            fade[:overlap] = np.linspace(0, 1, overlap, dtype=np.float32)
        if number < len(starts) - 1 and end - start >= overlap:
            fade[-overlap:] = np.minimum(fade[-overlap:], np.linspace(1, 0, overlap, dtype=np.float32))
        result[:, start:end] += piece * fade
        weight[start:end] += fade
        if progress:
            progress((number + 1) / len(starts))
    return result / np.maximum(weight, 1e-6)


def _band_power(signal: np.ndarray) -> float:
    """Power of 100 Hz - 4 kHz, measured on up to 200 evenly spread 4096-sample frames."""
    mono = signal.mean(axis=0)
    starts = np.linspace(0, max(mono.size - 4096, 0), 200).astype(int)
    frames = np.stack([mono[s:s + 4096] for s in starts]) * np.hanning(4096).astype(np.float32)
    power = (np.abs(np.fft.rfft(frames, axis=1)) ** 2).mean(axis=0)
    hz = np.fft.rfftfreq(4096, 1 / SAMPLE_RATE)
    return float(power[(hz > 100) & (hz < 4000)].sum()) + 1e-20


def _level_match(original: np.ndarray, restored: np.ndarray) -> float:
    return float(np.clip(np.sqrt(_band_power(original) / _band_power(restored)), 0.25, 4.0))


def restore_file(ffmpeg: str, source: Path, output_wav: Path, progress=None, timeout: int = 3600) -> Path:
    """Decode any file to 44.1 kHz stereo float, restore it and write a float WAV that the normal converter then finishes."""
    if not is_available():
        raise AudioDecodeError("ИИ-модель восстановления не найдена: папка ai-models/apollo.")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    decode = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:a:0", "-ac", "2", "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"]
    raw = subprocess.run(decode, capture_output=True, timeout=timeout, creationflags=flags).stdout
    samples = np.frombuffer(raw[: len(raw) // 8 * 8], dtype="<f4").reshape(-1, 2).T.copy()
    if samples.shape[1] < WINDOW * 4:
        raise AudioDecodeError("Файл слишком короткий для ИИ-восстановления.")
    restored = restore(samples, progress)
    # keep the loudness of the original: the model shifts the level a little, so match the 100 Hz - 4 kHz energy, and never clip
    restored *= min(_level_match(samples, restored), 0.98 / max(float(np.abs(restored).max()), 1e-6))
    encode = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-protocol_whitelist", "file,pipe,fd", "-i", "-", "-c:a", "pcm_f32le", str(output_wav)]
    result = subprocess.run(encode, input=np.ascontiguousarray(restored.T, dtype="<f4").tobytes(), capture_output=True, timeout=timeout, creationflags=flags)
    if result.returncode != 0 or not output_wav.is_file():
        raise AudioDecodeError("Не удалось записать результат ИИ-восстановления: " + result.stderr.decode(errors="replace")[-200:])
    return output_wav
