"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scope = "https://app.example.test/research/";
const listeners = new Map();
const networkResponses = new Map();
let networkOnline = true;

function normalizeKey(value) {
  const raw = typeof value === "string" ? value : value.url;
  return new URL(raw, scope).href;
}

class FakeCache {
  constructor(name) {
    this.name = name;
    this.entries = new Map();
    this.addedPaths = [];
  }
  async addAll(paths) {
    this.addedPaths = [...paths];
    for (const item of paths) {
      this.entries.set(normalizeKey(item), new Response("shell:" + item, {
        status: 200,
        headers: { "Content-Type": "text/plain" }
      }));
    }
  }
  async put(key, response) {
    this.entries.set(normalizeKey(key), response.clone());
  }
  async match(key) {
    const response = this.entries.get(normalizeKey(key));
    return response ? response.clone() : undefined;
  }
}

class FakeCacheStorage {
  constructor() {
    this.stores = new Map();
    this.deleted = [];
  }
  async open(name) {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache(name));
    return this.stores.get(name);
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name) {
    this.deleted.push(name);
    return this.stores.delete(name);
  }
  async match(key) {
    for (const store of this.stores.values()) {
      const found = await store.match(key);
      if (found) return found;
    }
    return undefined;
  }
}

const caches = new FakeCacheStorage();
caches.stores.set("taiwan-stock-app-shell-v0", new FakeCache("taiwan-stock-app-shell-v0"));
caches.stores.set("unrelated-user-data", new FakeCache("unrelated-user-data"));

const self = {
  registration: { scope },
  location: { origin: new URL(scope).origin },
  clients: { claim: async () => { self.claimed = true; } },
  skipWaiting: async () => { self.skippedWaiting = true; },
  addEventListener(type, callback) { listeners.set(type, callback); }
};

async function fakeFetch(request) {
  if (!networkOnline) throw new TypeError("simulated offline");
  const url = normalizeKey(request);
  if (!networkResponses.has(url)) {
    return new Response("network:" + url, { status: 200 });
  }
  const value = networkResponses.get(url);
  if (value instanceof Error) throw value;
  return new Response(value.body, { status: value.status, headers: value.headers || {} });
}

const source = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
vm.runInNewContext(source, {
  self,
  caches,
  fetch: fakeFetch,
  URL,
  Headers,
  Response,
  console
}, { filename: "sw.js" });

async function dispatchInstall() {
  let pending;
  listeners.get("install")({ waitUntil(promise) { pending = promise; } });
  assert.ok(pending, "install event must register waitUntil");
  await pending;
}
async function dispatchActivate() {
  let pending;
  listeners.get("activate")({ waitUntil(promise) { pending = promise; } });
  assert.ok(pending, "activate event must register waitUntil");
  await pending;
}
async function dispatchFetch(request) {
  let responsePromise = null;
  listeners.get("fetch")({
    request,
    respondWith(promise) { responsePromise = Promise.resolve(promise); }
  });
  return responsePromise;
}
function getRequest(relative, mode = "cors", method = "GET") {
  return { method, mode, url: new URL(relative, scope).href };
}

async function main() {
  await dispatchInstall();
  const cacheName = "taiwan-stock-app-shell-v1";
  const cache = await caches.open(cacheName);
  assert.ok(self.skippedWaiting, "worker should activate without waiting for an old page");
  assert.ok(cache.addedPaths.includes("./index.html"));
  assert.ok(cache.addedPaths.includes("./manifest.json"));
  assert.ok(cache.addedPaths.includes("./data/series/closes.json"));
  const forbiddenDataSegments = new Set(["private", "user-data", "holdings-data", "portfolio-data", "watchlist-data"]);
  assert.ok(!cache.addedPaths.some(item => item.split("/").some(segment => forbiddenDataSegments.has(segment.toLowerCase()))));
  assert.ok(!cache.addedPaths.some(item => item.includes("data/history")));
  assert.ok(!cache.addedPaths.some(item => /(?:^|\\/)(?:private|user-data|holdings-data|portfolio-data|watchlist-data)(?:\\/|\\.|$)/i.test(item)));

  await dispatchActivate();
  assert.ok(self.claimed, "new worker should claim existing clients");
  assert.deepEqual(caches.deleted, ["taiwan-stock-app-shell-v0"]);
  assert.ok(caches.stores.has("unrelated-user-data"), "unrelated caches must remain untouched");

  const quoteUrl = "data/latest/twse_price.json";
  const quotePayload = '{"meta":{"data_date":"2026-12-16"},"records":[{"Code":"2330"}]}';
  networkResponses.set(normalizeKey(quoteUrl), { status: 200, body: quotePayload });
  let response = await dispatchFetch(getRequest(quoteUrl));
  assert.ok(response, "same-origin public snapshots should be intercepted");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), quotePayload);
  assert.ok(await cache.match(new URL(quoteUrl, scope).href), "successful public snapshot should be cached");

  networkOnline = false;
  response = await dispatchFetch(getRequest(quoteUrl));
  assert.equal(response.status, 200, "cached quote should remain available offline");
  assert.equal(response.headers.get("X-App-Data-Cache"), "offline");
  assert.equal(await response.text(), quotePayload);

  response = await dispatchFetch(getRequest("data/latest/tpex_price.json"));
  assert.equal(response.status, 503, "uncached public snapshots should fail explicitly offline");

  networkOnline = true;
  networkResponses.set(normalizeKey(quoteUrl), { status: 500, body: "temporary server error" });
  response = await dispatchFetch(getRequest(quoteUrl));
  assert.equal(response.status, 200, "cached snapshot should cover a server error");
  assert.equal(response.headers.get("X-App-Data-Cache"), "offline");

  networkResponses.set(normalizeKey(quoteUrl), { status: 404, body: "not found" });
  response = await dispatchFetch(getRequest(quoteUrl));
  assert.equal(response.status, 404, "a genuine not-found response must not be hidden by stale cache");

  networkOnline = false;
  response = await dispatchFetch(getRequest("./index.html", "navigate"));
  assert.ok(response, "navigation should use the cached app shell offline");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /shell:\.\/index\.html/);

  response = await dispatchFetch(getRequest("./technical-indicators.js"));
  assert.equal(response.status, 200, "cached app modules should be available offline");

  const ignoredRequests = [
    getRequest("https://api.example.test/private/holdings"),
    getRequest("api/private/holdings"),
    getRequest("firebase-config.js"),
    getRequest("firebase-sync.js"),
    getRequest("https://pub-example.r2.dev/history/2330/2021-12.json"),
    getRequest("data/history/2330/2021-12.json"),
    getRequest("data/latest/twse_price.json", "cors", "POST")
  ];
  for (const request of ignoredRequests) {
    const intercepted = await dispatchFetch(request);
    assert.equal(intercepted, null, "private, external, historical, and non-GET requests must not be intercepted: " + request.url);
  }

  console.log("PASS: Service Worker install/activate, online cache updates, offline fallbacks, 503 handling, navigation, and privacy boundaries");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
