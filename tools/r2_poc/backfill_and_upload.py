#!/usr/bin/env python3
"""Isolated November 2024 official-market-data and Cloudflare R2 POC.

The script downloads only the configured month and three 6457 event dates.
It never reads or writes the application's data/, Firebase, or browser storage.
Without --upload it only writes the generated POC JSON under --output.
"""

from __future__ import annotations

import argparse
from collections.abc import Iterable, Mapping
import hashlib
from http.client import HTTPException
import html
from html.parser import HTMLParser
import json
import math
import os
from pathlib import Path
from pathlib import PurePosixPath
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


SCHEMA_VERSION = 1
EXPECTED_BUCKET = "taiwan-stock-history-poc"
ALLOWED_PUBLIC_HOST = "pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev"
ALLOWED_CORS_ORIGINS = frozenset(
    {"http://127.0.0.1:5000", "http://localhost:5000"}
)
ALLOWED_CORS_METHODS = frozenset({"GET", "HEAD"})
ALLOWED_OBJECT_KEYS = frozenset(
    {
        "poc/2024-11/TWSE/2330.json",
        "poc/2024-11/TWSE/0050.json",
        "poc/2024-11/TPEx/sample_stock.json",
        "poc/2024-11/TPEx/sample_etf.json",
        "poc/delisted/TPEx/6457.json",
    }
)
MONTH_START = date(2024, 11, 1)
MONTH_END = date(2024, 11, 30)
REQUEST_INTERVAL_SECONDS = 0.5
USER_AGENT = "taiwan-stock-history-r2-poc/1.0"
CACHE_CONTROL = "public, max-age=3600"
CONTENT_TYPE = "application/json"

TWSE_CALENDAR_URL = (
    "https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule"
)
TWSE_MI_INDEX_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
TPEX_CALENDAR_URL = (
    "https://www.tpex.org.tw/storage/zh-tw/web/bulletin/"
    "trading_date/trading_date_{roc_year}.htm"
)
TPEX_OTC_URL = "https://www.tpex.org.tw/www/zh-tw/afterTrading/otc"
TPEX_6457_NOTICE_URL = (
    "https://dsp.tpex.org.tw/web/announcement/announcement_detail.php"
    "?content_file=MTEzMDAxMTA4NDEuaHRtbA%3D%3D"
    "&content_number=MTEzMDAxMTA4NDE%3D"
)
ALLOWED_OFFICIAL_HOSTS = frozenset(
    {
        "www.twse.com.tw",
        "www.tpex.org.tw",
    }
)

TWSE_CODES = ("2330", "0050")
TPEX_CODES = ("6488", "006201", "6457")
TPEX_STOCK_SAMPLE = "6488"
TPEX_ETF_SAMPLE = "006201"
TPEX_DEL_LISTED_SAMPLE = "6457"

VALID_STATUSES = {
    "normal",
    "no_trade",
    "volume_only",
    "suspended",
    "not_listed",
    "delisted",
    "market_closed",
    "unknown_missing",
}


class PocError(RuntimeError):
    pass


def validate_official_url(url: str) -> str:
    """Accept only HTTPS URLs on an exact official source hostname."""
    if not isinstance(url, str) or not url or url != url.strip():
        raise PocError("official source URL is invalid")
    if any(ord(char) < 32 or ord(char) == 127 for char in url) or "\\" in url:
        raise PocError("official source URL contains invalid characters")
    try:
        parsed = urlsplit(url)
        hostname = parsed.hostname
        port = parsed.port
    except ValueError as error:
        raise PocError("official source URL is malformed") from error

    if parsed.scheme.lower() != "https":
        raise PocError("official source URL must use HTTPS")
    if parsed.username is not None or parsed.password is not None:
        raise PocError("official source URL must not contain user information")
    if hostname is None or hostname.lower() not in ALLOWED_OFFICIAL_HOSTS:
        raise PocError("official source URL hostname is not allowlisted")
    if port not in (None, 443):
        raise PocError("official source URL uses an unexpected port")
    if "#" in url:
        raise PocError("official source URL must not contain a fragment")
    return url


class OfficialRedirectHandler(HTTPRedirectHandler):
    """Follow redirects only when both URLs remain valid official HTTPS URLs."""

    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        validate_official_url(request.full_url)
        validate_official_url(new_url)
        return super().redirect_request(
            request, file_pointer, code, message, headers, new_url
        )


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z"
    )


def date_string(value: date) -> str:
    return value.isoformat()


def roc_year(gregorian_year: int) -> int:
    return gregorian_year - 1911


