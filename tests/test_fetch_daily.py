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

from scripts.fetch_daily import (D, fetch_twse_dated_fallback, fetch_twse_t86, parse_date, process, read_json, write_json)


class StrictSourceDateParsingTests(unittest.TestCase):
    def test_accepts_supported_roc_gregorian_and_fullwidth_dates(self):
        cases = {
            "1151124": "2026-11-24",
            "115/11/24": "2026-11-24",
            "115年11月24日": "2026-11-24",
            "20261124": "2026-11-24",
            "2026/11/24": "2026-11-24",
            "１１５／１１／２４": "2026-11-24",
            "115-1-4": "2026-01-04",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(parse_date(source), expected)

    def test_rejects_partial_text_invalid_calendar_dates_and_invalid_years(self):
        for source in (
            "memo 115/11/24",
            "115/11/24 note",
            "115/11/24 12:00",
            "00011224",
            "19000101",
            "20260229",
            "2026-02-30",
            "115/13/24",
            "115年11月24日備註",
            "",
            None,
        ):
            with self.subTest(source=source):
                self.assertIsNone(parse_date(source))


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
                "date": "115/11/29",
                "fields": ["證券代號", "三大法人買賣超股數"],
                "data": [["2330", "-100"]],
            }

        records, data_date, _ = fetch_twse_t86(fake_fetch, "2026-12-01")
        self.assertEqual(data_date, "2026-11-29")
        self.assertEqual(records, [{"證券代號": "2330", "三大法人買賣超股數": "-100"}])
        self.assertEqual(len(calls), 3)

    def test_rejects_invalid_and_mismatched_report_dates_before_accepting(self):
        calls = []
        def fake_fetch(url):
            calls.append(url)
            requested = parse_qs(urlparse(url).query)["date"][0]
            payload_date = {"20261201": "bad-date", "20261130": "115/11/29",
                            "20261129": "115/11/29"}[requested]
            return {"date": payload_date,
                    "fields": ["證券代號", "三大法人買賣超股數"],
                    "data": [["2330", "-100"]]}
        records, data_date, _ = fetch_twse_t86(fake_fetch, "2026-12-01")
        self.assertEqual(records[0]["證券代號"], "2330")
        self.assertEqual(data_date, "2026-11-29")
        self.assertEqual(len(calls), 3)

    def test_missing_report_date_uses_requested_date_only_when_absent(self):
        records, data_date, _ = fetch_twse_t86(
            lambda _url: {"fields": ["證券代號", "三大法人買賣超股數"],
                          "data": [["2330", "100"]]},
            "2026-12-01")
        self.assertEqual(data_date, "2026-12-01")
        self.assertEqual(records[0]["證券代號"], "2330")

    def test_raises_when_no_date_in_window_has_data(self):
        calls = []

        def fake_fetch(url):
            calls.append(url)
            return {"stat": "查無資料", "fields": [], "data": []}

        with self.assertRaises(RuntimeError):
            fetch_twse_t86(fake_fetch, "2026-12-01")
        self.assertEqual(len(calls), 8)





