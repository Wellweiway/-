#!/usr/bin/env python3
"""Read-only comparison of official annual calendars with official daily endpoints."""
from datetime import date
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"r2_poc"))
import backfill_and_upload as poc

CHECK_DATES=[
 "2021-02-08","2021-02-09","2021-04-30","2021-10-11","2021-12-31",
 "2022-01-27","2022-01-28","2022-05-02","2022-09-09",
]

def main():
 h=poc.OfficialHttp(interval=0.5)
 for y in (2021,2022):
  payload,_,_=h.get_json(poc.twse_calendar_url(y))
  print(f"TWSE_RAW_YEAR={y}",flush=True)
  for row in payload.get("data",[]):
   if not isinstance(row,list) or not row: continue
   if any(d in str(row[0]) for d in (f"{y}-02-08",f"{y}-02-09",f"{y}-04-30",f"{y}-10-11",f"{y}-12-31",f"{y}-01-27",f"{y}-01-28",f"{y}-05-02",f"{y}-09-09")):
    print("TWSE_ROW="+repr(row),flush=True)
 for day_text in CHECK_DATES:
  day=date.fromisoformat(day_text)
  for market,url in (("TWSE",poc.twse_daily_url(day)),("TPEx",poc.tpex_daily_url(day))):
   try:
    data,_,size=h.get_json(url)
    status=str(data.get("stat",""))
    count="n/a"
    if status.strip().lower()=="ok":
     try: count=poc.parse_market_payload(data,market,day)[1]
     except Exception as e: count="parse_error:"+type(e).__name__
    print(f"DAILY market={market} date={day_text} stat={status!r} rows={count} bytes={size}",flush=True)
   except Exception as e:
    print(f"DAILY market={market} date={day_text} error={type(e).__name__}:{e}",flush=True)
 return 0

if __name__=="__main__":
 raise SystemExit(main())