class OfficialHttp:
    """Sequential official-source client with per-host pacing and bounded retries."""

    def __init__(self, interval: float = REQUEST_INTERVAL_SECONDS) -> None:
        self.interval = interval
        self.last_request: dict[str, float] = {}
        self.opener = build_opener(OfficialRedirectHandler())

    @staticmethod
    def _error_detail(error: Exception) -> str:
        if isinstance(error, HTTPError):
            reason = getattr(error, "reason", "") or ""
            return f"HTTP {error.code} {reason}".strip()
        if isinstance(error, URLError):
            return f"URL error: {error.reason!r}"
        return f"{type(error).__name__}: {error}"

    def get(
        self,
        url: str,
        *,
        attempts: int = 6,
        timeout: float = 45,
    ) -> tuple[bytes, str]:
        validate_official_url(url)
        if not isinstance(attempts, int) or attempts < 1 or attempts > 10:
            raise PocError("official request attempts must be between 1 and 10")
        if not isinstance(timeout, (int, float)) or timeout <= 0 or timeout > 120:
            raise PocError("official request timeout must be between 0 and 120 seconds")

        host = urlsplit(url).hostname or ""
        last_error: Exception | None = None

        for attempt in range(attempts):
            elapsed = time.monotonic() - self.last_request.get(host, 0.0)
            if elapsed < self.interval:
                time.sleep(self.interval - elapsed)

            request = Request(
                url,
                headers={
                    "Accept": "application/json,text/html;q=0.9,*/*;q=0.8",
                    "User-Agent": USER_AGENT,
                },
            )
            self.last_request[host] = time.monotonic()

            try:
                with self.opener.open(request, timeout=timeout) as response:
                    if response.status < 200 or response.status >= 300:
                        raise PocError("official source returned HTTP error")
                    body = response.read()
                    if not body:
                        raise PocError("official source returned an empty response body")
                    return body, utc_now()

            except HTTPError as error:
                last_error = error
                # Retry only statuses that can plausibly be transient. Permanent
                # 4xx responses (for example 400/401/403/404) stop immediately.
                if error.code not in (408, 425, 429, 500, 502, 503, 504, 520):
                    break

            except (URLError, TimeoutError, OSError, HTTPException) as error:
                # Drop partial responses and retry the complete request.
                last_error = error

            except PocError:
                raise

            if attempt + 1 < attempts:
                delay = min(2 ** attempt, 30)
                print(
                    "official source request attempt "
                    f"{attempt + 1}/{attempts} failed "
                    f"({self._error_detail(last_error)}); "
                    f"retrying in {delay}s",
                    file=sys.stderr,
                    flush=True,
                )
                time.sleep(delay)

        detail = self._error_detail(last_error) if last_error else "unknown error"
        raise PocError(
            f"official request failed after {attempts} attempts: {detail}"
        )

    def get_json(self, url: str) -> tuple[dict[str, Any], str, int]:
        body, fetched_at = self.get(url)
        try:
            payload = json.loads(body.decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise PocError("official source did not return valid JSON") from error
        if not isinstance(payload, dict):
            raise PocError("official JSON root is not an object")
        return payload, fetched_at, len(body)

def twse_calendar_url(year: int) -> str:
    # TWSE expects the ROC year in queryYear (e.g. 112 for Gregorian 2023).
    # The returned date is the calendar's anchor date (YYYY0101), not the
    # requested query date.
    return f"{TWSE_CALENDAR_URL}?{urlencode({'response': 'json', 'queryYear': roc_year(year)})}"


def twse_daily_url(day: date) -> str:
    query = urlencode(
        {"response": "json", "date": day.strftime("%Y%m%d"), "type": "ALLBUT0999"}
    )
    return f"{TWSE_MI_INDEX_URL}?{query}"


def tpex_calendar_url(year: int) -> str:
    return TPEX_CALENDAR_URL.format(roc_year=roc_year(year))


def tpex_daily_url(day: date) -> str:
    roc_date = f"{roc_year(day.year)}/{day.month:02d}/{day.day:02d}"
    query = urlencode({"date": roc_date, "type": "EW", "response": "json"})
    return f"{TPEX_OTC_URL}?{query}"


def normalize_date(value: Any) -> str:
    digits = re.sub(r"\D", "", str(value or ""))
    try:
        if len(digits) == 8:
            return date(int(digits[:4]), int(digits[4:6]), int(digits[6:8])).isoformat()
        if len(digits) == 7:
            return date(
                int(digits[:3]) + 1911, int(digits[3:5]), int(digits[5:7])
            ).isoformat()
    except ValueError:
        pass
    raise PocError(f"official response has an invalid data date: {value!r}")


def dates_in_tpex_text(value: str, year: int) -> set[date]:
    result: set[date] = set()
    for month_text, day_text in re.findall(r"(\d{1,2})\s*月\s*(\d{1,2})\s*日", value):
        try:
            result.add(date(year, int(month_text), int(day_text)))
        except ValueError:
            continue
    return result


class TableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[str]] = []
        self.row: list[str] | None = None
        self.cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() == "tr":
            self.row = []
        elif tag.lower() in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, data: str) -> None:
        if self.cell is not None and data.strip():
            self.cell.append(data.strip())

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in ("td", "th") and self.cell is not None and self.row is not None:
            self.row.append(" ".join(self.cell))
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def parse_twse_calendar(
    http: OfficialHttp, year: int
) -> tuple[set[date], set[date], str]:
    url = twse_calendar_url(year)
    payload, _, _ = http.get_json(url)

    # Current official RWD response schema:
    # {stat:"ok", date:"YYYY0101", title:"NNN 年市場開休市日期",
    #  fields:["日期","名稱","說明"], data:[[YYYY-MM-DD, name, detail], ...]}
    status = str(payload.get("stat", "")).strip().lower()
    if status != "ok":
        raise PocError(f"TWSE official calendar returned unsuccessful status for {year}")

    calendar_year: int | None = None
    anchor = re.sub(r"\D", "", str(payload.get("date", "")))
    if len(anchor) == 8 and anchor.endswith("0101"):
        calendar_year = int(anchor[:4])
    if calendar_year is None:
        title_match = re.search(r"(\d{2,3})\s*年", str(payload.get("title", "")))
        if title_match:
            calendar_year = int(title_match.group(1)) + 1911
    if calendar_year is None or calendar_year != year:
        raise PocError(
            f"TWSE calendar year mismatch: requested {year}, "
            f"received {payload.get('date')!r}/{payload.get('title')!r}"
        )

    fields = payload.get("fields")
    rows = payload.get("data")
    if not isinstance(fields, list) or not isinstance(rows, list) or not rows:
        raise PocError(f"TWSE official calendar has no valid fields/data for {year}")
    normalized_fields = [re.sub(r"\s+", "", str(value)) for value in fields]
    try:
        date_index = normalized_fields.index("日期")
        name_index = normalized_fields.index("名稱")
        detail_index = normalized_fields.index("說明")
    except ValueError as error:
        raise PocError(f"TWSE official calendar fields are unrecognized for {year}") from error

    opened: set[date] = set()
    closed: set[date] = set()
    for row in rows:
        if not isinstance(row, list) or len(row) <= max(date_index, name_index, detail_index):
            raise PocError(f"TWSE official calendar contains a malformed row for {year}")
        try:
            event_day = date.fromisoformat(str(row[date_index]))
        except ValueError as error:
            raise PocError(f"TWSE official calendar contains an invalid date for {year}") from error
        if event_day.year != year:
            raise PocError(f"TWSE official calendar row is outside requested year {year}")

        label = str(row[name_index])
        detail = str(row[detail_index])
        if "債券" in label and "股票" not in label:
            continue

        detail_dates = dates_in_tpex_text(detail, year)
        has_no_trade = any(
            term in detail or term in label
            for term in ("市場無交易", "不交易")
        )
        if has_no_trade:
            closed.update(detail_dates)
            if event_day in detail_dates or not detail_dates:
                closed.add(event_day)
            elif "最後交易日" in label:
                opened.add(event_day)
        elif "開始交易日" in label or "最後交易日" in label or "交易日" in label:
            opened.add(event_day)
        else:
            # Ordinary named holidays (和平紀念日、端午節、春節等)
            # are closures even when the description omits 放假/補假.
            closed.add(event_day)
            closed.update(detail_dates)

    if opened & closed:
        conflict_dates = ", ".join(sorted(date_string(d) for d in opened & closed))
        raise PocError(f"TWSE calendar has conflicting events for {year}: {conflict_dates}")
    return opened, closed, url


