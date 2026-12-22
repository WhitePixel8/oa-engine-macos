import threading
import time
import unittest
import unittest.mock

from analysis import browser_search
from analysis.browser_search import BrowserSearch


class _Events:
    def __init__(self):
        self.loaded = threading.Event()


class _FakeWindow:
    def __init__(self, url):
        self.events = _Events()
        self.url = url
        self.loads = 0

    def load_url(self, url):
        self.loads += 1
        self.events.loaded.set()

    def evaluate_js(self, script):
        return None

    def get_current_url(self):
        return self.url

    def show(self):
        self.shown = True

    def hide(self):
        pass


class _FakeWebview:
    def __init__(self, url):
        self.window = _FakeWindow(url)

    def create_window(self, *args, **kwargs):
        return self.window


class RobotCheckTests(unittest.TestCase):
    # Obscura searches first; these tests start where it hit a robot check and the search moved to the app's window
    def setUp(self):
        patcher = unittest.mock.patch.object(BrowserSearch, "_search_obscura", return_value=(None, browser_search._ROBOT_NOTE))
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_obscura_results_are_used_without_opening_the_window(self):
        fake = _FakeWebview("https://www.google.com/search")
        search = BrowserSearch(fake)
        search._log = lambda *args: None
        page = {"title": "Track", "snippet": "Genre: House", "url": "https://x"}
        with unittest.mock.patch.object(BrowserSearch, "_search_obscura", return_value=([page], "Obscura")):
            self.assertEqual(search.search("a b", "google"), [page])
        self.assertEqual(fake.window.loads, 0)

    def test_a_robot_check_stops_the_wait_and_pauses_that_engine(self):
        fake = _FakeWebview("https://www.google.com/sorry/index?continue=x")
        search = BrowserSearch(fake)
        search._log = lambda *args: None
        fake.window.show = search._hide  # the user closes the robot-check window without solving it
        start = time.monotonic()
        with unittest.mock.patch("analysis.browser_search.time.sleep"):
            self.assertEqual(search.search("a b", "google", timeout=12.0), [])
            self.assertLess(time.monotonic() - start, 3.0, "must not wait out the full timeout")
            loads = fake.window.loads
            self.assertEqual(search.search("c d", "google", timeout=12.0), [])
        self.assertEqual(fake.window.loads, loads, "the paused engine is skipped without loading a page")
        self.assertEqual(search.search("c d", "bing", timeout=0.01), [])  # other engines are not paused
        self.assertGreater(fake.window.loads, loads)

    def test_the_robot_check_is_shown_to_the_user_and_its_results_are_used(self):
        fake = _FakeWebview("https://www.google.com/sorry/index?continue=x")
        answers = iter([None, None, [{"title": "Track", "snippet": "Genre: Tech House", "url": "https://x"}]])
        # only the result reader gets answers; the page checks (403, focusing the check) see an ordinary page
        fake.window.evaluate_js = lambda script: next(answers, None) if script == browser_search._GOOGLE_EXTRACT else None
        search = BrowserSearch(fake)
        search._log = lambda *args: None
        with unittest.mock.patch("analysis.browser_search.time.sleep"):
            pages = search.search("a b", "google", timeout=12.0)
        self.assertTrue(getattr(fake.window, "shown", False))
        self.assertEqual(pages[0]["snippet"], "Genre: Tech House")


    def test_a_403_after_the_check_closes_the_window_and_pauses_google(self):
        fake = _FakeWebview("https://www.google.com/sorry/index?continue=x")
        fake.window.evaluate_js = lambda script: True if script == browser_search._REFUSED and fake.window.loads else None
        search = BrowserSearch(fake)
        search._log = lambda *args: None
        with unittest.mock.patch("analysis.browser_search.time.sleep"):
            self.assertEqual(search.search("a b", "google", timeout=12.0), [])
        self.assertFalse(search._visible)
        self.assertGreater(search._blocked_until["google"] - time.monotonic(), 30 * 60)


_PAGE = '["https://beatport.com/search/?q=a%20b&page=1", "<html>ok</html>"]'  # the site re-encodes the address and adds its own parameter


