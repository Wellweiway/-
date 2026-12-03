"""Offline tests for the isolated R2 full-market pilot; no network or credentials."""

from datetime import date
import calendar
import hashlib
import json
import re
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import full_market_month as pilot


def quote(code, name, close=10.0, volume=1000):
    if volume == 0:
        return {
            "code": code, "security_name": name,
            "open": None, "high": None, "low": None,
            "close": None, "volume": 0,
        }
    return {
        "code": code,
        "security_name": name,
        "open": close,
        "high": close + 0.5,
        "low": close - 0.5,
        "close": close,
        "volume": volume,
    }


class FakeS3Error(Exception):
    def __init__(self, code, status):
        super().__init__(code)
        self.response = {
            "Error": {"Code": code},
            "ResponseMetadata": {"HTTPStatusCode": status},
        }


class FakeS3Client:
    def __init__(self):
        self.objects = {}

    def put_object(self, Bucket, Key, Body, ContentType, CacheControl, Metadata, IfNoneMatch=None):
        if IfNoneMatch != "*":
            raise AssertionError("conditional create was not requested")
        object_key = (Bucket, Key)
        if object_key in self.objects:
            raise FakeS3Error("412", 412)
        self.objects[object_key] = {
            "Body": bytes(Body),
            "ContentType": ContentType,
            "CacheControl": CacheControl,
            "Metadata": dict(Metadata),
        }

    def head_object(self, Bucket, Key):
        item = self.objects.get((Bucket, Key))
        if item is None:
            raise FakeS3Error("404", 404)
        return {
            "Metadata": dict(item["Metadata"]),
            "ContentType": item["ContentType"],
            "CacheControl": item["CacheControl"],
        }


