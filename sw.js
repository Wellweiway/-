"use strict";

const CACHE_NAME = "taiwan-stock-app-shell-v5";
const PUBLIC_DATA_CACHE_NAME = "taiwan-stock-public-data-v1";
const SHELL_PATHS = [
  "./", "./index.html", "./manifest.json",
  "./icon-180.png", "./icon-192.png", "./icon-512.png",
  "./numeric-values.js", "./costs.js", "./holdings-risk.js", "./research-scoring.js",
  "./technical-indicators.js", "./r2-history.js",
  "./portfolio-data-status.js", "./public-data-snapshot.js", "./market-overview.js", "./holdings-image-import.js",
  "./holdings-management.js", "./price-alerts.js", "./stock-screener.js", "./industry-heatmap.js"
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

async function cachedPublicSnapshot(request) {
  const cache = await caches.open(PUBLIC_DATA_CACHE_NAME);
  const key = new URL(request.url).href;
  const cached = await cache.match(key);
  if (cached) {
    const offline = self.navigator && self.navigator.onLine === false;
    return markAsCachedSnapshot(cached, offline ? "offline" : "cached");
  }

  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(key, response.clone());
    return response;
  } catch (error) {
    return new Response("No cached public market snapshot is available.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

async function networkFirst(request, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(cacheKey, response.clone());
      return response;
    }
    if (response.status >= 500) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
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
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const publicCache = await caches.open(PUBLIC_DATA_CACHE_NAME);
    const existingCaches = await caches.keys();

    // Migrate public snapshots written by older workers before removing their
    // shell caches. A newer entry already in the dedicated public-data cache wins.
    for (const cacheName of existingCaches) {
      if (!cacheName.startsWith("taiwan-stock-app-shell-")) continue;
      const oldCache = await caches.open(cacheName);
      for (const request of await oldCache.keys()) {
        const url = new URL(request.url);
        if (!isPublicSnapshot(url)) continue;
        if (!await publicCache.match(url.href)) {
          const response = await oldCache.match(request);
          if (response && response.ok) await publicCache.put(url.href, response.clone());
        }
        await oldCache.delete(request);
      }
    }

    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("taiwan-stock-app-shell-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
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
        ? caches.match(ROOT_URL).then(root => root || response)
        : response));
    return;
  }

  if (SHELL_URLS.has(url.href)) event.respondWith(networkFirst(request, url.href));
});
