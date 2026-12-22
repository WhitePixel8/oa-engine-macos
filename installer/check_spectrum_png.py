"""Offline regression check against a macOS app with a simulated file picker."""
import base64
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

import webview


def check(app):
    sys.path.insert(0, str((app / "Contents/Resources/app").resolve()))
    from desktop_app import DesktopBridge
    bridge = DesktopBridge()
    png = (Path(__file__).resolve().parents[1] / "src/oa-logo.png").read_bytes()
    encoded = base64.b64encode(png).decode()
    name = "sample-15s - spectrum.png"
    with tempfile.TemporaryDirectory() as folder, patch.object(bridge, "_active_window") as window:
        dialog = window.return_value.create_file_dialog
        path = Path(folder) / name
        dialog.return_value = None
        assert bridge.save_spectrum_png(name, encoded) == ""
        dialog.assert_called_once_with(webview.FileDialog.SAVE, save_filename=name,
                                       file_types=("PNG (*.png)",))
        assert not path.exists()
        dialog.return_value = str(path)
        assert bridge.save_spectrum_png(name, encoded) == name
        assert path.read_bytes() == png
        dialog.return_value = [str(path.with_suffix(""))]
        try:
            bridge.save_spectrum_png(name, encoded)
        except FileExistsError:
            pass
        else:
            raise AssertionError("Unconfirmed overwrite")
        assert path.read_bytes() == png
        path.unlink()
        assert bridge.save_spectrum_png(name, encoded) == name
        assert path.read_bytes() == png
        print("PNG save, cancel, missing extension and collision OK")


if __name__ == "__main__":
    check(Path(sys.argv[1]))
