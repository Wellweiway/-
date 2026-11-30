"""Offline tests for the isolated R2 full-market pilot; no network or credentials."""

from datetime import date
import hashlib
import json
import sys
import tempfile
import unittest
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

    def build(self, fetched=None):
        return pilot.build_security_documents(
            pilot.PILOT_MONTH,
            self.days,
            self.parsed,
            self.calendars,
            self.month_days,
            fetched or self.fetched,
        )

    def test_creates_one_security_file_per_observed_market_code(self):
        outputs, manifest = self.build()
        self.assertEqual(manifest["object_count"], 4)
        self.assertIn("history-pilot/2024-11/TWSE/2330.json", outputs)
        self.assertIn("history-pilot/2024-11/TWSE/0050.json", outputs)
        self.assertIn("history-pilot/2024-11/TPEx/6488.json", outputs)
        self.assertIn("history-pilot/2024-11/TPEx/006201.json", outputs)
        self.assertIn("history-pilot/2024-11/manifest.json", outputs)

    def test_missing_source_row_is_unknown_not_fabricated(self):
        outputs, _ = self.build()
        document = json.loads(outputs["history-pilot/2024-11/TWSE/0050.json"])
        self.assertEqual(len(document["bars"]), 1)
        missing = next(x for x in document["coverage"] if x["data_date"] == "2024-11-04")
        self.assertEqual(missing["status"], "unknown_missing")
        weekend = next(x for x in document["coverage"] if x["data_date"] == "2024-11-02")
        self.assertEqual(weekend["status"], "market_closed")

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

    def test_write_outputs_refuses_existing_destination(self):
        outputs, _ = self.build()
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "pilot"
            pilot.write_outputs(target, outputs)
            with self.assertRaises(pilot.PilotError):
                pilot.write_outputs(target, outputs)


if __name__ == "__main__":
    unittest.main()
