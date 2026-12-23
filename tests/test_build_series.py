import json
import os
import pathlib
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from unittest.mock import patch

from scripts.build_series import num, run, valid_date_folder, write_json_atomic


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
                announcement_only_dir = pathlib.Path("data/history/2026-12-02")
                announcement_only_dir.mkdir(parents=True)
                (announcement_only_dir / "twse_notice.json").write_text(
                    json.dumps({"records": []}), encoding="utf-8"
                )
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
                self.assertEqual(result["closes"], {"2330": [1450.0]},
                    "announcement-only folders must not create empty chart dates or displace real quote dates")
            finally:
                os.chdir(previous_cwd)

    def test_run_preserves_previous_series_when_no_valid_history_exists(self):
        for mode in ("no-dates", "no-prices"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temporary:
                previous_cwd = os.getcwd()
                os.chdir(temporary)
                try:
                    history = pathlib.Path("data/history")
                    if mode == "no-dates":
                        (history / "2026-99-99").mkdir(parents=True)
                    else:
                        empty_day = history / "2026-12-01"
                        empty_day.mkdir(parents=True)
                        (empty_day / "twse_price.json").write_text(
                            json.dumps({"records": [{"Code": "2330", "ClosingPrice": "1,2"}]}),
                            encoding="utf-8"
                        )
                    series_path = pathlib.Path("data/series/closes.json")
                    series_path.parent.mkdir(parents=True)
                    previous = {
                        "meta": {"dates": ["2026-11-30"], "keep": 60},
                        "closes": {"2330": [1400.0]}
                    }
                    series_path.write_text(json.dumps(previous), encoding="utf-8")

                    with self.assertRaisesRegex(RuntimeError, "為避免清空既有序列"):
                        run()
                    self.assertEqual(
                        json.loads(series_path.read_text(encoding="utf-8")),
                        previous,
                        "an empty/incomplete rebuild must never overwrite the last good history series"
                    )
                finally:
                    os.chdir(previous_cwd)

    def test_atomic_write_failure_preserves_previous_series_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            target = pathlib.Path(temporary) / "closes.json"
            previous = '{"last_good":true}'
            target.write_text(previous, encoding="utf-8")

            with patch("scripts.build_series.os.replace",
                       side_effect=OSError("simulated atomic replace failure")):
                with self.assertRaisesRegex(OSError, "simulated atomic replace failure"):
                    write_json_atomic(target, {"new": True})

            self.assertEqual(target.read_text(encoding="utf-8"), previous)
            self.assertEqual(list(pathlib.Path(temporary).glob(".closes.json.*.tmp")), [])

            write_json_atomic(target, {"new": True})
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"new": True})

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