def parse_tpex_calendar(
    http: OfficialHttp, year: int
) -> tuple[set[date], set[date], str]:
    url = tpex_calendar_url(year)
    body, _ = http.get(url)
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise PocError("TPEx calendar is not UTF-8 HTML") from error
    parser = TableParser()
    parser.feed(text)
    if not any("開" in cell and "市日期表" in cell for row in parser.rows for cell in row):
        raise PocError(f"TPEx official calendar page is invalid for {year}")

    opened: set[date] = set()
    closed: set[date] = set()
    for row in parser.rows:
        if len(row) < 2 or row[0] in ("日期", "紀念節日名稱"):
            continue
        label, dates_text = html.unescape(row[0]), html.unescape(row[1])
        detail = html.unescape(row[3]) if len(row) > 3 else ""
        is_bond_only = "債券" in label and "股票" not in label
        row_dates = dates_in_tpex_text(dates_text, year)
        if not is_bond_only and (
            "開始交易日" in label
            or ("股票交易系統" in label and "最後交易日" in label)
        ):
            opened.update(row_dates)
        elif not is_bond_only:
            closed.update(row_dates)

        # Some official calendar rows list following non-trading days only in
        # the explanation column, e.g. the post-last-trading-day closure.
        if not is_bond_only and any(
            term in detail for term in ("市場無交易", "不交易亦不交割", "放假")
        ):
            closed.update(dates_in_tpex_text(detail, year))

    if opened & closed:
        conflict_dates = ", ".join(sorted(date_string(d) for d in opened & closed))
        raise PocError(f"TPEx calendar has conflicting events for {year}: {conflict_dates}")
    return opened, closed, url


def sessions_for_month(
    year: int,
    month: int,
    twse_open: set[date],
    twse_closed: set[date],
    tpex_open: set[date],
    tpex_closed: set[date],
) -> list[date]:
    start = date(year, month, 1)
    if month == 12:
        next_month = date(year + 1, 1, 1)
    else:
        next_month = date(year, month + 1, 1)
    last = next_month - timedelta(days=1)

    sessions: dict[str, set[date]] = {}
    for market, opened, closed in (
        ("TWSE", twse_open, twse_closed),
        ("TPEx", tpex_open, tpex_closed),
    ):
        candidates = {
            start + timedelta(days=offset)
            for offset in range((last - start).days + 1)
            if (start + timedelta(days=offset)).weekday() < 5
        }
        candidates.difference_update(closed)
        candidates.update(opened)
        sessions[market] = {d for d in candidates if d.year == year and d.month == month}
    if sessions["TWSE"] != sessions["TPEx"]:
        raise PocError("TWSE and TPEx official calendars disagree for target month")
    return sorted(sessions["TWSE"])


def strip_html(value: Any) -> str:
    text = re.sub(r"<[^>]*>", "", str(value or ""))
    return html.unescape(text).replace("\xa0", " ").strip()


def field_map(fields: list[Any]) -> dict[str, int]:
    return {re.sub(r"\s+", "", strip_html(name)): i for i, name in enumerate(fields)}


def parse_numeric(value: Any, *, integer: bool = False) -> int | float | None:
    text = strip_html(value).replace(",", "").strip()
    if text == "" or re.fullmatch(r"-+", text) or text in ("N/A", "X"):
        return None
    try:
        number = Decimal(text)
    except InvalidOperation as error:
        raise PocError(
            "official quote contains a non-numeric OHLCV field: "
            + repr(text[:40])
        ) from error
    if not number.is_finite() or number < 0:
        raise PocError("official quote contains an invalid OHLCV value")
    if integer:
        if number != number.to_integral_value():
            raise PocError("official volume is not an integer")
        return int(number)
    as_float = float(number)
    if not math.isfinite(as_float):
        raise PocError("official price is not finite")
    return int(number) if number == number.to_integral_value() else as_float


def parse_market_payload(
    payload: dict[str, Any], market: str, requested_day: date
) -> tuple[dict[str, dict[str, Any]], int]:
    actual_day = normalize_date(payload.get("date"))
    if actual_day != date_string(requested_day):
        raise PocError(
            f"{market} returned data date {actual_day} for requested "
            f"{date_string(requested_day)}; refusing stale or mislabeled data"
        )
    status = str(payload.get("stat", "")).strip().lower()
    expected_status = {"twse": {"ok"}, "tpex": {"ok"}}[market.lower()]
    if status not in expected_status:
        raise PocError(f"{market} returned an unsuccessful market-data status")

    tables = payload.get("tables")
    if not isinstance(tables, list):
        raise PocError(f"{market} market-data JSON has no tables array")
    code_field = "證券代號" if market == "TWSE" else "代號"
    field_aliases = {
        "開盤": ("開盤價", "開盤"),
        "最高": ("最高價", "最高"),
        "最低": ("最低價", "最低"),
        "收盤": ("收盤價", "收盤"),
        "成交股數": ("成交股數",),
    }
    selected: tuple[list[Any], list[Any]] | None = None
    for table in tables:
        if not isinstance(table, dict):
            continue
        fields = table.get("fields")
        rows = table.get("data")
        if not isinstance(fields, list) or not isinstance(rows, list):
            continue
        indices = field_map(fields)
        if code_field in indices:
            selected = (fields, rows)
            break
    if selected is None:
        raise PocError(f"{market} response has no all-market quote table")

    fields, rows = selected
    indices = field_map(fields)
    needed: dict[str, int] = {"code": indices[code_field]}
    name_field = "證券名稱" if market == "TWSE" else "名稱"
    if name_field not in indices:
        raise PocError(f"{market} quote table has no security-name field")
    needed["name"] = indices[name_field]
    for normalized, aliases in field_aliases.items():
        match = next((indices[a] for a in aliases if a in indices), None)
        if match is None:
            raise PocError(f"{market} quote table lacks {normalized} field")
        needed[normalized] = match

    records: dict[str, dict[str, Any]] = {}
    valid_rows = 0
    for row in rows:
        if not isinstance(row, list) or len(row) <= max(needed.values()):
            continue
        code = strip_html(row[needed["code"]])
        if not re.fullmatch(r"\d{4,6}[A-Z]?[A-Z0-9]*", code):
            continue
        valid_rows += 1
        if code in records:
            raise PocError(f"{market} response has duplicate code {code}")
        records[code] = {
            "code": code,
            "security_name": strip_html(row[needed["name"]]),
            "open": parse_numeric(row[needed["開盤"]]),
            "high": parse_numeric(row[needed["最高"]]),
            "low": parse_numeric(row[needed["最低"]]),
            "close": parse_numeric(row[needed["收盤"]]),
            "volume": parse_numeric(row[needed["成交股數"]], integer=True),
        }
    if valid_rows == 0:
        raise PocError(f"{market} quote table contains no security rows")
    return records, valid_rows


