"""Bitrate / authenticity scan and spectrogram on generated files (white noise whose top an MP3 encoder cuts at a known frequency)."""
import base64
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

from analysis import spectrum
from analysis.audio_decoder import ffmpeg_executable
from analysis.spectrum import bitrate_from_cutoff, scan_quality, spectrogram

FFMPEG = ffmpeg_executable()


def band_limited_wav(folder, name, cutoff=None, seconds=40, rate=44100):
    """Pink-ish noise with slow level changes (so it behaves like music), brick-wall low-passed at `cutoff` Hz, 16-bit stereo WAV."""
    random = np.random.RandomState(7)
    spectrum_ = np.fft.rfft(random.randn(int(seconds * rate)))
    hz = np.fft.rfftfreq(int(seconds * rate), 1 / rate)
    spectrum_ /= np.sqrt(np.maximum(hz, 50.0))
    if cutoff:
        spectrum_[hz > cutoff] = 0
    signal = np.fft.irfft(spectrum_, int(seconds * rate))
    envelope = 0.55 + 0.45 * np.sin(2 * np.pi * np.arange(signal.size) / rate * 1.7)
    signal = signal * envelope
    signal = signal / np.abs(signal).max() * 0.5
    samples = (np.stack([signal, signal], axis=1) * 32767).astype("<i2")
    path = Path(folder, name)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(2)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())
    return path


def transcode(source, name, *args):
    output = Path(source.parent, name)
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(source), *args, str(output)], check=True)
    return output


class SpectrumTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.folder = cls.directory.name

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def test_page_and_server_agree_on_the_scan_version(self):
        import re
        page = Path(__file__).resolve().parent.parent / "src" / "quality-scan.js"
        self.assertEqual(int(re.search(r"SCAN_VERSION = (\d+)", page.read_text(encoding="utf-8")).group(1)), spectrum.SCAN_VERSION)

    def test_cutoff_table_matches_the_encoder(self):
        self.assertEqual(bitrate_from_cutoff(16100), 128)
        self.assertEqual(bitrate_from_cutoff(20150), 320)
        self.assertEqual(bitrate_from_cutoff(21500), 320)
        self.assertEqual(bitrate_from_cutoff(11300), 64)
        self.assertIsNone(bitrate_from_cutoff(None))

    def test_mp3_bitrate_is_read_from_the_cutoff(self):
        for kbps, hertz in ((96, 15400), (128, 16100), (192, 18600), (256, 19300)):
            mp3 = transcode(band_limited_wav(self.folder, "b%d.wav" % kbps, hertz), "b%d.mp3" % kbps, "-c:a", "libmp3lame", "-b:a", "320k")
            result = scan_quality(FFMPEG, mp3)
            self.assertEqual(result["codec"], "mp3")
            self.assertEqual(result["verdict"], "lossy", kbps)
            self.assertEqual(result["estimated_kbps"], kbps, kbps)
            self.assertAlmostEqual(result["file_kbps"], 320, delta=3)

    def test_lossless_container_with_lossy_audio_is_fake(self):
        flac = transcode(band_limited_wav(self.folder, "f.wav", 16100), "fake.flac")
        result = scan_quality(FFMPEG, flac)
        self.assertEqual(result["verdict"], "lossless_fake")
        self.assertEqual(result["estimated_kbps"], 128)

    def test_full_band_file_is_not_flagged_as_cut(self):
        result = scan_quality(FFMPEG, band_limited_wav(self.folder, "full.wav"))
        self.assertIsNone(result["cutoff"])
        self.assertIsNone(result["estimated_kbps"])

    def test_spectral_recovery_is_noticed(self):
        mp3 = transcode(band_limited_wav(self.folder, "d.wav", 16100), "d.mp3", "-c:a", "libmp3lame", "-b:a", "320k")
        restored = Path(self.folder, "restored.wav")
        from analysis.audio_converter import convert_audio_file
        convert_audio_file(mp3, restored, ".wav", 24, restore="medium")
        result = scan_quality(FFMPEG, restored)
        self.assertEqual(result["verdict"], "lossless_restored")
        self.assertTrue(result["plateau"])
        self.assertEqual(result["estimated_kbps"], 128)

    def test_mono_and_48k_files_work(self):
        mono = transcode(band_limited_wav(self.folder, "m.wav", 16100), "mono.mp3", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "320k")
        self.assertEqual(scan_quality(FFMPEG, mono)["estimated_kbps"], 128)
        self.assertEqual(spectrogram(FFMPEG, mono, "right", 2048, 200)["columns"], 200)  # "right" of a mono file falls back to its only channel
        wide = band_limited_wav(self.folder, "w.wav", 16100, rate=48000)
        self.assertEqual(spectrogram(FFMPEG, wide, "mix", 2048, 200)["rate"], 48000)
        self.assertEqual(scan_quality(FFMPEG, transcode(wide, "w.flac"))["verdict"], "lossless_fake")

    def test_too_short_file_is_refused_politely(self):
        tiny = band_limited_wav(self.folder, "t.wav", 16100, seconds=0.1)
        with self.assertRaises(spectrum.AudioDecodeError):
            scan_quality(FFMPEG, tiny)

    def test_many_columns_are_capped_by_the_cell_limit(self):
        path = band_limited_wav(self.folder, "c.wav", 16100, seconds=5)
        big = spectrogram(FFMPEG, path, "mix", 8192, 6000)
        self.assertLessEqual(big["bins"] * big["columns"], spectrum.MAX_CELLS)
        fine = spectrogram(FFMPEG, path, "mix", 2048, 5600)
        self.assertEqual(fine["columns"], 5600)

    def test_spectrogram_has_the_right_shape_and_range(self):
        path = band_limited_wav(self.folder, "n.wav", 16100)
        data = spectrogram(FFMPEG, path, "left", 4096, 300)
        image = np.frombuffer(base64.b64decode(data["data"]), np.uint8).reshape(data["bins"], data["columns"])
        self.assertEqual((data["bins"], data["columns"]), (2049, 300))
        self.assertEqual(data["rate"], 44100)
        self.assertGreater(image.mean(), 40)
        with self.assertRaises(spectrum.AudioDecodeError):
            spectrogram(FFMPEG, path, "left", 3000, 300)


if __name__ == "__main__":
    unittest.main()
