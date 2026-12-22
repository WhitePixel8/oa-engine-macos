import tempfile
import unittest
from pathlib import Path

import numpy as np

from analysis.local_audio import (
    LocalAudioAnalyzer,
    _clap_features,
    _resample,
    aggregate_genre_predictions,
    estimate_energy,
    estimate_tempo,
    make_amplitude_waveform,
    make_frequency_waveform,
)


class LocalAudioSignalTests(unittest.TestCase):
    def test_resampling_matches_linear_worker_length_and_values(self):
        samples = np.asarray([0.0, 1.0, 0.0, -1.0], dtype=np.float32)
        result = _resample(samples, 4, 8)

        self.assertEqual(result.size, 8)
        np.testing.assert_allclose(result, [0.0, 0.5, 1.0, 0.5, 0.0, -0.5, -1.0, -1.0])

    def test_clap_preprocessor_returns_model_input_shape(self):
        samples = np.zeros(11025, dtype=np.float32)
        features = _clap_features(_resample(samples, 11025, 48000))

        self.assertEqual(features.shape, (1001, 64))
        self.assertTrue(np.isfinite(features).all())

    def test_waveforms_and_energy_are_bounded_and_serializable(self):
        samples = np.sin(np.arange(11025, dtype=np.float32) * (2 * np.pi * 120 / 11025)) * 0.4

        self.assertEqual(len(make_amplitude_waveform(samples)), 128)
        bands = make_frequency_waveform(samples, 11025)
        self.assertEqual(len(bands), 1024)
        self.assertTrue(all(0 <= value <= 1 for row in bands for value in row.values()))
        energy = estimate_energy(np.tile(samples, 8))
        self.assertIn(energy["label"], {"low", "medium", "high"})
        self.assertIsNone(estimate_energy(samples[:100])["value"])

    def test_energy_ranks_punchy_beat_above_soft_tone(self):
        rate = 11025
        beat = np.zeros(rate * 16, dtype=np.float32)
        time = np.arange(int(rate * 0.08)) / rate
        kick = np.sin(2 * np.pi * 72 * time) * np.exp(-time * 32)
        noise = np.random.default_rng(1).uniform(-0.25, 0.25, 600) * np.exp(-np.arange(600) / 150)
        step = round(rate * 60 / 128)
        for start in range(0, beat.size - step, step):
            beat[start:start + kick.size] += kick * 0.9
            beat[start + step // 2:start + step // 2 + 600] += noise  # off-beat hi-hat
        tone = (np.sin(np.arange(rate * 16) * (2 * np.pi * 220 / rate)) * 0.06).astype(np.float32)
        loud, soft = estimate_energy(beat, rate, 128), estimate_energy(tone, rate, 100)
        self.assertGreaterEqual(loud["value"] - soft["value"], 25, (loud, soft))
        self.assertEqual(soft["label"], "low")

    def test_tempo_estimator_finds_regular_pulse(self):
        sample_rate = 11025
        samples = np.zeros(sample_rate * 24, dtype=np.float32)
        pulse = np.arange(0, samples.size, sample_rate // 2)
        samples[pulse] = 1.0

        result = estimate_tempo(samples, sample_rate)

        self.assertIsNotNone(result["bpm"])
        self.assertLessEqual(abs(result["bpm"] - 120), 3)

    def test_prediction_aggregation_keeps_votes_and_confidence(self):
        result = aggregate_genre_predictions([
            [{"genre": "House", "score": 0.8}, {"genre": "Techno", "score": 0.2}],
            [{"genre": "House", "score": 0.75}, {"genre": "Techno", "score": 0.25}],
            [{"genre": "House", "score": 0.78}, {"genre": "Techno", "score": 0.22}],
        ])

        self.assertEqual(result["top"][0]["genre"], "House")
        self.assertEqual(result["top"][0]["votes"], 3)
        self.assertEqual(result["confidence"], "high")

    def test_file_fingerprint_is_namespaced_and_stable(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "track.audio"
            path.write_bytes(b"local audio bytes")

            first = LocalAudioAnalyzer._file_fingerprint(path)
            second = LocalAudioAnalyzer._file_fingerprint(path)

        self.assertTrue(first.startswith("engine-file-sha256-v1:"))
        self.assertEqual(first, second)


class GridReuseTests(unittest.TestCase):
    def test_persistent_peaks_are_private_and_invalidated(self):
        import os
        import sqlite3
        import sys
        from unittest.mock import Mock, patch
        from analysis import beat_cache
        if sys.platform != "darwin":
            self.skipTest("macOS only")
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, {"LOCALAPPDATA": home, "OA_MAC_HOME": home}):
            model = Path(home) / "model"
            model.write_bytes(b"test")
            samples = np.array([0.123456789, 1.0])
            compute = Mock(return_value=(samples, samples))
            def run(audio=b"audio", version=1):
                result = beat_cache.detect(compute, audio, (version, "cpu"), model)
                np.testing.assert_array_equal(result[0], samples)
            run()
            run()
            self.assertEqual(compute.call_count, 1)
            db = Path(home) / "beat-cache.sqlite"
            self.assertNotIn(b"0.123456789", db.read_bytes())
            with sqlite3.connect(db) as conn:
                conn.execute("UPDATE peaks SET value=x'00'")
            conn.close()
            run()
            run(b"other")
            run(version=2)
            model.write_bytes(b"updated")
            run()
            self.assertEqual(compute.call_count, 5)


    def test_grid_reuse_checks_whole_pcm_and_task(self):
        import wave
        from unittest.mock import patch
        frames = bytearray(400)
        def decode(source, dest, **options):
            with wave.open(str(dest), 'wb') as output:
                output.setparams((2, 2, 22050, 0, 'NONE', ''))
                output.writeframes(frames)
        analyzer = LocalAudioAnalyzer('.', '.')
        with patch('analysis.local_audio.decode_audio_file', decode), patch.object(analyzer, '_beat_model'), \
                patch('analysis.local_audio.auto_cue.analyze', return_value={'bpm':124, 'cues':[]}) as model:
            def run(only=True):
                return analyzer._auto_cues(Path('fixture'), 2, None, 'cpu', tempo_only=only)
            first = run()
            first['cues'].append(1)
            self.assertEqual(run()['cues'], [])
            self.assertEqual(model.call_count, 1)
            frames[200] = 1
            run()
            run(False)
            self.assertEqual(model.call_count, 3)


if __name__ == "__main__":
    unittest.main()