def normalize_quote(
    quote: dict[str, Any], market: str, day: date, fetched_at: str
) -> dict[str, Any]:
    volume = quote["volume"]
    prices = [quote["open"], quote["high"], quote["low"], quote["close"]]
    if volume == 0 and all(value is None for value in prices):
        status = "no_trade"
    elif volume is not None and volume > 0 and all(value is None for value in prices):
        # Some official rows report transaction volume/value but no regular
        # OHLC prices (for example, odd-lot-only activity). Preserve the
        # reported volume without inventing or deriving OHLC prices.
        status = "volume_only"
    else:
        if volume is None or any(value is None for value in prices):
            raise PocError(
                f"{market} {quote['code']} has incomplete OHLCV on {date_string(day)}"
            )
        open_price, high, low, close = prices
        if high < low or high < max(open_price, close) or low > min(open_price, close):
            raise PocError(
                f"{market} {quote['code']} has inconsistent OHLC on {date_string(day)}"
            )
        status = "normal"
    if status not in VALID_STATUSES:
        raise PocError("invalid normalized quote status")
    return {
        "data_date": date_string(day),
        "open": quote["open"],
        "high": quote["high"],
        "low": quote["low"],
        "close": quote["close"],
        "volume": volume,
        "status": status,
        "source": "TWSE MI_INDEX" if market == "TWSE" else "TPEx afterTrading/otc?type=EW",
        "fetched_at": fetched_at,
    }


def all_month_days() -> list[date]:
    return [MONTH_START + timedelta(days=n) for n in range((MONTH_END - MONTH_START).days + 1)]


def build_document(
    market: str,
    code: str,
    name: str,
    bars: list[dict[str, Any]],
    coverage: list[dict[str, Any]],
    calendar_sources: list[str],
    *,
    end_date: str = "2024-11-30",
    security_events: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    document: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "market": market,
        "code": str(code),
        "security_name": name,
        "price_basis": "raw",
        "date_range": {"start": "2024-11-01", "end": end_date},
        "calendar_sources": calendar_sources,
        "bars": sorted(bars, key=lambda bar: bar["data_date"]),
        "coverage": sorted(coverage, key=lambda item: item["data_date"]),
    }
    if security_events:
        document["security_events"] = security_events
    return document


