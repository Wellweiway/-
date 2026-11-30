#!/usr/bin/env python3
"""Read-only diagnosis of TWSE/TPEx annual-calendar parser differences."""

from __future__ import annotations
from datetime import date, timedelta
import json
from pathlib import Path
import sys

POC_DIR = Path(__file__).resolve().parents[1] / "r2_poc"
sys.path.insert(0, str(POC_DIR))
import backfill_and_upload as poc  # noqa: E402


def sessions(year, month, opened, closed):
    start = date(year, month, 1)
    end = date(year + (month == 12), 1 if month == 12 else month + 1, 1) - timedelta(days=1)
    days = {
        start + timedelta(days=n)
        for n in range((end - start).days + 1)
        if (start + timedelta(days=n)).weekday() < 5
    }
    days.difference_update(closed)
    days.update(opened)
    return {d for d in days if d.year == year and d.month == month}


def main():
    http = poc.OfficialHttp(interval=0.5)
    for year in (2021, 2022, 2023, 2024, 2025, 2026):
        tw_open, tw_closed, tw_url = poc.parse_twse_calendar(http, year)
        tp_open, tp_closed, tp_url = poc.parse_tpex_calendar(http, year)
        print(f"YEAR={year}")
        print("TWSE_URL=" + tw_url)
        print("TPEX_URL=" + tp_url)
        for month in range(1, 13):
            if year == 2026 and month > 11:
                continue
            tw = sessions(year, month, tw_open, tw_closed)
            tp = sessions(year, month, tp_open, tp_closed)
            if tw != tp:
                print(
                    f"MONTH_MISMATCH={year}-{month:02d} "
                    f"TWSE_ONLY={','.join(d.isoformat() for d in sorted(tw-tp)) or '-'} "
                    f"TPEX_ONLY={','.join(d.isoformat() for d in sorted(tp-tw)) or '-'}"
                )
        for label, values in (
            ("TWSE_OPEN", tw_open), ("TWSE_CLOSED", tw_closed),
            ("TPEX_OPEN", tp_open), ("TPEX_CLOSED", tp_closed),
        ):
            relevant = [d.isoformat() for d in sorted(values) if d.year == year]
            print(label + "=" + ",".join(relevant))
        # Also dump TPEx HTML parser rows around dates and holiday/adjusted terms.
        raw, _ = http.get(tp_url)
        html_text = raw.decode("utf-8-sig")
        parser = poc.TableParser()
        parser.feed(html_text)
        for row in parser.rows:
            text = " | ".join(row)
            if any(term in text for term in ("12月", "1月", "31日", "調整放假", "紀念日")):
                print("TPEX_ROW=" + json.dumps(row, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
