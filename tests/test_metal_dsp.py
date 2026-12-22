import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from analysis import auto_cue, local_audio, metal_dsp


class MetalTests(unittest.TestCase):
    @unittest.skipUnless(metal_dsp.available(), "Apple Metal required")
    def test_spectrogram_parity(self):
        samples = np.random.default_rng(10).normal(size=480000).astype(np.float32)
        beat = auto_cue.log_mel(samples)
        genre = local_audio._clap_features(samples)
        token = metal_dsp.active.set(True)
        try:
            np.testing.assert_allclose(auto_cue.log_mel(samples), beat, atol=0.001)
            np.testing.assert_allclose(local_audio._clap_features(samples), genre, atol=0.001)
        finally:
            metal_dsp.active.reset(token)

    def test_gpu_error_does_not_change_next_job(self):
        with tempfile.TemporaryDirectory() as folder:
            analyzer = local_audio.LocalAudioAnalyzer(folder, folder)
            with patch.object(metal_dsp.sys, "platform", "darwin"), patch.object(metal_dsp, "available", return_value=True):
                with self.assertRaises(ValueError):
                    analyzer.analyze("", [], [], "gpu")
                self.assertFalse(metal_dsp.active.get())