def json_bytes(document: dict[str, Any]) -> bytes:
    return (
        json.dumps(document, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    ).encode("utf-8")


def check_schema(document: dict[str, Any]) -> None:
    if document.get("schema_version") != SCHEMA_VERSION:
        raise PocError("schema version validation failed")
    if not isinstance(document.get("code"), str) or not document["code"].isdigit():
        raise PocError("security code must be a string of digits")
    if document.get("price_basis") != "raw":
        raise PocError("POC accepts raw prices only")
    for bar in document.get("bars", []):
        if bar.get("status") not in VALID_STATUSES:
            raise PocError("bar has an invalid status")
        if bar.get("status") == "normal":
            for field in ("open", "high", "low", "close", "volume"):
                value = bar.get(field)
                if isinstance(value, bool) or not isinstance(value, (int, float)):
                    raise PocError(f"normal bar has invalid {field}")
                if not math.isfinite(float(value)):
                    raise PocError(f"normal bar has non-finite {field}")
    for item in document.get("coverage", []):
        if item.get("status") not in VALID_STATUSES:
            raise PocError("coverage has an invalid status")


def build_poc(http: OfficialHttp) -> tuple[dict[str, bytes], dict[str, Any]]:
    twse_open_2024, twse_closed_2024, twse_calendar_2024 = parse_twse_calendar(
        http, 2024
    )
    tpex_open_2024, tpex_closed_2024, tpex_calendar_2024 = parse_tpex_calendar(
        http, 2024
    )
    month_sessions = sessions_for_month(
        2024,
        11,
        twse_open_2024,
        twse_closed_2024,
        tpex_open_2024,
        tpex_closed_2024,
    )
    if len(month_sessions) != 21:
        raise PocError(
            f"official calendars returned {len(month_sessions)} November sessions; "
            "expected 21 and refusing an incomplete month"
        )

    codes_by_market = {"TWSE": TWSE_CODES, "TPEx": TPEX_CODES}
    quotes: dict[str, dict[str, list[dict[str, Any]]]] = {
        market: {code: [] for code in codes}
        for market, codes in codes_by_market.items()
    }
    quote_names: dict[str, dict[str, str]] = {"TWSE": {}, "TPEx": {}}
    coverage_by_market: dict[str, dict[str, dict[str, dict[str, Any]]]] = {
        market: {code: {} for code in codes}
        for market, codes in codes_by_market.items()
    }
    daily_stats: dict[str, dict[str, Any]] = {
        "TWSE": {"dates": 0, "rows": 0, "bytes": 0},
        "TPEx": {"dates": 0, "rows": 0, "bytes": 0},
    }

    for market, codes in codes_by_market.items():
        source = "TWSE MI_INDEX" if market == "TWSE" else "TPEx afterTrading/otc?type=EW"
        for day in month_sessions:
            payload, fetched_at, size = http.get_json(
                twse_daily_url(day) if market == "TWSE" else tpex_daily_url(day)
            )
            market_quotes, rows = parse_market_payload(payload, market, day)
            daily_stats[market]["dates"] += 1
            daily_stats[market]["rows"] += rows
            daily_stats[market]["bytes"] += size
            for code in codes:
                quote = market_quotes.get(code)
                if quote is None:
                    coverage_by_market[market][code][date_string(day)] = {
                        "data_date": date_string(day),
                        "status": "unknown_missing",
                        "source": source,
                        "fetched_at": fetched_at,
                    }
                    continue
                quote_names[market][code] = quote["security_name"]
                bar = normalize_quote(quote, market, day, fetched_at)
                quotes[market][code].append(bar)
                coverage_by_market[market][code][date_string(day)] = {
                    "data_date": date_string(day),
                    "status": bar["status"],
                    "source": source,
                    "fetched_at": fetched_at,
                }

    # Verify the 6457 cessation against official market-wide feeds and the TPEx
    # notice. A missing security row is never converted into a fabricated bar.
    twse_open_2025, twse_closed_2025, twse_calendar_2025 = parse_twse_calendar(
        http, 2025
    )
    tpex_open_2025, tpex_closed_2025, tpex_calendar_2025 = parse_tpex_calendar(
        http, 2025
    )
    sessions_2025 = sessions_for_month(
        2025,
        1,
        twse_open_2025,
        twse_closed_2025,
        tpex_open_2025,
        tpex_closed_2025,
    )
    if date(2025, 1, 2) not in sessions_2025:
        raise PocError("official 2025 calendars do not mark 2025-01-02 as a session")
    # Annual TWSE tables enumerate exceptions; ordinary weekdays are
    # recovered from those exceptions plus the official week schedule.
    dec_2024_sessions = sessions_for_month(
        2024,
        12,
        twse_open_2024,
        twse_closed_2024,
        tpex_open_2024,
        tpex_closed_2024,
    )
    if date(2024, 12, 25) not in dec_2024_sessions or date(2024, 12, 26) not in dec_2024_sessions:
        raise PocError("official 2024 calendar does not confirm 6457 event dates")

    event_days = (date(2024, 12, 25), date(2024, 12, 26), date(2025, 1, 2))
    event_responses: dict[str, tuple[dict[str, Any], str]] = {}
    for day in event_days:
        payload, fetched_at, size = http.get_json(tpex_daily_url(day))
        market_quotes, rows = parse_market_payload(payload, "TPEx", day)
        event_responses[date_string(day)] = (market_quotes, fetched_at)
        daily_stats["TPEx"]["dates"] += 1
        daily_stats["TPEx"]["rows"] += rows
        daily_stats["TPEx"]["bytes"] += size

    last_trade_day = date(2024, 12, 25)
    suspended_day = date(2024, 12, 26)
    delisted_effective_day = date(2025, 1, 2)
    last_trade_quotes, last_trade_fetched = event_responses[date_string(last_trade_day)]
    if TPEX_DEL_LISTED_SAMPLE not in last_trade_quotes:
        raise PocError("TPEx 6457 is absent on its officially stated last trading day")
    if TPEX_DEL_LISTED_SAMPLE in event_responses[date_string(suspended_day)][0]:
        raise PocError("TPEx 6457 unexpectedly appears on its officially suspended day")
    if TPEX_DEL_LISTED_SAMPLE in event_responses[date_string(delisted_effective_day)][0]:
        raise PocError("TPEx 6457 unexpectedly appears after delisting")

    last_trade_quote = last_trade_quotes[TPEX_DEL_LISTED_SAMPLE]
    quotes["TPEx"][TPEX_DEL_LISTED_SAMPLE].append(
        normalize_quote(last_trade_quote, "TPEx", last_trade_day, last_trade_fetched)
    )

    outputs: dict[str, bytes] = {}
    calendar_sources = [twse_calendar_2024, tpex_calendar_2024]
    target_files = (
        ("TWSE", "2330", "poc/2024-11/TWSE/2330.json"),
        ("TWSE", "0050", "poc/2024-11/TWSE/0050.json"),
        ("TPEx", TPEX_STOCK_SAMPLE, "poc/2024-11/TPEx/sample_stock.json"),
        ("TPEx", TPEX_ETF_SAMPLE, "poc/2024-11/TPEx/sample_etf.json"),
    )
    for market, code, key in target_files:
        bars = quotes[market][code]
        if not bars:
            raise PocError(f"sample {market} {code} has no official bars")
        coverage: list[dict[str, Any]] = []
        source = "TWSE MI_INDEX" if market == "TWSE" else "TPEx afterTrading/otc?type=EW"
        for day in all_month_days():
            day_key = date_string(day)
            if day not in month_sessions:
                item = {"data_date": day_key, "status": "market_closed", "source": calendar_sources[0] if market == "TWSE" else calendar_sources[1]}
            else:
                item = coverage_by_market[market][code][day_key]
            coverage.append(item)
        document = build_document(
            market,
            code,
            quote_names[market][code],
            bars,
            coverage,
            calendar_sources,
        )
        check_schema(document)
        outputs[key] = json_bytes(document)

    delisted_code = TPEX_DEL_LISTED_SAMPLE
    delisted_bars = quotes["TPEx"][delisted_code]
    delisted_coverage = []
    for day in all_month_days():
        day_key = date_string(day)
        if day not in month_sessions:
            status_item = {"data_date": day_key, "status": "market_closed", "source": tpex_calendar_2024}
        else:
            status_item = coverage_by_market["TPEx"][delisted_code][day_key]
        delisted_coverage.append(status_item)
    delisted_coverage.extend(
        [
            {
                "data_date": date_string(last_trade_day),
                "status": "normal",
                "source": "TPEx afterTrading/otc?type=EW",
                "fetched_at": last_trade_fetched,
            },
            {
                "data_date": date_string(suspended_day),
                "status": "suspended",
                "source": TPEX_6457_NOTICE_URL,
            },
            {
                "data_date": date_string(delisted_effective_day),
                "status": "delisted",
                "source": TPEX_6457_NOTICE_URL,
            },
        ]
    )
    delisted_events = [
        {
            "notice_date": "2024-12-02",
            "suspended_from": date_string(suspended_day),
            "termination_date": "2025-01-01",
            "effective_trading_end_date": date_string(delisted_effective_day),
            "source": TPEX_6457_NOTICE_URL,
        }
    ]
    delisted_document = build_document(
        "TPEx",
        delisted_code,
        quote_names["TPEx"].get(delisted_code, last_trade_quote["security_name"]),
        delisted_bars,
        delisted_coverage,
        [twse_calendar_2024, tpex_calendar_2024, twse_calendar_2025, tpex_calendar_2025],
        end_date="2025-01-02",
        security_events=delisted_events,
    )
    check_schema(delisted_document)
    outputs["poc/delisted/TPEx/6457.json"] = json_bytes(delisted_document)

    if not all(
        code in quote_names["TWSE"] for code in TWSE_CODES
    ) or not all(code in quote_names["TPEx"] for code in (TPEX_STOCK_SAMPLE, TPEX_ETF_SAMPLE)):
        raise PocError("one or more requested market/security samples are missing")

    summary = {
        "trading_days": [date_string(day) for day in month_sessions],
        "market_downloads": daily_stats,
        "symbols": {
            key: {
                "code": key.rsplit("/", 1)[-1].removesuffix(".json"),
                "bars": len(json.loads(content)["bars"]),
                "bytes": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            }
            for key, content in outputs.items()
        },
        "r2_uploaded": False,
    }
    return outputs, summary


def write_outputs(output_dir: Path, outputs: dict[str, bytes]) -> None:
    if output_dir.exists():
        raise PocError(
            f"output directory already exists; refusing to overwrite: {output_dir}"
        )
    output_dir.mkdir(parents=True, exist_ok=False)
    for key, content in outputs.items():
        destination = output_dir.joinpath(*key.split("/"))
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.exists():
            raise PocError(f"refusing to overwrite existing POC file: {destination}")
        destination.write_bytes(content)


def _validated_public_url(value: str, *, base_url: bool) -> str:
    if not isinstance(value, str) or value != value.strip():
        raise PocError("R2 public URL must be a clean URL string")
    if any(ord(char) <= 0x20 or ord(char) == 0x7F for char in value):
        raise PocError("R2 public URL must not contain whitespace or control characters")
    if "?" in value or "#" in value:
        raise PocError("R2 public URL must not contain a query or fragment")
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError as error:
        raise PocError("R2 public URL has an invalid authority or port") from error
    if parsed.scheme != "https":
        raise PocError("R2 public URL must use HTTPS")
    if parsed.hostname != ALLOWED_PUBLIC_HOST:
        raise PocError("R2 public URL hostname is not allowlisted")
    if parsed.username is not None or parsed.password is not None:
        raise PocError("R2 public URL must not contain credentials")
    if port not in (None, 443):
        raise PocError("R2 public URL port is not allowlisted")
    if base_url and parsed.path not in ("", "/"):
        raise PocError("R2 public base URL must not contain a path")
    if not base_url:
        decoded_path = parsed.path
        for _ in range(8):
            next_path = unquote(decoded_path)
            if next_path == decoded_path:
                break
            decoded_path = next_path
        else:
            raise PocError("R2 public URL path is excessively encoded")
        if "\\" in decoded_path:
            raise PocError("R2 public URL path contains an unsafe separator")
        path_parts = PurePosixPath(decoded_path).parts
        if any(part in (".", "..") for part in path_parts):
            raise PocError("R2 public URL path contains traversal")
    return value.strip()


def public_base_url(value: str) -> str:
    _validated_public_url(value, base_url=True)
    return f"https://{ALLOWED_PUBLIC_HOST}"


def validate_account_id(value: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-fA-F]{32}", value) is None:
        raise PocError("R2_ACCOUNT_ID must be exactly 32 hexadecimal characters")
    return value


def public_object_url(base_url: str, key: str) -> str:
    public_base_url(base_url)
    validate_object_key(key)
    return f"https://{ALLOWED_PUBLIC_HOST}/{key}"


class R2PublicRedirectHandler(HTTPRedirectHandler):
    """Follow only HTTPS redirects that remain on the approved R2 host."""

    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        original_url = _validated_public_url(request.full_url, base_url=False)
        _validated_public_url(new_url, base_url=False)
        original_path = urlsplit(original_url).path
        destination_path = urlsplit(new_url).path
        if destination_path != original_path:
            raise PocError("R2 redirect destination path differs from the requested object")
        return super().redirect_request(
            request, file_pointer, code, message, headers, new_url
        )


def open_public_url(request: Request, *, timeout: int):
    _validated_public_url(request.full_url, base_url=False)
    # Avoid urllib's generic Python-urllib User-Agent on the public endpoint.
    # Keep one explicit application User-Agent for both GET and OPTIONS probes.
    if not request.has_header("User-agent"):
        request.add_header("User-Agent", USER_AGENT)
    opener = build_opener(R2PublicRedirectHandler())
    return opener.open(request, timeout=timeout)


def validate_object_key(key: str) -> str:
    if not isinstance(key, str) or not key:
        raise PocError("R2 object key must be a non-empty string")
    if "\\" in key or "\x00" in key or PurePosixPath(key).is_absolute():
        raise PocError("R2 object key contains an unsafe path")
    if any(part in (".", "..") for part in key.split("/")):
        raise PocError("R2 object key contains path traversal")
    if not key.startswith("poc/"):
        raise PocError("R2 object key must use the poc/ prefix")
    if key not in ALLOWED_OBJECT_KEYS:
        raise PocError("R2 object key is not in the fixed POC allowlist")
    return key


def validate_object_keys(keys: Iterable[str]) -> tuple[str, ...]:
    key_list = list(keys)
    for key in key_list:
        validate_object_key(key)
    if len(key_list) != len(ALLOWED_OBJECT_KEYS):
        raise PocError("R2 upload must contain exactly five allowlisted objects")
    if set(key_list) != ALLOWED_OBJECT_KEYS:
        raise PocError("R2 upload keys do not match the fixed POC allowlist")
    return tuple(sorted(ALLOWED_OBJECT_KEYS))


def r2_head(client: Any, bucket: str, key: str) -> dict[str, Any] | None:
    validate_object_key(key)
    try:
        return client.head_object(Bucket=bucket, Key=key)
    except Exception as error:
        response = getattr(error, "response", {})
        detail = response.get("Error", {})
        code = str(detail.get("Code", ""))
        status = int(response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0))
        if code in ("404", "NoSuchKey", "NotFound") or status == 404:
            return None
        raise


