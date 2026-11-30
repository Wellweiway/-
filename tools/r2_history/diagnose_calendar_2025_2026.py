#!/usr/bin/env python3
"""Read-only verification of official annual calendar endpoint availability."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"r2_poc"))
import backfill_and_upload as poc

def main():
    http=poc.OfficialHttp(interval=0.5)
    for year in (2025,2026):
        for market,fn in (("TWSE",poc.parse_twse_calendar),("TPEx",poc.parse_tpex_calendar)):
            try:
                opened,closed,url=fn(http,year)
                print(f"CALENDAR_OK market={market} year={year} url={url} open={len(opened)} closed={len(closed)}",flush=True)
            except Exception as e:
                print(f"CALENDAR_ERROR market={market} year={year} url={poc.twse_calendar_url(year) if market=='TWSE' else poc.tpex_calendar_url(year)} error={type(e).__name__}:{e}",flush=True)
                if market=="TPEx":
                    for alt in (
                        "https://www.tpex.org.tw/web/bulletin/trading_date/trading_date.php?l=zh-tw",
                        "https://www.tpex.org.tw/web/bulletin/trading_date/trading_date.php?l=en-us",
                    ):
                        try:
                            body,_=http.get(alt)
                            print(f"TPEX_ALTERNATE_OK url={alt} bytes={len(body)} preview={body[:1200]!r}",flush=True)
                        except Exception as alt_error:
                            print(f"TPEX_ALTERNATE_ERROR url={alt} error={type(alt_error).__name__}:{alt_error}",flush=True)
    return 0

if __name__=="__main__":
    raise SystemExit(main())
