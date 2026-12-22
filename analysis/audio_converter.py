"""Format / bit depth / sample rate conversion with ffmpeg: any audio in, WAV / AIFF / FLAC / MP3 out, high-quality resampling and dither when the bit depth goes down."""
import functools
import subprocess
import tempfile
from pathlib import Path

from .audio_decoder import AudioDecodeError, ffmpeg_executable
from . import ai_restore
from .spectral_recover import LEVELS as RECOVER_LEVELS, build_recovery_filter, detect_cutoff

CONVERTIBLE_EXTENSIONS = {".wav", ".aif", ".aiff", ".flac", ".mp3"}  # what we can WRITE
# MP3 quality -> libmp3lame arguments (CBR bitrate or VBR quality; V0 is about 245 kbit/s and transparent for DJ use)
MP3_QUALITIES = {"copy": [], "320": ["-b:a", "320k"], "256": ["-b:a", "256k"], "192": ["-b:a", "192k"], "128": ["-b:a", "128k"],
                 "v0": ["-q:a", "0"], "v2": ["-q:a", "2"]}
MP3_RATES = (0, 44100, 48000)  # MP3 has no Hi-Res rates
TARGET_BITS = (16, 24, 32)
TARGET_RATES = (0, 44100, 48000, 88200, 96000)  # 0 = keep the source rate

# bits -> (encoder, sample format used inside the aresample filter), per container
_WAV = {16: ("pcm_s16le", "s16"), 24: ("pcm_s24le", "s32"), 32: ("pcm_f32le", "flt")}
_AIFF = {16: ("pcm_s16be", "s16"), 24: ("pcm_s24be", "s32"), 32: ("pcm_s32be", "s32")}
_FLAC = {16: ("flac", "s16"), 24: ("flac", "s32")}


# Dither choices. Noise shaping moves the dither noise out of the 2-5 kHz band where hearing is most sensitive; it only suits
# 16-bit output at 44.1 / 48 kHz (at 24 bit the noise is already below -140 dB). Measured on a -60 dBFS test tone at 44.1 kHz,
# 2-5 kHz noise vs plain TPDF: lipshitz about -14 dB, improved_e_weighted about -17 dB (but louder above 16 kHz).
DITHER_MODES = ("auto", "tpdf", "soft", "strong")
_SHAPED_METHODS = {"auto": "lipshitz", "soft": "lipshitz", "strong": "improved_e_weighted"}
_SHAPING_RATES = (44100, 48000)


class AudioConvertError(AudioDecodeError):
    pass


@functools.lru_cache(maxsize=1)
def _has_soxr(ffmpeg: str) -> bool:
    try:
        output = subprocess.run([ffmpeg, "-hide_banner", "-buildconf"], capture_output=True, text=True, timeout=15).stdout
    except (OSError, subprocess.SubprocessError):
        return False
    return "--enable-libsoxr" in output


def needs_dither(target_bits: int, source_bits: int | None, source_float: bool, rate_changes: bool) -> bool:
    """Dither whenever samples are re-quantised to integers below 32 bit: a lower bit depth, float -> int, or a resample that rounds again."""
    if target_bits >= 32:
        return False
    if source_bits is None or source_float:
        return True
    return target_bits < source_bits or rate_changes


def dither_method(mode: str, target_bits: int, output_rate: int | None) -> str:
    if mode in _SHAPED_METHODS and target_bits == 16 and output_rate in _SHAPING_RATES:
        return _SHAPED_METHODS[mode]
    return "triangular_hp"


def build_convert_command(
    ffmpeg: str,
    source: Path,
    output: Path,
    extension: str,
    target_bits: int,
    target_rate: int = 0,
    source_bits: int | None = None,
    source_float: bool = False,
    source_rate: int | None = None,
    soxr: bool | None = None,
    dither: str = "auto",
    mp3_quality: str = "320",
    source_mp3: bool = False,
    recovery: str | None = None,
) -> list[str]:
    extension = extension.lower()
    if extension not in CONVERTIBLE_EXTENSIONS:
        raise AudioConvertError("Результат можно сохранить в WAV, AIFF, FLAC или MP3.")
    if extension == ".mp3":
        return _build_mp3_command(ffmpeg, source, output, target_rate, source_rate, soxr, mp3_quality, source_mp3, recovery)
    if target_bits not in TARGET_BITS:
        raise AudioConvertError("Целевая разрядность: 16, 24 или 32 бита.")
    if dither not in DITHER_MODES:
        raise AudioConvertError("Неизвестный тип дизеринга.")
    if target_rate not in TARGET_RATES:
        raise AudioConvertError("Неподдерживаемая целевая частота дискретизации.")
    table = _FLAC if extension == ".flac" else _AIFF if extension in {".aif", ".aiff"} else _WAV
    if target_bits not in table:
        raise AudioConvertError("Формат FLAC не поддерживает 32 бита: выбери 16 или 24.")
    codec, sample_format = table[target_bits]
    rate_changes = bool(target_rate) and target_rate != source_rate
    use_soxr = _has_soxr(ffmpeg) if soxr is None else soxr

    options = []
    if rate_changes:
        options.append("out_sample_rate=%d" % target_rate)
        options.append("resampler=soxr:precision=28" if use_soxr else "filter_size=64:phase_shift=15:cutoff=0.97")
    options.append("out_sample_fmt=" + sample_format)
    if needs_dither(target_bits, source_bits, source_float, rate_changes):
        # TPDF (triangular, high-passed) dither; 24-bit data sits in a 32-bit container, so its LSB is 256 steps up.
        options.append("dither_method=" + dither_method(dither, target_bits, target_rate or source_rate))
        options.append("dither_scale=%d" % (256 if target_bits == 24 else 1))

    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-protocol_whitelist", "file,pipe", "-i", str(source),
               "-map", "0:a:0", "-map_metadata", "0", "-af", (recovery + "," if recovery else "") + "aresample=" + ":".join(options), "-c:a", codec]
    if extension == ".flac":
        command += ["-sample_fmt", sample_format]
        if target_bits == 24:
            command += ["-bits_per_raw_sample", "24"]
    elif extension in {".aif", ".aiff"}:
        command += ["-f", "aiff", "-write_id3v2", "1"]
    else:
        command += ["-write_id3v2", "1"]
    return command + [str(output)]


