# R2 browser access for the Taiwan Stock app

This change adds a browser-side, read-only client for the five-year monthly archive at `history/YYYY-MM/{TWSE|TPEx}/{code}.json`. It does not change bucket permissions, upload objects, or expose any personal holdings.

## Required CORS origins

Open Cloudflare Dashboard → R2 Object Storage → `taiwan-stock-history-poc` → Settings → CORS Policy.

Keep the local development origins and add the two production Firebase Hosting origins exactly as shown below. Do not use a wildcard origin and do not allow PUT or DELETE.

```json
[
  {
    "AllowedOrigins": [
      "http://127.0.0.1:5000",
      "http://localhost:5000",
      "https://taiwan-stock-research-7d037.web.app",
      "https://taiwan-stock-research-7d037.firebaseapp.com"
    ],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Encoding"],
    "MaxAgeSeconds": 3600
  }
]
```

Save the policy. CORS changes can take a short time to propagate. Temporary Firebase Hosting preview-channel hostnames expire and are intentionally not added to the persistent bucket policy.

## What the App reads

- The browser reads only the selected stock's 60 monthly files (2021-12 through 2026-11).
- At most three monthly requests run concurrently.
- Only bars with `status: "normal"` and a valid positive raw close are used. No-trade, volume-only, suspended, and missing days are not filled.
- The reader accepts only the documented statuses (`normal`, `no_trade`, `volume_only`, `suspended`, `missing`). An unknown status, a price attached to a non-normal bar, or a malformed normal-bar volume fails the month instead of silently producing a partial chart.
- Successful history is cached in memory for the page session.
- If the browser blocks R2 because of CORS, the app displays an explicit error and offers a retry. It does not fabricate history.

## Verification

The GitHub Actions live smoke test reads the full 60-month window for TWSE 2330 and TPEx 6488 using the existing, allowlisted localhost origin. It verifies that all 60 monthly objects exist, each history contains normal close bars, and the final data reaches November 2026.

The production site must also be opened after the two Firebase Hosting origins above have been added to Cloudflare CORS. The app must not be considered fully enabled for five-year charts on the production domain until this browser-side check succeeds.

## Security and hosting notes

- CORS is not authentication. It only controls which browser origins can read cross-origin responses.
- The R2 public development URL is rate-limited and is not recommended as the long-term production endpoint. A custom R2 domain should be considered before relying on this for daily use.
- Never place personal holdings, Firebase account data, access tokens, or credentials in this public history bucket.
- The five-year archive contains raw, unadjusted OHLCV values. It is not a total-return series and does not adjust for dividends, splits, capital reductions, or other corporate actions.
