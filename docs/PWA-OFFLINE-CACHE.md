# PWA offline shell and public-data cache

The app registers `sw.js` on HTTPS (and localhost development) so an installed Home Screen app can reopen its static shell while offline.

## Cached content

- App shell, manifest, icons, and local JavaScript modules required to render the app.
- Successful public market JSON snapshots from the public GitHub data endpoint, stored under same-origin cache keys for offline fallback.
- Public metadata and the bundled close-series snapshot.

## Excluded content

- Personal holdings, watchlists, target prices, localStorage, and Firebase user data.
- Firebase SDK/configuration and authenticated Firestore requests.
- The five-year R2 archive under `data/history/` and the separate R2 public endpoint.

When an offline snapshot is used, the service worker adds `X-App-Data-Cache: offline`. The app labels that source as `本機離線快取` and displays an offline warning. The quote-date freshness guard continues to suppress stop/target triggers and concentration-reduction estimates that rely on stale data.

The service worker uses network-first behavior. The newest app files and public snapshots are used while online; cache is a fallback only. Reconnecting triggers a fresh public-data update. iOS may suspend background tasks, so refresh occurs when the app is reopened rather than continuously in the background.