def conditional_put(
    client: Any, bucket: str, key: str, content: bytes, sha256: str
) -> bool:
    """Create an R2 object once; return False only for an identical race winner."""
    validate_object_key(key)
    try:
        client.put_object(
            Bucket=bucket,
            Key=key,
            Body=content,
            ContentType=CONTENT_TYPE,
            CacheControl=CACHE_CONTROL,
            Metadata={"sha256": sha256},
            IfNoneMatch="*",
        )
        return True
    except Exception as error:
        response = getattr(error, "response", {})
        detail = response.get("Error", {})
        code = str(detail.get("Code", ""))
        status = int(response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0))
        if code not in ("412", "PreconditionFailed", "ConditionalRequestConflict") and status != 412:
            raise
        current = r2_head(client, bucket, key)
        if current is not None and current.get("Metadata", {}).get("sha256") == sha256:
            return False
        raise PocError(
            f"conditional R2 write refused; existing object differs: {key}"
        ) from error


def _header_value(headers: Any, name: str) -> str:
    value = headers.get(name)
    if value is None:
        for key, candidate in headers.items():
            if str(key).lower() == name.lower():
                value = candidate
                break
    return str(value or "").strip()


def _allowed_method_set(headers: Any) -> set[str]:
    value = _header_value(headers, "Access-Control-Allow-Methods")
    return {part.strip().upper() for part in value.split(",") if part.strip()}