class TwseDatedRwdFallbackTests(unittest.TestCase):
    def test_price_fallback_maps_official_daily_close_table_and_uses_newer_date(self):
        calls = []
        fields = [
            "證券代號", "證券名稱", "成交股數", "成交筆數", "成交金額",
            "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差",
            "最後揭示買價", "最後揭示買量", "最後揭示賣價", "最後揭示賣量", "本益比"
        ]
        rows = [
            ["2330", "台積電", "12,345", "100", "12,345,000", "100.00",
             "102.00", "99.00", "101.00", "<p style='color:red'>+</p>", "1.00",
             "100.50", "10", "101.00", "20", "20.00"],
            ["2317", "鴻海", "2,000", "50", "200,000", "99.00",
             "100.00", "98.00", "99.50", "<p style='color:green'>-</p>", "0.50",
             "99.00", "5", "99.50", "5", "10.00"],
        ]

        def fake_fetch(url):
            calls.append(url)
            query = parse_qs(urlparse(url).query)
            if "STOCK_DAY_ALL" in url:
                return [{"Date": "115/12/21", "Code": "2330", "ClosingPrice": "100.00"}]
            if "MI_INDEX" in url and query.get("date") == ["20261223"]:
                return {"stat": "查無資料", "date": "20261223", "tables": []}
            if "MI_INDEX" in url and query.get("date") == ["20261222"]:
                return {
                    "stat": "OK", "date": "20261222",
                    "tables": [{"fields": fields, "data": rows}]
                }
            raise AssertionError("Unexpected URL: " + url)

        primary_url = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
        records, data_date, url, used_rwd = fetch_twse_dated_fallback(
            fake_fetch, "2026-12-23", "twse_price",
            [{"Date": "115/12/21", "Code": "2330", "ClosingPrice": "100.00"}],
            primary_url,
        )
        self.assertTrue(used_rwd)
        self.assertEqual(data_date, "2026-12-22")
        self.assertIn("date=20261222", url)
        self.assertEqual([r["Code"] for r in records], ["2330", "2317"])
        self.assertEqual(records[0]["Date"], "2026-12-22")
        self.assertEqual(records[0]["TradeVolume"], "12,345")
        self.assertEqual(records[0]["Change"], "+1.00")
        self.assertEqual(records[1]["Change"], "-0.50")
        self.assertEqual(len(calls), 3)

    def test_valuation_fallback_maps_financial_period_and_joins_same_date_close(self):
        previous_cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as temporary:
            os.chdir(temporary)
            try:
                write_json("data/latest/twse_price.json", {
                    "meta": {"name": "twse_price", "data_date": "2026-12-22"},
                    "records": [{"Code": "2330", "ClosingPrice": "101.00"}],
                })
                calls = []
                fields = [
                    "證券代號", "證券名稱", "殖利率(%)", "股利年度",
                    "本益比", "股價淨值比", "財報年/季"
                ]

                def fake_fetch(url):
                    calls.append(url)
                    query = parse_qs(urlparse(url).query)
                    if "BWIBBU_d" in url and query.get("date") == ["20261223"]:
                        return {"stat": "查無資料", "date": "20261223", "fields": [], "data": []}
                    if "BWIBBU_d" in url and query.get("date") == ["20261222"]:
                        return {
                            "stat": "OK", "date": "20261222", "fields": fields,
                            "data": [["2330", "台積電", "2.50", 114, "20.00", "5.00", "115/3"]],
                        }
                    raise AssertionError("Unexpected URL: " + url)

                primary_url = "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_d"
                records, data_date, url, used_rwd = fetch_twse_dated_fallback(
                    fake_fetch, "2026-12-23", "twse_valuation",
                    [{"Date": "2026-12-21", "Code": "2330", "PEratio": "20.0"}],
                    primary_url,
                )
                self.assertTrue(used_rwd)
                self.assertEqual(data_date, "2026-12-22")
                self.assertIn("date=20261222", url)
                self.assertEqual(records[0]["Date"], "2026-12-22")
                self.assertEqual(records[0]["ClosePrice"], "101.00")
                self.assertEqual(records[0]["DividendYear"], "114")
                self.assertEqual(records[0]["FiscalYearQuarter"], "2026Q3")
                self.assertEqual(len(calls), 2)
            finally:
                os.chdir(previous_cwd)

    def test_malformed_newer_table_is_rejected_and_primary_snapshot_is_kept(self):
        calls = []
        def fake_fetch(url):
            calls.append(url)
            query = parse_qs(urlparse(url).query)
            if query.get("date") == ["20261223"]:
                return {"stat": "查無資料", "date": "20261223", "tables": []}
            if query.get("date") == ["20261222"]:
                return {
                    "stat": "OK", "date": "20261222",
                    "tables": [{
                        "fields": ["證券代號", "證券名稱", "成交股數", "成交筆數",
                                   "成交金額", "開盤價", "最高價", "最低價", "收盤價",
                                   "漲跌(+/-)", "漲跌價差"],
                        "data": [["2330", "台積電", "100", "1", "10000", "99",
                                  "101", "98"]]
                    }]
                }
            raise AssertionError("Unexpected URL: " + url)

        primary = [{"Date": "115/12/21", "Code": "2330", "ClosingPrice": "100.00"}]
        primary_url = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
        records, data_date, url, used_rwd = fetch_twse_dated_fallback(
            fake_fetch, "2026-12-23", "twse_price", primary, primary_url
        )
        self.assertFalse(used_rwd)
        self.assertEqual(records, primary)
        self.assertEqual(data_date, "2026-12-21")
        self.assertEqual(url, primary_url)
        self.assertEqual(len(calls), 2)

    def test_process_persists_official_same_day_rwd_price_snapshot(self):
        previous_cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as temporary:
            os.chdir(temporary)
            try:
                fields = [
                    "證券代號", "證券名稱", "成交股數", "成交筆數", "成交金額",
                    "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差"
                ]
                def fake_fetch(url):
                    query = parse_qs(urlparse(url).query)
                    if "STOCK_DAY_ALL" in url:
                        return [{"Date": "115/12/21", "Code": "2330", "ClosingPrice": "100.00"}]
                    if "MI_INDEX" in url and query.get("date") == ["20261223"]:
                        return {"stat": "查無資料", "date": "20261223", "tables": []}
                    if "MI_INDEX" in url and query.get("date") == ["20261222"]:
                        return {
                            "stat": "OK", "date": "20261222",
                            "tables": [{
                                "fields": fields,
                                "data": [["2330", "台積電", "12,345", "100", "12345000",
                                          "100", "102", "99", "101", "+", "1.00"]],
                            }],
                        }
                    raise AssertionError("Unexpected URL: " + url)

                config = D(
                    "twse_price", "twse", "/exchangeReport/STOCK_DAY_ALL",
                    "daily", "Date", filt=False, min_rows=1, single_date=True
                )
                status, records = process(
                    config, {}, "2026-12-23", "2026-12-23T15:30:00+08:00", {},
                    fake_fetch
                )
                latest = read_json("data/latest/twse_price.json")
                history = read_json("data/history/2026-12-22/twse_price.json")
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-22")
                self.assertIn("MI_INDEX", status["url"])
                self.assertEqual(records[0]["ClosingPrice"], "101")
                self.assertEqual(latest["meta"]["data_date"], "2026-12-22")
                self.assertIn("MI_INDEX", latest["meta"]["source_url"])
                self.assertEqual(history["records"], records)
            finally:
                os.chdir(previous_cwd)

    def test_same_date_openapi_snapshot_does_not_call_rwd(self):
        calls = []
        primary = [{"Date": "115/12/22", "Code": "2330", "ClosingPrice": "100.00"}]
        records, data_date, url, used_rwd = fetch_twse_dated_fallback(
            lambda url: calls.append(url), "2026-12-23", "twse_price",
            primary, "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
        )
        self.assertFalse(used_rwd)
        self.assertEqual(records, primary)
        self.assertEqual(data_date, "2026-12-22")
        self.assertEqual(calls, [])


