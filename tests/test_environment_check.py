import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from analysis import environment_check
from analysis.environment_check import check_components


class ComponentCheckTests(unittest.TestCase):
    def test_a_missing_model_or_webview_is_reported_as_required_and_missing(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(environment_check, "webview2_runtime_version", return_value=None):
            components = {item["id"]: item for item in check_components(Path(folder))}
        self.assertFalse(components["webview2"]["ok"])
        self.assertTrue(components["webview2"]["required"])
        self.assertFalse(components["model"]["ok"], "an empty folder has no CLAP model")
        self.assertFalse(components["waveform"]["required"], "audiowaveform has a fallback")
        self.assertIn("Evergreen", components["webview2"]["detail"])

    def test_a_complete_folder_passes(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(environment_check, "webview2_runtime_version", return_value="150.0"):
            model = Path(folder, "src", "models", "Xenova", "clap-htsat-unfused", "onnx", "model_quantized.onnx")
            model.parent.mkdir(parents=True)
            model.write_bytes(b"x")
            components = {item["id"]: item for item in check_components(Path(folder))}
        self.assertTrue(components["webview2"]["ok"])
        self.assertTrue(components["model"]["ok"])

    def test_fpcalc_in_the_tools_folder_is_found(self):
        from analysis.fingerprint import fingerprint_tool

        with tempfile.TemporaryDirectory() as folder:
            tool = Path(folder, "tools", "fpcalc", "fpcalc.exe")
            tool.parent.mkdir(parents=True)
            tool.write_bytes(b"x")
            self.assertEqual(fingerprint_tool([Path(folder, "tools")]), ("fpcalc", str(tool)))


if __name__ == "__main__":
    unittest.main()
