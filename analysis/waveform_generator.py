import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


SUPPORTED_WAVEFORM_EXTENSIONS = {".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus"}
WAVEFORM_ZOOM = 4096
MAX_WAVEFORM_POINTS = 128


class AudioWaveformError(RuntimeError):
    pass


class AudioWaveformUnavailable(AudioWaveformError):
    pass


def audiowaveform_executable() -> str | None:
    candidates = []
    bundled_root = getattr(sys, "_MEIPASS", None)
    if bundled_root:
        candidates.append(Path(bundled_root) / "tools" / "audiowaveform" / "audiowaveform.exe")
    application_root = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parents[1]
    candidates.extend((
        application_root / "_internal" / "tools" / "audiowaveform" / "audiowaveform.exe",
        application_root / "tools" / "audiowaveform" / "audiowaveform.exe",
    ))
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return shutil.which("audiowaveform") or shutil.which("audiowaveform.exe")


def collapse_waveform_payload(payload: dict, maximum_points: int = MAX_WAVEFORM_POINTS) -> dict:
    try:
        length = int(payload["length"])
        sample_rate = int(payload["sample_rate"])
        samples_per_pixel = int(payload["samples_per_pixel"])
        channels = int(payload["channels"])
        bits = int(payload["bits"])
        data = payload["data"]
    except (KeyError, TypeError, ValueError) as error:
        raise AudioWaveformError("BBC audiowaveform returned incomplete waveform data.") from error
    if length < 1 or sample_rate < 1 or samples_per_pixel < 1 or channels != 1 or bits not in {8, 16}:
        raise AudioWaveformError("BBC audiowaveform returned an unsupported waveform format.")
    if not isinstance(data, list) or len(data) < length * 2:
        raise AudioWaveformError("BBC audiowaveform returned truncated waveform data.")

    point_count = min(max(1, int(maximum_points)), length)
    normalization = float(1 << (bits - 1))
    waveform = []
    for column in range(point_count):
        start = column * length // point_count
        end = max(start + 1, (column + 1) * length // point_count)
        peak = max(
            max(abs(int(data[index * 2])), abs(int(data[index * 2 + 1])))
            for index in range(start, min(end, length))
        )
        waveform.append(round(min(1.0, peak / normalization), 4))
    return {
        "waveform": waveform,
        "duration": length * samples_per_pixel / sample_rate,
    }


def generate_waveform_peaks_ffmpeg(source_path: str | Path, points: int = MAX_WAVEFORM_POINTS, sample_rate: int = 8000) -> dict:
    """Format-agnostic peaks (AIFF, odd WAV headers, ...): one ffmpeg pass to 8 kHz mono PCM, peak per column."""
    import numpy as np
    from .audio_decoder import ffmpeg_executable

    command = [
        ffmpeg_executable(), "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source_path),
        "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(sample_rate), "-f", "s16le", "-",
    ]
    try:
        result = subprocess.run(command, capture_output=True, timeout=300, check=False,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (subprocess.TimeoutExpired, OSError) as error:
        raise AudioWaveformError("ffmpeg could not read this file for the waveform: " + str(error)[:160]) from error
    if result.returncode != 0 or len(result.stdout) < 4:
        raise AudioWaveformError("ffmpeg could not decode this file for the waveform.")
    samples = np.abs(np.frombuffer(result.stdout[: len(result.stdout) // 2 * 2], dtype="<i2").astype(np.int32))
    edges = np.linspace(0, len(samples), points + 1).astype(int)
    peaks = [round(min(1.0, float(samples[start:max(end, start + 1)].max()) / 32768.0), 4) for start, end in zip(edges[:-1], edges[1:])]
    return {"waveform": peaks, "duration": len(samples) / sample_rate}


def generate_waveform_peaks_any(source_path: str | Path) -> dict:
    """BBC audiowaveform when it can read the file (fastest), ffmpeg otherwise."""
    source = Path(source_path)
    if source.suffix.lower() in SUPPORTED_WAVEFORM_EXTENSIONS:
        with tempfile.TemporaryDirectory(prefix="the-roll-waveform-") as directory:
            try:
                return generate_waveform_peaks(source, Path(directory) / "waveform.json")
            except AudioWaveformError:
                pass
    return generate_waveform_peaks_ffmpeg(source)


def generate_waveform_peaks(source_path: str | Path, output_path: str | Path, executable: str | None = None) -> dict:
    source = Path(source_path)
    output = Path(output_path)
    if source.suffix.lower() not in SUPPORTED_WAVEFORM_EXTENSIONS:
        raise AudioWaveformError("This format is not supported by BBC audiowaveform.")
    if not source.is_file() or source.stat().st_size <= 0:
        raise AudioWaveformError("The audio file is empty or unavailable.")
    tool = executable or audiowaveform_executable()
    if not tool:
        raise AudioWaveformUnavailable("BBC audiowaveform is not installed in this build.")

    command = [
        tool,
        "--quiet",
        "--input-filename", str(source),
        "--output-filename", str(output),
        "--zoom", str(WAVEFORM_ZOOM),
        "--bits", "8",
    ]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as error:
        raise AudioWaveformError("BBC audiowaveform took too long to process this file.") from error
    except OSError as error:
        raise AudioWaveformError("BBC audiowaveform could not be started: " + str(error)[:200]) from error
    if result.returncode != 0:
        details = (result.stderr or result.stdout or "unknown error").strip()[:400]
        raise AudioWaveformError("BBC audiowaveform failed: " + details)
    try:
        with output.open("r", encoding="utf-8") as waveform_file:
            payload = json.load(waveform_file)
    except (OSError, json.JSONDecodeError) as error:
        raise AudioWaveformError("BBC audiowaveform did not create valid waveform data.") from error
    return collapse_waveform_payload(payload)
