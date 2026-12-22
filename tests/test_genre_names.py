import unittest

from analysis.genre_names import canonical_genre


class CanonicalGenreTests(unittest.TestCase):
    def test_spellings_and_store_labels_resolve_to_one_name(self):
        cases = {
            "deep-house": "Deep House",
            "Afro / Latin": "Afro Latin",
            "afro latino": "Afro Latin",
            "Electronic": "Electronica",
            "Trap / Future Bass": "Future Bass",
            "Reggae / Dancehall / Dub": "Dancehall",
        }
        for raw, expected in cases.items():
            self.assertEqual(canonical_genre(raw), expected, raw)


if __name__ == "__main__":
    unittest.main()
