# R2 full-market history pilot

This is a one-month, full-universe pilot. It is intentionally separate from
tools/r2_poc/ and writes only under the fixed
history-pilot/2024-11/ prefix in the existing POC bucket.

## What it does

- Uses the official TWSE and TPEx annual calendars to derive trading
  sessions independently for each exchange, then downloads each market's own
  official daily MI_INDEX or afterTrading/otc?type=EW sessions. The two markets
  can have different trading dates in some historical periods.
- For the explicitly allowlisted historical exception months
  (2023-01, 2023-02, 2023-04, 2023-06, 2023-08, 2023-10, 2024-07,
  2024-10 (including the 2024-10-31 Typhoon Kong-rey closure), 2026-04,
  2026-07, and 2026-10), uses individually verified
  published holiday/emergency-closure dates instead of assuming every weekday
  is a trading day. The source URLs are written into each monthly manifest
  under calendar_sources. This list is deliberately explicit and tested;
  missing or malformed daily data is never silently interpreted as a price.
- Parses every supported security code in each full-market response.
- Writes one deterministic JSON object per security and one manifest.
- Records raw OHLCV, source, and explicit coverage statuses.
- Never interpolates prices. A missing row is unknown_missing, a no-trade
  row is no_trade, a row with reported positive volume but no OHLC is
  volume_only, and a date on which that specific exchange is not trading is
  market_closed. Coverage is determined separately for TWSE and TPEx. A
  volume_only row preserves source-reported volume but leaves all four OHLC
  fields null, so it cannot be mistaken for a price bar.
- Uploads with conditional create-only writes. An identical prior object is
  skipped on retry; an object with different content is never overwritten.
- Verifies every object's S3 SHA-256 metadata and publicly downloads sample
  securities and the manifest. It also rechecks the bucket's already-tested
  CORS policy.

The generated monthly object paths look like:

    history-pilot/2024-11/TWSE/2330.json
    history-pilot/2024-11/TPEx/6488.json
    history-pilot/2024-11/manifest.json

The sample prefix poc/ and the application's data/, Firebase, and
data/series/closes.json are not modified.

## Five-year production backfill workflow

After the full-market pilot is reviewed, the separate
`.github/workflows/r2-history-backfill.yml` workflow can populate the
production `history/` prefix. Its default month list covers 60 complete
calendar months from 2021-12 through 2026-11. The workflow runs one month at a
time (`max-parallel: 1`) to avoid sending bursts of requests to TWSE and TPEx.
Each month is a separate GitHub Actions job with a 90-minute timeout; failed
months are reported individually, while completed months remain safely stored.

The production prefix is distinct from `history-pilot/`. Each object is
deterministic and uses conditional create-only writes: a rerun skips identical
objects and refuses to overwrite different content. No delete operation is
present. The workflow is manual-only and does not start automatically when
code is merged. Run it only after reviewing the pilot's measured object count,
storage size, and execution time.

## Why the pilot comes before five-year backfill

The current sample POC tested five securities. This run measures the actual
full-market object count, serialized bytes, and per-security file size before
we scale the format across roughly five years. The production backfill will be
a separate workflow with a wider but still explicit date range; it will not
reuse this pilot's key prefix.

## Local download-only run

Use a new output folder; the program refuses to overwrite an existing folder:

    $out = Join-Path $env:TEMP ("r2-full-market-" + [guid]::NewGuid().ToString())
    python tools/r2_history/full_market_month.py --month 2024-11 --output $out

The GitHub Actions workflow uploads only to history-pilot/2024-11/ in
taiwan-stock-history-poc. It has no delete operation and does not write to
the existing poc/ sample objects.
