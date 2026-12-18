# PWA offline shell and public-data cache

The app registers `sw.js` on HTTPS (and localhost development) so an installed Home Screen app can reopen its static shell while offline.

## Separate cache stores

- `taiwan-stock-app-shell-v7`: app shell, manifest, icons, and local JavaScript modules required to render the app.
- `taiwan-stock-public-data-v1`: successfully fetched public market JSON snapshots, including the latest daily files and close-series snapshot.

The public-data cache is intentionally separate from the static shell. The app first requests the current public GitHub snapshot; after a successful response, the page stores it under a same-origin key in the public-data cache. If that request later fails, the local fallback path is served from the last successful public-data cache before the bundled copy is considered. This prevents an older bundled snapshot from overwriting a newer snapshot already saved on the device.

When an offline cached snapshot is used, the response contains `X-App-Data-Cache: offline`; when the last successful cache is used while the device still reports online, it contains `X-App-Data-Cache: cached`. The app labels both states so the source is not mistaken for a live fetch. On worker upgrades, public snapshots are migrated out of older shell caches before those caches are removed; an existing dedicated public snapshot always takes priority over an older migrated entry.

## Excluded content

- Personal holdings, watchlists, target prices, close-price alerts, saved screener presets, localStorage, and Firebase user data.
- Saved screener presets are stored only in the current browser and are included in the manual JSON backup; they are not part of Firebase cloud sync.
- Firebase SDK/configuration and authenticated Firestore requests.
- The five-year R2 archive under `data/history/` and the separate R2 public endpoint.

The service worker uses network-first behavior for the app shell and cache-first fallback for the same-origin public-data path used only after the primary remote fetch fails. Reconnecting triggers a fresh public-data update. iOS may suspend background tasks, so refresh occurs when the app is reopened rather than continuously in the background.


The application also compares snapshot dates before accepting a bundled fallback. A fallback with an older trading date cannot replace a newer in-memory market snapshot; for the same date, the `fetched_at` timestamp is used as a tie-breaker. The data-status panel distinguishes a successful request to the official remote source from a fallback snapshot read.


For the compact historical close series, the app also compares the number and first date of valid trading observations when the final trading date is unchanged. A longer same-end-date window can replace a shorter fallback even when the series metadata does not contain a `fetched_at` timestamp. Invalid or out-of-order date arrays are rejected.


## Market overview date integrity

The listed (TWSE) and OTC (TPEx) advance/decline counts and share volume are calculated independently from their own source snapshots. A combined total is shown only when both snapshots contain valid calendar dates and those dates match, and both markets have usable change observations. If dates differ or either dataset is missing / invalid, the app shows the two markets separately with a warning instead of adding observations from different trading days. The market summary uses the same Taiwan-calendar freshness classifier as the other market-data warnings.

## Storage quota recovery

A successful network response is returned to the page even when Cache Storage refuses to save a new copy (for example, the browser quota is exhausted) or refuses to open a cache at all. When Cache Storage cannot be opened, the Service Worker bypasses caching and tries the network directly. A cache-write failure must not replace live market data or app resources with an older fallback response. Public snapshots are cached only when the response is a complete HTTP 200 response, not an opaque or partial response.

During worker upgrades, if an older shell cache contains the only copy of a public snapshot and quota prevents migration into the dedicated public-data cache, the old cache is retained and remains readable as an offline / network-error fallback. When a later request can write to the dedicated cache, the snapshot is migrated and its legacy copy is retired; a later activation also retries migration and removes the old shell cache only after the snapshot has been moved successfully.

Cache read failures are handled separately from a cache miss. If the dedicated public cache or an app-shell cache cannot be read, the worker continues to use the network where possible and never treats an unreadable old snapshot as absent. During activation, unreadable legacy caches are retained so their snapshots can be retried later.


## User-controlled app updates

A newly installed worker does not call `skipWaiting()` automatically. The page checks for updates when opened and when it returns to the foreground. If a newer worker is waiting, the app shows an update prompt; it does not reload while the user may be editing a form. Only the explicit **更新 App** action sends the worker's `SKIP_WAITING` message. The initiating page reloads after the new worker takes control. If the user dismisses the prompt, the current page continues running its existing version.
