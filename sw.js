"use strict";

const CACHE_NAME = "taiwan-stock-app-shell-v1";
const SHELL_PATHS = [
  "./", "./index.html", "./manifest.json",
  "./icon-180.png", "./icon-192.png", "./icon-512.png",
  "./costs.js", "./holdings-risk.js", "./research-scoring.js",
  "./technical-indicators.js", "./r2-history.js",
  "./portfolio-data-status.js", "./holdings-image-import.js",
  "./holdings-management.js", "./data/meta.json", "./data/status.json",
  "./data/series/closes.json"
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
function markAsOfflineSnapshot(response) {
  const headers = new Headers(response.headers);
  headers.set("X-App-Data-Cache", "offline");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
async function networkFirst(request, cacheKey, useOfflineMarker) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(cacheKey, response.clone());
      return response;
    }
    if (response.status >= 500) {
      const cached = await cache.match(cacheKey);
      if (cached) return useOfflineMarker ? markAsOfflineSnapshot(cached) : cached;
    }
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKey);
    if (cached) return useOfflineMarker ? markAsOfflineSnapshot(cached) : cached;
    return new Response(
      useOfflineMarker ? "No cached public market snapshot is available." : "App resource is not available offline.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }
    );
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
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, INDEX_URL, false)
      .then(response => response.status === 503
        ? caches.match(ROOT_URL).then(root => root || response)
        : response));
    return;
  }
  if (isPublicSnapshot(url)) {
    event.respondWith(networkFirst(request, url.href, true));
    return;
  }
  if (SHELL_URLS.has(url.href)) event.respondWith(networkFirst(request, url.href, false));
});
