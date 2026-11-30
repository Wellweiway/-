#!/usr/bin/env python3
"""One-off, read-only diagnosis of the official TWSE row that failed validation."""

from __future__ import annotations

from datetime import date
import json
from pathlib import Path
import sys

POC_DIR = Path(__file__).resolve().parents[1] / "r2_poc"
sys.path.insert(0, str(POC_DIR))
import backfill_and_upload as poc  # noqa: E402


def main() -> int:
    day = date(2024, 11, 1)
    http = poc.OfficialHttp(interval=0.5)
    payload, fetched_at, response_bytes = http.get_json(poc.twse_daily_url(day))

    selected = None
    for table_index, table in enumerate(payload.get("tables", [])):
        if not isinstance(table, dict):
            continue
        fields = table.get("fields")
        rows = table.get("data")
        if not isinstance(fields, list) or not isinstance(rows, list):
            continue
        indices = poc.field_map(fields)
        if "證券代號" in indices:
            selected = (table_index, fields, rows, indices)
            break
    if selected is None:
        raise SystemExit("Official TWSE response has no securities table")

    table_index, fields, rows, indices = selected
    matches = []
    for row_index, row in enumerate(rows):
        if not isinstance(row, list) or len(row) <= indices["證券代號"]:
            continue
        if poc.strip_html(row[indices["證券代號"]]) == "1435":
            matches.append((row_index, row))

    if len(matches) != 1:
        raise SystemExit(f"Expected exactly one 1435 row; found {len(matches)}")

    row_index, raw_row = matches[0]
    print("SOURCE=TWSE MI_INDEX")
    print(f"DATE={day.isoformat()}")
    print(f"FETCHED_AT={fetched_at}")
    print(f"RESPONSE_BYTES={response_bytes}")
    print(f"TABLE_INDEX={table_index}")
    print(f"ROW_INDEX={row_index}")
    print("FIELDS=" + json.dumps(fields, ensure_ascii=False))
    print("RAW_ROW=" + json.dumps(raw_row, ensure_ascii=False))

    quotes, count = poc.parse_market_payload(payload, "TWSE", day)
    print(f"PARSED_ROW_COUNT={count}")
    print("NORMALIZED_1435=" + json.dumps(quotes["1435"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