def validate_cors_methods(headers: Any, requested_method: str) -> set[str]:
    """Validate advertised methods without requiring headers on rejected probes."""
    method = requested_method.strip().upper()
    if method not in {"GET", "HEAD", "PUT", "DELETE"}:
        raise PocError("CORS request method is not part of the POC check")

    allowed_methods = _allowed_method_set(headers)
    unexpected_methods = allowed_methods - ALLOWED_CORS_METHODS
    if unexpected_methods:
        raise PocError(
            "R2 CORS advertises methods outside the GET/HEAD allowlist: "
            + ", ".join(sorted(unexpected_methods))
        )

    # For a method that should work, Cloudflare must explicitly advertise the
    # complete safe method set. For PUT/DELETE negative probes, Cloudflare may
    # either return GET/HEAD or omit Access-Control-Allow-Methods entirely
    # while rejecting the preflight with 403. Both outcomes deny that method.
    if method in ALLOWED_CORS_METHODS and allowed_methods != ALLOWED_CORS_METHODS:
        advertised = ", ".join(sorted(allowed_methods)) or "(header absent)"
        raise PocError(
            f"R2 CORS must explicitly advertise GET and HEAD for {method}; "
            f"received {advertised}"
        )
    return allowed_methods


def validate_cors_preflight(
    status: int, headers: Any, origin: str, requested_method: str
) -> None:
    method = requested_method.strip().upper()
    # Always validate advertised methods independently, including when ACAO is
    # wildcard or otherwise invalid.
    allowed_methods = validate_cors_methods(headers, method)
    if origin not in ALLOWED_CORS_ORIGINS:
        raise PocError("CORS request Origin is not in the fixed allowlist")

    allow_origin = _header_value(headers, "Access-Control-Allow-Origin")
    if allow_origin == "*":
        raise PocError("R2 CORS must not use wildcard Access-Control-Allow-Origin")
    if allow_origin not in ("", origin):
        raise PocError("R2 CORS returned an unexpected Access-Control-Allow-Origin")

    if method in ALLOWED_CORS_METHODS:
        if status < 200 or status >= 300:
            raise PocError(f"R2 CORS preflight failed for {method}")
        if allow_origin != origin:
            raise PocError("R2 CORS did not allow the exact requested Origin")
        if method not in allowed_methods:
            raise PocError(f"R2 CORS did not allow {method}")
    elif method in allowed_methods:
        # This check is independent of ACAO, including wildcard or absent ACAO.
        raise PocError(f"R2 CORS unexpectedly allows browser {method}")


def validate_disallowed_origin(headers: Any, origin: str) -> None:
    if origin in ALLOWED_CORS_ORIGINS:
        raise PocError("negative CORS probe must use an unapproved Origin")
    allow_origin = _header_value(headers, "Access-Control-Allow-Origin")
    if allow_origin == "*" or allow_origin == origin:
        raise PocError("R2 CORS unexpectedly allows a non-allowlisted Origin")
    methods = _allowed_method_set(headers)
    if methods and not methods.issubset(ALLOWED_CORS_METHODS):
        raise PocError("R2 CORS advertises methods outside GET and HEAD")


def _options_response(public_url: str, origin: str, method: str) -> tuple[int, Any]:
    request = Request(
        public_url,
        method="OPTIONS",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
        },
    )
    try:
        with open_public_url(request, timeout=20) as response:
            return response.status, response.headers
    except HTTPError as error:
        return error.code, error.headers


def verify_cors(public_url: str) -> None:
    for origin in sorted(ALLOWED_CORS_ORIGINS):
        for method in ("GET", "HEAD", "PUT", "DELETE"):
            status, headers = _options_response(public_url, origin, method)
            allow_origin = _header_value(headers, "Access-Control-Allow-Origin") or "(absent)"
            allow_methods = _header_value(headers, "Access-Control-Allow-Methods") or "(absent)"
            ray_id = _header_value(headers, "cf-ray") or "(absent)"
            print(
                f"[CORS] origin={origin} requested_method={method} "
                f"HTTP={status} allow_origin={allow_origin} "
                f"allow_methods={allow_methods} cf-ray={ray_id}",
                flush=True,
            )
            try:
                validate_cors_preflight(status, headers, origin, method)
            except PocError as error:
                raise PocError(
                    f"preflight failed for origin={origin}, method={method}, "
                    f"HTTP={status}, allow_origin={allow_origin}, "
                    f"allow_methods={allow_methods}, cf-ray={ray_id}: {error}"
                ) from error

    # Probe one origin outside the allowlist; no real data write is attempted.
    unexpected_origin = "https://cors-probe.invalid"
    status, headers = _options_response(public_url, unexpected_origin, "GET")
    allow_origin = _header_value(headers, "Access-Control-Allow-Origin") or "(absent)"
    allow_methods = _header_value(headers, "Access-Control-Allow-Methods") or "(absent)"
    print(
        f"[CORS] negative-origin={unexpected_origin} HTTP={status} "
        f"allow_origin={allow_origin} allow_methods={allow_methods}",
        flush=True,
    )
    validate_disallowed_origin(headers, unexpected_origin)


