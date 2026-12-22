"""Track mastering for DJ sets: repair clipped peaks, bring every track to one loudness, a gentle lookahead limiter, optional tuning to A=440.

Our own implementation of the idea behind tools like Platinum Notes: plain signal processing with numpy and the bundled FFmpeg, no models.
Timing is kept sample-exact (the limiter compensates its own delay, the pitch shift does not change the tempo), so cue points stay valid.
"""
import re
import subprocess
from pathlib import Path

import numpy as np

from .audio_decoder import AudioDecodeError, ffmpeg_executable

OUTPUT_FORMATS = {"wav", "aiff", "flac", "mp3"}
TARGET_RANGE = (-16.0, -6.0)   # LUFS a person may pick
CEILING_DB = -1.0              # the limiter keeps (oversampled) peaks this far below full scale
MP3_CEILING_DB = -1.5          # the MP3 encoder adds its own overshoot: on real tracks up to +0.7 dB more than the WAV result
CLIP_SHARE = 0.985             # a sample this close to the channel's own peak, in a run of 2+, is a flattened (clipped) peak
MAX_REPAIR = 48                # longer flat runs are not peaks but squared-off bass: left alone
PITCH_MIN_CENTS = 8.0          # smaller tuning offsets are not worth a pitch shift
TUNING_MIN_AGREEMENT = 0.18    # tuned on 109 real club tracks: below this the spectral peaks do not agree on a tuning
TUNING_MAX_SPREAD = 4.0        # cents the coarse and the fine estimate may differ by
OVERSAMPLED_RATE = 192000      # the limiter works at up to 4x the rate, so it also catches peaks between the samples (true peak)
WAVE_POINTS = 800
BAND_SPLITS = (200.0, 2200.0)  # low / mid / high, the same split as the player's RGB waveform (src/dock-wave.js)
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class MasteringError(AudioDecodeError):
    pass


def _run(command, timeout, data=None):
    try:
        command = [command[0], "-filter_threads", "1", "-threads", "1", *command[1:]]
        result = subprocess.run(command, input=data, capture_output=True, timeout=timeout, creationflags=_NO_WINDOW)
    except subprocess.TimeoutExpired as error:
        raise MasteringError("Обработка трека заняла слишком много времени.") from error
    except OSError as error:
        raise MasteringError("Не удалось запустить FFmpeg: " + str(error)[:160]) from error
    if result.returncode != 0:
        raise MasteringError("FFmpeg не смог обработать файл: " + result.stderr.decode("utf-8", "replace").strip()[-240:])
    return result


def _loudness(stderr: bytes) -> float | None:
    """Integrated loudness from the summary ebur128 prints at the end."""
    found = re.findall(r"I:\s+(-?[\d.]+|-inf) LUFS", stderr.decode("utf-8", "replace"))
    return None if not found or found[-1] == "-inf" else float(found[-1])


def _source_rate(ffmpeg: str, source: Path) -> int:
    probe = subprocess.run([ffmpeg, "-hide_banner", "-nostdin", "-i", str(source)], capture_output=True, text=True, errors="replace", timeout=60, creationflags=_NO_WINDOW)
    match = re.search(r"Audio:.*?(\d{4,6}) Hz", probe.stderr)
    return int(match.group(1)) if match else 44100


