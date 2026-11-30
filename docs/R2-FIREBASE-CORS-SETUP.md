# R2 browser access for the Taiwan Stock app

This note covers the browser-side read path for the app. It does **not** change object permissions or make a private bucket public.

## Bucket and app origins

- Bucket: `taiwan-stock-history-poc`
- Current public development host: `https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev`
- Firebase Hosting primary origin: `https://taiwan-stock-research-7d037.web.app`
- Firebase Hosting alternate origin: `https://taiwan-stock-research-7d037.firebaseapp.com`

The current CORS policy contains the two local development origins only. The hosted Firebase origins must be added before the hosted app can use browser `fetch()` for R2 objects.

## CORS policy JSON

In Cloudflare Dashboard, open **R2 Object Storage → taiwan-stock-history-poc → Settings → CORS Policy → Add CORS policy → JSON**. Replace the existing rule with the following complete policy so local development remains enabled:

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

Save the policy. Cloudflare notes that CORS rule propagation can rarely take up to 30 seconds. The policy intentionally does not allow `PUT` or `DELETE`, and it does not use a wildcard origin.

## Verify from the app

After saving, open the Firebase app and use the stock search page to load a five-year chart for one security. The browser should fetch only that security's monthly JSON files under `history/YYYY-MM/TWSE/` or `history/YYYY-MM/TPEx/`.

The R2 client loads at most three monthly files at once, keeps successfully loaded histories in memory for the current page session, and displays a CORS message when the browser blocks cross-origin reads.

## Important access and production notes

- CORS only controls which browser origins may read cross-origin responses. It is **not** authentication or a privacy boundary.
- The bucket's public development URL exposes bucket objects to anonymous readers. Do not store personal holdings, Firebase user data, credentials, or other private information in this bucket.
- Cloudflare describes `r2.dev` as a rate-limited development endpoint, not a production endpoint. Before relying on five-year charts in everyday use, connect a custom domain to the R2 bucket and update the app's history base URL to that custom domain.
- If a custom Firebase domain is added later, add its exact HTTPS origin to `AllowedOrigins` as well.