class StaleSnapshotProtectionTests(unittest.TestCase):
    def test_stale_source_does_not_preserve_corrupt_rows_just_because_metadata_is_newer(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                damaged = {
                    "meta": {"name": "twse_price", "data_date": "2026-12-17"},
                    "records": ["corrupt-row"],
                }
                write_json("data/latest/twse_price.json", damaged)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/16"}]
                )
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-16")
                self.assertEqual(records, [{"Code": "2330", "Date": "115/12/16"}])
                self.assertEqual(read_json("data/latest/twse_price.json")["records"], records)
            finally:
                os.chdir(previous_cwd)

    def test_stale_source_does_not_preserve_rows_with_invalid_source_dates(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                damaged = {
                    "meta": {"name": "twse_price", "data_date": "2026-12-17"},
                    "records": [{"Code": "2330", "Date": "bad-date"}],
                }
                write_json("data/latest/twse_price.json", damaged)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/16"}]
                )
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-16")
                self.assertEqual(records[0]["Code"], "2330")
            finally:
                os.chdir(previous_cwd)

    def test_stale_source_does_not_preserve_mixed_date_single_day_snapshot(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                damaged = {
                    "meta": {"name": "twse_price", "data_date": "2026-12-17"},
                    "records": [
                        {"Code": "2330", "Date": "115/12/17"},
                        {"Code": "2317", "Date": "115/12/16"},
                    ],
                }
                write_json("data/latest/twse_price.json", damaged)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/16"}]
                )
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-16")
                self.assertEqual(len(records), 1)
            finally:
                os.chdir(previous_cwd)

    def test_stale_source_does_not_preserve_snapshot_for_a_different_dataset(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                mismatched = {
                    "meta": {"name": "tpex_price", "data_date": "2026-12-17"},
                    "records": [{"Code": "2330", "Date": "115/12/17"}],
                }
                write_json("data/latest/twse_price.json", mismatched)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/16"}]
                )
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-16")
                self.assertEqual(records[0]["Code"], "2330")
            finally:
                os.chdir(previous_cwd)

    def test_stale_source_keeps_newer_records_and_reports_the_retained_date(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                previous = {
                    "meta": {"data_date": "2026-12-17", "content_hash": "newer"},
                    "records": [{"Code": "2330", "Date": "115/12/17"}],
                }
                write_json("data/latest/twse_price.json", previous)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/16"}]
                )
                self.assertEqual(status["result"], "stale_skipped")
                self.assertEqual(status["data_date"], "2026-12-17")
                self.assertIn("早於目前快照", status["note"])
                self.assertEqual(records, previous["records"])
                self.assertEqual(read_json("data/latest/twse_price.json"), previous)
            finally:
                os.chdir(previous_cwd)

    def test_invalid_old_date_metadata_does_not_block_a_valid_new_snapshot(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                previous = {
                    "meta": {"data_date": "not-a-calendar-date", "content_hash": "bad-meta"},
                    "records": [{"Code": "2330", "Date": "invalid"}],
                }
                write_json("data/latest/twse_price.json", previous)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-18", "2026-12-18T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/18"}]
                )
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-18")
                self.assertEqual(records[0]["Code"], "2330")
                self.assertEqual(read_json("data/latest/twse_price.json")["meta"]["data_date"],
                                 "2026-12-18")
            finally:
                os.chdir(previous_cwd)


