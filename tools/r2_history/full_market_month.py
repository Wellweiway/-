#!/usr/bin/env python3
"""Build and upload a one-month, full-market historical-data pilot to R2."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sys
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request

import boto3
from botocore.config import Config

POC_DIR = Path(__file__).resolve().parents[1] / "r2_poc"
sys.path.insert(0, str(POC_DIR))
import backfill_and_upload as poc  # noqa: E402

EXPECTED_BUCKET = "taiwan-stock-history-poc"
PILOT_MONTH = "2024-11"
PILOT_PREFIX = f"history-pilot/{PILOT_MONTH}/"
PRODUCTION_PREFIX = "history"
MIN_PRODUCTION_MONTH = "2021-12"
MAX_PRODUCTION_MONTH = "2026-11"
ALLOWED_PREFIXES = ("history-pilot", PRODUCTION_PREFIX)
ALLOWED_PUBLIC_HOST = poc.ALLOWED_PUBLIC_HOST
CONTENT_TYPE = "application/json"
CACHE_CONTROL = "public, max-age=3600"
SECURITY_CODE_RE = re.compile(r"^\d{4,6}[A-Z]?[A-Z0-9]*$")
MARKETS = ("TWSE", "TPEx")
SOURCE_BY_MARKET = {
    "TWSE": "TWSE MI_INDEX",
    "TPEx": "TPEx afterTrading/otc?type=EW",
}


class PilotError(RuntimeError):
    pass


def month_bounds(month_text: str, archive_prefix: str = "history-pilot") -> tuple[date, date]:
    if not isinstance(month_text, str) or re.fullmatch(r"\d{4}-\d{2}", month_text) is None:
        raise PilotError("month must use YYYY-MM format")
    if archive_prefix not in ALLOWED_PREFIXES:
        raise PilotError("archive prefix is not allowlisted")
    try:
        start = date.fromisoformat(month_text + "-01")
    except ValueError as error:
        raise PilotError("month is not a valid calendar month") from error
    if archive_prefix == "history-pilot" and month_text != PILOT_MONTH:
        raise PilotError(
            f"the isolated pilot prefix is restricted to {PILOT_MONTH}"
        )
    if archive_prefix == PRODUCTION_PREFIX and not (
        MIN_PRODUCTION_MONTH <= month_text <= MAX_PRODUCTION_MONTH
    ):
        raise PilotError(
            f"production history is restricted to {MIN_PRODUCTION_MONTH} through {MAX_PRODUCTION_MONTH}"
        )
    if start.month == 12:
        next_month = date(start.year + 1, 1, 1)
    else:
        next_month = date(start.year, start.month + 1, 1)
    from datetime import timedelta
    return start, next_month - timedelta(days=1)


def all_days(start: date, end: date) -> list[date]:
    from datetime import timedelta
    return [start + timedelta(days=n) for n in range((end - start).days + 1)]


def market_sessions_for_month(
    year: int,
    month: int,
    opened: set[date],
    closed: set[date],
) -> list[date]:
    """Return sessions for one market only; TWSE and TPEx calendars can differ."""
    start, end = month_bounds(f"{year:04d}-{month:02d}", "history")
    if opened & closed:
        raise PilotError(f"official calendar has conflicting open/closed dates for {year}-{month:02d}")
    candidates = {
        day for day in all_days(start, end) if day.weekday() < 5
    }
    candidates.difference_update(closed)
    candidates.update(opened)
    return sorted(day for day in candidates if start <= day <= end)


def json_bytes(value: Any) -> bytes:
    return (
        json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
        + "\n"
    ).encode("utf-8")


def history_key(
    month_text: str,
    market: str,
    code: str,
    archive_prefix: str = "history-pilot",
) -> str:
    month_bounds(month_text, archive_prefix)
    if market not in MARKETS:
        raise PilotError("history key market is not allowlisted")
    if not isinstance(code, str) or SECURITY_CODE_RE.fullmatch(code) is None:
        raise PilotError("history key security code is invalid")
    key = f"{archive_prefix}/{month_text}/{market}/{code}.json"
    validate_history_key(key)
    return key


def validate_history_key(key: str) -> str:
    if not isinstance(key, str) or not key or "\\" in key or "\x00" in key:
        raise PilotError("history object key is invalid")
    if PurePosixPath(key).is_absolute() or any(
        part in (".", "..") for part in key.split("/")
    ):
        raise PilotError("history object key contains an unsafe path")
    match = re.fullmatch(
        r"(history-pilot|history)/(\d{4}-\d{2})/(manifest\.json|(TWSE|TPEx)/(\d{4,6}[A-Z]?[A-Z0-9]*)\.json)",
        key,
    )
    if not match:
        raise PilotError("history object key is outside the fixed archive prefixes")
    month_text = match.group(2)
    month_bounds(month_text, match.group(1))
    return key


def validate_public_base(value: str) -> str:
    poc.public_base_url(value)
    return f"https://{ALLOWED_PUBLIC_HOST}"


def validate_document(document: dict[str, Any], month_days: list[date]) -> None:
    if document.get("schema_version") != 1:
        raise PilotError("archive schema version is invalid")
    if document.get("market") not in MARKETS:
        raise PilotError("archive market is invalid")
    code = document.get("code")
    if not isinstance(code, str) or SECURITY_CODE_RE.fullmatch(code) is None:
        raise PilotError("archive security code is invalid")
    if not str(document.get("security_name", "")).strip():
        raise PilotError(f"{document['market']} {code} has no security name")
    if document.get("price_basis") != "raw":
        raise PilotError("archive must explicitly identify raw prices")
    if len(document.get("coverage", [])) != len(month_days):
        raise PilotError(f"{document['market']} {code} coverage does not span the full month")

    expected_days = {d.isoformat() for d in month_days}
    seen_bars: set[str] = set()
    for bar in document.get("bars", []):
        day = bar.get("data_date")
        if day in seen_bars:
            raise PilotError(f"{document['market']} {code} has duplicate bar date {day}")
        seen_bars.add(day)
        if day not in expected_days:
            raise PilotError(f"{document['market']} {code} bar date is outside the month")
        if bar.get("status") not in poc.VALID_STATUSES:
            raise PilotError(f"{document['market']} {code} has an invalid bar status")
        if bar.get("status") == "normal":
            for field in ("open", "high", "low", "close", "volume"):
                value = bar.get(field)
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise PilotError(f"{document['market']} {code} has invalid {field}")
        elif bar.get("status") == "volume_only":
            volume = bar.get("volume")
            if isinstance(volume, bool) or not isinstance(volume, (int, float)) or volume <= 0:
                raise PilotError(f"{document['market']} {code} has invalid volume_only volume")
            if any(bar.get(field) is not None for field in ("open", "high", "low", "close")):
                raise PilotError(f"{document['market']} {code} volume_only bar must not contain OHLC prices")
    coverage_days = [item.get("data_date") for item in document["coverage"]]
    if set(coverage_days) != expected_days or len(coverage_days) != len(set(coverage_days)):
        raise PilotError(f"{document['market']} {code} coverage dates are incomplete or duplicated")
    for item in document["coverage"]:
        if item.get("status") not in poc.VALID_STATUSES:
            raise PilotError(f"{document['market']} {code} has invalid coverage status")
    if not document.get("bars"):
        raise PilotError(f"{document['market']} {code} has no official market bars")


def build_security_documents(
    month_text: str,
    sessions_by_market: dict[str, list[date]],
    parsed_by_market: dict[str, dict[date, dict[str, dict[str, Any]]]],
    calendar_sources: dict[str, str],
    month_days: list[date],
    fetched_at_by_market_day: dict[str, dict[date, str]],
    archive_prefix: str = "history-pilot",
) -> tuple[dict[str, bytes], dict[str, Any]]:
    outputs: dict[str, bytes] = {}
    object_manifest: list[dict[str, Any]] = []
    stats: dict[str, Any] = {}
    if set(sessions_by_market) != set(MARKETS):
        raise PilotError("session calendars must be supplied separately for TWSE and TPEx")

    month_day_set = set(month_days)
    normalized_sessions: dict[str, list[date]] = {}
    for market in MARKETS:
        supplied = sessions_by_market[market]
        if len(supplied) != len(set(supplied)):
            raise PilotError(f"{market} official session calendar contains duplicate dates")
        if any(day not in month_day_set for day in supplied):
            raise PilotError(f"{market} official session calendar contains a date outside {month_text}")
        normalized_sessions[market] = sorted(supplied)

    for market in MARKETS:
        market_sessions = normalized_sessions[market]
        session_set = set(market_sessions)
        per_code: dict[str, dict[str, Any]] = {}
        row_count = 0
        for day in market_sessions:
            day_quotes = parsed_by_market[market].get(day)
            if not isinstance(day_quotes, dict) or not day_quotes:
                raise PilotError(f"{market} has no parsed records for official session {day}")
            row_count += len(day_quotes)
            fetched_at = fetched_at_by_market_day[market][day]
            for code, quote in day_quotes.items():
                if SECURITY_CODE_RE.fullmatch(str(code)) is None:
                    continue
                item = per_code.setdefault(
                    str(code),
                    {
                        "name": str(quote.get("security_name", "")).strip(),
                        "bars": {},
                        "observed": {},
                    },
                )
                new_name = str(quote.get("security_name", "")).strip()
                if new_name:
                    item["name"] = new_name
                bar = poc.normalize_quote(quote, market, day, fetched_at)
                # Exclude fetch timestamps so object bodies are deterministic
                # and a partially completed upload can safely be retried.
                bar.pop("fetched_at", None)
                item["bars"][day.isoformat()] = bar
                item["observed"][day.isoformat()] = bar["status"]

        if not per_code:
            raise PilotError(f"{market} returned no valid security codes for {month_text}")

        for code in sorted(per_code):
            item = per_code[code]
            bars = [
                item["bars"][day.isoformat()]
                for day in market_sessions
                if day.isoformat() in item["bars"]
            ]
            coverage: list[dict[str, Any]] = []
            for day in month_days:
                day_text = day.isoformat()
                if day not in session_set:
                    coverage.append({
                        "data_date": day_text,
                        "status": "market_closed",
                        "source": calendar_sources[market],
                    })
                elif day_text in item["observed"]:
                    coverage.append({
                        "data_date": day_text,
                        "status": item["observed"][day_text],
                        "source": SOURCE_BY_MARKET[market],
                    })
                else:
                    coverage.append({
                        "data_date": day_text,
                        "status": "unknown_missing",
                        "source": SOURCE_BY_MARKET[market],
                    })

            document = {
                "schema_version": 1,
                "market": market,
                "code": code,
                "security_name": item["name"],
                "price_basis": "raw",
                "date_range": {
                    "start": month_days[0].isoformat(),
                    "end": month_days[-1].isoformat(),
                },
                "calendar_sources": [calendar_sources["TWSE"], calendar_sources["TPEx"]],
                "bars": bars,
                "coverage": coverage,
            }
            validate_document(document, month_days)
            key = history_key(month_text, market, code, archive_prefix)
            content = json_bytes(document)
            digest = hashlib.sha256(content).hexdigest()
            outputs[key] = content
            object_manifest.append({
                "key": key,
                "market": market,
                "code": code,
                "security_name": item["name"],
                "bars": len(bars),
                "bytes": len(content),
                "sha256": digest,
            })

        stats[market] = {
            "sessions": len(market_sessions),
            "source_rows": row_count,
            "securities": len(per_code),
            "bars": sum(len(v["bars"]) for v in per_code.values()),
        }

    manifest = {
        "schema_version": 1,
        "kind": (
            "full_market_month_pilot"
            if archive_prefix == "history-pilot"
            else "full_market_month_archive"
        ),
        "archive_prefix": archive_prefix,
        "month": month_text,
        "date_range": {
            "start": month_days[0].isoformat(),
            "end": month_days[-1].isoformat(),
        },
        "trading_days": [
            d.isoformat()
            for d in sorted(set(normalized_sessions["TWSE"]) | set(normalized_sessions["TPEx"]))
        ],
        "calendar_sources": [calendar_sources["TWSE"], calendar_sources["TPEx"]],
        "source_by_market": SOURCE_BY_MARKET,
        "markets": stats,
        "object_count": len(object_manifest),
        "total_object_bytes": sum(item["bytes"] for item in object_manifest),
        "objects": object_manifest,
        "gaps_policy": "No prices are interpolated. Market closures, observed no-trade rows, and missing source rows have distinct statuses.",
        "price_basis": "raw; not adjusted for dividends, splits, or other corporate actions",
    }
    if normalized_sessions["TWSE"] != normalized_sessions["TPEx"]:
        manifest["trading_days_by_market"] = {
            market: [day.isoformat() for day in normalized_sessions[market]]
            for market in MARKETS
        }
        manifest["calendar_policy"] = (
            "TWSE and TPEx sessions are derived independently from their own official calendars; "
            "trading days may differ by market."
        )
    manifest_key = f"{archive_prefix}/{month_text}/manifest.json"
    outputs[manifest_key] = json_bytes(manifest)
    return outputs, manifest


def fetch_validated_market_day(
    http: Any,
    market: str,
    day: date,
    *,
    attempts: int = 5,
) -> tuple[dict[str, dict[str, Any]], str, int]:
    """Fetch and validate one official market day, retrying transient error JSON.

    Some TWSE requests intermittently return HTTP 200 with an error JSON body
    that has no date field. Such a response is not market data. Retry only
    this recognizable transient shape; never retry or accept a mismatched
    real date, malformed quote rows, or other data-integrity failures.
    """
    if not isinstance(attempts, int) or not 1 <= attempts <= 8:
        raise PilotError("market-day retry attempts must be between 1 and 8")

    for attempt in range(1, attempts + 1):
        url = (
            poc.twse_daily_url(day)
            if market == "TWSE"
            else poc.tpex_daily_url(day)
        )
        payload, fetched_at, response_bytes = http.get_json(url)
        try:
            quotes, rows = poc.parse_market_payload(payload, market, day)
            return quotes, fetched_at, response_bytes
        except poc.PocError as error:
            error_text = str(error)
            is_missing_date = (
                "invalid data date: None" in error_text
                and not payload.get("date")
            )
            is_empty_quote_table = (
                "quote table contains no security rows" in error_text
                and bool(payload.get("date"))
                and str(payload.get("stat", "")).strip().lower() == "ok"
            )
            is_retryable_empty_response = is_missing_date or is_empty_quote_table
            if not is_retryable_empty_response or attempt == attempts:
                if is_missing_date:
                    safe_status = str(payload.get("stat", ""))[:120]
                    safe_message = str(
                        payload.get("message")
                        or payload.get("msg")
                        or payload.get("error")
                        or ""
                    )[:240]
                    raise PilotError(
                        f"{market} {day} official endpoint repeatedly returned "
                        f"HTTP-200 JSON without a date after {attempts} attempts; "
                        f"payload_keys={sorted(str(k) for k in payload.keys())[:30]}, "
                        f"stat={safe_status!r}, message={safe_message!r}"
                    ) from error
                if is_empty_quote_table:
                    raise PilotError(
                        f"{market} {day} official endpoint repeatedly returned "
                        f"an empty quote table after {attempts} attempts"
                    ) from error
                raise

            delay = min(2 ** attempt, 16)
            safe_status = str(payload.get("stat", ""))[:120]
            reason = "without date" if is_missing_date else "with an empty quote table"
            print(
                f"[{market}] {day}: official endpoint returned HTTP-200 JSON "
                f"{reason} (attempt {attempt}/{attempts}, stat={safe_status!r}); "
                f"retrying in {delay}s",
                file=sys.stderr,
                flush=True,
            )
            import time
            time.sleep(delay)

    raise AssertionError("unreachable")


# The TWSE annual holiday endpoint is not a complete historical source for every
# emergency market closure. For months with verified exceptional closures, use
# the explicit dates below and retain the corresponding exchange/market notices
# in each monthly manifest. These are closures only; no price data is fabricated.
HISTORICAL_OFFICIAL_CLOSURES = {
    "2023-01": {
        date(2023, 1, 2), date(2023, 1, 18), date(2023, 1, 19),
        date(2023, 1, 20), date(2023, 1, 23), date(2023, 1, 24),
        date(2023, 1, 25), date(2023, 1, 26), date(2023, 1, 27),
    },
    "2023-02": {date(2023, 2, 27), date(2023, 2, 28)},
    "2023-04": {date(2023, 4, 3), date(2023, 4, 4), date(2023, 4, 5)},
    "2023-06": {date(2023, 6, 22), date(2023, 6, 23)},
    "2023-08": {date(2023, 8, 3)},
    "2023-10": {date(2023, 10, 9), date(2023, 10, 10)},
    "2024-07": {date(2024, 7, 24), date(2024, 7, 25)},
    "2024-10": {date(2024, 10, 2), date(2024, 10, 3), date(2024, 10, 10), date(2024, 10, 31)},
    "2026-04": {date(2026, 4, 3), date(2026, 4, 6)},
    "2026-07": {date(2026, 7, 10)},
    "2026-10": {date(2026, 10, 9), date(2026, 10, 23), date(2026, 10, 26)},
}
HISTORICAL_2023_CALENDAR_URL = (
    "https://www.tpex.org.tw/storage/en-us/web/bulletin/"
    "trading_date/trading_date_112.htm"
)
HISTORICAL_CALENDAR_SOURCES = {
    "2023-01": HISTORICAL_2023_CALENDAR_URL,
    "2023-02": HISTORICAL_2023_CALENDAR_URL,
    "2023-04": HISTORICAL_2023_CALENDAR_URL,
    "2023-06": HISTORICAL_2023_CALENDAR_URL,
    "2023-08": (
        HISTORICAL_2023_CALENDAR_URL
        + " | https://www.taifex.com.tw/cht/11/newsDetail?idx=14491&newsType=1"
        + " | https://www.twse.com.tw/zh/clearing/suspended.html"
    ),
    "2023-10": HISTORICAL_2023_CALENDAR_URL,
    "2024-07": (
        "https://www.twse.com.tw/staticFiles/news/news/tsecnews/"
        "8a8216d6906d4d340190df8417010172.pdf"
        " | https://www.twse.com.tw/staticFiles/news/news/tsecnews/"
        "8a8216d6906d4d340190e4a4ef640174.pdf"
    ),
    "2024-10": (
        "https://www.twse.com.tw/staticFiles/news/news/tsecnews/"
        "8a8216d69236c2e3019248073ed90050.pdf"
        " | https://www.twse.com.tw/staticFiles/news/news/tsecnews/"
        "8a8216d69236c2e301924d2419e70054.pdf"
        " | https://www.twse.com.tw/staticFiles/news/news/tsecnews/"
        "8a8216d69236c2e30192dd523eb10329.pdf"
        " | https://www.cna.com.tw/news/afe/202410300490.aspx"
    ),
    "2026-04": (
        "https://www.twse.com.tw/holidaySchedule/"
        "holidaySchedule?queryYear=115&response=html"
    ),
    "2026-07": (
        "https://www.twse.com.tw/zh/clearing/suspended.html"
        " | https://www.cna.com.tw/news/afe/202607090360.aspx"
        " | https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?"
        "date=20260710&type=ALLBUT0999&response=json"
    ),
    "2026-10": (
        "https://www.twse.com.tw/zh/clearing/suspended.html"
        " | https://www.cna.com.tw/news/afe/202610220388.aspx"
        " | https://www.twse.com.tw/holidaySchedule/"
        "holidaySchedule?queryYear=115&response=html"
        " | https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?"
        "date=20261023&type=ALLBUT0999&response=json"
    ),
}


def official_historical_sessions(month_text: str):
    closures = HISTORICAL_OFFICIAL_CLOSURES.get(month_text)
    if closures is None:
        return None
    year, month = (int(part) for part in month_text.split("-"))
    start = date(year, month, 1)
    next_month = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    end = next_month - timedelta(days=1)
    sessions = [
        start + timedelta(days=offset)
        for offset in range((end - start).days + 1)
        if (start + timedelta(days=offset)).weekday() < 5
        and start + timedelta(days=offset) not in closures
    ]
    return sessions, HISTORICAL_CALENDAR_SOURCES[month_text]


def fetch_month(
    month_text: str,
    request_interval: float,
    archive_prefix: str = "history-pilot",
) -> tuple[dict[str, bytes], dict[str, Any]]:
    start, end = month_bounds(month_text, archive_prefix)
    http = poc.OfficialHttp(interval=request_interval)
    year, month = start.year, start.month

    historical = official_historical_sessions(month_text)
    if historical is not None:
        historical_sessions, historical_calendar = historical
        sessions_by_market = {
            "TWSE": historical_sessions,
            "TPEx": historical_sessions,
        }
        calendar_sources = {
            "TWSE": historical_calendar,
            "TPEx": historical_calendar,
        }
    else:
        twse_open, twse_closed, twse_calendar = poc.parse_twse_calendar(http, year)
        tpex_open, tpex_closed, tpex_calendar = poc.parse_tpex_calendar(http, year)
        sessions_by_market = {
            "TWSE": market_sessions_for_month(year, month, twse_open, twse_closed),
            "TPEx": market_sessions_for_month(year, month, tpex_open, tpex_closed),
        }
        calendar_sources = {"TWSE": twse_calendar, "TPEx": tpex_calendar}
    for market, market_sessions in sessions_by_market.items():
        if not 10 <= len(market_sessions) <= 23:
            raise PilotError(
                f"{market} official calendar returned an implausible {len(market_sessions)} sessions for {month_text}"
            )
    if month_text == PILOT_MONTH:
        for market, market_sessions in sessions_by_market.items():
            if len(market_sessions) != 21:
                raise PilotError(
                    f"{market} official calendar returned {len(market_sessions)} sessions for {month_text}; expected 21"
                )
        if sessions_by_market["TWSE"] != sessions_by_market["TPEx"]:
            raise PilotError("the November 2024 pilot calendars must agree before the pilot upload")

    parsed_by_market: dict[str, dict[date, dict[str, dict[str, Any]]]] = {
        market: {} for market in MARKETS
    }
    fetched_at_by_market_day: dict[str, dict[date, str]] = {
        market: {} for market in MARKETS
    }
    download_stats: dict[str, dict[str, int]] = {
        market: {"days": 0, "rows": 0, "bytes": 0} for market in MARKETS
    }

    for market in MARKETS:
        for day in sessions_by_market[market]:
            quotes, fetched_at, response_bytes = fetch_validated_market_day(
                http, market, day
            )
            rows = len(quotes)
            minimum = 500 if market == "TWSE" else 300
            if rows < minimum:
                raise PilotError(
                    f"{market} {day} returned only {rows} rows; minimum is {minimum}"
                )
            parsed_by_market[market][day] = quotes
            fetched_at_by_market_day[market][day] = fetched_at
            download_stats[market]["days"] += 1
            download_stats[market]["rows"] += rows
            download_stats[market]["bytes"] += response_bytes
            print(
                f"[{market}] {day}: {rows} source rows, {response_bytes} bytes",
                flush=True,
            )

    outputs, manifest = build_security_documents(
        month_text,
        sessions_by_market,
        parsed_by_market,
        calendar_sources,
        all_days(start, end),
        fetched_at_by_market_day,
        archive_prefix,
    )
    manifest["download_stats"] = download_stats
    outputs[f"{archive_prefix}/{month_text}/manifest.json"] = json_bytes(manifest)
    print(
        f"built {manifest['object_count']} security files, "
        f"{manifest['total_object_bytes']} bytes; "
        f"TWSE {download_stats['TWSE']['days']} days / "
        f"TPEx {download_stats['TPEx']['days']} days",
        flush=True,
    )
    return outputs, manifest


def write_outputs(output_dir: Path, outputs: dict[str, bytes]) -> None:
    if output_dir.exists():
        raise PilotError(f"output directory already exists; refusing to overwrite: {output_dir}")
    output_dir.mkdir(parents=True, exist_ok=False)
    for key, content in outputs.items():
        validate_history_key(key)
        destination = output_dir.joinpath(*key.split("/"))
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            raise PilotError(f"refusing to overwrite output file: {destination}")
        destination.write_bytes(content)


def make_s3_client():
    required = ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET")
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise PilotError("missing R2 environment variable(s): " + ", ".join(missing))
    if os.environ["R2_BUCKET"].strip() != EXPECTED_BUCKET:
        raise PilotError("R2_BUCKET does not match the approved POC bucket")
    account_id = poc.validate_account_id(os.environ["R2_ACCOUNT_ID"])
    return boto3.client(
        "s3",
        endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            retries={"max_attempts": 3, "mode": "standard"},
        ),
    )


def head_object(client: Any, key: str) -> dict[str, Any] | None:
    validate_history_key(key)
    try:
        return client.head_object(Bucket=EXPECTED_BUCKET, Key=key)
    except Exception as error:
        response = getattr(error, "response", {})
        code = str(response.get("Error", {}).get("Code", ""))
        status = int(response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0))
        if code in ("404", "NoSuchKey", "NotFound") or status == 404:
            return None
        raise


def check_existing(client: Any, key: str, content: bytes) -> bool:
    expected_hash = hashlib.sha256(content).hexdigest()
    current = head_object(client, key)
    if current is None:
        return False
    metadata = current.get("Metadata", {})
    if metadata.get("sha256") != expected_hash:
        raise PilotError(f"existing R2 object has different content; refusing overwrite: {key}")
    if current.get("ContentType") != CONTENT_TYPE or current.get("CacheControl") != CACHE_CONTROL:
        raise PilotError(f"existing R2 object metadata differs from contract: {key}")
    return True


def upload_one(client: Any, key: str, content: bytes) -> bool:
    validate_history_key(key)
    digest = hashlib.sha256(content).hexdigest()
    try:
        client.put_object(
            Bucket=EXPECTED_BUCKET,
            Key=key,
            Body=content,
            ContentType=CONTENT_TYPE,
            CacheControl=CACHE_CONTROL,
            Metadata={"sha256": digest},
            IfNoneMatch="*",
        )
        return True
    except Exception as error:
        response = getattr(error, "response", {})
        code = str(response.get("Error", {}).get("Code", ""))
        status = int(response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0))
        if code not in ("412", "PreconditionFailed", "ConditionalRequestConflict") and status != 412:
            raise
        current = head_object(client, key)
        if current is not None and current.get("Metadata", {}).get("sha256") == digest:
            return False
        raise PilotError(f"conditional R2 create refused because existing content differs: {key}") from error


def public_get_and_check(base_url: str, key: str, content: bytes) -> None:
    validate_history_key(key)
    url = f"{base_url}/{key}"
    request = Request(
        url,
        headers={"Accept": "application/json", "User-Agent": poc.USER_AGENT},
    )
    try:
        with poc.open_public_url(request, timeout=30) as response:
            downloaded = response.read()
            content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip()
            cache_control = response.headers.get("Cache-Control")
    except HTTPError as error:
        ray_id = error.headers.get("cf-ray", "not provided") if error.headers else "not provided"
        raise PilotError(f"public GET failed for {key}: HTTP {error.code}; cf-ray={ray_id}") from error
    if content_type != CONTENT_TYPE or cache_control != CACHE_CONTROL:
        raise PilotError(f"public GET metadata mismatch: {key}")
    if downloaded != content:
        raise PilotError(f"public GET body mismatch: {key}")


def upload_and_verify(
    outputs: dict[str, bytes],
    public_base_input: str,
    archive_prefix: str = "history-pilot",
    month_text: str = PILOT_MONTH,
) -> dict[str, int]:
    manifest_key = f"{archive_prefix}/{month_text}/manifest.json"
    if not outputs or manifest_key not in outputs:
        raise PilotError("pilot output set is empty or has no manifest")
    for key, value in outputs.items():
        validate_history_key(key)
        if not isinstance(value, bytes):
            raise PilotError(f"object body is not bytes: {key}")

    base_url = validate_public_base(public_base_input)
    client = make_s3_client()
    keys = sorted(outputs)

    # Check all destinations before writes. A partial upload can resume only
    # when deterministic object hashes match; different content is never replaced.
    existing: dict[str, bool] = {}
    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = {
            pool.submit(check_existing, client, key, outputs[key]): key
            for key in keys
        }
        for future in as_completed(futures):
            key = futures[future]
            existing[key] = future.result()

    missing = [key for key in keys if not existing[key]]
    uploaded = 0
    skipped = len(keys) - len(missing)
    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = {
            pool.submit(upload_one, client, key, outputs[key]): key
            for key in missing
        }
        for future in as_completed(futures):
            future.result()
            uploaded += 1
            if uploaded % 200 == 0 or uploaded == len(missing):
                print(f"R2 upload progress: {uploaded}/{len(missing)} new objects", flush=True)

    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = {pool.submit(head_object, client, key): key for key in keys}
        for future in as_completed(futures):
            key = futures[future]
            head = future.result()
            expected = hashlib.sha256(outputs[key]).hexdigest()
            if head is None or head.get("Metadata", {}).get("sha256") != expected:
                raise PilotError(f"R2 HeadObject SHA-256 verification failed: {key}")

    sample_keys: list[str] = []
    for market, preferred_code in (("TWSE", "2330"), ("TPEx", "6488")):
        preferred = f"{archive_prefix}/{month_text}/{market}/{preferred_code}.json"
        if preferred in outputs:
            sample_keys.append(preferred)
        else:
            candidates = [
                key for key in keys
                if key.startswith(f"{archive_prefix}/{month_text}/{market}/")
                and key.endswith(".json")
            ]
            if candidates:
                sample_keys.append(candidates[0])
    sample_keys.append(manifest_key)
    sample_keys = list(dict.fromkeys(sample_keys))
    for key in sample_keys:
        if key not in outputs:
            raise PilotError(f"expected public verification sample is missing: {key}")
        public_get_and_check(base_url, key, outputs[key])

    poc.verify_cors(f"{base_url}/poc/2024-11/TWSE/2330.json")
    return {
        "objects": len(keys),
        "uploaded": uploaded,
        "already_present_identical": skipped,
        "bytes": sum(len(value) for value in outputs.values()),
    }


def redact(error: Exception) -> str:
    message = str(error)
    for name in ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ACCOUNT_ID"):
        value = os.environ.get(name)
        if value:
            message = message.replace(value, "[REDACTED]")
    return message


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--month", default=PILOT_MONTH)
    parser.add_argument("--prefix", choices=ALLOWED_PREFIXES, default="history-pilot")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--upload", action="store_true")
    parser.add_argument("--public-base-url", default=os.environ.get("R2_PUBLIC_BASE_URL", ""))
    parser.add_argument("--request-interval", type=float, default=0.5)
    args = parser.parse_args()

    month_bounds(args.month, args.prefix)
    if args.request_interval < 0.25:
        raise PilotError("request interval must be at least 0.25 seconds")
    if args.upload:
        make_s3_client()
        if not args.public_base_url:
            raise PilotError("--public-base-url is required with --upload")
        validate_public_base(args.public_base_url)

    outputs, manifest = fetch_month(args.month, args.request_interval, args.prefix)
    write_outputs(args.output, outputs)
    total_bytes = sum(len(value) for value in outputs.values())
    print(f"official calendar: {len(manifest['trading_days'])} trading sessions", flush=True)
    print(f"generated security objects: {manifest['object_count']}", flush=True)
    for market, stats in manifest["markets"].items():
        print(
            f"{market}: {stats['securities']} securities, {stats['bars']} bars, "
            f"{stats['source_rows']} source rows",
            flush=True,
        )
    print(f"local output bytes, including manifest: {total_bytes}", flush=True)

    if args.upload:
        result = upload_and_verify(
            outputs, args.public_base_url, args.prefix, args.month
        )
        print(
            "SUCCESS: full-market pilot R2 objects verified: "
            + json.dumps(result, sort_keys=True),
            flush=True,
        )
        print("No existing object with different content was overwritten; no delete operation exists.", flush=True)
    else:
        print("R2 upload skipped (download-only mode)", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PilotError as error:
        print(f"full-market pilot failed: {redact(error)}", file=sys.stderr)
        raise SystemExit(1)
    except poc.PocError as error:
        print(f"official-data validation failed: {redact(error)}", file=sys.stderr)
        raise SystemExit(1)