class FetchPageTests(unittest.TestCase):
    def test_the_same_page_is_told_apart_from_the_previous_one(self):
        self.assertTrue(browser_search._same_page("https://beatport.com/search/?q=a%20b&page=1", "https://www.beatport.com/search?q=a+b"))
        self.assertFalse(browser_search._same_page("https://www.beatport.com/search?q=other", "https://www.beatport.com/search?q=a+b"))

    def test_a_check_that_passes_by_itself_reads_the_page_without_showing_the_window(self):
        fake = _FakeWebview("https://www.beatport.com/search")
        answers = iter([True, False])
        fake.window.evaluate_js = lambda script: next(answers, False) if script == browser_search._SECURITY_CHECK else _PAGE
        search = BrowserSearch(fake)
        with unittest.mock.patch("analysis.browser_search.time.sleep"):
            self.assertEqual(search.fetch_page("https://www.beatport.com/search?q=a+b"), "<html>ok</html>")
        self.assertFalse(getattr(fake.window, "shown", False))

    def test_a_check_that_stays_is_shown_to_the_user_and_the_page_is_read_after_it(self):
        fake = _FakeWebview("https://www.beatport.com/search")
        clock = [0.0]

        def checking(script):
            if script == browser_search._SECURITY_CHECK:
                return not getattr(fake.window, "shown", False)  # the user passes it once the window is shown
            return _PAGE

        fake.window.evaluate_js = checking
        search = BrowserSearch(fake)

        def tick(seconds):
            clock[0] += seconds

        with unittest.mock.patch("analysis.browser_search.time.sleep", side_effect=tick), \
                unittest.mock.patch("analysis.browser_search.time.monotonic", side_effect=lambda: clock[0]):
            self.assertEqual(search.fetch_page("https://www.beatport.com/search?q=a+b"), "<html>ok</html>")
        self.assertTrue(fake.window.shown)
        self.assertFalse(search._visible)

    def test_closing_the_window_gives_up(self):
        fake = _FakeWebview("https://www.beatport.com/search")
        clock = [0.0]
        fake.window.evaluate_js = lambda script: True if script == browser_search._SECURITY_CHECK else None
        search = BrowserSearch(fake)
        fake.window.show = search._hide  # the user closes the shown window

        def tick(seconds):
            clock[0] += seconds

        with unittest.mock.patch("analysis.browser_search.time.sleep", side_effect=tick), \
                unittest.mock.patch("analysis.browser_search.time.monotonic", side_effect=lambda: clock[0]):
            self.assertIsNone(search.fetch_page("https://www.beatport.com/search?q=a+b"))


class SameAddressTests(unittest.TestCase):
    def test_opening_the_same_address_again_still_reads_the_page(self):
        # WebView2 reports no load for the address already open, and pywebview's scripts wait for that report: the second search of the
        # same words used to look like a security check, showed the window and gave up after the full wait
        fake = _FakeWebview("about:blank")
        window = fake.window
        window.at = "about:blank"

        def load_url(url):
            window.loads += 1
            if url != window.at:
                window.at = url
                window.events.loaded.set()

        def evaluate_js(script):
            if not window.events.loaded.is_set():
                raise RuntimeError("Main window failed to start")
            if script == browser_search._SECURITY_CHECK:
                return False
            return '["%s", "<html>ok</html>"]' % window.at

        window.load_url, window.evaluate_js = load_url, evaluate_js
        window.get_current_url = lambda: window.at
        search = BrowserSearch(fake)
        url = "https://www.beatport.com/search?q=a+b"
        with unittest.mock.patch("analysis.browser_search.time.sleep"):
            self.assertEqual(search.fetch_page(url, timeout=0.2), "<html>ok</html>")
            self.assertEqual(search.fetch_page(url, timeout=0.2), "<html>ok</html>")
        self.assertFalse(getattr(window, "shown", False))


class PageBridgeTests(unittest.TestCase):
    # the Scanner Engine (no window) asks the app's process to read Beatport in its window
    def test_the_engine_gets_the_page_read_in_the_app_window(self):
        asked = []
        address, token = browser_search.serve_page_bridge(lambda url: asked.append(url) or "<html>card</html>")
        fetch = browser_search.page_bridge_fetcher(address, token, timeout=5)
        self.assertEqual(fetch("https://www.beatport.com/search/tracks?q=a"), "<html>card</html>")
        self.assertEqual(asked, ["https://www.beatport.com/search/tracks?q=a"])

    def test_only_listed_sites_and_the_right_token_are_served(self):
        asked = []
        address, token = browser_search.serve_page_bridge(lambda url: asked.append(url) or "<html></html>")
        self.assertIsNone(browser_search.page_bridge_fetcher(address, token, timeout=5)("https://example.com/"))
        self.assertIsNone(browser_search.page_bridge_fetcher(address, "wrong", timeout=5)("https://www.beatport.com/"))
        self.assertEqual(asked, [], "the window is never asked for another site or by a caller without the token")

    def test_a_page_not_read_comes_back_as_none(self):
        address, token = browser_search.serve_page_bridge(lambda url: None)
        self.assertIsNone(browser_search.page_bridge_fetcher(address, token, timeout=5)("https://www.beatport.com/"))


class MacWindowTests(unittest.TestCase):
    def test_native_cache_isolated_and_no_empty_answers_saved(self):
        search = BrowserSearch(_FakeWebview("about:blank"))
        search._obscura = None
        page = {"title": "Song", "snippet": "House", "url": "https://example.org"}
        with unittest.mock.patch.object(browser_search.sys, "platform", "darwin"), \
                unittest.mock.patch.object(search, "_search_in_window", side_effect=[([], "empty"), ([page], "ok"), ([page], "ok")]) as read:
            self.assertFalse(search._search("Song", "yahoo", 4)[0])
            search._search("Song", "yahoo", 4)[0][0]["snippet"] = "Changed"
            self.assertEqual(search._search("Song", "yahoo", 4)[0][0]["snippet"], "House")
            search._search("Song", "bing", 4)
            self.assertEqual(read.call_count, 3)


if __name__ == "__main__":
    import unittest.mock  # noqa: F401
    unittest.main()
