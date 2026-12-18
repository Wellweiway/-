# Firebase cloud-sync security boundary

## Cloud document

The app stores exactly one client-facing sync document per authenticated account:

`users/{auth.uid}/private/appData`

The Firestore rules deny reads and writes to other users' paths and to other documents in the `private` collection. A user cannot create a second document under that path to bypass the app's one-document reconciliation model.

## Allowed document shape

The document contains only:

- `payload`: a map with exactly `hd`, `wl`, and `tg`.
- `updatedAt`: a server timestamp that must equal the current Firestore request time.

The rules require `hd` and `wl` to be lists and `tg` to be a map. Each collection is capped at 5,000 entries. This cap is above the number of symbols in the app's current Taiwan-market data set while still putting a boundary on unbounded client writes. Firestore's own document-size limit remains in effect.

The browser app applies stricter per-record checks before reading, comparing, or writing: valid stock codes, positive integer share counts, positive finite average costs, and valid optional target/stop values. Firestore rules enforce the outer schema and account boundary; they do not attempt to iterate and validate every nested list item.

## Deletion policy

Client-side deletion of `appData` is denied. The app has no cloud-delete feature, and a routine sync, conflict resolution, or restore must not silently remove the account's only cloud backup.

## Client synchronization safeguards

- Anonymous startup never uploads local holdings just because Firebase Auth created an anonymous UID.
- First upload is only allowed through an explicit Google-link/sign-in flow.
- Local and cloud differences pause for an explicit user choice.
- Conflict backups are saved before either side is replaced.
- Cloud writes use a Firestore transaction that checks the cloud snapshot and re-reads localStorage before writing.
- A cross-tab localStorage event pauses stale sync UI; conflict actions re-check local data before acting.
- Loading cloud data verifies the cloud version and uses rollback-protected local multi-key writes.
- Every direct Firestore read used for account comparison, conflict refresh, explicit cloud restore, or ambiguous-write verification requests `source: "server"`. The app also verifies each returned snapshot has `metadata.fromCache === false` and `metadata.hasPendingWrites === false`; a cached result or an unacknowledged local mutation cannot be treated as confirmed cloud state even if its payload happens to match. Default `get()` is deliberately avoided for these decisions because the SDK may fall back to a stale local cache when the network is unavailable or times out. If the server cannot be reached, reconciliation stops without loading or overwriting local data.
- If a transaction fails with an ambiguous network result, the app performs a read-only cloud check before reporting the outcome. A matching cloud payload confirms the write; a different payload returns to conflict resolution; an unavailable read keeps both copies and requires an explicit re-comparison. It never blindly resends the write.
- Browser offline / online events pause cloud readiness and increment the active sync-session version, invalidating in-flight reads and transaction retries before they can resume after reconnect. Returning online only offers the explicit re-comparison action; it does not trigger automatic upload or overwrite.
- If Firebase Auth's state observer reports an error, the app invalidates the active session, disables the old account context, unsubscribes the failed listener, and requires an explicit reconnect. Reconnecting replaces the listener rather than accumulating duplicate observers.
- Common Auth and Firestore network / permission / timeout / quota errors are presented with Traditional Chinese recovery guidance while retaining their error codes for support and debugging. A failed re-comparison never writes either local or cloud data.
- A trusted live Auth state observer is required for every active account operation. If an observer fails while a Google popup is still open, the delayed popup result cannot reactivate the cached account or begin a first cloud upload; the user must reconnect and establish a fresh observer.
- Local writes to holdings, watchlist, target/stop maps, price alerts, and saved screeners validate both the new value and any existing stored value. When a tab has read a value, the write rechecks the exact raw snapshot before replacing it and refuses a stale snapshot if another tab has already changed or created the record. Corrupt or inaccessible values are preserved instead of being silently reset.
- The localStorage snapshot check is a best-effort stale-write guard, not a transactional compare-and-swap primitive. It detects changes observed between the tab's read and subsequent write check; it cannot make browser localStorage writes atomic across tabs.
- Text-based holdings import, OCR holdings import, and manual backup restore capture the affected localStorage keys before showing the confirmation dialog, then compare those raw values immediately before writing. If another tab changes a key while the dialog is open, the import is cancelled before any key is modified.
- Array validators explicitly reject missing numeric indexes instead of relying on `Array.prototype.every`, which skips sparse slots. This applies to portfolio / backup arrays, price alerts, saved screeners, portfolio date comparisons, public snapshot date axes and records, and R2 month options; the app must not serialize a sparse array into `null` entries that only fail on the next load.
- Market breadth and industry heatmap aggregation also reject sparse source-row arrays rather than silently skipping missing rows and presenting partial totals or medians as complete data. Technical chart merging ignores an incomplete sparse monthly or daily source while retaining the other valid source, so a broken series cannot overwrite valid prices.
- Financial ranking period selection and latest portfolio-date lookup reject incomplete input arrays rather than reporting a misleading latest month, quarter, or date from only the remaining elements.

## Verification

The Firebase Emulator workflow uses the same `firestore.rules` file. Tests cover own-account access, cross-account denial, unauthenticated reads and writes, malformed and extra-field payload rejection, server-timestamp enforcement, unsupported document IDs, the 5,000-entry caps for holdings / watchlist / target-stop maps, client-delete denial, concurrent cloud modification, offline cache rejection, and the actual browser sync module.
