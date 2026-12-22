"""The built program serves its interface from the exe (installer/pack_web.py -> webbundle -> server._serve_from_bundle).

A file edited or planted next to the program must not become part of the page: the interface comes from memory, the vendor
code only while it matches its build-time hash, and nothing else on disk is served."""
import http.client
import importlib.util
import tempfile
import threading
import unittest
from pathlib import Path

import server

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("pack_web", ROOT / "installer" / "pack_web.py")
pack_web = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack_web)


class WebBundleTest(unittest.TestCase):
    def setUp(self):
        self.src = Path(tempfile.mkdtemp())
        (self.src / "index.html").write_text("<!doctype html><title>bundle</title>", encoding="utf-8")
        (self.src / "main.js").write_text("export const lock = true;", encoding="utf-8")
        (self.src / "vendor").mkdir()
        (self.src / "vendor" / "lib.js").write_text("export const lib = 1;", encoding="utf-8")
        (self.src / "models").mkdir()
        (self.src / "models" / "m.onnx").write_bytes(b"\x00model")
        bundled, hashes = pack_web.pack(self.src)
        self.assertNotIn("models/m.onnx", bundled)  # models stay public files
        self.assertNotIn("vendor/lib.js", bundled)  # vendor stays a file, guarded by its hash
        module = Path(tempfile.mkdtemp()) / "webbundle_test.py"
        module.write_text(pack_web.module_source(bundled, hashes), encoding="utf-8")
        loader = importlib.util.spec_from_file_location("webbundle_test", module)
        generated = importlib.util.module_from_spec(loader)
        loader.loader.exec_module(generated)
        self.saved = (server.WEB_BUNDLE, server.VENDOR_HASHES, server.WEB_ROOT, server.LAUNCH_TOKEN)
        server.WEB_BUNDLE, server.VENDOR_HASHES, server.WEB_ROOT, server.LAUNCH_TOKEN = generated.load(), dict(generated.DISK_HASHES), self.src, ""
        # what the installed program has on disk: no interface code, only vendor and models
        (self.src / "index.html").unlink()
        (self.src / "main.js").unlink()
        self.httpd = server.LoopbackHTTPServer(("127.0.0.1", 0), server.LocalAppHandler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        server.WEB_BUNDLE, server.VENDOR_HASHES, server.WEB_ROOT, server.LAUNCH_TOKEN = self.saved

    def get(self, path):
        connection = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1], timeout=10)
        connection.request("GET", path)
        response = connection.getresponse()
        body = response.read()
        connection.close()
        return response.status, body

    def test_interface_comes_from_the_exe(self):
        self.assertEqual(self.get("/")[1], b"<!doctype html><title>bundle</title>")
        self.assertEqual(self.get("/main.js"), (200, b"export const lock = true;"))

    def test_untouched_vendor_and_models_are_served(self):
        self.assertEqual(self.get("/vendor/lib.js"), (200, b"export const lib = 1;"))
        self.assertEqual(self.get("/models/m.onnx"), (200, b"\x00model"))

    def test_edited_or_planted_files_are_refused(self):
        (self.src / "vendor" / "lib.js").write_text("document.body.classList.remove('is-account-locked');", encoding="utf-8")
        self.assertEqual(self.get("/vendor/lib.js")[0], 404)
        (self.src / "main.js").write_text("unlocked = true;", encoding="utf-8")  # a planted copy of a bundled file
        self.assertEqual(self.get("/main.js")[1], b"export const lock = true;")  # the exe's copy wins
        (self.src / "evil.js").write_text("alert(1)", encoding="utf-8")
        self.assertEqual(self.get("/evil.js")[0], 404)
        self.assertEqual(self.get("/models/../vendor/lib.js")[0], 404)  # no way around the hash check


if __name__ == "__main__":
    unittest.main()
