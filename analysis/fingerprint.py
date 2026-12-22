"""Chromaprint audio fingerprints for AcoustID, made with fpcalc or with any FFmpeg built with chromaprint."""
import functools
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from .audio_decoder import AudioDecodeError

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_DURATION = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
FINGERPRINT_SECONDS = 120


class FingerprintUnavailable(AudioDecodeError):
    pass


def _ffmpeg_candidates() -> list[str]:
    candidates = [os.getenv("THE_ROLL_FFMPEG") or ""]
    try:
        import imageio_ffmpeg

        candidates.append(imageio_ffmpeg.get_ffmpeg_exe())
    except (ImportError, OSError, RuntimeError):
        pass
    candidates += [shutil.which("ffmpeg") or "", shutil.which("ffmpeg.exe") or ""]
    return [path for path in dict.fromkeys(candidates) if path and Path(path).is_file()]


@functools.lru_cache(maxsize=8)
def _ffmpeg_has_chromaprint(path: str) -> bool:
    try:
        output = subprocess.run([path, "-hide_banner", "-muxers"], capture_output=True, text=True, timeout=15, creationflags=_NO_WINDOW).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return "chromaprint" in output.lower()


def fingerprint_tool(extra_directories: list[Path] | None = None) -> tuple[str, str] | None:
    """("fpcalc", path) or ("ffmpeg", path), whichever is found first; None when neither can make fingerprints."""
    for directory in extra_directories or []:
        for candidate in (Path(directory) / "fpcalc.exe", Path(directory) / "fpcalc" / "fpcalc.exe"):
            if candidate.is_file():
                return "fpcalc", str(candidate)
    found = shutil.which("fpcalc") or shutil.which("fpcalc.exe")
    if found:
        return "fpcalc", found
    for path in _ffmpeg_candidates():
        if _ffmpeg_has_chromaprint(path):
            return "ffmpeg", path
    return None


def fingerprint_file(path: str | Path, tool: tuple[str, str] | None = None, timeout: int = 120) -> dict:
    """{"duration": seconds of the whole file, "fingerprint": chromaprint string for the first two minutes}"""
    source = Path(path)
    if not source.is_file() or source.stat().st_size == 0:
        raise AudioDecodeError("Аудиофайл пуст или недоступен.")
    tool = tool or fingerprint_tool()
    if tool is None:
        raise FingerprintUnavailable("Для AcoustID нужен fpcalc.exe (положи его в папку tools) или FFmpeg со встроенным chromaprint.")
    kind, executable = tool
    try:
        if kind == "fpcalc":
            run = subprocess.run([executable, "-json", "-length", str(FINGERPRINT_SECONDS), str(source)],
                                 capture_output=True, text=True, timeout=timeout, creationflags=_NO_WINDOW)
            data = json.loads(run.stdout or "{}")
            return {"duration": int(round(float(data["duration"]))), "fingerprint": str(data["fingerprint"])}
        run = subprocess.run([executable, "-hide_banner", "-nostdin", "-protocol_whitelist", "file,pipe", "-i", str(source), "-t", str(FINGERPRINT_SECONDS), "-vn",
                              "-c:a", "pcm_s16le", "-f", "chromaprint", "-fp_format", "base64", "-"],
                             capture_output=True, text=True, timeout=timeout, creationflags=_NO_WINDOW)
        match = _DURATION.search(run.stderr or "")
        fingerprint = (run.stdout or "").strip()
        if run.returncode != 0 or not fingerprint or not match:
            raise AudioDecodeError("FFmpeg не смог сделать отпечаток этого файла.")
        hours, minutes, seconds = match.groups()
        return {"duration": int(round(int(hours) * 3600 + int(minutes) * 60 + float(seconds))), "fingerprint": fingerprint}
    except (OSError, subprocess.SubprocessError, ValueError, KeyError) as error:
        raise AudioDecodeError("Не удалось сделать звуковой отпечаток: " + str(error)[:160]) from error
