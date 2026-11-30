# R2 full-market history pilot

This is a one-month, full-universe pilot. It is intentionally separate from
tools/r2_poc/ and writes only under the fixed
history-pilot/2024-11/ prefix in the existing POC bucket.

## What it does

- Downloads the official TWSE annual calendar and TPEx annual calendar.
- Downloads every official TWSE MI_INDEX and TPEx afterTrading/otc?type=EW
  session for November 2024.
- Parses every supported security code in each full-market response.
- Writes one deterministic JSON object per security and one manifest.
- Records raw OHLCV, source, and explicit coverage statuses.
- Never interpolates prices. A missing row is unknown_missing, a no-trade
  row is no_trade, and a non-trading calendar day is market_closed.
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