def _build_mp3_command(ffmpeg, source, output, target_rate, source_rate, soxr, mp3_quality, source_mp3, recovery=None):
    if mp3_quality not in MP3_QUALITIES:
        raise AudioConvertError("Неизвестное качество MP3.")
    if target_rate not in MP3_RATES:
        raise AudioConvertError("MP3 поддерживает только 44.1 и 48 kHz.")
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-protocol_whitelist", "file,pipe", "-i", str(source), "-map", "0:a:0", "-map_metadata", "0"]
    resample = bool(target_rate) and target_rate != source_rate
    if mp3_quality == "copy":
        # an MP3 stream in another wrapper (WhatsApp's ".mp3.mpeg"): just re-wrap it, no second lossy pass
        if source_mp3 and not resample and not recovery:
            return command + ["-c:a", "copy", "-id3v2_version", "3", "-write_id3v1", "1", str(output)]
        mp3_quality = "320"
    chain = [recovery] if recovery else []
    if resample and target_rate != source_rate:
        use_soxr = _has_soxr(ffmpeg) if soxr is None else soxr
        chain.append("aresample=out_sample_rate=%d:" % target_rate + ("resampler=soxr:precision=28" if use_soxr else "filter_size=64:phase_shift=15:cutoff=0.97"))
    if chain:
        command += ["-af", ",".join(chain)]
    # no embedded cover art stream is mapped (-map 0:a:0 only): MP3 stays small and every player accepts it
    return command + ["-c:a", "libmp3lame", *MP3_QUALITIES[mp3_quality], "-id3v2_version", "3", "-write_id3v1", "1", str(output)]


def convert_audio_file(
    source: Path,
    output: Path,
    extension: str,
    target_bits: int,
    target_rate: int = 0,
    source_bits: int | None = None,
    source_float: bool = False,
    source_rate: int | None = None,
    timeout: int = 1800,
    dither: str = "auto",
    mp3_quality: str = "320",
    source_mp3: bool = False,
    restore: str = "off",
    info: dict | None = None,
) -> Path:
    if not source.is_file() or source.stat().st_size == 0:
        raise AudioConvertError("Аудиофайл пуст или недоступен.")
    if restore not in RECOVER_LEVELS and restore != "ai":
        raise AudioConvertError("Неизвестный уровень восстановления спектра.")
    if restore == "ai":
        # the AI model rebuilds the whole file at 44.1 kHz stereo; the normal conversion then finishes it from the restored float WAV
        with tempfile.TemporaryDirectory(prefix="the-roll-ai-") as folder:
            restored = ai_restore.restore_file(ffmpeg_executable(), source, Path(folder) / "restored.wav", timeout=timeout)
            if info is not None:
                info["ai"] = True
            return convert_audio_file(restored, output, extension, target_bits, target_rate, None, True, ai_restore.SAMPLE_RATE, timeout, dither, mp3_quality, False, "off", None)
    recovery = None
    if restore != "off":
        cutoff, analysed_rate = detect_cutoff(ffmpeg_executable(), source)
        if info is not None:
            info["cutoff"] = cutoff
        if cutoff:
            recovery = build_recovery_filter(cutoff, restore, analysed_rate)
            source_float = True  # the signal was changed, so every lower bit depth gets dither
    command = build_convert_command(ffmpeg_executable(), source, output, extension, target_bits, target_rate, source_bits, source_float, source_rate, dither=dither, mp3_quality=mp3_quality, source_mp3=source_mp3, recovery=recovery)
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as error:
        raise AudioConvertError("Конвертация заняла слишком много времени.") from error
    except OSError as error:
        raise AudioConvertError("Не удалось запустить FFmpeg: " + str(error)[:160]) from error
    if result.returncode != 0 or not output.is_file() or output.stat().st_size == 0:
        raise AudioConvertError("FFmpeg не смог сконвертировать файл: " + (result.stderr or "").strip()[-240:])
    return output
