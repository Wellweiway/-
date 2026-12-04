#!/usr/bin/env python3
"""Focused tests for official TWSE T86 fallback and field normalization."""
from __future__ import annotations

import pathlib
import sys
import unittest
from urllib.parse import parse_qs, urlparse

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.fetch_daily import fetch_twse_t86


class TwseT86Tests(unittest.TestCase):
    def test_falls_back_to_latest_available_official_date(self):
        calls = []

        def fake_fetch(url):
            calls.append(url)
            query = parse_qs(urlparse(url).query)
            requested = query["date"][0]
            if requested == "20261201":
                return {"stat": "查無資料", "fields": [], "data": []}
            if requested == "20261130":
                return {
                    "date": "115/11/30",
                    "fields": ["證券代號", "證券名稱", "三大法人買賣超股數"],
                    "data": [["2330", "台積電", "1,234"], ["2317", "鴻海", "-500"]],
                }
            raise AssertionError("Unexpected fallback date: " + requested)

        records, data_date, url = fetch_twse_t86(fake_fetch, "2026-12-01")

        self.assertEqual(data_date, "2026-11-30")
        self.assertEqual(len(records), 2)
        self.assertEqual(records[0]["證券代號"], "2330")
        self.assertEqual(records[0]["三大法人買賣超股數"], "1,234")
        self.assertEqual(records[1]["三大法人買賣超股數"], "-500")
        self.assertEqual(len(calls), 2)
        self.assertIn("date=20261130", url)
        self.assertIn("selectType=ALLBUT0999", url)

    def test_rejects_empty_or_malformed_payloads_and_keeps_searching(self):
        calls = []

        def fake_fetch(url):
            calls.append(url)
            if len(calls) == 1:
                return {"date": "115/12/01", "fields": ["證券代號"], "data": [["2330", "台積電"]]}
            if len(calls) == 2:
                return {"date": "115/12/01", "fields": ["證券代號"], "data": []}
            return {
                "date": "115/11/30",
                "fields": ["證券代號", "三大法人買賣超股數"],
                "data": [["2330", "-100"]],
            }

        records, data_date, _ = fetch_twse_t86(fake_fetch, "2026-12-01")
        self.assertEqual(data_date, "2026-11-30")
        self.assertEqual(records, [{"證券代號": "2330", "三大法人買賣超股數": "-100"}])
        self.assertEqual(len(calls), 3)

    def test_raises_when_no_date_in_window_has_data(self):
        calls = []

        def fake_fetch(url):
            calls.append(url)
            return {"stat": "查無資料", "fields": [], "data": []}

        with self.assertRaises(RuntimeError):
            fetch_twse_t86(fake_fetch, "2026-12-01")
        self.assertEqual(len(calls), 8)


if __name__ == "__main__":
    unittest.main()
