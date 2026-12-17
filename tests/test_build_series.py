import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_series import num


class HistoricalCloseParsingTests(unittest.TestCase):
    def test_accepts_valid_positive_prices(self):
        self.assertEqual(num("1,234.56"), 1234.56)
        self.assertEqual(num("1234"), 1234.0)
        self.assertEqual(num("1.25e2"), 125.0)

    def test_rejects_malformed_grouping_and_partial_values(self):
        for value in ("1,2", "1,23", "12,34,567", "123abc", "--1", "", "   "):
            with self.subTest(value=value):
                self.assertIsNone(num(value))

    def test_rejects_non_finite_non_positive_and_boolean_values(self):
        for value in ("Infinity", "-Infinity", "NaN", "1e309", float("inf"), float("nan"), True, False, 0, -1):
            with self.subTest(value=value):
                self.assertIsNone(num(value))


if __name__ == "__main__":
    unittest.main()