class FullMarketMonthTests(unittest.TestCase):
    def setUp(self):
        self.days = [date(2024, 11, 1), date(2024, 11, 4)]
        self.month_days = pilot.all_days(date(2024, 11, 1), date(2024, 11, 30))
        self.parsed = {
            "TWSE": {
                self.days[0]: {
                    "2330": quote("2330", "台積電", 1000),
                    "0050": quote("0050", "元大台灣50", 190),
                    "1435": {
                        "code": "1435",
                        "security_name": "中福",
                        "open": None, "high": None, "low": None, "close": None,
                        "volume": 554,
                    },
                },
                self.days[1]: {
                    "2330": quote("2330", "台積電", 1010),
                },
            },
            "TPEx": {
                self.days[0]: {
                    "6488": quote("6488", "環球晶", 420),
                },
                self.days[1]: {
                    "6488": quote("6488", "環球晶", 421),
                    "006201": quote("006201", "元大富櫃50", volume=0),
                },
            },
        }
        self.fetched = {
            market: {day: f"2026-11-30T00:00:{i:02d}Z" for i, day in enumerate(self.days)}
            for market in pilot.MARKETS
        }
        self.calendars = {
            "TWSE": "https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20240101",
            "TPEx": "https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_113.htm",
        }

    def build(self, fetched=None, archive_prefix="history-pilot"):
        return pilot.build_security_documents(
            pilot.PILOT_MONTH,
            {"TWSE": self.days, "TPEx": self.days},
            self.parsed,
            self.calendars,
            self.month_days,
            fetched or self.fetched,
            archive_prefix,
        )

    def test_creates_one_security_file_per_observed_market_code(self):
        outputs, manifest = self.build()
        self.assertEqual(manifest["object_count"], 5)
        self.assertIn("history-pilot/2024-11/TWSE/2330.json", outputs)
        self.assertIn("history-pilot/2024-11/TWSE/0050.json", outputs)
        self.assertIn("history-pilot/2024-11/TWSE/1435.json", outputs)
        self.assertIn("history-pilot/2024-11/TPEx/6488.json", outputs)
        self.assertIn("history-pilot/2024-11/TPEx/006201.json", outputs)
        self.assertIn("history-pilot/2024-11/manifest.json", outputs)

    def test_twse_calendar_description_overrides_ambiguous_last_trading_day_label(self):
        payload = {
            "queryYear": 2021,
            "data": [
                ["2021-02-05", "農曆春節前最後交易日", "2月8日及2月9日市場無交易，僅辦理結算交割作業。"],
                ["2021-02-08", "農曆春節前最後交易日", "2月8日市場無交易，僅辦理結算交割作業。"],
                ["2021-02-09", "農曆春節前最後交易日", "2月9日市場無交易，僅辦理結算交割作業。"],
                ["2021-04-30", "勞動節", "5月1日適逢星期六，4月30日（星期五）補假1日。"],
                ["2021-10-11", "國慶日", "10月10日適逢星期日，10月11日（星期一）補假1日。"],
                ["2021-12-31", "中華民國開國紀念日", "111年1月1日適逢星期六，110年12月31日（星期五）補假1日。"],
                ["2021-02-17", "農曆春節後開始交易日", "農曆春節後開始交易。"],
            ],
        }

        class FakeCalendarHttp:
            def get_json(self, url):
                return payload, "2026-11-30T00:00:00Z", 1234

        opened, closed, _ = pilot.poc.parse_twse_calendar(FakeCalendarHttp(), 2021)
        self.assertIn(date(2021, 2, 5), opened)
        self.assertIn(date(2021, 2, 17), opened)
        for day in (
            date(2021, 2, 8), date(2021, 2, 9), date(2021, 4, 30),
            date(2021, 10, 11), date(2021, 12, 31),
        ):
            self.assertIn(day, closed)
            self.assertNotIn(day, opened)

    def test_twse_calendar_marks_named_public_holidays_as_closed(self):
        payload = {
            "queryYear": 2023,
            "data": [
                ["2023-01-17", "農曆春節前最後交易日", "1月18日及1月19日市場無交易，僅辦理結算交割作業。"],
                ["2023-01-23", "農曆春節", "依規定放假。"],
                ["2023-01-24", "農曆春節", "依規定放假。"],
                ["2023-02-28", "和平紀念日", "依規定放假。"],
                ["2023-06-22", "端午節", "依規定放假。"],
                ["2023-06-23", "端午節補假", "補假。"],
                ["2023-01-30", "農曆春節後開始交易日", "農曆春節後開始交易。"],
            ],
        }

        class FakeCalendarHttp:
            def get_json(self, url):
                return payload, "fetch", 100

        opened, closed, _ = pilot.poc.parse_twse_calendar(FakeCalendarHttp(), 2023)
        for day in (date(2023, 1, 23), date(2023, 1, 24), date(2023, 2, 28), date(2023, 6, 22), date(2023, 6, 23)):
            self.assertIn(day, closed)
            self.assertNotIn(day, opened)
        self.assertIn(date(2023, 1, 30), opened)
        self.assertNotIn(date(2023, 1, 30), closed)
        self.assertIn(date(2023, 1, 18), closed)
        self.assertIn(date(2023, 1, 19), closed)


    def test_official_historical_sessions_exclude_published_and_emergency_closures(self):
        expected = {
            "2023-01": (13, {
                date(2023, 1, 2), date(2023, 1, 18), date(2023, 1, 19),
                date(2023, 1, 20), date(2023, 1, 23), date(2023, 1, 24),
                date(2023, 1, 25), date(2023, 1, 26), date(2023, 1, 27),
            }),
            "2023-02": (18, {date(2023, 2, 27), date(2023, 2, 28)}),
            "2023-04": (17, {date(2023, 4, 3), date(2023, 4, 4), date(2023, 4, 5)}),
            "2023-06": (20, {date(2023, 6, 22), date(2023, 6, 23)}),
            "2023-08": (22, {date(2023, 8, 3)}),
            "2023-10": (20, {date(2023, 10, 9), date(2023, 10, 10)}),
            "2024-07": (21, {date(2024, 7, 24), date(2024, 7, 25)}),
            "2024-10": (19, {date(2024, 10, 2), date(2024, 10, 3), date(2024, 10, 10), date(2024, 10, 31)}),
            "2026-04": (20, {date(2026, 4, 3), date(2026, 4, 6)}),
            "2026-07": (22, {date(2026, 7, 10)}),
            "2026-10": (19, {date(2026, 10, 9), date(2026, 10, 23), date(2026, 10, 26)}),
        }
        for month_text, (count, closures) in expected.items():
            with self.subTest(month=month_text):
                sessions, source = pilot.official_historical_sessions(month_text)
                self.assertEqual(len(sessions), count)
                self.assertTrue(closures.isdisjoint(sessions))
                self.assertTrue(source.startswith("https://"))
                self.assertTrue(all(day.weekday() < 5 for day in sessions))
                year, month = (int(part) for part in month_text.split("-"))
                month_days = [
                    date(year, month, day)
                    for day in range(1, calendar.monthrange(year, month)[1] + 1)
                ]
                actual_weekday_closures = {
                    day for day in month_days
                    if day.weekday() < 5 and day not in set(sessions)
                }
                self.assertEqual(actual_weekday_closures, closures)

        expected_open = {
            "2023-01": date(2023, 1, 30),
            "2023-02": date(2023, 2, 24),
            "2023-04": date(2023, 4, 6),
            "2023-06": date(2023, 6, 26),
            "2023-08": date(2023, 8, 4),
            "2023-10": date(2023, 10, 11),
            "2024-07": date(2024, 7, 26),
            "2024-10": date(2024, 10, 30),
            "2026-04": date(2026, 4, 7),
            "2026-07": date(2026, 7, 13),
            "2026-10": date(2026, 10, 27),
        }
        for month_text, open_day in expected_open.items():
            sessions, _ = pilot.official_historical_sessions(month_text)
            self.assertIn(open_day, sessions)

    def test_market_calendars_are_independent_and_coverage_uses_own_exchange(self):
        sessions = {
            "TWSE": self.days,
            "TPEx": [self.days[1]],
        }
        outputs, manifest = pilot.build_security_documents(
            pilot.PILOT_MONTH,
            sessions,
            self.parsed,
            self.calendars,
            self.month_days,
            self.fetched,
            "history-pilot",
        )
        twse = json.loads(outputs["history-pilot/2024-11/TWSE/2330.json"])
        tpex = json.loads(outputs["history-pilot/2024-11/TPEx/6488.json"])
        self.assertEqual([x["data_date"] for x in twse["bars"]], ["2024-11-01", "2024-11-04"])
        self.assertEqual([x["data_date"] for x in tpex["bars"]], ["2024-11-04"])
        tpex_closed = next(x for x in tpex["coverage"] if x["data_date"] == "2024-11-01")
        self.assertEqual(tpex_closed["status"], "market_closed")
        self.assertEqual(manifest["markets"]["TWSE"]["sessions"], 2)
        self.assertEqual(manifest["markets"]["TPEx"]["sessions"], 1)
        self.assertEqual(
            manifest["trading_days_by_market"],
            {"TWSE": ["2024-11-01", "2024-11-04"], "TPEx": ["2024-11-04"]},
        )
        self.assertIn("2024-11-01", manifest["trading_days"])
        january_weekdays = {
            day for day in pilot.all_days(date(2022, 1, 1), date(2022, 1, 31))
            if day.weekday() < 5
        }
        twse_sessions = {
            date(2022, 1, 26), date(2022, 1, 27), date(2022, 1, 28)
        }
        tpex_sessions = {date(2022, 1, 26)}
        self.assertEqual(
            pilot.market_sessions_for_month(
                2022, 1, twse_sessions, january_weekdays - twse_sessions
            ),
            sorted(twse_sessions),
        )
        self.assertEqual(
            pilot.market_sessions_for_month(
                2022, 1, tpex_sessions, january_weekdays - tpex_sessions
            ),
            sorted(tpex_sessions),
        )

    def test_missing_source_row_is_unknown_not_fabricated(self):
        outputs, _ = self.build()
        document = json.loads(outputs["history-pilot/2024-11/TWSE/0050.json"])
        self.assertEqual(len(document["bars"]), 1)
        missing = next(x for x in document["coverage"] if x["data_date"] == "2024-11-04")
        self.assertEqual(missing["status"], "unknown_missing")
        weekend = next(x for x in document["coverage"] if x["data_date"] == "2024-11-02")
        self.assertEqual(weekend["status"], "market_closed")


    def test_positive_reported_volume_without_ohlc_is_preserved_without_fabricating_prices(self):
        outputs, _ = self.build()
        document = json.loads(outputs["history-pilot/2024-11/TWSE/1435.json"])
        bar = document["bars"][0]
        self.assertEqual(bar["status"], "volume_only")
        self.assertEqual(bar["volume"], 554)
        for field in ("open", "high", "low", "close"):
            self.assertIsNone(bar[field])
        coverage = next(x for x in document["coverage"] if x["data_date"] == "2024-11-01")
        self.assertEqual(coverage["status"], "volume_only")

    def test_no_trade_is_distinct_from_missing_and_market_closed(self):
        outputs, _ = self.build()
        document = json.loads(outputs["history-pilot/2024-11/TPEx/006201.json"])
        self.assertEqual(document["bars"][0]["status"], "no_trade")
        self.assertEqual(document["bars"][0]["volume"], 0)

    def test_output_is_deterministic_and_excludes_fetch_timestamps(self):
        one, _ = self.build()
        changed_fetch_times = {
            market: {day: "2030-01-01T00:00:00Z" for day in self.days}
            for market in pilot.MARKETS
        }
        two, _ = self.build(changed_fetch_times)
        self.assertEqual(one, two)
        sample = one["history-pilot/2024-11/TWSE/2330.json"]
        self.assertNotIn(b"fetched_at", sample)
        self.assertEqual(
            hashlib.sha256(sample).hexdigest(),
            hashlib.sha256(two["history-pilot/2024-11/TWSE/2330.json"]).hexdigest(),
        )

    def test_market_holidays_are_not_fabricated_as_bars(self):
        outputs, _ = self.build()
        document = json.loads(outputs["history-pilot/2024-11/TPEx/6488.json"])
        self.assertEqual(len(document["bars"]), 2)
        self.assertTrue(all(x["status"] != "market_closed" for x in document["bars"]))
        self.assertEqual(
            sum(x["status"] == "market_closed" for x in document["coverage"]),
            28,
        )

    def test_code_and_key_allowlist_reject_traversal_and_other_months(self):
        for key in (
            "../private.json",
            "history-pilot/2024-11/TWSE/../2330.json",
            "history-pilot/2024-12/TWSE/2330.json",
            "history-pilot/2024-11/TWSE/not-a-code.json",
            "poc/2024-11/TWSE/2330.json",
        ):
            with self.subTest(key=key), self.assertRaises(pilot.PilotError):
                pilot.validate_history_key(key)
        with self.assertRaises(pilot.PilotError):
            pilot.history_key("2024-12", "TWSE", "2330")
        self.assertTrue(
            pilot.validate_history_key("history-pilot/2024-11/manifest.json")
        )

    def test_conditional_upload_is_idempotent_and_never_overwrites(self):
        client = FakeS3Client()
        key = "history-pilot/2024-11/TWSE/2330.json"
        original = b'{"close":1000}'
        self.assertTrue(pilot.upload_one(client, key, original))
        self.assertFalse(pilot.upload_one(client, key, original))
        self.assertEqual(
            client.objects[(pilot.EXPECTED_BUCKET, key)]["Body"],
            original,
        )
        with self.assertRaises(pilot.PilotError):
            pilot.upload_one(client, key, b'{"close":1001}')
        self.assertEqual(
            client.objects[(pilot.EXPECTED_BUCKET, key)]["Body"],
            original,
        )

    def test_production_history_prefix_accepts_exact_five_year_range(self):
        self.assertEqual(
            pilot.month_bounds("2021-12", "history")[0],
            date(2021, 12, 1),
        )
        self.assertEqual(
            pilot.month_bounds("2026-11", "history")[1],
            date(2026, 11, 30),
        )
        self.assertEqual(
            pilot.history_key("2024-11", "TWSE", "2330", "history"),
            "history/2024-11/TWSE/2330.json",
        )
        self.assertEqual(
            pilot.validate_history_key("history/2024-11/manifest.json"),
            "history/2024-11/manifest.json",
        )
        for month in ("2021-11", "2026-12"):
            with self.subTest(month=month), self.assertRaises(pilot.PilotError):
                pilot.month_bounds(month, "history")

    def test_pilot_prefix_stays_restricted_and_prefixes_do_not_overlap(self):
        with self.assertRaises(pilot.PilotError):
            pilot.month_bounds("2024-12", "history-pilot")
        pilot_outputs, pilot_manifest = self.build()
        production_outputs, production_manifest = self.build(archive_prefix="history")
        self.assertIn("history-pilot/2024-11/manifest.json", pilot_outputs)
        self.assertIn("history/2024-11/manifest.json", production_outputs)
        self.assertFalse(set(pilot_outputs) & set(production_outputs))
        self.assertEqual(pilot_manifest["kind"], "full_market_month_pilot")
        self.assertEqual(production_manifest["kind"], "full_market_month_archive")
        self.assertEqual(production_manifest["archive_prefix"], "history")

    def test_production_backfill_workflow_is_manual_and_serial(self):
        workflow_path = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "r2-history-backfill.yml"
        workflow = workflow_path.read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotRegex(workflow, r"(?m)^  (push|schedule|pull_request):")
        self.assertIn("max-parallel: 1", workflow)
        self.assertIn("fromJSON(inputs.months_json)", workflow)
        self.assertIn("--prefix history", workflow)
        self.assertIn("timeout-minutes: 90", workflow)
        self.assertIn('re.fullmatch(r"\\d{4}-\\d{2}", value)', workflow)
        action_refs = re.findall(r"(?m)^\s+uses:\s+([^\s#]+)", workflow)
        self.assertEqual(len(action_refs), 4)
        for action_ref in action_refs:
            self.assertRegex(action_ref, r"@[0-9a-f]{40}$")

    def test_write_outputs_refuses_existing_destination(self):
        outputs, _ = self.build()
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "pilot"
            pilot.write_outputs(target, outputs)
            with self.assertRaises(pilot.PilotError):
                pilot.write_outputs(target, outputs)


    def test_invalid_official_response_date_is_reported_for_diagnosis(self):
        with self.assertRaisesRegex(
            pilot.poc.PocError,
            r"invalid data date: 'not-a-date'",
        ):
            pilot.poc.normalize_date("not-a-date")


    def test_transient_http_200_error_json_is_retried_until_official_data_validates(self):
        requested_day = date(2023, 1, 18)

        class FakeHttp:
            def __init__(self):
                self.calls = 0

            def get_json(self, url):
                self.calls += 1
                if self.calls < 3:
                    return {"stat": "ERROR", "msg": "temporary service issue"}, "fetch", 12
                return {"date": "20230118", "stat": "OK", "tables": []}, "fetch-ok", 34

        fake = FakeHttp()
        valid_quotes = {"2330": quote("2330", "台積電")}
        with patch.object(
            pilot.poc,
            "parse_market_payload",
            side_effect=[
                pilot.poc.PocError("official response has an invalid data date: None"),
                pilot.poc.PocError("official response has an invalid data date: None"),
                (valid_quotes, 1),
            ],
        ), patch("time.sleep") as sleep:
            quotes, fetched_at, response_bytes = pilot.fetch_validated_market_day(
                fake, "TWSE", requested_day
            )

        self.assertEqual(fake.calls, 3)
        self.assertEqual(quotes, valid_quotes)
        self.assertEqual(fetched_at, "fetch-ok")
        self.assertEqual(response_bytes, 34)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2, 4])

    def test_transient_empty_quote_table_is_retried_until_rows_validate(self):
        requested_day = date(2026, 4, 3)

        class FakeHttp:
            calls = 0

            def get_json(self, url):
                self.calls += 1
                return {
                    "date": "20260403",
                    "stat": "OK",
                    "tables": [{"fields": ["代號", "名稱"], "data": []}],
                }, "fetch", 12

        fake = FakeHttp()
        valid_quotes = {"6488": quote("6488", "環球晶")}
        with patch.object(
            pilot.poc,
            "parse_market_payload",
            side_effect=[
                pilot.poc.PocError("TPEx quote table contains no security rows"),
                pilot.poc.PocError("TPEx quote table contains no security rows"),
                (valid_quotes, 1),
            ],
        ), patch("time.sleep") as sleep:
            quotes, fetched_at, response_bytes = pilot.fetch_validated_market_day(
                fake, "TPEx", requested_day
            )

        self.assertEqual(fake.calls, 3)
        self.assertEqual(quotes, valid_quotes)
        self.assertEqual(fetched_at, "fetch")
        self.assertEqual(response_bytes, 12)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [2, 4])

    def test_persistent_empty_quote_table_fails_closed_after_bounded_retries(self):
        requested_day = date(2026, 4, 3)

        class FakeHttp:
            calls = 0

            def get_json(self, url):
                self.calls += 1
                return {"date": "20260403", "stat": "OK"}, "fetch", 12

        fake = FakeHttp()
        with patch.object(
            pilot.poc,
            "parse_market_payload",
            side_effect=pilot.poc.PocError("TPEx quote table contains no security rows"),
        ), patch("time.sleep"):
            with self.assertRaisesRegex(pilot.PilotError, "empty quote table after 5 attempts"):
                pilot.fetch_validated_market_day(fake, "TPEx", requested_day)

        self.assertEqual(fake.calls, 5)

    def test_market_day_retry_does_not_mask_real_data_validation_errors(self):
        requested_day = date(2023, 1, 18)

        class FakeHttp:
            calls = 0

            def get_json(self, url):
                self.calls += 1
                return {"date": "20230117", "stat": "OK"}, "fetch", 10

        fake = FakeHttp()
        with patch.object(
            pilot.poc,
            "parse_market_payload",
            side_effect=pilot.poc.PocError("TWSE returned data date 2023-01-17 for requested 2023-01-18"),
        ) as parse, patch("time.sleep") as sleep:
            with self.assertRaisesRegex(pilot.poc.PocError, "returned data date"):
                pilot.fetch_validated_market_day(fake, "TWSE", requested_day)

        self.assertEqual(fake.calls, 1)
        parse.assert_called_once()
        sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
