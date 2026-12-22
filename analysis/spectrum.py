"""Spectrogram (like Spek) and a bitrate / authenticity scan (like Fakin' The Funk) for audio files, with ffmpeg + numpy.

* `spectrogram`   - dB matrix (frequency x time) of one channel, drawn by the page with Spek's palette.
* `scan_quality`  - what the file claims (codec, container bitrate) against what the audio really contains: lowpass cutoff, spectral holes of
                    lossy codecs, a copied-up top (spectral recovery). The result is a verdict and an estimated source bitrate.
"""
import base64
import re
import subprocess

import numpy as np

from .audio_decoder import AudioDecodeError

_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
DB_FLOOR = -120.0
FFT_SIZES = (1024, 2048, 4096, 8192)
MAX_COLUMNS = 6000
MAX_CELLS = 14_000_000  # bins x columns of one picture
MAX_RATE = 96000
SCAN_VERSION = 3  # bump when the scan rules change: the page then ignores older saved results and scans again


def _run(command, timeout):
    try:
        return subprocess.run(command, capture_output=True, timeout=timeout, creationflags=_FLAGS)
    except subprocess.TimeoutExpired as error:
        raise AudioDecodeError("Анализ спектра занял слишком много времени.") from error
    except OSError as error:
        raise AudioDecodeError("Не удалось запустить FFmpeg: " + str(error)[:160]) from error


def probe(ffmpeg: str, source) -> dict:
    """Codec, sample rate, channels, container bitrate, duration and bit depth as ffmpeg reports them."""
    text = _run([ffmpeg, "-hide_banner", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source)], 60).stderr.decode("utf-8", "replace")
    info = {"codec": None, "sample_rate": None, "channels": None, "bitrate": None, "stream_bitrate": None, "duration": None, "bit_depth": None}
    if match := re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", text):
        info["duration"] = int(match.group(1)) * 3600 + int(match.group(2)) * 60 + float(match.group(3))
    if match := re.search(r"bitrate:\s*(\d+)\s*kb/s", text):
        info["bitrate"] = int(match.group(1))
    if match := re.search(r"Stream #\d+:\d+[^:]*: Audio: ([a-z0-9_]+)[^\n]*", text):
        line = match.group(0)
        info["codec"] = match.group(1)
        if rate := re.search(r"(\d{4,6}) Hz", line):
            info["sample_rate"] = int(rate.group(1))
        info["channels"] = 1 if "mono" in line else 2 if "stereo" in line else (int(re.search(r"(\d+) channels", line).group(1)) if re.search(r"(\d+) channels", line) else None)
        if rate := re.search(r"(\d+) kb/s", line):
            info["stream_bitrate"] = int(rate.group(1))
        if depth := re.search(r"\((\d+) bit\)", line):
            info["bit_depth"] = int(depth.group(1))
        elif depth := re.search(r"\b(?:s|u)(16|24|32)p?\b", line):
            info["bit_depth"] = int(depth.group(1))
    return info


