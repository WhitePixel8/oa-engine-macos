import unittest
import math
import struct
import tempfile
import wave
from pathlib import Path
from unittest import mock

from analysis.waveform_generator import AudioWaveformError, audiowaveform_executable, collapse_waveform_payload, generate_waveform_peaks


class WaveformGeneratorTests(unittest.TestCase):
    def test_collapses_bbc_min_max_samples_into_normalized_peaks(self):
        result = collapse_waveform_payload({
            "length": 4,
            "sample_rate": 100,
            "samples_per_pixel": 2,
            "channels": 1,
            "bits": 8,
            "data": [-64, 64, -32, 32, -128, 0, 0, 0],
        }, maximum_points=2)

        self.assertEqual(result["waveform"], [0.5, 1.0])
        self.assertEqual(result["duration"], 0.08)

    def test_rejects_truncated_or_unsupported_bbc_data(self):
        with self.assertRaisesRegex(AudioWaveformError, "truncated"):
            collapse_waveform_payload({
                "length": 2,
                "sample_rate": 44100,
                "samples_per_pixel": 4096,
                "channels": 1,
                "bits": 8,
                "data": [1, 2],
            })

    def test_bundled_bbc_tool_generates_peaks_from_wav(self):
        executable = audiowaveform_executable()
        if not executable:
            self.skipTest("BBC audiowaveform is not installed in this environment.")

        with tempfile.TemporaryDirectory() as temporary_directory:
            source = Path(temporary_directory) / "tone.wav"
            output = Path(temporary_directory) / "waveform.json"
            with wave.open(str(source), "wb") as audio:
                audio.setparams((1, 2, 44100, 44100, "NONE", "not compressed"))
                frames = b"".join(
                    struct.pack("<h", round(12000 * math.sin(2 * math.pi * 440 * index / 44100)))
                    for index in range(44100)
                )
                audio.writeframes(frames)

            result = generate_waveform_peaks(source, output, executable)

        self.assertEqual(len(result["waveform"]), 11)
        self.assertTrue(any(peak > 0 for peak in result["waveform"]))
        self.assertGreaterEqual(result["duration"], 1)
        self.assertLess(result["duration"], 1.1)
        with self.assertRaisesRegex(AudioWaveformError, "unsupported"):
            collapse_waveform_payload({
                "length": 1,
                "sample_rate": 44100,
                "samples_per_pixel": 4096,
                "channels": 2,
                "bits": 8,
                "data": [1, 2],
            })

    def test_frozen_build_finds_tool_next_to_application(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            application_root = Path(temporary_directory)
            executable = application_root / "tools" / "audiowaveform" / "audiowaveform.exe"
            executable.parent.mkdir(parents=True)
            executable.touch()
            fake_executable = application_root / "THE ROLL.exe"

            with mock.patch("analysis.waveform_generator.sys.executable", str(fake_executable)), \
                    mock.patch("analysis.waveform_generator.sys.frozen", True, create=True), \
                    mock.patch("analysis.waveform_generator.sys._MEIPASS", None, create=True):
                self.assertEqual(Path(audiowaveform_executable()), executable.resolve())


if __name__ == "__main__":
    unittest.main()


class FfmpegWaveformFallbackTests(unittest.TestCase):
    def test_ffmpeg_peaks_cover_the_whole_file(self):
        import math
        import struct
        import tempfile
        import wave
        from pathlib import Path

        from analysis.waveform_generator import generate_waveform_peaks_ffmpeg

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tone.wav"
            with wave.open(str(path), "wb") as file:
                file.setnchannels(1)
                file.setsampwidth(2)
                file.setframerate(8000)
                file.writeframes(b"".join(struct.pack("<h", int(12000 * math.sin(i / 20))) for i in range(16000)))
            result = generate_waveform_peaks_ffmpeg(path)
        self.assertEqual(len(result["waveform"]), 128)
        self.assertGreater(min(result["waveform"]), 0.2)
        self.assertAlmostEqual(result["duration"], 2.0, delta=0.2)
