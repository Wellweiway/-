"use strict";

const CACHE_NAME = "taiwan-stock-app-shell-v8";
const PUBLIC_DATA_CACHE_NAME = "taiwan-stock-public-data-v1";
const SHELL_PATHS = [
  "./", "./index.html", "./manifest.json",
  "./icon-180.png", "./icon-192.png", "./icon-512.png",
  "./numeric-values.js", "./costs.js", "./holdings-risk.js", "./research-scoring.js",
  "./technical-indicators.js", "./r2-history.js",
  "./portfolio-data-status.js", "./public-data-snapshot.js", "./market-overview.js", "./holdings-image-import.js",
  "./holdings-management.js", "./manual-backup.js", "./price-alerts.js", "./stock-screener.js", "./industry-heatmap.js", "./cross-tab-change-guard.js", "./pwa-update.js"
];
const SHELL_URLS = new Set(SHELL_PATHS.map(path => new URL(path, self.registration.scope).href));
const LATEST_DATA_PREFIX = new URL("data/latest/", self.registration.scope).pathname;
const PUBLIC_DATA_PATHS = new Set([
  new URL("data/meta.json", self.registration.scope).pathname,
  new URL("data/status.json", self.registration.scope).pathname,
  new URL("data/series/closes.json", self.registration.scope).pathname
]);
const INDEX_URL = new URL("index.html", self.registration.scope).href;
const ROOT_URL = self.registration.scope;

function isPublicSnapshot(url) {
  return ((url.pathname.startsWith(LATEST_DATA_PREFIX) && url.pathname.endsWith(".json")) ||
    PUBLIC_DATA_PATHS.has(url.pathname));
}

