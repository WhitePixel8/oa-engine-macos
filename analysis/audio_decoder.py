import os
import shutil
import subprocess
import threading
import time
import wave
from pathlib import Path


class AudioDecodeError(RuntimeError):
    pass


class AudioDecodeCancelled(AudioDecodeError):
    pass


def ffmpeg_executable() -> str:
    configured = os.getenv("THE_ROLL_FFMPEG")
    if configured and Path(configured).is_file():
        return configured

    try:
        import imageio_ffmpeg

        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if Path(bundled).is_file():
            return bundled
    except (ImportError, OSError, RuntimeError):
        pass

    executable = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
    if executable:
        return executable
    raise AudioDecodeError("Локальный декодер FFmpeg не найден. Переустанови приложение с комплектным декодером.")


def _is_riff_wave(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            head = handle.read(12)
    except OSError:
        return False
    return head[:4] in (b"RIFF", b"RF64") and head[8:12] == b"WAVE"


def decode_audio_file(
    source_path: str | Path,
    output_path: str | Path,
    sample_rate: int = 22050,
    channels: int = 1,
    threads: int = 1,
    timeout: int = 300,
    cancel_event: threading.Event | None = None,
) -> Path:
    source = Path(source_path)
    output = Path(output_path)
    if not source.is_file() or source.stat().st_size == 0:
        raise AudioDecodeError("Аудиофайл пуст или недоступен.")
    if sample_rate not in {11025, 16000, 22050, 32000, 44100, 48000}:
        raise AudioDecodeError("Неподдерживаемая частота декодирования.")
    if channels not in {1, 2}:
        raise AudioDecodeError("Поддерживаются mono или stereo.")
    if not isinstance(threads, int) or threads < 1:
        raise AudioDecodeError("Число потоков должно быть не меньше одного.")

    def command(input_args: list[str]) -> list[str]:
        return [
            ffmpeg_executable(), "-hide_banner", "-loglevel", "error",
            *([] if input_args[-1] == "pipe:0" else ["-nostdin"]),
            "-y", "-filter_threads", "1", "-threads", str(min(threads, os.cpu_count() or 1)), "-protocol_whitelist", "file,pipe",
            *input_args,
            "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", str(channels), "-ar", str(sample_rate), "-c:a", "pcm_s16le", "-f", "wav", str(output),
        ]

    def run(arguments: list[str], stdin=None) -> subprocess.CompletedProcess:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if cancel_event is None:
            return subprocess.run(arguments, stdin=stdin, capture_output=True, text=True, timeout=timeout, check=False, creationflags=creationflags)
        if cancel_event.is_set():
            raise AudioDecodeCancelled("Декодирование остановлено пользователем.")
        process = subprocess.Popen(arguments, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, creationflags=creationflags)
        deadline = time.monotonic() + timeout
        while True:
            if cancel_event.is_set():
                if process.poll() is None:
                    process.terminate()
                try:
                    process.communicate(timeout=1)
                except subprocess.TimeoutExpired:
                    if process.poll() is None:
                        process.kill()
                    process.communicate()
                raise AudioDecodeCancelled("Декодирование остановлено пользователем.")
            try:
                remaining_time = deadline - time.monotonic()
                if remaining_time <= 0:
                    if process.poll() is None:
                        process.kill()
                    process.communicate()
                    raise subprocess.TimeoutExpired(arguments, timeout)
                stdout, stderr = process.communicate(timeout=min(.1, remaining_time))
                break
            except subprocess.TimeoutExpired:
                if time.monotonic() >= deadline:
                    if process.poll() is None:
                        process.kill()
                    process.communicate()
                    raise
                continue
        if cancel_event.is_set():
            raise AudioDecodeCancelled("Декодирование остановлено пользователем.")
        return subprocess.CompletedProcess(arguments, process.returncode, stdout, stderr)

    def failed(result: subprocess.CompletedProcess) -> bool:
        return result.returncode != 0 or not output.is_file() or output.stat().st_size <= 44

    try:
        result = run(command(["-i", str(source)]))
        if failed(result) and _is_riff_wave(source):
            # A WAV whose metadata chunk after the audio is broken ("too short LIST tag", written by some editors) made FFmpeg refuse the
            # whole file, though players read it. Fed as a stream FFmpeg cannot seek past the audio, so it reads the sound and stops.
            with source.open("rb") as stream:
                result = run(command(["-f", "wav", "-i", "pipe:0"]), stdin=stream)
    except subprocess.TimeoutExpired as error:
        output.unlink(missing_ok=True)
        raise AudioDecodeError("Декодирование заняло слишком много времени; попробуй меньший файл.") from error
    except AudioDecodeCancelled:
        output.unlink(missing_ok=True)
        raise
    except OSError as error:
        output.unlink(missing_ok=True)
        raise AudioDecodeError("Не удалось запустить локальный декодер.") from error

    if failed(result):
        output.unlink(missing_ok=True)
        diagnostic = result.stderr.strip().splitlines()
        detail = diagnostic[-1][:240] if diagnostic else "Формат не распознан или аудиодорожка отсутствует."
        raise AudioDecodeError("FFmpeg не смог прочитать аудио: " + detail)

    try:
        with wave.open(str(output), "rb") as decoded:
            if decoded.getnchannels() != channels or decoded.getframerate() != sample_rate or decoded.getsampwidth() != 2:
                raise AudioDecodeError("Локальный декодер вернул неожиданную PCM-разметку.")
            if decoded.getnframes() <= 0:
                raise AudioDecodeError("В файле не найден звуковой сигнал.")
    except (wave.Error, EOFError) as error:
        output.unlink(missing_ok=True)
        raise AudioDecodeError("FFmpeg вернул повреждённый PCM/WAV.") from error
    return output