def decode_mono(ffmpeg: str, source, channel: str = "mix", rate: int | None = None, start: float = 0.0, seconds: float | None = None, timeout: int = 600):
    """Float32 samples of one channel ("left" / "right" / "mix"). Returns (samples, sample_rate)."""
    info = probe(ffmpeg, source)
    native = info["sample_rate"] or 44100
    used = min(rate or native, MAX_RATE)
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
    if start > 0:
        command += ["-ss", "%.3f" % start]
    command += ["-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:a:0"]
    if seconds:
        command += ["-t", "%.3f" % seconds]
    pan = {"left": "pan=mono|c0=c0", "right": "pan=mono|c0=c1"}.get(channel)
    if pan and (info["channels"] or 2) < 2:
        pan = None
    command += (["-af", pan] if pan else ["-ac", "1"]) + ["-ar", str(used), "-f", "f32le", "-"]
    raw = _run(command, timeout).stdout
    if not raw and pan:
        # the file turned out to be mono although the header was not read: take the only channel
        raw = _run(command[:command.index("-af")] + ["-ac", "1"] + command[command.index("-af") + 2:], timeout).stdout
    samples = np.frombuffer(raw[: len(raw) // 4 * 4], dtype="<f4")
    if samples.size < 2048:
        raise AudioDecodeError("Не удалось прочитать звук файла.")
    return samples, used


def _frames(samples: np.ndarray, centres: np.ndarray, size: int) -> np.ndarray:
    half = size // 2
    padded = np.pad(samples, (half, half))
    index = centres[:, None] + np.arange(size)[None, :]
    return padded[index]


def power_db(samples: np.ndarray, centres: np.ndarray, size: int) -> np.ndarray:
    """(frames, bins) level in dB relative to a full-scale sine."""
    window = np.hanning(size + 1)[:-1].astype(np.float32)
    spectrum = np.abs(np.fft.rfft(_frames(samples, centres, size) * window, axis=1)) / (window.sum() / 2)
    return 20 * np.log10(spectrum + 1e-9)


def spectrogram(ffmpeg: str, source, channel: str = "mix", fft: int = 2048, columns: int = 1200) -> dict:
    if fft not in FFT_SIZES:
        raise AudioDecodeError("Размер окна FFT: 1024, 2048, 4096 или 8192.")
    columns = max(100, min(int(columns), MAX_COLUMNS, MAX_CELLS // (fft // 2 + 1)))
    samples, rate = decode_mono(ffmpeg, source, channel)
    centres = np.linspace(0, max(samples.size - 1, 0), columns).astype(np.int64)
    # in slices: thousands of long windows at once would need hundreds of megabytes
    levels = np.concatenate([power_db(samples, centres[start:start + 400], fft) for start in range(0, columns, 400)])  # (columns, bins)
    image = np.clip((levels - DB_FLOOR) / -DB_FLOOR * 255.0, 0, 255).astype(np.uint8)  # 0 = -120 dB, 255 = 0 dB
    # rows run from the lowest frequency up; the page flips them
    data = np.ascontiguousarray(image.T)
    return {
        "rate": rate, "duration": samples.size / rate, "fft": fft, "bins": int(data.shape[0]), "columns": int(data.shape[1]),
        "db_min": DB_FLOOR, "db_max": 0.0, "channel": channel, "data": base64.b64encode(data.tobytes()).decode("ascii"),
    }


# ---------------------------------------------------------------------------------------------------------------------------------------
# Quality scan
# ---------------------------------------------------------------------------------------------------------------------------------------
_LOSSY_CODECS = {"mp3", "mp2", "aac", "vorbis", "opus", "wmav1", "wmav2", "ac3", "eac3", "amrnb", "amrwb", "atrac3", "wmapro"}
_LOSSLESS_CODECS = {"flac", "alac", "ape", "wavpack", "tta", "mlp", "truehd"}


def _is_lossless_codec(codec: str | None) -> bool:
    return bool(codec) and (codec in _LOSSLESS_CODECS or codec.startswith("pcm_"))


def _runs(mask: np.ndarray):
    """Start / end indexes of the consecutive True stretches."""
    padded = np.concatenate(([False], mask, [False]))
    edges = np.flatnonzero(padded[1:] != padded[:-1])
    return list(zip(edges[::2], edges[1::2]))


def spectrum_features(samples: np.ndarray, rate: int) -> dict:
    """Numbers that describe where the music stops and what a rebuilt top looks like.

    cutoff    - Hz of the first cliff of the average spectrum (the lowpass of a lossy codec); None when there is none
    plateau   - True when after that cliff comes a second, quieter level that ends in another cliff (a top synthesised by DSP spectral recovery)
    flat_top  - True when the spectrum goes on to the Nyquist edge as a smooth noise-like shelf whose frame-to-frame variation is far lower than
                that of the midrange: the signature of an AI bandwidth extender
    """
    size = 4096
    count = min(samples.size // size, 600)
    if count < 8:
        raise AudioDecodeError("Файл слишком короткий для анализа качества.")
    centres = np.linspace(size // 2, samples.size - size // 2 - 1, count).astype(np.int64)
    levels = power_db(samples, centres, size)                           # (frames, bins)
    hz = np.fft.rfftfreq(size, 1 / rate)
    step = hz[1]
    nyquist = rate / 2
    loudness = levels[:, int(100 / step):int(4000 / step)].mean(axis=1)
    levels = levels[loudness >= np.percentile(loudness, 35)]             # silence and fade-outs hide the shape of the spectrum
    median = np.median(levels, axis=0)
    wing = max(2, int(300 / step))
    smooth = np.convolve(median, np.ones(wing) / wing, mode="same")
    limit = min(nyquist * 0.985, 23000.0)

    first, last = int(7000 / step), int(limit / step) - wing
    drops = np.full(median.size, -1e9)
    for index in range(first, max(first, last)):
        drops[index] = smooth[index - wing:index].mean() - smooth[index:index + wing].mean()
    # a cliff is steep (14 dB inside 600 Hz) or, when a 16-bit noise floor rounds it off, still sharp over 1.4 kHz (18 dB)
    wide = max(wing + 1, int(700 / step))
    wide_drops = np.full(median.size, -1e9)
    for index in range(first, max(first, int(limit / step) - wide)):
        wide_drops[index] = smooth[index - wide:index].mean() - smooth[index:index + wide].mean()
    strength = np.maximum(drops - 14, wide_drops - 18)
    cutoff, drop, plateau = None, 0.0, False
    runs = _runs(strength >= 0)
    if runs:
        start, end = runs[0]
        best = start + int(np.argmax(strength[start:end]))
        cutoff, drop = float(hz[best]), float(max(drops[best], wide_drops[best]))
        # a quieter shelf in front of the cliff: the real codec cutoff is the small step 0.7-6 kHz lower, and the gap above it was filled in afterwards
        for step_start, step_end in _runs(drops >= 6):
            low = hz[step_start]
            if not (cutoff - 6000 <= low <= cutoff - 700):
                continue
            edge = step_start + int(np.argmax(drops[step_start:step_end]))
            shelf_bins = smooth[int((hz[edge] + 300) / step):int((cutoff - 300) / step)]
            span = (cutoff - hz[edge] - 600) / 1000
            if shelf_bins.size >= 5 and shelf_bins.mean() > -100 and shelf_bins[0] - shelf_bins[-1] <= 3 * span + 6:
                cutoff, plateau = float(hz[edge]), True
                break

        if not plateau:
            # or the other way round: a quieter shelf behind the cliff that ends in a second cliff 0.8-6 kHz higher
            for other_start, other_end in _runs(drops >= 10):
                second = other_start + int(np.argmax(drops[other_start:other_end]))
                if cutoff + 800 <= hz[second] <= cutoff + 6000:
                    shelf_bins = smooth[int((cutoff + 300) / step):int((hz[second] - 300) / step)]
                    if shelf_bins.size >= 5 and shelf_bins.mean() > -100:
                        plateau = True
                        break

    def band(low, high):
        return levels[:, int(low / step):max(int(high / step), int(low / step) + 1)].mean(axis=1)

    flat_top, ratio, shelf = False, None, None
    if nyquist >= 21500:
        middle_band, high_band, top_band = band(8000, 11000), band(16500, 19500), band(20000, 21500)
        middle_std, high_std = float(middle_band.std()), float(high_band.std())
        ratio = high_std / middle_std if middle_std > 0 else None
        shelf = float(np.median(top_band - high_band))
        # smooth shelf all the way up (<12 dB below the 16-19 kHz band) with unnaturally steady level
        flat_top = bool(ratio is not None and ratio < 1.6 and shelf > -12 and float(np.median(high_band)) > -105 and cutoff is None)
    return {"cutoff": cutoff, "drop": drop, "plateau": plateau, "flat_top": flat_top, "ratio": ratio, "shelf": shelf, "nyquist": nyquist}


# Upper edge (Hz) of the lowpass range of each bitrate at 44.1 / 48 kHz, measured with LAME and the bundled ffmpeg on real tracks:
# 64 -> 11.3k, 96 -> 15.4k, 128 -> 16.0-16.8k, 160 -> 17.4k, 192 -> 18.4-18.8k, 256 -> 19.1-19.5k, 320 -> 19.8-20.2k. Most other lossy encoders are close.
_CUTOFF_RANGES = [(64, 13300), (96, 15800), (128, 17000), (160, 17900), (192, 18950), (256, 19650)]


def bitrate_from_cutoff(cutoff: float | None) -> int | None:
    """Estimated source bitrate in kbit/s from the lowpass frequency; None when there is no cutoff."""
    if not cutoff:
        return None
    for kbps, upper in _CUTOFF_RANGES:
        if cutoff <= upper:
            return kbps
    return 320


def scan_quality(ffmpeg: str, source) -> dict:
    """The verdict for one file.

    verdict: lossless | lossless_fake (lossless container, lossy audio) | lossless_restored (...with the top rebuilt)
             lossy | lossy_full (no cutoff found) | lossy_restored
    """
    info = probe(ffmpeg, source)
    duration = info["duration"] or 0.0
    start = max(0.0, duration / 2 - 60) if duration > 150 else 0.0
    samples, rate = decode_mono(ffmpeg, source, "mix", None, start, 120.0 if duration > 150 else None)
    features = spectrum_features(samples, rate)
    cutoff = features["cutoff"]
    claimed_lossless = _is_lossless_codec(info["codec"])
    estimated = bitrate_from_cutoff(cutoff)
    # only the clear sign (a second step above the cutoff) changes the verdict; a smooth top alone also occurs in genuine recordings, so it is just a hint
    restored = features["plateau"]
    signs = []
    # codes, not sentences: the page words them (and translates them)
    if cutoff:
        signs.append("cutoff:%d" % round(cutoff))
    if features["plateau"]:
        signs.append("plateau")
    if features["flat_top"]:
        signs.append("flat_top")

    if claimed_lossless:
        verdict = "lossless_restored" if restored else "lossless_fake" if cutoff else "lossless"
    else:
        verdict = "lossy_restored" if restored else "lossy" if cutoff else "lossy_full"
    return {
        "version": SCAN_VERSION, "verdict": verdict, "estimated_kbps": estimated, "ratio": features["ratio"], "cutoff": cutoff, "plateau": features["plateau"], "flat_top": features["flat_top"],
        "codec": info["codec"], "file_kbps": info["stream_bitrate"] or info["bitrate"], "container_kbps": info["bitrate"], "sample_rate": info["sample_rate"],
        "bit_depth": info["bit_depth"], "channels": info["channels"], "duration": duration, "signs": signs,
    }