def _decode_measured(ffmpeg: str, source: Path, rate: int, timeout: int, verify=False) -> tuple[np.ndarray, float | None, float | None]:
    """Whole file as float32 stereo at its own rate, plus its integrated loudness (measured in the same pass)."""
    result = _run([ffmpeg, "-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-i", str(source), "-map", "0:a:0",
                   "-af", "ebur128=framelog=quiet:peak=true" if verify else "ebur128=framelog=quiet", "-ac", "2", "-ar", str(rate), "-f", "f32le", "pipe:1"], timeout)
    audio = np.frombuffer(result.stdout, dtype=np.float32)
    if audio.size < rate:  # under half a second of stereo: nothing to master
        raise MasteringError("В файле нет звука или он слишком короткий.")
    peaks = re.findall(rb"Peak:\s+(-?[\d.]+) dBFS", result.stderr) if verify else []
    return audio[: audio.size // 2 * 2].reshape(-1, 2).copy(), _loudness(result.stderr), float(peaks[-1]) if peaks else None


def decode(ffmpeg: str, source: Path, rate: int, timeout: int) -> tuple[np.ndarray, float | None]:
    audio, level, _ = _decode_measured(ffmpeg, source, rate, timeout)
    return audio, level


# Half-octave stereo power, sampled across the whole track. Never sum opposite-phase channels.
EQ_HZ = [31, 44, 63, 88, 125, 177, 250, 354, 500, 707, 1000, 1414, 2000, 2828, 4000, 5657, 8000, 11314, 16000]


def _band_levels(audio, rate):
    size = min(len(audio), 8192)
    starts = np.linspace(0, len(audio) - size, min(384, 1 + len(audio) // (size // 2)), dtype=int)
    window = np.hanning(size).astype(np.float32)
    power = np.zeros(size // 2 + 1)
    for chunk in np.array_split(starts, (len(starts) + 31) // 32):
        frames = audio[chunk[:, None] + np.arange(size)]
        fft = np.fft.rfft(frames * window[None, :, None], axis=1)
        power += (np.abs(fft) ** 2).sum(axis=(0, 2))
    power /= len(starts) * size * np.sum(window ** 2)
    hz = np.fft.rfftfreq(size, 1 / rate)
    centers = np.array(EQ_HZ)
    edges = np.r_[22, np.sqrt(centers[1:] * centers[:-1]), 20000]
    values = np.histogram(hz, bins=edges, weights=power)[0]
    return np.round(10 * np.log10(np.maximum(values, 1e-12)), 2)


def _lagrange_weights(length: int) -> np.ndarray:
    """(length, 4) weights: the cubic through the two samples before and the two after a flat run, evaluated inside the run."""
    nodes = np.array([-2.0, -1.0, length, length + 1.0])
    inside = np.arange(length, dtype=np.float64)
    weights = np.ones((length, 4))
    for j in range(4):
        for m in range(4):
            if m != j:
                weights[:, j] *= (inside - nodes[m]) / (nodes[j] - nodes[m])
    return weights


def repair_clipping(audio: np.ndarray, marks: list | None = None, *, measure_only=False) -> int:
    """Rebuilds flattened peaks in place (cubic through the neighbours, never below the flat top); returns how many samples were clipped.
    `marks` (optional) collects the first sample of every clipped run, for the "where peaks were repaired" lines of the waveform.

    Runs of the same length are repaired together as one matrix product, so a track with tens of thousands of clips takes milliseconds."""
    clipped = 0
    for channel in range(audio.shape[1]):
        signal = audio[:, channel]
        peak = float(np.abs(signal).max())
        if peak < 0.5:
            continue  # a quiet master has no flattened peaks
        hot = np.abs(signal) >= peak * CLIP_SHARE
        edges = np.diff(np.concatenate(([0], hot.view(np.int8), [0])))
        starts, ends = np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)
        lengths = ends - starts
        runs = lengths >= 2
        clipped += int(lengths[runs].sum())
        if marks is not None:
            marks.append(starts[runs])
        if measure_only:
            continue
        fixable = runs & (lengths <= MAX_REPAIR) & (starts >= 2) & (ends + 2 <= signal.size)
        for length in np.unique(lengths[fixable]):
            first = starts[fixable & (lengths == length)]
            around = signal[np.stack([first - 2, first - 1, first + length, first + length + 1], axis=1)]  # (runs, 4)
            curve = around @ _lagrange_weights(int(length)).T                                              # (runs, length)
            index = first[:, None] + np.arange(length)
            flat = signal[index]
            # the rebuilt top keeps the sign of the flat part and is never lower than it; capped at +6 dB so a wild fit cannot explode
            signal[index] = np.sign(flat) * np.clip(np.abs(curve), np.abs(flat), peak * 2.0)
    return clipped


def _tuning_vector(mono: np.ndarray, rate: int, size: int, low_hz: float, high_hz: float) -> complex:
    """Mean of the strongest spectral peaks of 48 frames on the semitone circle: angle = offset from A=440, length = how well they agree (0..1)."""
    starts = np.linspace(mono.size * 0.1, mono.size * 0.9 - size, 48).astype(int)
    frames = mono[starts[:, None] + np.arange(size)] * np.hanning(size)
    spectrum = np.abs(np.fft.rfft(frames, axis=1)) + 1e-12
    low, high = int(low_hz * size / rate), int(high_hz * size / rate)
    band = spectrum[:, low - 1: high + 1]
    middle = band[:, 1:-1]
    is_peak = (middle > band[:, :-2]) & (middle >= band[:, 2:]) & (middle > middle.max(axis=1, keepdims=True) * 0.1)
    rows, columns = np.nonzero(is_peak)
    if columns.size < 20:
        return 0j
    left, centre, right = np.log(band[rows, columns]), np.log(band[rows, columns + 1]), np.log(band[rows, columns + 2])
    curvature = left - 2 * centre + right
    shift = 0.5 * (left - right) / np.where(curvature == 0, -1e-9, curvature)  # parabolic interpolation of the true peak
    frequency = (low + columns + np.clip(shift, -0.5, 0.5)) * rate / size
    angle = (1200 * np.log2(frequency / 440.0) / 100.0) * 2 * np.pi
    weights = middle[rows, columns]
    return complex((weights * np.exp(1j * angle)).sum() / weights.sum())


def tuning_offset(audio: np.ndarray, rate: int) -> tuple[float, bool]:
    """How far the track's tuning is from A=440 in cents (-50..50), and whether that is trustworthy enough to correct.

    Drums and noise make a single estimate wander (on real club tracks two resolutions disagreed by up to 50 cents), so the offset counts only
    when the peaks agree (TUNING_MIN_AGREEMENT) and a coarse and a fine resolution give the same answer (TUNING_MAX_SPREAD cents)."""
    mono = audio.mean(axis=1)
    if mono.size < 32768 * 4:
        return 0.0, False
    coarse = _tuning_vector(mono, rate, 8192, 110, 2000)
    fine = _tuning_vector(mono, rate, 32768, 150, 4000)
    if not coarse or not fine:
        return 0.0, False
    first, second = (np.angle(vector) / (2 * np.pi) * 100.0 for vector in (coarse, fine))
    spread = abs((first - second + 50) % 100 - 50)
    offset = float(np.angle(coarse + fine) / (2 * np.pi) * 100.0)
    return round(offset, 1), bool(abs(coarse) >= TUNING_MIN_AGREEMENT and spread <= TUNING_MAX_SPREAD)


def _crest(audio: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(audio, dtype=np.float64))))
    return 20 * np.log10(max(float(np.abs(audio).max()), 1e-9) / max(rms, 1e-9))


def _bucket_peaks(audio: np.ndarray, points: int) -> np.ndarray:
    step = audio.shape[0] // points
    return np.abs(audio[: step * points]).max(axis=1).reshape(points, step).max(axis=1)


def wave_bands(audio: np.ndarray, rate: int, points: int = WAVE_POINTS) -> dict:
    """The waveform for the before / after view: per column the peak (full scale = 1) and the strength of low / mid / high (for RGB colour,
    measured from a 4096-sample spectrum in the middle of the column: one batched FFT, ~20 ms per track)."""
    if audio.shape[0] < points * 2:
        return {"peak": [], "low": [], "mid": [], "high": []}
    step = audio.shape[0] // points
    size = 4096
    mono = audio.mean(axis=1)
    starts = np.clip(np.arange(points) * step + step // 2 - size // 2, 0, max(0, mono.size - size))
    frames = mono[starts[:, None] + np.arange(min(size, mono.size))] * np.hanning(min(size, mono.size)).astype(np.float32)
    power = np.abs(np.fft.rfft(frames, axis=1)) ** 2
    freqs = np.fft.rfftfreq(frames.shape[1], 1 / rate)
    low, high = BAND_SPLITS
    bands = [np.sqrt(power[:, mask].sum(axis=1)) for mask in (freqs < low, (freqs >= low) & (freqs < high), freqs >= high)]
    scale = max(float(max(band.max() for band in bands)), 1e-12)
    rounded = lambda values: np.round(values, 3).tolist()  # noqa: E731
    return {"peak": rounded(_bucket_peaks(audio, points)), "low": rounded(bands[0] / scale), "mid": rounded(bands[1] / scale), "high": rounded(bands[2] / scale)}


def _encode_arguments(output_format: str) -> list[str]:
    if output_format == "mp3":
        return ["-map", "1:v?", "-c:v", "copy", "-c:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "3", "-write_id3v1", "1"]
    if output_format == "flac":
        return ["-map", "1:v?", "-c:v", "copy", "-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24"]
    if output_format == "aiff":
        return ["-c:a", "pcm_s24be", "-f", "aiff", "-write_id3v2", "1"]
    return ["-c:a", "pcm_s24le", "-write_id3v2", "1"]


def analyze_master_source(source: Path, timeout: int = 900) -> dict:
    """Measure the unmodified input without rendering, encoding or writing a result."""
    ffmpeg = ffmpeg_executable()
    rate = _source_rate(ffmpeg, source)
    audio, loudness = decode(ffmpeg, source, rate, timeout)
    marks = []
    clips = repair_clipping(audio, marks, measure_only=True)
    offset, reliable = tuning_offset(audio, rate)
    step = max(1, len(audio) // WAVE_POINTS)
    columns = np.minimum(np.concatenate(marks) // step, WAVE_POINTS - 1) if marks else []
    return {
        "clips": clips, "lufs_before": loudness, "pitch_cents": offset, "pitch_reliable": reliable,
        "peak_before": round(20 * np.log10(max(float(np.abs(audio).max()), 1e-9)), 1),
        "wave": {"seconds": round(len(audio) / rate, 2), "before": wave_bands(audio, rate),
                 "clips": np.bincount(columns, minlength=WAVE_POINTS).tolist()},
    }


def master_file(source: Path, output: Path, output_format: str, target_lufs: float = -11.0, fix_pitch: bool = False, timeout: int = 900) -> dict:
    """Masters `source` into `output` and returns what was measured and changed (for the table and the before / after waves)."""
    if output_format not in OUTPUT_FORMATS:
        raise MasteringError("Результат: WAV, AIFF, FLAC или MP3.")
    if not TARGET_RANGE[0] <= target_lufs <= TARGET_RANGE[1]:
        raise MasteringError("Целевая громкость должна быть от -16 до -6 LUFS.")
    if not source.is_file() or source.stat().st_size == 0:
        raise MasteringError("Аудиофайл пуст или недоступен.")
    ffmpeg = ffmpeg_executable()
    rate = _source_rate(ffmpeg, source)
    audio, loudness_before = decode(ffmpeg, source, rate, timeout)
    before_wave = wave_bands(audio, rate)
    before_eq = _band_levels(audio, rate)
    crest_before = _crest(audio)
    peak_before = 20 * np.log10(max(float(np.abs(audio).max()), 1e-9))
    clip_marks: list = []
    clips = repair_clipping(audio, clip_marks)
    offset, tuning_reliable = tuning_offset(audio, rate)
    pitch_fixed = fix_pitch and tuning_reliable and abs(offset) >= PITCH_MIN_CENTS

    # EBU R128 reports -70 for material below the absolute gate. Do not boost silence or noise.
    measurable = loudness_before is not None and loudness_before > -69.9
    gain_db = min(30.0, target_lufs - loudness_before) if measurable else 0.0
    chain = []
    if pitch_fixed:
        # The macOS FFmpeg build lacks the rubberband filter.
        from pedalboard import time_stretch
        shifted = time_stretch(np.ascontiguousarray(audio.T, dtype=np.float32), rate,
                               pitch_shift_in_semitones=-offset / 100, transient_detector="percussive",
                               high_quality=False, preserve_formants=False).T
        if len(shifted) < len(audio):
            shifted = np.pad(shifted, ((0,len(audio)-len(shifted)),(0,0)))
        audio = np.ascontiguousarray(shifted[:len(audio)])
    ceiling = 10 ** ((MP3_CEILING_DB if output_format == "mp3" else CEILING_DB) / 20)
    # latency=1: the limiter's lookahead is compensated, so the result lines up with the original to the sample. At the plain rate 23 of 109
    # real tracks still had inter-sample peaks up to +1 dBTP; limiting at up to 4x the rate keeps them at about -0.9 dBTP (+1 s per track).
    factor = max(1, min(4, OVERSAMPLED_RATE // rate))
    limiter = "alimiter=limit=%.4f:attack=5:release=80:level=0:latency=1" % ceiling
    chain.append("aresample=%d,%s,aresample=%d" % (rate * factor, limiter, rate) if factor > 1 else limiter)
    # Re-render from the same source, never cascade limiting or re-encode a lossy result.
    # At most 3 dB of extra drive to compensate limiter losses. Peak safety wins over the target.
    limit = MP3_CEILING_DB if output_format == "mp3" else CEILING_DB
    max_drive = min(30.0, gain_db + 3.0)
    trim = 0.0
    for attempt in range(3):
        rendered = _run([ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-f", "f32le", "-ar", str(rate),
                         "-ac", "2", "-i", "pipe:0", "-af", ",".join([f"volume={gain_db:.4f}dB", *chain]),
                         "-ac", "2", "-ar", str(rate), "-f", "f32le", "pipe:1"], timeout, audio.tobytes())
        pcm = np.frombuffer(rendered.stdout, dtype=np.float32).reshape(-1, 2)
        pcm = np.clip(pcm[:len(audio)], -ceiling, ceiling)
        del rendered
        if len(pcm) < len(audio):
            pcm = np.pad(pcm, ((0, len(audio) - len(pcm)), (0, 0)))
        pcm *= np.float32(10 ** (trim / 20))
        _run([ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(rate),
              "-ac", "2", "-i", "pipe:0", "-i", str(source), "-map", "0:a", "-map_metadata", "1",
              *_encode_arguments(output_format), str(output)], timeout, pcm.tobytes())
        del pcm
        after, loudness_after, true_peak = _decode_measured(ffmpeg, output, rate, timeout, verify=True)
        if attempt == 2:
            break
        if true_peak is not None and true_peak > limit:
            trim -= true_peak - limit + 0.15
        elif measurable and loudness_after is not None and loudness_after > -69.9 and abs(target_lufs - loudness_after) > 0.2:
            correction = target_lufs - loudness_after
            if correction > 0 and (trim < 0 or gain_db >= max_drive):
                break
            gain_db = min(max_drive, gain_db + correction)
        else:
            break
        del after
    if true_peak is not None and true_peak > limit + 0.1:
        raise MasteringError("True peak > %.1f dBTP" % limit)
    if len(after) != len(audio):
        after = np.pad(after[:len(audio)], ((0, max(0, len(audio) - len(after))), (0, 0)))
    after_eq = _band_levels(after, rate)
    level_change = loudness_after - loudness_before if measurable and loudness_after is not None else 0.0
    eq_delta = [round(float(y - x - level_change), 2) if max(x, y) > -85 else None for x, y in zip(before_eq, after_eq)]
    # where the limiter worked, per waveform column: the peak it let through against the peak it was given (before the trim below)
    step = max(1, audio.shape[0] // WAVE_POINTS)
    given = _bucket_peaks(audio, WAVE_POINTS) * 10 ** (gain_db / 20)
    kept = _bucket_peaks(after, WAVE_POINTS) / 10 ** (trim / 20)
    limiter_db = np.where(given > ceiling, 20 * np.log10(np.maximum(kept, 1e-9) / np.maximum(given, 1e-9)), 0.0)
    clip_columns = np.bincount(np.minimum(np.concatenate(clip_marks) // step, WAVE_POINTS - 1), minlength=WAVE_POINTS) if clip_marks else np.zeros(WAVE_POINTS, int)
    change = _crest(after) - crest_before
    return {
        "clips": clips,
        "dynamics": "expansion" if change > 0.5 else "compression" if change < -0.5 else "none",
        "dynamics_db": round(float(change), 1),
        "lufs_before": None if loudness_before is None else round(loudness_before, 1),
        "lufs_after": loudness_after,
        "target_lufs": target_lufs,
        "true_peak": true_peak,
        "eq": {"hz": EQ_HZ, "delta": eq_delta, "gain": round(level_change, 2)},

        "peak_before": round(float(peak_before), 1),
        "pitch_cents": offset,
        "pitch_fixed": pitch_fixed,
        "pitch_reliable": tuning_reliable,
        "wave": {
            "seconds": round(audio.shape[0] / rate, 2),
            "before": before_wave,
            "after": wave_bands(after, rate),
            "clips": clip_columns.astype(int).tolist(),              # repaired clipped runs per column
            "limiter_db": np.round(np.minimum(limiter_db, 0), 1).tolist(),  # gain reduction per column (0 = untouched)
            "peak_after": round(20 * np.log10(max(float(np.abs(after).max()), 1e-9)), 1),
            "ceiling": MP3_CEILING_DB if output_format == "mp3" else CEILING_DB,
        },
    }