class AtomicDailyJsonWriteTests(unittest.TestCase):
    def test_failed_serialization_preserves_previous_snapshot(self):
        with tempfile.TemporaryDirectory() as temporary:
            target = pathlib.Path(temporary) / "snapshot.json"
            target.write_text('{"last_good":true}', encoding="utf-8")
            with self.assertRaises(TypeError):
                write_json(target, {"bad": object()})
            self.assertEqual(target.read_text(encoding="utf-8"), '{"last_good":true}')
            self.assertEqual(list(pathlib.Path(temporary).glob(".snapshot.json.*.tmp")), [])
            write_json(target, {"latest": True})
            self.assertEqual(read_json(target), {"latest": True})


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
                        single_date=True,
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


class MalformedSnapshotTests(unittest.TestCase):
    def test_non_object_row_is_rejected_and_previous_snapshot_is_preserved(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                previous = {"meta": {"data_date": "2026-12-16"},
                            "records": [{"Code": "2330", "Date": "115/12/16"}]}
                write_json("data/latest/twse_price.json", previous)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                status, records = process(
                    cfg, {}, "2026-12-17", "2026-12-17T15:30:00+08:00", {},
                    lambda _url: [{"Code": "2330", "Date": "115/12/17"}, "bad-row"])
                self.assertEqual(status["result"], "failed")
                self.assertIn("非物件紀錄", status["error"])
                self.assertIsNone(records)
                self.assertEqual(read_json("data/latest/twse_price.json"), previous)
            finally:
                os.chdir(previous_cwd)


class MixedSourceDateTests(unittest.TestCase):
    def test_single_date_snapshot_rejects_mixed_dates_and_preserves_last_good(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                previous = {"meta": {"data_date": "2026-12-16"},
                            "records": [{"Code": "2330", "Date": "115/12/16"}]}
                write_json("data/latest/twse_price.json", previous)
                cfg = D("twse_price", "twse", "/price", "daily", "Date",
                        filt=False, min_rows=1, single_date=True)
                records_in = [
                    {"Code": "2330", "Date": "115/12/17"},
                    {"Code": "2317", "Date": "115/12/16"}]
                status, records = process(
                    cfg, {}, "2026-12-17", "2026-12-17T15:30:00+08:00", {},
                    lambda _url: records_in)
                self.assertEqual(status["result"], "failed")
                self.assertIn("單日快照", status["error"])
                self.assertIsNone(records)
                self.assertEqual(read_json("data/latest/twse_price.json"), previous)
            finally:
                os.chdir(previous_cwd)

    def test_multi_day_index_data_remains_supported(self):
        with tempfile.TemporaryDirectory() as temporary:
            previous_cwd = os.getcwd()
            os.chdir(temporary)
            try:
                cfg = D("twse_index_taiex", "twse", "/index", "daily", "Date", filt=False)
                source = [{"Date": "115/12/16", "Close": "100"},
                          {"Date": "115/12/17", "Close": "101"}]
                status, records = process(
                    cfg, {}, "2026-12-17", "2026-12-17T15:30:00+08:00", {},
                    lambda _url: source)
                self.assertEqual(status["result"], "ok")
                self.assertEqual(status["data_date"], "2026-12-17")
                self.assertEqual(len(records), 2)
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
