import math
import struct
import tempfile
import unittest
import wave
from pathlib import Path

from analysis.audio_converter import AudioConvertError, build_convert_command, convert_audio_file, needs_dither


def write_wav(path: Path, sample_width: int, rate: int, values) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(sample_width)
        handle.setframerate(rate)
        if sample_width == 3:
            handle.writeframes(b"".join(struct.pack("<i", value << 8)[1:] for value in values))
        else:
            handle.writeframes(b"".join(struct.pack("<h", value) for value in values))


class ConverterTests(unittest.TestCase):
    def test_dither_rules(self):
        self.assertTrue(needs_dither(16, 24, False, False))
        self.assertTrue(needs_dither(24, 32, True, False))
        self.assertTrue(needs_dither(24, 24, False, True))  # a resample re-rounds the samples
        self.assertFalse(needs_dither(24, 16, False, False))  # going up needs nothing
        self.assertFalse(needs_dither(32, 24, False, True))

    def test_flac_has_no_32_bit_and_only_audio_formats_are_accepted(self):
        with self.assertRaises(AudioConvertError):
            build_convert_command("ffmpeg", Path("a.flac"), Path("b.flac"), ".flac", 32)
        with self.assertRaises(AudioConvertError):
            build_convert_command("ffmpeg", Path("a.wav"), Path("b.ogg"), ".ogg", 16)

    def test_mp3_output_uses_lame_and_rejects_hi_res_rates(self):
        text = " ".join(build_convert_command("ffmpeg", Path("a.wav"), Path("b.mp3"), ".mp3", 16, 48000, mp3_quality="v0", soxr=False))
        self.assertIn("libmp3lame", text)
        self.assertIn("-q:a 0", text)
        self.assertIn("out_sample_rate=48000", text)
        with self.assertRaises(AudioConvertError):
            build_convert_command("ffmpeg", Path("a.wav"), Path("b.mp3"), ".mp3", 16, 96000)
        with self.assertRaises(AudioConvertError):
            build_convert_command("ffmpeg", Path("a.wav"), Path("b.mp3"), ".mp3", 16, mp3_quality="nope")

    def test_resample_and_dither_flags(self):
        command = build_convert_command("ffmpeg", Path("a.wav"), Path("b.wav"), ".wav", 16, 48000, 24, False, 44100, soxr=False, dither="tpdf")
        text = " ".join(command)
        self.assertIn("out_sample_rate=48000", text)
        self.assertIn("dither_method=triangular_hp", text)
        self.assertIn("pcm_s16le", text)
        self.assertIn("-map_metadata 0", text)

    def test_real_conversion_24bit_44k_to_16bit_48k_with_dither(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder, "in.wav"), Path(folder, "out.wav")
            rate = 44100
            quiet = [100] * rate  # a constant far below one 16-bit step: only dither can make it vary
            write_wav(source, 3, rate, quiet)
            convert_audio_file(source, output, ".wav", 16, 48000, 24, False, rate)
            with wave.open(str(output), "rb") as result:
                self.assertEqual(result.getsampwidth(), 2)
                self.assertEqual(result.getframerate(), 48000)
                self.assertAlmostEqual(result.getnframes(), 48000, delta=200)
                samples = struct.unpack("<%dh" % result.getnframes(), result.readframes(result.getnframes()))
            self.assertGreater(len(set(samples)), 1, "dither should make the quiet signal vary")
            self.assertLessEqual(max(abs(value) for value in samples), 2, "dither stays within about one LSB")

    def test_real_conversion_keeps_a_loud_sine(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder, "in.wav"), Path(folder, "out.flac")
            rate = 44100
            write_wav(source, 2, rate, [round(20000 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(rate)])
            convert_audio_file(source, Path(folder, "mid.wav"), ".wav", 24, 0, 16, False, rate)
            with wave.open(str(Path(folder, "mid.wav")), "rb") as mid:
                self.assertEqual(mid.getsampwidth(), 3)
                self.assertEqual(mid.getframerate(), rate)
            convert_audio_file(Path(folder, "mid.wav"), output, ".flac", 24, 96000, 24, False, rate)
            self.assertGreater(output.stat().st_size, 1000)


if __name__ == "__main__":
    unittest.main()


class DitherChoiceTests(unittest.TestCase):
    def test_noise_shaping_only_for_16_bit_at_44k_or_48k(self):
        from analysis.audio_converter import dither_method

        self.assertEqual(dither_method("auto", 16, 44100), "lipshitz")
        self.assertEqual(dither_method("strong", 16, 48000), "improved_e_weighted")
        self.assertEqual(dither_method("auto", 16, 96000), "triangular_hp")
        self.assertEqual(dither_method("auto", 24, 44100), "triangular_hp")
        self.assertEqual(dither_method("tpdf", 16, 44100), "triangular_hp")

    def test_command_uses_the_chosen_method_and_rejects_unknown_modes(self):
        text = " ".join(build_convert_command("ffmpeg", Path("a.wav"), Path("b.wav"), ".wav", 16, 0, 24, False, 44100, soxr=False, dither="strong"))
        self.assertIn("dither_method=improved_e_weighted", text)
        with self.assertRaises(AudioConvertError):
            build_convert_command("ffmpeg", Path("a.wav"), Path("b.wav"), ".wav", 16, dither="nope")

    def test_shaped_dither_really_runs(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder, "in.wav"), Path(folder, "out.wav")
            write_wav(source, 3, 44100, [100] * 44100)
            convert_audio_file(source, output, ".wav", 16, 0, 24, False, 44100, dither="auto")
            with wave.open(str(output), "rb") as result:
                self.assertEqual(result.getsampwidth(), 2)
                self.assertEqual(result.getframerate(), 44100)
