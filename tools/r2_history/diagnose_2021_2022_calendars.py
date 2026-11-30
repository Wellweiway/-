#!/usr/bin/env python3
"""Read-only parser diagnostics for the official 2021 and 2022 calendars."""
from __future__ import annotations
from datetime import date, timedelta
from pathlib import Path
import json, sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "r2_poc"))
import backfill_and_upload as poc


def derived(year, month, opened, closed):
    start=date(year,month,1)
    end=date(year+1,1,1)-timedelta(days=1) if month==12 else date(year,month+1,1)-timedelta(days=1)
    ds={start+timedelta(days=n) for n in range((end-start).days+1) if (start+timedelta(days=n)).weekday()<5}
    ds.difference_update(closed); ds.update(opened)
    return {d for d in ds if d.year==year and d.month==month}


def main():
    http=poc.OfficialHttp(interval=0.5)
    for year in (2021,2022):
        tw_o,tw_c,tw_url=poc.parse_twse_calendar(http,year)
        tp_o,tp_c,tp_url=poc.parse_tpex_calendar(http,year)
        print(f"YEAR={year}",flush=True)
        print("TWSE_OPEN="+",".join(d.isoformat() for d in sorted(tw_o) if d.year==year),flush=True)
        print("TWSE_CLOSED="+",".join(d.isoformat() for d in sorted(tw_c) if d.year==year),flush=True)
        print("TPEX_OPEN="+",".join(d.isoformat() for d in sorted(tp_o) if d.year==year),flush=True)
        print("TPEX_CLOSED="+",".join(d.isoformat() for d in sorted(tp_c) if d.year==year),flush=True)
        for month in (1,2,12):
            if year==2021 and month==1: continue
            if year==2022 and month==12: continue
            tw=derived(year,month,tw_o,tw_c); tp=derived(year,month,tp_o,tp_c)
            print(f"DIFF_{year}-{month:02d}_TWSE_ONLY="+",".join(d.isoformat() for d in sorted(tw-tp)),flush=True)
            print(f"DIFF_{year}-{month:02d}_TPEX_ONLY="+",".join(d.isoformat() for d in sorted(tp-tw)),flush=True)
        raw,_=http.get(tp_url)
        parser=poc.TableParser(); parser.feed(raw.decode("utf-8-sig"))
        for n,row in enumerate(parser.rows):
            print("TPEX_TABLE_ROW="+json.dumps({"index":n,"cells":row},ensure_ascii=False),flush=True)
    return 0

if __name__=="__main__":
    raise SystemExit(main())
