import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch
from analysis.key_health import KeyHealth, classify, _probe


class TestKeyHealth(unittest.TestCase):
    def test_success_requires_provider_response(self):
        for name, data in (("lastfm", {"toptags": {}}), ("acoustid", {"status":"ok","results":[]}),
                           ("discogs", {"username":"example","id":1}), ("gemini", {"models":[{}]})):
            with self.subTest(name=name):
                self.assertEqual(classify(name, 200, data), "ok")
                self.assertEqual(classify(name, 200, {}), "unavailable")
                self.assertEqual(classify(name, 503, {}), "unavailable")
                self.assertEqual(classify(name, 429, None), "limited")

    def test_provider_errors(self):
        self.assertEqual(classify("lastfm",200,{"error":10}),"invalid")
        self.assertEqual(classify("lastfm",403,{"error":26}),"invalid")
        self.assertEqual(classify("lastfm",200,{"error":29}),"limited")
        self.assertEqual(classify("lastfm",403,{"error":33}),"pro")
        self.assertEqual(classify("acoustid",400,{"error":{"message":"invalid API key"}}),"invalid")
        self.assertEqual(classify("acoustid",400,{"error":{"message":"invalid fingerprint"}}),"unavailable")
        self.assertEqual(classify("gemini",400,{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}),"invalid")
        self.assertEqual(classify("gemini",403,{"error":{"status":"PERMISSION_DENIED"}}),"denied")
        self.assertEqual(classify("discogs",401,{"message":"Invalid consumer token."}),"invalid")
        self.assertEqual(classify("discogs",403,None),"unavailable")

    def test_missing_and_errors_do_not_expose_credentials(self):
        probe=Mock(side_effect=TimeoutError("sensitive text"))
        check=KeyHealth(probe).check
        self.assertEqual(check({},"acoustid"),"missing")
        self.assertEqual(check({"acoustid":"?"},"acoustid"),"invalid")
        probe.assert_not_called()
        self.assertEqual(check({"acoustid":"abcdef12"},"acoustid"),"unavailable")
        with self.assertRaises(ValueError):
            check({},"unknown")

    def test_cache_is_scoped_to_key_and_deduplicates_requests(self):
        probe=Mock(return_value=(401,{}))
        health=KeyHealth(probe)
        values={"acoustid":"abcdef12"}
        with ThreadPoolExecutor(4) as pool:
            self.assertEqual(list(pool.map(lambda _:health.check(values,"acoustid"), range(5))),["invalid"]*5)
        self.assertEqual(probe.call_count,1)
        probe.return_value=(200,{"status":"ok","results":[]})
        values["acoustid"]="abcdef13"
        self.assertEqual(health.check(values,"acoustid"),"ok")
        self.assertEqual(probe.call_count,2)
        with patch("analysis.key_health.time.monotonic",return_value=10**12):
            self.assertEqual(health.check(values,"acoustid"),"ok")
        self.assertEqual(probe.call_count,3)

    def test_change_while_checking(self):
        values={"acoustid":"abcdef12"}
        def change(*args):
            values.clear()
            return 401,{}
        self.assertEqual(KeyHealth(change).check(values,"acoustid"),"changed")

    def test_transport_uses_fixed_hosts_and_no_generation(self):
        with patch("analysis.key_health.build_opener") as opener:
            resp=opener.return_value.open.return_value
            resp.code=200
            resp.read.return_value=b"{}"
            for name,host in (("acoustid","api.acoustid.org"),("gemini","generativelanguage.googleapis.com"),
                              ("discogs","api.discogs.com"),("lastfm","ws.audioscrobbler.com")):
                self.assertEqual(_probe(name,"example"),(200,{}))
                req=opener.return_value.open.call_args.args[0]
                self.assertEqual(req.host,host)
                self.assertEqual(req.type,"https")
                self.assertNotIn("generateContent",req.full_url)
