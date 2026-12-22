import json
import os
import pathlib
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_series import num, run, valid_date_folder


class HistoricalCloseParsingTests(unittest.TestCase):
    def test_history_folder_names_must_be_real_calendar_dates(self):
        self.assertTrue(valid_date_folder("2026-12-01"))
        self.assertTrue(valid_date_folder("2024-02-29"))
        for value in ("2026-02-29", "2026-13-01", "2026-12-32", "2026-2-01", "../2026-12-01"):
            with self.subTest(value=value):
                self.assertFalse(valid_date_folder(value))

    def test_run_ignores_invalid_date_directories_and_malformed_rows(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                valid_dir = pathlib.Path("data/history/2026-12-01")
                invalid_dir = pathlib.Path("data/history/2026-99-99")
                valid_dir.mkdir(parents=True)
                invalid_dir.mkdir(parents=True)
                (valid_dir / "twse_price.json").write_text(json.dumps({
                    "records": [
                        {"Code": "2330", "ClosingPrice": "1,450.00"},
                        "malformed-row"
                    ]
                }), encoding="utf-8")
                (invalid_dir / "twse_price.json").write_text(json.dumps({
                    "records": [{"Code": "2330", "ClosingPrice": "9,999"}]
                }), encoding="utf-8")

                run()

                result = json.loads(pathlib.Path("data/series/closes.json").read_text(encoding="utf-8"))
                self.assertEqual(result["meta"]["dates"], ["2026-12-01"])
                self.assertEqual(result["closes"], {"2330": [1450.0]})
            finally:
                os.chdir(previous_cwd)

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
