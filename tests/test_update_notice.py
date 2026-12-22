"""The program's own "update available" decision: only a newer version with an https link counts."""
import unittest

try:
    import _oa_env  # noqa: F401  (the sandbox defaults of the tests)
except ImportError:
    from tests import _oa_env  # noqa: F401

import server


class UpdateStateTests(unittest.TestCase):
    def state(self, version, url="https://oaengine.duckdns.org/downloads/OA-Engine-Windows.zip"):
        return server.update_state({"version": version, "url": url, "notes": "new"})

    def test_only_a_newer_version_with_an_https_link_is_offered(self):
        major, minor, patch = server.version_tuple(server.APP_VERSION)
        self.assertTrue(self.state(f"{major}.{minor}.{patch + 1}")["available"])
        self.assertTrue(self.state(f"{major}.{minor + 1}")["available"])  # 1.1 is newer than 1.0.9
        self.assertFalse(self.state(server.APP_VERSION)["available"])
        self.assertFalse(self.state("0.9.9")["available"])
        self.assertFalse(self.state("")["available"])
        self.assertFalse(self.state("9.0.0", url="http://example.com/x.zip")["available"])
        self.assertFalse(self.state("garbage")["available"])
        self.assertEqual(self.state("0.1")["url"], "")  # nothing to click when there is no update


if __name__ == "__main__":
    unittest.main()
