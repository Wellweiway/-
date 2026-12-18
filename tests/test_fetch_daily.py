#!/usr/bin/env python3
"""Focused tests for official TWSE T86 fallback and field normalization."""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import sys
import tempfile
import unittest
from urllib.parse import parse_qs, urlparse

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.fetch_daily import D, fetch_twse_t86, process, read_json, write_json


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





class InvalidSourceDateTests(unittest.TestCase):
    def test_any_missing_or_invalid_row_date_rejects_snapshot_and_preserves_previous(self):
        cases = [
            [
                {"Code": "2330", "Date": "115/12/16"},
                {"Code": "2317", "Date": "not-a-date"},
            ],
            [
                {"Code": "2330", "Date": "115/12/16"},
                {"Code": "2317"},
            ],
            [
                {"Code": "2330", "Date": "115/12/16"},
                {"Code": "2317", "Date": "2026-02-30"},
            ],
        ]

        for records in cases:
            with self.subTest(records=records), tempfile.TemporaryDirectory() as temporary:
                previous_cwd = os.getcwd()
                os.chdir(temporary)
                try:
                    previous = {
                        "meta": {
                            "name": "twse_price",
                            "fetched_at": "2026-12-16T15:30:00+08:00",
                            "data_date": "2026-12-16",
                            "content_hash": "previous-known-good",
                        },
                        "records": [{"Code": "2330", "Date": "115/12/16"}],
                    }
                    write_json("data/latest/twse_price.json", previous)
                    config = D(
                        "twse_price",
                        "twse",
                        "/exchangeReport/STOCK_DAY_ALL",
                        "daily",
                        "Date",
                        filt=False,
                        min_rows=1,
                    )

                    status, fetched_records = process(
                        config,
                        {},
                        "2026-12-17",
                        "2026-12-17T15:30:00+08:00",
                        {},
                        lambda url: records,
                    )

                    self.assertEqual(status["result"], "failed")
                    self.assertIn("日期欄位", status["error"])
                    self.assertIsNone(fetched_records)
                    self.assertEqual(
                        read_json("data/latest/twse_price.json"),
                        previous,
                        "a partially dated response must never replace the known-good snapshot",
                    )
                finally:
                    os.chdir(previous_cwd)


class UnchangedSnapshotMetadataTests(unittest.TestCase):
    def test_refreshes_latest_fetch_time_without_duplicating_history(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                now_iso = "2026-12-17T13:00:00+08:00"
                records = []
                content_hash = hashlib.sha256(
                    json.dumps(
                        records,
                        ensure_ascii=False,
                        sort_keys=True
                    ).encode("utf-8")
                ).hexdigest()
                write_json(
                    "data/latest/twse_notice.json",
                    {
                        "meta": {
                            "name": "twse_notice",
                            "fetched_at": "2026-10-20T14:21:46.805383+08:00",
                            "data_date": None,
                            "content_hash": content_hash,
                        },
                        "records": records,
                    },
                )

                config = D(
                    "twse_notice",
                    "twse",
                    "/announcement/notice",
                    "daily",
                    "Date",
                    allow_empty=True,
                    filt=False,
                )
                status, fetched_records = process(
                    config,
                    {},
                    "2026-12-17",
                    now_iso,
                    {},
                    lambda url: [],
                )

                latest = read_json("data/latest/twse_notice.json")
                self.assertEqual(status["result"], "unchanged")
                self.assertEqual(fetched_records, [])
                self.assertEqual(latest["meta"]["fetched_at"], now_iso)
                self.assertEqual(latest["meta"]["content_hash"], content_hash)
                self.assertEqual(latest["records"], [])
                self.assertFalse(
                    pathlib.Path("data/history").exists(),
                    "unchanged daily snapshots must not create duplicate history",
                )
            finally:
                os.chdir(previous_cwd)

if __name__ == "__main__":
    unittest.main()