function markAsCachedSnapshot(response, state) {
  const headers = new Headers(response.headers);
  headers.set("X-App-Data-Cache", state);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function safeCacheMatch(cache, key) {
  try {
    return { ok: true, response: await cache.match(key) };
  } catch (error) {
    return { ok: false, response: null };
  }
}

async function safeGlobalCacheMatch(key) {
  try {
    return await caches.match(key);
  } catch (error) {
    return undefined;
  }
}

async function cachedLegacyPublicSnapshot(key, publicCache) {
  try {
    const names = await caches.keys();
    for (const cacheName of names) {
      if (!cacheName.startsWith("taiwan-stock-app-shell-")) continue;
      let legacyCache;
      try {
        legacyCache = await caches.open(cacheName);
      } catch (cacheError) {
        continue;
      }
      const cachedResult = await safeCacheMatch(legacyCache, key);
      if (!cachedResult.ok) continue;
      const response = cachedResult.response;
      if (!response || !response.ok) continue;

      // Reuse the preserved legacy copy when network or quota failure prevents
      // the normal cache migration. If the write now succeeds, retire the
      // duplicate legacy entry; otherwise leave its only copy untouched.
      try {
        await publicCache.put(key, response.clone());
        await legacyCache.delete(key);
      } catch (cacheError) {
        // The old shell cache remains the durable fallback until a later retry.
      }

      const offline = self.navigator && self.navigator.onLine === false;
      return markAsCachedSnapshot(response, offline ? "offline" : "cached");
    }
  } catch (cacheError) {
    // Cache Storage may be blocked or unavailable in private browsing modes.
  }
  return null;
}

async function cachedPublicSnapshot(request) {
  const key = new URL(request.url).href;
  let cache;
  try {
    cache = await caches.open(PUBLIC_DATA_CACHE_NAME);
  } catch (cacheError) {
    // Cache Storage is optional. A disabled or unavailable cache must never
    // prevent a direct network request from supplying current public data.
    let response;
    try {
      response = await fetch(request);
    } catch (networkError) {
      const legacy = await cachedLegacyPublicSnapshot(key, null);
      if (legacy) return legacy;
      return new Response("No cached public market snapshot is available.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
    if (response.status >= 500) {
      const legacy = await cachedLegacyPublicSnapshot(key, null);
      if (legacy) return legacy;
    }
    return response;
  }
  const cachedResult = await safeCacheMatch(cache, key);
  if (cachedResult.ok && cachedResult.response) {
    const offline = self.navigator && self.navigator.onLine === false;
    return markAsCachedSnapshot(cachedResult.response, offline ? "offline" : "cached");
  }

  try {
    const response = await fetch(request);
    if (response.status >= 500) {
      const legacy = await cachedLegacyPublicSnapshot(key, cache);
      if (legacy) return legacy;
    }
    // A successful network response must remain usable even when the browser
    // refuses to persist another cache entry (for example, quota exhaustion).
    if (response.status === 200 && response.type !== "opaque") {
      try {
        await cache.put(key, response.clone());
      } catch (cacheError) {
        // Caching is an optimization; it must not turn a live quote request
        // into a failed request.
      }
    }
    return response;
  } catch (error) {
    const legacy = await cachedLegacyPublicSnapshot(key, cache);
    if (legacy) return legacy;
    return new Response("No cached public market snapshot is available.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

async function networkFirst(request, cacheKey) {
  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
  } catch (cacheError) {
    // The app shell should remain network-accessible even when Cache Storage
    // is disabled or cannot allocate a cache.
    let response;
    try {
      response = await fetch(request);
    } catch (networkError) {
      const cached = await safeGlobalCacheMatch(cacheKey);
      if (cached) return cached;
      return new Response("App resource is not available offline.", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
    if (response.status >= 500) {
      const cached = await safeGlobalCacheMatch(cacheKey);
      if (cached) return cached;
    }
    return response;
  }
  try {
    const response = await fetch(request);
    if (response.status === 200 && response.type !== "opaque") {
      try {
        await cache.put(cacheKey, response.clone());
      } catch (cacheError) {
        // Keep serving the successful network response when storage is full.
      }
      return response;
    }
    if (response.status >= 500) {
      const cachedResult = await safeCacheMatch(cache, cacheKey);
      if (cachedResult.ok && cachedResult.response) return cachedResult.response;
      const globalCached = await safeGlobalCacheMatch(cacheKey);
      if (globalCached) return globalCached;
    }
    return response;
  } catch (error) {
    const cachedResult = await safeCacheMatch(cache, cacheKey);
    if (cachedResult.ok && cachedResult.response) return cachedResult.response;
    const globalCached = await safeGlobalCacheMatch(cacheKey);
    if (globalCached) return globalCached;
    return new Response("App resource is not available offline.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL_PATHS);
    // Wait for an explicit user action before replacing a page that may contain unsaved form input.
  })());
});

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    let publicCache = null;
    let existingCaches = [];
    let canEnumerateCaches = false;

    // Cache Storage is an optimization. If it cannot be opened or enumerated,
    // keep every legacy cache and let fetch-time fallback serve its snapshots.
    // Do not block worker activation merely because optional cache maintenance
    // is unavailable.
    try {
      publicCache = await caches.open(PUBLIC_DATA_CACHE_NAME);
    } catch (cacheError) {
      // Legacy shell caches remain untouched and readable through fetch fallback.
    }
    if (publicCache) {
      try {
        existingCaches = await caches.keys();
        canEnumerateCaches = true;
      } catch (cacheError) {
        // Without a complete cache list, migration and deletion are unsafe.
      }
    }

    // Migrate public snapshots written by older workers before removing their
    // shell caches. A newer entry already in the dedicated public-data cache wins.
    // Cache read failures must not be mistaken for cache misses: preserve the
    // old cache and retry on a later activation instead of losing its snapshot.
    const retainShellCaches = new Set();
    if (publicCache && canEnumerateCaches) {
      for (const cacheName of existingCaches) {
        if (!cacheName.startsWith("taiwan-stock-app-shell-")) continue;
        let oldCache;
        let oldRequests;
        try {
          oldCache = await caches.open(cacheName);
          oldRequests = await oldCache.keys();
        } catch (cacheError) {
          retainShellCaches.add(cacheName);
          continue;
        }
        for (const request of oldRequests) {
          const url = new URL(request.url);
          if (!isPublicSnapshot(url)) continue;
          const currentResult = await safeCacheMatch(publicCache, url.href);
          if (!currentResult.ok) {
            retainShellCaches.add(cacheName);
            continue;
          }
          if (!currentResult.response) {
            const legacyResult = await safeCacheMatch(oldCache, request);
            if (!legacyResult.ok) {
              retainShellCaches.add(cacheName);
              continue;
            }
            const response = legacyResult.response;
            if (response && response.ok) {
              try {
                await publicCache.put(url.href, response.clone());
              } catch (cacheError) {
                retainShellCaches.add(cacheName);
                continue;
              }
            }
          }
          try {
            await oldCache.delete(request);
          } catch (cacheError) {
            retainShellCaches.add(cacheName);
          }
        }
      }

      // Removing obsolete shell caches is cleanup, not a prerequisite for the
      // new worker to control clients. If enumeration/deletion fails, leave the
      // old cache in place; the next activation can retry without losing data.
      let currentCaches = existingCaches;
      try {
        currentCaches = await caches.keys();
      } catch (cacheError) {
        currentCaches = [];
      }
      await Promise.all(currentCaches
        .filter(key => key.startsWith("taiwan-stock-app-shell-") &&
          key !== CACHE_NAME && !retainShellCaches.has(key))
        .map(async key => {
          try {
            await caches.delete(key);
          } catch (cacheError) {
            // Leave the cache intact and retry cleanup on a later activation.
          }
        }));
    }

    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (isPublicSnapshot(url)) {
    event.respondWith(cachedPublicSnapshot(request));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, INDEX_URL)
      .then(response => response.status === 503
        ? safeGlobalCacheMatch(ROOT_URL).then(root => root || response)
        : response));
    return;
  }

  if (SHELL_URLS.has(url.href)) event.respondWith(networkFirst(request, url.href));
});