def upload_and_verify(outputs: dict[str, bytes], base_url_input: str) -> dict[str, str]:
    if not isinstance(outputs, Mapping):
        raise PocError("R2 upload must provide a mapping of approved object keys")
    keys = validate_object_keys(outputs.keys())
    for key in keys:
        if not isinstance(outputs[key], bytes):
            raise PocError(f"R2 object content must be bytes: {key}")

    required = (
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET",
    )
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise PocError("R2 upload is missing required environment variable(s): " + ", ".join(missing))
    account_id = validate_account_id(os.environ["R2_ACCOUNT_ID"])
    bucket = os.environ["R2_BUCKET"].strip()
    if bucket != EXPECTED_BUCKET:
        raise PocError("R2_BUCKET does not match the approved POC bucket")
    base_url = public_base_url(base_url_input)

    import boto3
    from botocore.config import Config

    client = boto3.client(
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

    expected_hashes = {
        key: hashlib.sha256(outputs[key]).hexdigest() for key in keys
    }
    existing: dict[str, dict[str, Any] | None] = {}
    # Check every destination before the first write, so collisions cannot
    # leave a partially uploaded set and no existing object is overwritten.
    for key in keys:
        existing[key] = r2_head(client, bucket, key)
        head = existing[key]
        if head is not None:
            metadata = head.get("Metadata", {})
            if metadata.get("sha256") != expected_hashes[key]:
                raise PocError(f"R2 object already exists with different content: {key}")
            if head.get("ContentType") != CONTENT_TYPE or head.get("CacheControl") != CACHE_CONTROL:
                raise PocError(f"R2 object metadata differs from the POC contract: {key}")

    for key in keys:
        if existing[key] is None:
            conditional_put(
                client, bucket, key, outputs[key], expected_hashes[key]
            )

    etags: dict[str, str] = {}
    for key in keys:
        head = r2_head(client, bucket, key)
        if head is None:
            raise PocError(f"R2 HeadObject could not find uploaded object: {key}")
        if head.get("Metadata", {}).get("sha256") != expected_hashes[key]:
            raise PocError(f"R2 HeadObject SHA-256 metadata mismatch: {key}")
        if head.get("ContentType") != CONTENT_TYPE:
            raise PocError(f"R2 Content-Type mismatch: {key}")
        if head.get("CacheControl") != CACHE_CONTROL:
            raise PocError(f"R2 Cache-Control mismatch: {key}")
        etags[key] = str(head.get("ETag", "")).strip('"')

        url = public_object_url(base_url, key)
        request = Request(
            url,
            headers={"Accept": "application/json", "User-Agent": USER_AGENT},
        )
        try:
            with open_public_url(request, timeout=30) as response:
                downloaded = response.read()
                if response.headers.get("Content-Type", "").split(";", 1)[0].strip() != CONTENT_TYPE:
                    raise PocError(f"public R2 GET Content-Type mismatch: {key}")
                if response.headers.get("Cache-Control") != CACHE_CONTROL:
                    raise PocError(f"public R2 GET Cache-Control mismatch: {key}")
        except HTTPError as error:
            ray_id = error.headers.get("cf-ray", "not provided") if error.headers else "not provided"
            raise PocError(
                f"public R2 GET failed for {key}: HTTP {error.code} {error.reason}; "
                f"cf-ray={ray_id}"
            ) from error
        if (
            hashlib.sha256(downloaded).hexdigest() != expected_hashes[key]
            or downloaded != outputs[key]
        ):
            raise PocError(f"public R2 GET content differs from uploaded JSON: {key}")

    first_key = next(iter(outputs))
    verify_cors(public_object_url(base_url, first_key))
    return etags


def redact_error(error: Exception) -> str:
    message = str(error)
    for name in ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ACCOUNT_ID"):
        secret_or_id = os.environ.get(name)
        if secret_or_id:
            message = message.replace(secret_or_id, "[REDACTED]")
    return message


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent / "output",
        help="new, empty destination for isolated POC JSON files",
    )
    parser.add_argument(
        "--upload",
        action="store_true",
        help="upload only the generated POC objects to the approved R2 bucket",
    )
    parser.add_argument(
        "--public-base-url",
        default=os.environ.get("R2_PUBLIC_BASE_URL", ""),
        help="the fixed allowlisted public R2 HTTPS base URL",
    )
    parser.add_argument("--request-interval", type=float, default=REQUEST_INTERVAL_SECONDS)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.request_interval < 0.25:
        raise PocError("request interval must be at least 0.25 seconds")
    if args.upload:
        # Validate all prerequisites before downloading or writing local output.
        missing = [
            name
            for name in (
                "R2_ACCOUNT_ID",
                "R2_ACCESS_KEY_ID",
                "R2_SECRET_ACCESS_KEY",
                "R2_BUCKET",
            )
            if not os.environ.get(name)
        ]
        if missing:
            raise PocError("R2 upload is missing required environment variable(s): " + ", ".join(missing))
        validate_account_id(os.environ["R2_ACCOUNT_ID"])
        if not args.public_base_url:
            raise PocError("R2_PUBLIC_BASE_URL is required for public GET and CORS verification")
        public_base_url(args.public_base_url)
        if os.environ.get("R2_BUCKET", "").strip() != EXPECTED_BUCKET:
            raise PocError("R2_BUCKET does not match the approved POC bucket")
    outputs, summary = build_poc(OfficialHttp(args.request_interval))
    write_outputs(args.output, outputs)
    print(f"official calendar: {len(summary['trading_days'])} sessions, 2024-11")
    for market, detail in summary["market_downloads"].items():
        print(
            f"{market}: {detail['dates']} official daily responses, "
            f"{detail['rows']} security rows, {detail['bytes']} response bytes"
        )
    for key, detail in summary["symbols"].items():
        print(
            f"generated {key}: {detail['bars']} bars, {detail['bytes']} bytes, "
            f"sha256 {detail['sha256'][:16]}"
        )
    print(f"local POC output: {args.output.resolve()}")

    if args.upload:
        try:
            etags = upload_and_verify(outputs, args.public_base_url)
        except Exception as error:
            print(f"R2 test failed: {redact_error(error)}", file=sys.stderr)
            return 1
        print(f"R2 HeadObject, SHA-256, metadata, and public GET verified: {len(etags)} objects")
        print(
            "R2 CORS OPTIONS headers verified for the two local origins; "
            "browser fetch was not tested; PUT/DELETE are not allowed"
        )
        for key, etag in etags.items():
            print(f"verified {key}: ETag {etag[:16] if etag else '(not returned)'}")
    else:
        print("R2 upload skipped (download-only mode)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PocError as error:
        print(f"error: {redact_error(error)}", file=sys.stderr)
        raise SystemExit(2)
