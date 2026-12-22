from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Any, Callable

import numpy as np
from . import metal_dsp

from . import auto_cue
from .audio_decoder import AudioDecodeCancelled, decode_audio_file


_AUDIO_ID_PATTERN = re.compile(r"[0-9a-f]{32}\Z")
_LOCAL_TASKS = frozenset({"bpm", "key", "energy", "genre", "waveform", "cues"})
_MAX_AUDIO_SECONDS = 3 * 60 * 60
_NOTES = ("C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B")
_CAMELOT_MAJOR = ("8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B")
_CAMELOT_MINOR = ("5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A")
_MAJOR_PROFILE = np.asarray((6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88), dtype=np.float64)
_MINOR_PROFILE = np.asarray((6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17), dtype=np.float64)


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(maximum, max(minimum, value))


def _resample(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return samples.astype(np.float32, copy=False)
    output_length = math.ceil(samples.size * target_rate / source_rate)
    positions = np.arange(output_length, dtype=np.float64) * source_rate / target_rate
    source_positions = np.arange(samples.size, dtype=np.float64)
    return np.interp(positions, source_positions, samples).astype(np.float32)


def _onset_envelope(samples: np.ndarray, sample_rate: int, frame_size: int = 1024, hop_size: int = 128) -> np.ndarray:
    if samples.size < frame_size * 3 or sample_rate <= 0:
        return np.empty(0, dtype=np.float32)
    starts = np.arange(1 + (samples.size - frame_size) // hop_size, dtype=np.int64) * hop_size
    squared = np.square(samples.astype(np.float64, copy=False))
    cumulative = np.concatenate((np.zeros(1, dtype=np.float64), np.cumsum(squared, dtype=np.float64)))
    rms = np.sqrt(np.maximum(0.0, cumulative[starts + frame_size] - cumulative[starts]) / frame_size)
    changes = np.maximum(0.0, np.diff(rms, prepend=rms[0])).astype(np.float32)
    average = float(np.sum(changes[1:], dtype=np.float64) / max(1, changes.size - 1))
    return np.maximum(0.0, changes - average * 0.2)


def estimate_tempo(samples: np.ndarray, sample_rate: int, minimum_bpm: int = 65, maximum_bpm: int = 180) -> dict[str, Any]:
    envelope = _onset_envelope(samples, sample_rate)
    if envelope.size < 24:
        return {"bpm": None, "confidence": 0.0}
    frames_per_second = sample_rate / 128
    minimum_lag = max(2, math.floor(60 * frames_per_second / maximum_bpm))
    maximum_lag = min(envelope.size - 2, math.ceil(60 * frames_per_second / minimum_bpm))
    correlations: dict[int, float] = {}
    best_lag = 0
    best_score = -math.inf
    second_score = -math.inf
    values = envelope.astype(np.float64, copy=False)
    for lag in range(minimum_lag, maximum_lag + 1):
        first = values[lag:]
        second = values[:-lag]
        product = float(np.dot(first, second))
        first_energy = float(np.dot(first, first))
        second_energy = float(np.dot(second, second))
        score = product / math.sqrt(max(1e-12, first_energy * second_energy))
        correlations[lag] = score
        if score > best_score:
            second_score = best_score
            best_score = score
            best_lag = lag
        elif score > second_score:
            second_score = score
    if not best_lag or best_score < 0.08:
        return {"bpm": None, "confidence": 0.0}
    for lag in (best_lag * 2, best_lag / 2):
        if minimum_lag <= lag <= maximum_lag and correlations.get(round(lag), 0.0) >= best_score * 0.92 and lag < best_lag:
            best_lag = round(lag)
    previous = correlations.get(best_lag - 1)
    current = correlations.get(best_lag)
    following = correlations.get(best_lag + 1)
    offset = 0.0
    if previous is not None and current is not None and following is not None:
        curvature = previous - 2 * current + following
        if math.isfinite(curvature) and abs(curvature) > 1e-12:
            offset = _clamp(0.5 * (previous - following) / curvature, -0.5, 0.5)
    bpm = 60 * frames_per_second / (best_lag + offset)
    confidence = _clamp((best_score - max(0.0, second_score)) * 1.8, 0.0, 1.0)
    return {"bpm": round(bpm), "confidence": round(confidence, 3)}


def _correlation(first: np.ndarray, second: np.ndarray) -> float:
    first_delta = first - np.mean(first)
    second_delta = second - np.mean(second)
    numerator = float(np.dot(first_delta, second_delta))
    denominator = math.sqrt(max(1e-12, float(np.dot(first_delta, first_delta) * np.dot(second_delta, second_delta))))
    return numerator / denominator


def _match_key(chroma: np.ndarray, major: np.ndarray, minor: np.ndarray) -> dict[str, Any]:
    best_score = -math.inf
    runner_up = -math.inf
    best_note = 0
    best_mode = "major"
    for note in range(12):
        for mode, profile in (("major", major), ("minor", minor)):
            score = _correlation(np.roll(chroma, -note), profile)
            if score > best_score:
                runner_up = best_score
                best_score = score
                best_note = note
                best_mode = mode
            elif score > runner_up:
                runner_up = score
    is_minor = best_mode == "minor"
    return {
        "key": f"{_NOTES[best_note]} {'minor' if is_minor else 'major'}",
        "camelot": (_CAMELOT_MINOR if is_minor else _CAMELOT_MAJOR)[best_note],
        "confidence": round(_clamp((best_score - runner_up) * 2.5, 0.0, 1.0), 3),
    }


# Same method as estimateKey in src/audio-analysis.js: change both together. The whole track, 8192-point frames (1.3 Hz apart at
# 11025 Hz), each bin shared between its two nearest semitones, each frame scaled to its own peak so loud drops do not outvote the
# rest. The old version read 9 s of audio from 55 Hz up with rounded bins: the kick's 55 Hz and A's extra bins put 56 of the owner's
# 109 tracks in 8A. Two answers: the classic profile for any music, and Essentia's "edma" profile (Faraldo 2016) for electronic
# music (the app picks it when the genre is electronic) - 29 -> 41 (classic) and 51 (edma) of 109 matched the Mixed In Key keys.
_EDMA_MAJOR = np.asarray((0.16519551, 0.04749026, 0.08293076, 0.06687112, 0.09994645, 0.09274123,
                          0.05294487, 0.13995079, 0.05117604, 0.09131817, 0.05591282, 0.05943778), dtype=np.float64)
_EDMA_MINOR = np.asarray((0.17235348, 0.04, 0.0761009, 0.12112714, 0.05150168, 0.08914627,
                          0.03988952, 0.14079103, 0.08916624, 0.05385052, 0.0617163, 0.05931569), dtype=np.float64)


def estimate_key(samples: np.ndarray, sample_rate: int, fft_size: int = 8192) -> dict[str, Any]:
    empty = {"key": None, "camelot": None, "confidence": 0.0, "chroma": [0.0] * 12, "electronic": None}
    if samples.size < fft_size or sample_rate <= 0:
        return empty
    frequencies = np.arange(fft_size // 2 + 1) * sample_rate / fft_size
    selected = (frequencies >= 60) & (frequencies <= 2000)
    midi = 69 + 12 * np.log2(frequencies[selected] / 440)
    lower = np.floor(midi)
    upper_share = midi - lower
    lower_class = np.mod(lower.astype(np.int64), 12)
    upper_class = np.mod(lower_class + 1, 12)
    hann = np.hanning(fft_size)
    chroma = np.zeros(12, dtype=np.float64)
    frames = np.lib.stride_tricks.sliding_window_view(samples, fft_size)[::fft_size // 2]
    spectra = (metal_dsp.spectra(frames, hann) if metal_dsp.active.get() else
               (np.abs(np.fft.rfft(frame.astype(np.float64, copy=False) * hann)) for frame in frames))
    for raw in spectra:
        spectrum = raw[selected]
        peak = float(spectrum.max())
        if peak < 1e-9:
            continue
        spectrum /= peak
        chroma += np.bincount(lower_class, weights=spectrum * (1 - upper_share), minlength=12)
        chroma += np.bincount(upper_class, weights=spectrum * upper_share, minlength=12)
    total = float(np.sum(chroma))
    if total < 1e-8:
        return empty
    normalized = chroma / total
    return {
        **_match_key(normalized, _MAJOR_PROFILE, _MINOR_PROFILE),
        "chroma": [round(float(value), 4) for value in normalized],
        "electronic": _match_key(normalized, _EDMA_MAJOR, _EDMA_MINOR),
    }


_ENERGY_FRAME = 4096
# Each part of the energy: (weight, value that scores 0, value that scores 1). Loudness alone put almost every mastered club
# track at 97-100 (they all sit near -8 dBFS), so energy also weighs tempo, how punchy the drums are, how bright the mix is
# and how much of the track runs at full power (long breaks lower it). Ranges come from 216 of the owner's tracks.
# The same formula is in src/audio-analysis.js (estimateEnergy): change both together.
_ENERGY_PARTS = {
    "loudness": (0.25, -16.0, -6.0),   # dBFS of the loud body of the track (75th percentile of 0.37 s frames)
    "tempo": (0.15, 100.0, 140.0),     # BPM (a half-time reading below 90 is doubled)
    "punch": (0.25, 0.075, 0.13),      # mean rise of the 12 ms loudness envelope, relative to its mean
    "brightness": (0.15, -2.4, -1.2),  # log10 share of spectrum above 2 kHz (hats, claps, synth tops)
    "drive": (0.20, 0.45, 0.80),       # share of the track within 3 dB of its loudest parts
}


def _energy_components(samples: np.ndarray, sample_rate: int, bpm: float | None) -> dict[str, float] | None:
    values = samples.astype(np.float64, copy=False)
    hop = max(1, sample_rate // 2)
    starts = np.arange(0, values.size - _ENERGY_FRAME + 1, hop)
    if starts.size < 4:
        return None
    frames = np.stack([values[start:start + _ENERGY_FRAME] for start in starts])
    decibels = 10 * np.log10(np.mean(np.square(frames), axis=1) + 1e-12)
    playing = decibels > decibels.max() - 30  # leave out silence and fade tails
    decibels = decibels[playing]
    window = np.hanning(_ENERGY_FRAME)
    spectrum = np.square(metal_dsp.spectra(frames[playing], window) if metal_dsp.active.get()
                         else np.abs(np.fft.rfft(frames[playing] * window, axis=1)))
    frequencies = np.fft.rfftfreq(_ENERGY_FRAME, 1 / sample_rate)
    high_share = spectrum[:, frequencies > 2000].sum(axis=1) / (spectrum.sum(axis=1) + 1e-12)
    small = 128
    envelope = np.sqrt(np.mean(np.square(values[: values.size // small * small].reshape(-1, small)), axis=1))
    tempo = float(bpm or estimate_tempo(samples, sample_rate)["bpm"] or 120.0)
    return {
        "loudness": float(np.percentile(decibels, 75)),
        "tempo": tempo * 2 if tempo < 90 else tempo,
        "punch": float(np.mean(np.maximum(0.0, np.diff(envelope))) / (np.mean(envelope) + 1e-12)),
        "brightness": math.log10(float(np.median(high_share)) + 1e-6),
        "drive": float(np.mean(decibels > np.percentile(decibels, 95) - 3)),
    }


def estimate_energy(samples: np.ndarray, sample_rate: int = 11025, bpm: float | None = None) -> dict[str, Any]:
    components = _energy_components(samples, sample_rate, bpm) if samples.size else None
    if components is None:
        return {"value": None, "label": "unknown", "components": {}}
    score = sum(weight * _clamp((components[name] - low) / (high - low), 0.0, 1.0) for name, (weight, low, high) in _ENERGY_PARTS.items())
    level = round(score * 100)
    label = "high" if level >= 72 else "medium" if level >= 42 else "low"
    return {"value": level, "label": label, "components": {name: round(value, 4) for name, value in components.items()}}


def make_amplitude_waveform(samples: np.ndarray, columns: int = 128) -> list[float]:
    if not samples.size:
        return []
    boundaries = np.floor(np.arange(columns + 1) * samples.size / columns).astype(np.int64)
    return [
        round(float(np.max(np.abs(samples[boundaries[index]:max(boundaries[index] + 1, boundaries[index + 1])]))), 3)
        for index in range(columns)
    ]


def make_frequency_waveform(samples: np.ndarray, sample_rate: int, columns: int = 1024) -> list[dict[str, float]]:
    if not samples.size or sample_rate <= 0:
        return []
    boundaries = np.floor(np.arange(columns + 1) * samples.size / columns).astype(np.int64)
    magnitudes: list[tuple[float, float, float]] = []
    nyquist = sample_rate / 2
    for index in range(columns):
        segment = samples[boundaries[index]:max(boundaries[index] + 1, boundaries[index + 1])].astype(np.float64, copy=False)
        spectrum = np.fft.rfft(segment)
        frequencies = np.fft.rfftfreq(segment.size, 1 / sample_rate)
        powers = np.square(np.abs(spectrum))
        bands = []
        for lower, upper in ((0.0, min(150.0, nyquist)), (min(150.0, nyquist), min(2000.0, nyquist)), (min(2000.0, nyquist), nyquist + 1)):
            selected = (frequencies >= lower) & (frequencies < upper)
            bands.append(math.sqrt(float(np.mean(powers[selected])) / max(1, segment.size)) if np.any(selected) else 0.0)
        magnitudes.append((bands[0], bands[1], bands[2]))
    maximum = max(1e-8, max(sum(bands) for bands in magnitudes))
    return [{"low": round(low / maximum, 3), "mid": round(mid / maximum, 3), "high": round(high / maximum, 3)} for low, mid, high in magnitudes]


def _slaney_hertz_to_mel(frequencies: np.ndarray) -> np.ndarray:
    values = frequencies.astype(np.float64, copy=True) * (3.0 / 200.0)
    log_region = frequencies >= 1000.0
    values[log_region] = 15.0 + np.log(frequencies[log_region] / 1000.0) * (27.0 / math.log(6.4))
    return values


def _slaney_mel_to_hertz(mels: np.ndarray) -> np.ndarray:
    values = 200.0 * mels / 3.0
    log_region = mels >= 15.0
    values[log_region] = 1000.0 * np.exp((math.log(6.4) / 27.0) * (mels[log_region] - 15.0))
    return values


def _make_slaney_mel_filters() -> np.ndarray:
    num_filters = 64
    num_bins = 513
    mel_points = np.linspace(_slaney_hertz_to_mel(np.asarray([50.0]))[0], _slaney_hertz_to_mel(np.asarray([14000.0]))[0], num_filters + 2)
    filter_frequencies = _slaney_mel_to_hertz(mel_points)
    fft_frequencies = np.linspace(0, 48000 // 2, num_bins)
    differences = np.diff(filter_frequencies)
    slopes = filter_frequencies[None, :] - fft_frequencies[:, None]
    down = -slopes[:, :-2] / differences[:-1]
    up = slopes[:, 2:] / differences[1:]
    bank = np.maximum(0.0, np.minimum(down, up))
    normalization = 2.0 / (filter_frequencies[2:num_filters + 2] - filter_frequencies[:num_filters])
    return (bank * normalization[None, :]).astype(np.float64)


_CLAP_MEL_FILTERS = _make_slaney_mel_filters()
_CLAP_WINDOW = np.hanning(1025)[:-1]


def _clap_features(samples: np.ndarray) -> np.ndarray:
    target_samples = 480_000
    if samples.size <= 0:
        raise ValueError("В аудиофайле нет звуковых данных.")
    if samples.size < target_samples:
        repeats = target_samples // samples.size
        if repeats > 1:
            samples = np.tile(samples, repeats)
        samples = np.pad(samples, (0, target_samples - samples.size), mode="constant")
    elif samples.size > target_samples:
        samples = samples[:target_samples]
    padded = np.pad(samples.astype(np.float64, copy=False), (512, 512), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, 1024)[::480]
    if metal_dsp.active.get():
        return metal_dsp.spectra(frames, _CLAP_WINDOW, _CLAP_MEL_FILTERS, power=True)
    spectrum = np.fft.rfft(frames * _CLAP_WINDOW[None, :], n=1024, axis=1)
    power = np.square(np.abs(spectrum))
    mel = power @ _CLAP_MEL_FILTERS
    return (10.0 * np.log10(np.maximum(mel, 1e-10))).astype(np.float32)


def choose_analysis_windows(samples: np.ndarray, sample_rate: int, window_seconds: int = 10) -> list[np.ndarray]:
    window_length = min(samples.size, max(1, sample_rate * window_seconds))
    if samples.size <= window_length:
        return [samples]
    starts = sorted(set(int((samples.size - window_length) * position) for position in (0.14, 0.5, 0.78)))
    return [samples[start:start + window_length] for start in starts]


_CLASSIC_POSITIONS = (0.14, 0.5, 0.78)
_EXTRA_POSITIONS = (0.26, 0.38, 0.62, 0.7, 0.88)


def choose_extended_windows(samples: np.ndarray, sample_rate: int, window_seconds: int = 10) -> tuple[list[np.ndarray], list[int]]:
    """Eight 10-second windows over the track instead of three, for a finer look at drops and breaks.
    Returns the windows and the indexes of the three classic ones: the stored whole-track embedding and genre profile are still
    made from those three, so everything the user has already labelled stays comparable."""
    window_length = min(samples.size, max(1, sample_rate * window_seconds))
    if samples.size <= window_length:
        return [samples], [0]
    starts = sorted(set(int((samples.size - window_length) * position) for position in _CLASSIC_POSITIONS + _EXTRA_POSITIONS))
    classic = [starts.index(int((samples.size - window_length) * position)) for position in _CLASSIC_POSITIONS]
    return [samples[start:start + window_length] for start in starts], sorted(set(classic))


def aggregate_genre_predictions(segment_predictions: list[list[dict[str, Any]]]) -> dict[str, Any]:
    if not segment_predictions:
        return {"top": [], "profile": {}, "agreement": 0.0, "confidence": "low", "margin": 0.0, "relativeMargin": 0.0}
    totals: dict[str, dict[str, float]] = {}
    winners: dict[str, int] = {}
    for predictions in segment_predictions:
        if predictions and predictions[0].get("genre"):
            winner = predictions[0]["genre"]
            winners[winner] = winners.get(winner, 0) + 1
        for prediction in predictions:
            genre = prediction.get("genre")
            score = prediction.get("score")
            if not genre or not isinstance(score, (int, float)) or not math.isfinite(score):
                continue
            total = totals.setdefault(genre, {"score": 0.0})
            total["score"] += float(score)
    top = [
        {"genre": genre, "score": values["score"] / len(segment_predictions), "votes": winners.get(genre, 0)}
        for genre, values in totals.items()
    ]
    top.sort(key=lambda item: item["score"], reverse=True)
    ranked = top[:3]
    profile = {item["genre"]: round(item["score"], 6) for item in top}
    agreement = ranked[0]["votes"] / len(segment_predictions) if ranked else 0.0
    margin = ranked[0]["score"] - ranked[1]["score"] if len(ranked) > 1 else ranked[0]["score"] if ranked else 0.0
    relative_margin = margin / ranked[0]["score"] if ranked and ranked[0]["score"] > 0 else 0.0
    confidence = "high" if agreement >= 0.8 and relative_margin >= 0.35 else "medium" if agreement >= 0.66 and relative_margin >= 0.12 else "low"
    return {
        "top": ranked,
        "profile": profile,
        "agreement": round(agreement, 2),
        "confidence": confidence,
        "margin": round(margin, 3),
        "relativeMargin": round(relative_margin, 3),
    }


class _OneAtATime:
    """An ONNX Runtime session whose run() is taken in turns (for the DirectML device, which is not safe to run concurrently)."""

    def __init__(self, session, lock) -> None:
        self._session, self._lock = session, lock

    def run(self, *args, **kwargs):
        with self._lock:
            return self._session.run(*args, **kwargs)


class LocalAudioAnalyzer:
    def _clap_model_path(self) -> Path:
        """The CLAP model: inside _internal in the built app (src moved there), next to the exe in older builds, in the sources."""
        relative = Path("src", "models", "Xenova", "clap-htsat-unfused", "onnx", "model_quantized.onnx")
        inside = self.app_root / "_internal" / relative
        return inside if inside.is_file() else self.app_root / relative

    def __init__(self, app_root: str | Path, staging_directory: str | Path) -> None:
        self.app_root = Path(app_root).resolve()
        self.staging_directory = Path(staging_directory).resolve()
        self._model_lock = threading.RLock()
        self._session = None
        self._tokenizer = None
        self._provider = ""
        self._compute_mode = ""
        self._compute_threads = 0
        self._ort = None
        self._dll_handles: list[Any] = []
        self._clap_text = None
        self._token_cache: dict[str, tuple[np.ndarray, np.ndarray, list[dict[str, str]]]] = {}
        self._beat_session = None
        self._beat_device = ""
        self._beat_key = None
        self._grid_cache = {}
        # one queue for everything on the graphics card: DirectML crashes the process when two sessions (the genre model and the
        # beat model) run at the same time from different threads, or when a session is created while another runs
        self._beat_run_lock = self._model_lock

    def health(self) -> dict[str, Any]:
        providers: list[str] = []
        try:
            providers = list(self._load_onnxruntime().get_available_providers())
        except Exception:
            providers = []
        with self._model_lock:
            return {
                "audio_dsp_in_engine": True,
                "genre_model_loaded": self._session is not None,
                "compute_provider": self._provider or ({"gpu": "DirectML", "cpu": "CPU"}.get(self._beat_device, "")),
                "beat_provider": self._beat_device,
                "available_providers": providers,
                "metal_available": metal_dsp.available(),
            }

    def analyze(
        self,
        audio_id: str,
        tasks: list[str],
        taxonomy: list[dict[str, str]],
        compute_mode: str = "auto",
        cpu_threads: int = 1,
        cancel_event: threading.Event | None = None,
        on_progress: Callable[[int, str], None] | None = None,
    ) -> dict[str, Any]:
        use_metal = compute_mode == "gpu" and metal_dsp.sys.platform == "darwin"
        if use_metal and not metal_dsp.available():
            raise RuntimeError("Metal недоступен. Выберите CPU.")
        token = metal_dsp.active.set(use_metal)
        try:
            return self._analyze_track(audio_id, tasks, taxonomy, "cpu" if use_metal else compute_mode,
                                       cpu_threads, cancel_event, on_progress)
        finally:
            metal_dsp.active.reset(token)

    def _analyze_track(self, audio_id, tasks, taxonomy, compute_mode, cpu_threads, cancel_event, on_progress):
        if not _AUDIO_ID_PATTERN.fullmatch(str(audio_id)):
            raise ValueError("Invalid staged audio identifier.")
        normalized_tasks = tuple(dict.fromkeys(str(task) for task in tasks))
        if not normalized_tasks or any(task not in _LOCAL_TASKS for task in normalized_tasks):
            raise ValueError("Local scanner received unsupported audio tasks.")
        if "genre" in normalized_tasks:
            taxonomy = self._normalize_taxonomy(taxonomy)
        else:
            taxonomy = []
        mode = compute_mode if compute_mode in {"auto", "gpu", "cpu"} else "auto"
        threads = max(1, min(256, int(cpu_threads or 1)))
        source_path = self.staging_directory / f"{audio_id}.audio"
        if not source_path.is_file():
            raise FileNotFoundError("Загруженный аудиофайл не найден во временном хранилище.")
        started = time.perf_counter()
        if on_progress:
            on_progress(4, "Движок готовит локальный анализ")
        with tempfile.TemporaryDirectory(prefix="oa-scanner-decode-") as decode_directory:
            decoded_path = Path(decode_directory) / "decoded.wav"
            decode_started = time.perf_counter()
            decode_audio_file(source_path, decoded_path, sample_rate=11025, channels=1, threads=1, cancel_event=cancel_event)
            samples, duration = self._read_decoded_audio(decoded_path)
            decode_ms = round((time.perf_counter() - decode_started) * 1000)
        self._check_cancelled(cancel_event)
        if on_progress:
            on_progress(32, "Считаю BPM, тональность и форму волны")
        dsp_started = time.perf_counter()
        result: dict[str, Any] = {"duration": duration}
        if "bpm" in normalized_tasks:
            result["bpm"] = estimate_tempo(samples, 11025)
        if "key" in normalized_tasks:
            result["key"] = estimate_key(samples, 11025)
        if "energy" in normalized_tasks:
            result["energy"] = estimate_energy(samples, 11025, (result.get("bpm") or {}).get("bpm"))
        result["waveform"] = make_amplitude_waveform(samples)
        result["waveformBands"] = make_frequency_waveform(samples, 11025)
        dsp_ms = round((time.perf_counter() - dsp_started) * 1000)
        self._check_cancelled(cancel_event)
        grid = None
        grid_ms = 0
        if "cues" in normalized_tasks or "bpm" in normalized_tasks:
            # BPM comes from the beat-tracking model too (on the graphics card in Auto): a tempo with decimals that matched Rekordbox on
            # 90 % of the owner's tracks, where the old autocorrelation gave whole numbers and more half/double mistakes. One run serves both.
            if on_progress:
                on_progress(40, "Сетка ударов" + (" и точки Auto Cue" if "cues" in normalized_tasks else ""))
            cues_started = time.perf_counter()
            try:
                grid = self._auto_cues(source_path, threads, cancel_event, mode, tempo_only="cues" not in normalized_tasks)
            except AudioDecodeCancelled:
                raise
            except Exception:
                if "cues" in normalized_tasks or mode == "gpu" or metal_dsp.active.get():
                    raise
                grid = None  # BPM alone: the old estimate below still answers
            if "cues" in normalized_tasks:
                result["cues"] = grid
            if "bpm" in normalized_tasks and grid and grid.get("bpm"):
                result["bpm"] = {"bpm": float(grid["bpm"]), "confidence": 0.9, "source": "beat-grid"}
            grid_ms = round((time.perf_counter() - cues_started) * 1000)
            dsp_ms += grid_ms
        self._check_cancelled(cancel_event)
        if "genre" in normalized_tasks:
            if on_progress:
                on_progress(48, "Подготавливаю аудио для локальной модели")
            fingerprint_started = time.perf_counter()
            result["fingerprint"] = self._file_fingerprint(source_path)
            fingerprint_ms = round((time.perf_counter() - fingerprint_started) * 1000)
            genre_started = time.perf_counter()
            result["genreResult"] = self._analyze_genre(samples, taxonomy, mode, threads, cancel_event, on_progress)
            from .genre_offline import enrich
            enrich(samples, result["genreResult"], (result.get("bpm") or {}).get("bpm"), result["fingerprint"])
            result["genreResult"]["performance"]["fingerprintMs"] = fingerprint_ms
            result["performance"] = {
                "decodeMs": decode_ms,
                "dspMs": dsp_ms,
                "genreMs": round((time.perf_counter() - genre_started) * 1000),
                "totalMs": round((time.perf_counter() - started) * 1000),
                "executionProvider": result["genreResult"]["executionProvider"],
            }
        else:
            result["performance"] = {
                "decodeMs": decode_ms,
                "dspMs": dsp_ms,
                "totalMs": round((time.perf_counter() - started) * 1000),
                "executionProvider": "DirectML" if grid and self._beat_device == "gpu" else "CPU",
            }
        result["performance"]["gridMs"] = grid_ms
        if metal_dsp.active.get() and set(normalized_tasks) & {"key", "energy", "bpm", "cues", "genre"}:
            result["performance"]["executionProvider"] = "Metal + CPU"
        self._check_cancelled(cancel_event)
        if on_progress:
            on_progress(95, "Локальный анализ завершён · сохраняю результат")
        return result

    def remove_staged_audio(self, audio_id: str) -> None:
        if _AUDIO_ID_PATTERN.fullmatch(str(audio_id)):
            (self.staging_directory / f"{audio_id}.audio").unlink(missing_ok=True)

    def _read_decoded_audio(self, path: Path) -> tuple[np.ndarray, float]:
        with wave.open(str(path), "rb") as decoded:
            if decoded.getnchannels() != 1 or decoded.getframerate() != 11025 or decoded.getsampwidth() != 2:
                raise ValueError("Локальный декодер вернул неожиданный формат аудио.")
            frame_count = decoded.getnframes()
            if frame_count <= 0 or frame_count > _MAX_AUDIO_SECONDS * decoded.getframerate():
                raise ValueError("Длительность аудио превышает допустимый предел в 3 часа.")
            raw = decoded.readframes(frame_count)
        samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
        if not samples.size:
            raise ValueError("В аудиофайле нет звуковых данных.")
        return samples, samples.size / 11025

    @staticmethod
    def _file_fingerprint(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        return "engine-file-sha256-v1:" + digest.hexdigest()

    @staticmethod
    def _normalize_taxonomy(taxonomy: list[dict[str, str]]) -> list[dict[str, str]]:
        if not isinstance(taxonomy, list) or not 1 <= len(taxonomy) <= 512:
            raise ValueError("Genre taxonomy is missing or outside the allowed size.")
        normalized = []
        seen = set()
        for item in taxonomy:
            if not isinstance(item, dict):
                raise ValueError("Invalid genre taxonomy row.")
            name = str(item.get("name") or "").strip()[:160]
            prompt = str(item.get("prompt") or "").strip()[:1200]
            family = str(item.get("family") or "").strip()[:160]
            if not name or not prompt or name.casefold() in seen:
                raise ValueError("Genre taxonomy contains an empty or duplicate label.")
            seen.add(name.casefold())
            normalized.append({"name": name, "prompt": prompt, "family": family})
        return normalized

    def _load_onnxruntime(self):
        if self._ort is not None:
            return self._ort
        candidates = [
            self.app_root / "python-runtime" / "onnxruntime" / "capi",
            Path(getattr(sys, "_MEIPASS", self.app_root)) / "onnxruntime" / "capi",
            Path(sys.executable).resolve().parent / "onnxruntime" / "capi",
        ]
        if hasattr(os, "add_dll_directory"):
            for candidate in candidates:
                if candidate.is_dir():
                    self._dll_handles.append(os.add_dll_directory(str(candidate)))
        import onnxruntime

        capi_directory = Path(onnxruntime.__file__).resolve().parent / "capi"
        if hasattr(os, "add_dll_directory") and capi_directory.is_dir():
            self._dll_handles.append(os.add_dll_directory(str(capi_directory)))
        self._ort = onnxruntime
        return onnxruntime

    def _ensure_model(self, compute_mode: str, cpu_threads: int):
        with self._model_lock:
            if self._session is not None and self._compute_mode == compute_mode and self._compute_threads == cpu_threads:
                return self._session, self._tokenizer, self._provider
            ort = self._load_onnxruntime()
            available = set(ort.get_available_providers())
            if compute_mode == "gpu" and "DmlExecutionProvider" not in available:
                raise RuntimeError("Режим GPU выбран, но ONNX Runtime DirectML недоступен. Выбери Авто или CPU.")
            model_path = self._clap_model_path()
            tokenizer_path = model_path.parents[1] / "tokenizer.json"
            if not model_path.is_file() or not tokenizer_path.is_file():
                raise RuntimeError("В приложении отсутствуют локальная модель CLAP или её токенизатор.")
            wants_gpu = compute_mode != "cpu" and "DmlExecutionProvider" in available
            provider = "DmlExecutionProvider" if wants_gpu else "CPUExecutionProvider"
            try:
                session = self._create_session(ort, model_path, provider, cpu_threads)
            except Exception:
                if not wants_gpu or compute_mode == "gpu":
                    raise
                provider = "CPUExecutionProvider"
                session = self._create_session(ort, model_path, provider, cpu_threads)
            active_providers = session.get_providers()
            if provider not in active_providers:
                raise RuntimeError("ONNX Runtime не активировал выбранный вычислительный провайдер.")
            from tokenizers import Tokenizer

            tokenizer = Tokenizer.from_file(str(tokenizer_path))
            tokenizer.enable_truncation(max_length=512)
            tokenizer.enable_padding(pad_id=1, pad_token="<pad>", direction="right")
            self._session = session
            self._tokenizer = tokenizer
            self._provider = "DirectML" if provider == "DmlExecutionProvider" else "CPU"
            self._compute_mode = compute_mode
            self._compute_threads = cpu_threads
            self._clap_text = None
            self._token_cache.clear()
            return self._session, self._tokenizer, self._provider

    @staticmethod
    def _create_session(ort, model_path: Path, provider: str, cpu_threads: int):
        options = ort.SessionOptions()
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        options.intra_op_num_threads = cpu_threads
        options.inter_op_num_threads = 1
        options.enable_mem_pattern = False
        providers = ["DmlExecutionProvider", "CPUExecutionProvider"] if provider == "DmlExecutionProvider" else ["CPUExecutionProvider"]
        return ort.InferenceSession(str(model_path), sess_options=options, providers=providers)

    def _tokenized_prompts(self, tokenizer, taxonomy: list[dict[str, str]]) -> tuple[np.ndarray, np.ndarray, list[dict[str, str]]]:
        key = hashlib.sha256(json.dumps(taxonomy, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        cached = self._token_cache.get(key)
        if cached is not None:
            return cached
        prompts = [item["prompt"] for item in taxonomy]
        encodings = tokenizer.encode_batch(prompts)
        max_tokens = max(len(encoding.ids) for encoding in encodings)
        input_ids = np.full((len(encodings), max_tokens), 1, dtype=np.int64)
        attention_mask = np.zeros((len(encodings), max_tokens), dtype=np.int64)
        for index, encoding in enumerate(encodings):
            input_ids[index, :len(encoding.ids)] = encoding.ids
            attention_mask[index, :len(encoding.attention_mask)] = encoding.attention_mask
        cached = (input_ids, attention_mask, taxonomy)
        if len(self._token_cache) >= 4:
            self._token_cache.pop(next(iter(self._token_cache)))
        self._token_cache[key] = cached
        return cached

    def _run_clap(self, session, feeds):
        """Reuse the text branch only for identical prompts on the same CPU session (under _model_lock)."""
        outputs = ["logits_per_audio", "audio_embeds"]
        if not hasattr(session, "get_outputs") or "text_embeds" not in {o.name for o in session.get_outputs()}:
            return session.run(outputs, feeds)
        ids, mask = feeds["input_ids"], feeds["attention_mask"]
        cached = self._clap_text
        if cached is not None and cached[0] is session and cached[1] is ids and cached[2] is mask:
            weights = cached[3]
            if weights is not None:
                options = self._ort.RunOptions()
                options.only_execute_path_to_fetches = True
                audio = session.run(["audio_embeds"], {**feeds, "input_ids": ids[:1],
                                    "attention_mask": mask[:1]}, options)[0]
                return audio @ weights, audio
            return session.run(outputs, feeds)
        logits, audio, text = session.run(outputs + ["text_embeds"], feeds)
        # The shipped CLAP graph uses a learned scalar times normalized audio/text dot products.
        # Check that identity on the first real batch before enabling the fast path.
        dot = audio @ text.T
        norm = float(np.sum(dot * dot, dtype=np.float64))
        weights = None
        if norm > 1e-10:
            scale = float(np.sum(logits * dot, dtype=np.float64)) / norm
            candidate = np.ascontiguousarray(text.T * scale)
            if np.allclose(logits, audio @ candidate, rtol=1e-5, atol=1e-5):
                weights = candidate
        self._clap_text = (session, ids, mask, weights)
        return logits, audio

    def _analyze_genre(
        self,
        samples: np.ndarray,
        taxonomy: list[dict[str, str]],
        compute_mode: str,
        cpu_threads: int,
        cancel_event: threading.Event | None,
        on_progress: Callable[[int, str], None] | None,
    ) -> dict[str, Any]:
        self._check_cancelled(cancel_event)
        model_started = time.perf_counter()
        session, tokenizer, provider = self._ensure_model(compute_mode, cpu_threads)
        model_load_ms = round((time.perf_counter() - model_started) * 1000)
        input_ids, attention_mask, labels = self._tokenized_prompts(tokenizer, taxonomy)
        windows, classic = choose_extended_windows(samples, 11025, 10)
        features_started = time.perf_counter()
        model_windows = [_resample(window, 11025, 48000) for window in windows]
        input_features = np.stack([_clap_features(window) for window in model_windows], axis=0)[:, None, :, :]
        if metal_dsp.active.get():
            provider = "Metal + CPU"
        feature_extraction_ms = round((time.perf_counter() - features_started) * 1000)
        self._check_cancelled(cancel_event)
        if on_progress:
            on_progress(77, "Определяю жанр локальной моделью · " + provider)
        inference_started = time.perf_counter()
        feeds = {"input_ids": input_ids, "input_features": input_features, "attention_mask": attention_mask}
        try:
            with self._model_lock:
                outputs = (self._run_clap(session, feeds) if provider in ("CPU", "Metal + CPU")
                           else session.run(["logits_per_audio", "audio_embeds"], feeds))
        except Exception:
            if compute_mode != "auto" or provider != "DirectML":
                raise
            ort = self._load_onnxruntime()
            model_path = self._clap_model_path()
            session = self._create_session(ort, model_path, "CPUExecutionProvider", cpu_threads)
            with self._model_lock:
                self._session = session
                self._provider = "CPU"
                self._compute_mode = compute_mode
                self._compute_threads = cpu_threads
                outputs = session.run(["logits_per_audio", "audio_embeds"], feeds)
            provider = "CPU"
            if on_progress:
                on_progress(80, "DirectML недоступен для этой модели · продолжаю на CPU")
        inference_ms = round((time.perf_counter() - inference_started) * 1000)
        self._check_cancelled(cancel_event)
        logits, all_embeddings = outputs
        logits = np.asarray(logits)[classic]
        audio_embeddings = np.asarray(all_embeddings)[classic]
        segment_predictions: list[list[dict[str, Any]]] = []
        for segment_logits in logits:
            maximum = float(np.max(segment_logits))
            exponentials = np.exp(segment_logits - maximum)
            probabilities = exponentials / max(1e-30, float(np.sum(exponentials)))
            segment_predictions.append([
                {"genre": labels[index]["name"], "score": float(probabilities[index])}
                for index in range(len(labels))
            ])
            segment_predictions[-1].sort(key=lambda prediction: prediction["score"], reverse=True)
        aggregate = aggregate_genre_predictions(segment_predictions)
        embedding_values = np.mean(np.asarray(audio_embeddings, dtype=np.float64), axis=0)
        magnitude = float(np.linalg.norm(embedding_values))
        embedding = [round(float(value / magnitude), 7) for value in embedding_values] if magnitude > 1e-12 else None
        family_by_name = {item["name"]: item["family"] for item in labels}
        top = aggregate["top"]
        secondary = ""
        dance_families = {"House", "Techno", "Breaks and bass", "Trance", "Disco and groove"}
        if len(top) > 1 and aggregate["confidence"] != "low":
            first_family = family_by_name.get(top[0]["genre"], "")
            if first_family in dance_families and first_family == family_by_name.get(top[1]["genre"], "") \
                    and top[1]["votes"] >= 2 and top[1]["score"] >= top[0]["score"] * 0.78:
                secondary = top[1]["genre"]
        segment_labels = ("Открытие", "Середина", "Финал")
        # Every window's own embedding: the personal classifier lets them vote and notices when they disagree.
        window_embeddings = []
        for values in np.asarray(all_embeddings, dtype=np.float64):
            length = float(np.linalg.norm(values))
            if length > 1e-12:
                window_embeddings.append([round(float(value / length), 4) for value in values])
        return {
            **aggregate,
            "secondaryGenre": secondary,
            "embedding": embedding,
            "windowEmbeddings": window_embeddings,
            "embeddingError": "" if embedding else "CLAP не вернул вектор размером 512 признаков.",
            "performance": {
                "featureExtractionMs": feature_extraction_ms,
                "inferenceMs": inference_ms,
                "audioEmbeddingMs": 0,
                "modelCalls": 1,
                "batchSize": len(windows),
                "modelLoadMs": model_load_ms,
            },
            "executionProvider": provider,
            "segments": [
                {"label": segment_labels[index] if index < len(segment_labels) else "Фрагмент", "top": predictions[:3]}
                for index, predictions in enumerate(segment_predictions)
            ],
        }

    def _beat_model(self, compute_mode: str, threads: int):
        """The Beat This! session. Auto and GPU run it on the graphics card (DirectML): 8x faster than the CPU with the same beats
        (checked on a whole track: logits within 1e-4, identical beat lists). A card that cannot run it falls back to the CPU in Auto."""
        with self._model_lock:
            wanted = "cpu" if compute_mode == "cpu" else "gpu"
            key = (compute_mode, threads)
            if self._beat_session is not None and self._beat_key == key:
                return self._beat_session
            model = auto_cue.model_directory() / "beat_this.onnx"
            if not model.is_file():
                raise FileNotFoundError("Модель Auto Cue не найдена: ai-models/beat-this/beat_this.onnx.")
            ort = self._load_onnxruntime()
            options = ort.SessionOptions()
            options.log_severity_level = 3
            options.intra_op_num_threads = max(1, min(threads, os.cpu_count() or 1))
            options.add_session_config_entry("session.intra_op.allow_spinning", "0")
            session = None
            if compute_mode == "gpu" and "DmlExecutionProvider" not in ort.get_available_providers():
                raise RuntimeError("Режим GPU выбран, но ONNX Runtime DirectML недоступен. Выбери Авто или CPU.")
            if wanted == "gpu" and "DmlExecutionProvider" in ort.get_available_providers():
                options.enable_mem_pattern = False  # required by DirectML
                options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                try:
                    session = ort.InferenceSession(str(model), options, providers=["DmlExecutionProvider", "CPUExecutionProvider"])
                    if "DmlExecutionProvider" not in session.get_providers():
                        session = None
                        raise RuntimeError("ONNX Runtime не активировал выбранный вычислительный провайдер.")
                except Exception:  # noqa: BLE001 - an old card or driver: the CPU still works
                    if compute_mode == "gpu":
                        raise
            if session is None:
                session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
                wanted = "cpu"
            else:
                # DirectML cannot run one session from several threads at once (the engine scans several tracks in parallel):
                # concurrent runs crash the whole process. One window takes 0.04 s on the card, so taking turns costs nothing.
                session = _OneAtATime(session, self._beat_run_lock)
            self._beat_session, self._beat_device, self._beat_key = session, wanted, key
            return session

    def _auto_cues(self, source_path: Path, threads: int, cancel_event: threading.Event | None, compute_mode: str = "auto", *, tempo_only=False) -> dict[str, Any] | None:
        """Beat grid and hot cues (analysis/auto_cue.py). Decoded again at the model's own 22050 Hz, both channels averaged:
        ffmpeg's own mono mix is louder by about 3 dB, and the model's log features would move the beats."""
        with tempfile.TemporaryDirectory(prefix="oa-scanner-cues-") as directory:
            decoded = Path(directory) / "cues.wav"
            decode_audio_file(source_path, decoded, sample_rate=auto_cue.SAMPLE_RATE, channels=2, threads=1, cancel_event=cancel_event)
            with wave.open(str(decoded), "rb") as reader:
                stereo = np.frombuffer(reader.readframes(reader.getnframes()), dtype="<i2").reshape(-1, 2)
        # Staging IDs and tags can change between scans. Compare all decoded
        # frames, keeping only the digest and grid in this scanner process.
        self._check_cancelled(cancel_event)
        key = (compute_mode, threads, metal_dsp.active.get(), tempo_only, hashlib.sha256(stereo).digest())
        with self._model_lock:
            if key in self._grid_cache:
                return copy.deepcopy(self._grid_cache[key])
        samples = stereo.astype(np.float32).mean(axis=1) / 32768.0
        session = self._beat_model(compute_mode, threads)
        try:
            from . import beat_cache
            def cached_peaks(compute):
                return beat_cache.detect(compute, key[-1], (auto_cue.VERSION, *key[:3]),
                                         auto_cue.model_directory() / "beat_this.onnx")

            grid = auto_cue.analyze(session, samples, cancel=lambda: self._check_cancelled(cancel_event),
                                    tempo_only=tempo_only, peak_cache=cached_peaks)
        except AudioDecodeCancelled:
            raise
        except Exception:  # noqa: BLE001 - the card failed in the middle of a track: once more on the CPU (Auto only)
            if compute_mode != "auto" or self._beat_device != "gpu":
                raise
            with self._model_lock:
                self._beat_session = None
            return auto_cue.analyze(self._beat_model("cpu", threads), samples, cancel=lambda: self._check_cancelled(cancel_event), tempo_only=tempo_only)

        self._check_cancelled(cancel_event)
        if grid and grid.get("bpm"):
            with self._model_lock:
                if len(self._grid_cache) >= 128:
                    self._grid_cache.pop(next(iter(self._grid_cache)))
                self._grid_cache[key] = copy.deepcopy(grid)
        return grid

    @staticmethod
    def _check_cancelled(cancel_event: threading.Event | None) -> None:
        if cancel_event is not None and cancel_event.is_set():
            raise AudioDecodeCancelled("Анализ остановлен пользователем.")
