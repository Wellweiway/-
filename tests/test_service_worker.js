"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const scope = "https://app.example.test/research/";
const SHELL_CACHE = "taiwan-stock-app-shell-v8";
const PUBLIC_CACHE = "taiwan-stock-public-data-v1";
const OLD_SHELL_CACHE = "taiwan-stock-app-shell-v7";
const listeners = new Map();
const networkResponses = new Map();
const networkCalls = new Map();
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
    if (this.failWrites) throw new Error("simulated cache quota exceeded");
    this.entries.set(normalizeKey(key), response.clone());
  }
  async match(key) {
    if (this.failReads) throw new Error("simulated Cache Storage read failure");
    const response = this.entries.get(normalizeKey(key));
    return response ? response.clone() : undefined;
  }
  async keys() {
    return [...this.entries.keys()].map(url => ({ url }));
  }
  async delete(key) {
    return this.entries.delete(normalizeKey(key));
  }
}

class FakeCacheStorage {
  constructor() {
    this.stores = new Map();
    this.deleted = [];
    this.failOpen = new Set();
    this.failDelete = new Set();
    this.failKeys = 0;
  }
  async open(name) {
    if (this.failOpen.has(name)) throw new Error("simulated Cache Storage unavailable");
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache(name));
    return this.stores.get(name);
  }
  async keys() {
    if (this.failKeys > 0) {
      this.failKeys -= 1;
      throw new Error("simulated Cache Storage key enumeration failure");
    }
    return [...this.stores.keys()];
  }
  async delete(name) {
    this.deleted.push(name);
    if (this.failDelete.has(name)) throw new Error("simulated Cache Storage deletion failure");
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
const oldShell = new FakeCache(OLD_SHELL_CACHE);
const twseKey = normalizeKey("data/latest/twse_price.json");
const tpexKey = normalizeKey("data/latest/tpex_price.json");
oldShell.entries.set(twseKey, new Response("older shell snapshot", { status: 200 }));
oldShell.entries.set(tpexKey, new Response("snapshot to migrate", { status: 200 }));
caches.stores.set(OLD_SHELL_CACHE, oldShell);
caches.stores.set("unrelated-user-data", new FakeCache("unrelated-user-data"));
const publicCache = new FakeCache(PUBLIC_CACHE);
publicCache.entries.set(twseKey, new Response("last successful public snapshot", { status: 200 }));
caches.stores.set(PUBLIC_CACHE, publicCache);

const self = {
  registration: { scope },
  location: { origin: new URL(scope).origin },
  navigator: { onLine: true },
  clients: { claim: async () => { self.claimed = true; } },
  skipWaiting: async () => { self.skippedWaiting = true; },
  addEventListener(type, callback) { listeners.set(type, callback); }
};

async function fakeFetch(request) {
  const url = normalizeKey(request);
  networkCalls.set(url, (networkCalls.get(url) || 0) + 1);
  if (!networkOnline) throw new TypeError("simulated offline");
  if (!networkResponses.has(url)) return new Response("network:" + url, { status: 200 });
  const value = networkResponses.get(url);
  if (value instanceof Error) throw value;
  return new Response(value.body, { status: value.status, headers: value.headers || {} });
}

const source = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
vm.runInNewContext(source, {
  self, caches, fetch: fakeFetch, URL, Headers, Response, console
}, { filename: "sw.js" });

async function dispatchInstall() {
  let pending;
  listeners.get("install")({ waitUntil(promise) { pending = promise; } });
  assert.ok(pending, "install event must register waitUntil");
  await pending;
}
async function dispatchMessage(data) {
  let pending;
  listeners.get("message")({ data, waitUntil(promise) { pending = promise; } });
  if (pending) await pending;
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
function countCalls(relative) {
  return networkCalls.get(normalizeKey(relative)) || 0;
}

async function main() {
  await dispatchInstall();
  const shell = await caches.open(SHELL_CACHE);
  assert.equal(self.skippedWaiting, undefined,
    "a new worker must wait instead of interrupting a page with unsaved input");
  await dispatchMessage({ type: "SKIP_WAITING" });
  assert.equal(self.skippedWaiting, true,
    "the worker should activate only after the user explicitly requests the update");
  assert.ok(shell.addedPaths.includes("./index.html"));
  assert.ok(shell.addedPaths.includes("./manifest.json"));
  assert.ok(shell.addedPaths.includes("./technical-indicators.js"));
  assert.ok(shell.addedPaths.includes("./numeric-values.js"));
  assert.ok(shell.addedPaths.includes("./public-data-snapshot.js"));
  assert.ok(shell.addedPaths.includes("./market-overview.js"));
  assert.ok(shell.addedPaths.includes("./manual-backup.js"));
  assert.ok(shell.addedPaths.includes("./price-alerts.js"));
  assert.ok(shell.addedPaths.includes("./stock-screener.js"));
  assert.ok(shell.addedPaths.includes("./industry-heatmap.js"));
  assert.ok(shell.addedPaths.includes("./cross-tab-change-guard.js"),
    "the cross-tab data warning must be available offline with the app shell");
  assert.equal(new Set(shell.addedPaths).size, shell.addedPaths.length,
    "the shell manifest should not contain duplicate cache paths");

  const htmlSource = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const localScriptSources = Array.from(
    htmlSource.matchAll(/<script\b[^>]*\bsrc=["']([^"']+\.js(?:\?[^"']*)?)["'][^>]*>/gi),
    match => match[1]
  ).filter(src => !/^https?:\/\//i.test(src));
  const networkOnlyScripts = new Set(["firebase-config.js", "firebase-sync.js"]);
  for (const src of localScriptSources) {
    const normalized = src.replace(/^\.\//, "");
    if (networkOnlyScripts.has(normalized)) continue;
    assert.ok(shell.addedPaths.includes("./" + normalized),
      "every local application JavaScript dependency must be in the offline shell cache: " + src);
  }
  assert.ok(!shell.addedPaths.includes("./firebase-config.js"),
    "Firebase configuration must remain outside the offline shell cache");
  assert.ok(!shell.addedPaths.includes("./firebase-sync.js"),
    "the authenticated cloud-sync module must remain outside the offline shell cache");

  assert.ok(!shell.addedPaths.some(item => item.includes("data/latest/")));
  assert.ok(!shell.addedPaths.some(item => item.includes("data/series/")));
  assert.ok(!shell.addedPaths.some(item => item.includes("data/history/")));
  assert.ok(!shell.addedPaths.some(item => item.includes("firebase")));
  assert.ok(!shell.addedPaths.some(item => item.includes("holdings-data")));

  await dispatchActivate();
  assert.ok(self.claimed, "new worker should claim existing clients");
  assert.ok(caches.deleted.includes(OLD_SHELL_CACHE), "obsolete shell caches should be removed");
  assert.ok(caches.stores.has("unrelated-user-data"), "unrelated caches must remain untouched");
  assert.ok(caches.stores.has(PUBLIC_CACHE), "dedicated public-data cache must survive activation");

  const publicAfterActivate = await caches.open(PUBLIC_CACHE);
  assert.equal(await (await publicAfterActivate.match(twseKey)).text(),
    "last successful public snapshot", "existing public snapshot must outrank an older shell snapshot");
  assert.equal(await (await publicAfterActivate.match(tpexKey)).text(),
    "snapshot to migrate", "public snapshots from the old shell cache must be migrated");

  const twse = await dispatchFetch(getRequest("data/latest/twse_price.json"));
  assert.ok(twse, "same-origin public snapshots should be intercepted");
  assert.equal(twse.status, 200);
  assert.equal(twse.headers.get("X-App-Data-Cache"), "cached");
  assert.equal(await twse.text(), "last successful public snapshot");
  assert.equal(countCalls("data/latest/twse_price.json"), 0,
    "a known-good public snapshot must not be replaced by the bundled fallback");

  self.navigator.onLine = false;
  networkOnline = false;
  const twseOffline = await dispatchFetch(getRequest("data/latest/twse_price.json"));
  assert.equal(twseOffline.status, 200, "cached quote should remain available offline");
  assert.equal(twseOffline.headers.get("X-App-Data-Cache"), "offline");
  assert.equal(await twseOffline.text(), "last successful public snapshot");

  const tpexOffline = await dispatchFetch(getRequest("data/latest/tpex_price.json"));
  assert.equal(tpexOffline.status, 200, "old public snapshots should survive worker upgrades");
  assert.equal(await tpexOffline.text(), "snapshot to migrate");

  const missingOffline = await dispatchFetch(getRequest("data/latest/uncached_price.json"));
  assert.equal(missingOffline.status, 503, "uncached public snapshots should fail explicitly offline");

  const navigation = await dispatchFetch(getRequest("./index.html", "navigate"));
  assert.ok(navigation, "navigation should use the cached app shell offline");
  assert.equal(navigation.status, 200);
  assert.match(await navigation.text(), /shell:\.\/index\.html/);

  const moduleOffline = await dispatchFetch(getRequest("./market-overview.js"));
  assert.equal(moduleOffline.status, 200, "market overview module should be cached for offline use");

  self.navigator.onLine = true;
  networkOnline = true;
  const unknownUrl = "data/latest/new_snapshot.json";
  networkResponses.set(normalizeKey(unknownUrl), { status: 200, body: "first downloaded snapshot" });
  const firstLoad = await dispatchFetch(getRequest(unknownUrl));
  assert.equal(await firstLoad.text(), "first downloaded snapshot");
  assert.equal(await (await publicAfterActivate.match(unknownUrl)).text(),
    "first downloaded snapshot", "first successful local fallback should populate the public cache");

  self.navigator.onLine = false;
  networkOnline = false;
  const reused = await dispatchFetch(getRequest(unknownUrl));
  assert.equal(reused.headers.get("X-App-Data-Cache"), "offline");
  assert.equal(await reused.text(), "first downloaded snapshot");

  // Cache quota exhaustion must not hide a successful live response.
  self.navigator.onLine = true;
  networkOnline = true;
  shell.failWrites = true;
  const freshModuleUrl = "./market-overview.js";
  networkResponses.set(normalizeKey(freshModuleUrl), {
    status: 200,
    body: "fresh module served despite shell-cache quota"
  });
  const freshModule = await dispatchFetch(getRequest(freshModuleUrl));
  assert.equal(freshModule.status, 200);
  assert.equal(await freshModule.text(), "fresh module served despite shell-cache quota",
    "a failed cache write must not replace a successful network response with an older cache entry");
  shell.failWrites = false;

  const serverErrorModuleUrl = "./numeric-values.js";
  networkResponses.set(normalizeKey(serverErrorModuleUrl), {
    status: 503,
    body: "temporary server failure"
  });
  const staleModule = await dispatchFetch(getRequest(serverErrorModuleUrl));
  assert.equal(staleModule.status, 200,
    "a server-side 5xx must fall back to the previously cached shell module");
  assert.equal(await staleModule.text(), "shell:./numeric-values.js");

  publicAfterActivate.failWrites = true;
  const quotaSnapshotUrl = "data/latest/quota_test.json";
  networkResponses.set(normalizeKey(quotaSnapshotUrl), {
    status: 200,
    body: "live snapshot despite public-cache quota"
  });
  const liveWithoutCache = await dispatchFetch(getRequest(quotaSnapshotUrl));
  assert.equal(liveWithoutCache.status, 200,
    "a public snapshot should still load when its cache write exceeds browser quota");
  assert.equal(await liveWithoutCache.text(), "live snapshot despite public-cache quota");
  assert.equal(await publicAfterActivate.match(quotaSnapshotUrl), undefined,
    "a failed public-cache write must not create a partial cache entry");
  publicAfterActivate.failWrites = false;

  // Cache Storage may be unavailable altogether (not just full). Both data
  // and shell requests must still use the network instead of failing early.
  caches.failOpen.add(PUBLIC_CACHE);
  const uncachedButOnlineUrl = "data/latest/cache_api_unavailable.json";
  networkResponses.set(normalizeKey(uncachedButOnlineUrl), {
    status: 200,
    body: "network works without Cache Storage"
  });
  const directPublic = await dispatchFetch(getRequest(uncachedButOnlineUrl));
  assert.equal(directPublic.status, 200);
  assert.equal(await directPublic.text(), "network works without Cache Storage");
  // If the dedicated public cache cannot be opened, the worker should
  // still use readable legacy snapshots after an offline / upstream failure.
  const openFailurePublicCacheName = "taiwan-stock-app-shell-v4";
  const openFailurePublicCache = new FakeCache(openFailurePublicCacheName);
  const openFailurePublicUrl = "data/latest/public_cache_open_failure.json";
  openFailurePublicCache.entries.set(normalizeKey(openFailurePublicUrl),
    new Response("legacy public snapshot while current cache is unavailable", { status: 200 }));
  caches.stores.set(openFailurePublicCacheName, openFailurePublicCache);
  networkOnline = false;
  self.navigator.onLine = false;
  const legacyWithoutPublicCache = await dispatchFetch(getRequest(openFailurePublicUrl));
  assert.equal(legacyWithoutPublicCache.status, 200);
  assert.equal(legacyWithoutPublicCache.headers.get("X-App-Data-Cache"), "offline");
  assert.equal(await legacyWithoutPublicCache.text(),
    "legacy public snapshot while current cache is unavailable");
  networkOnline = true;
  self.navigator.onLine = true;
  networkResponses.set(normalizeKey(openFailurePublicUrl), {
    status: 503,
    body: "upstream unavailable"
  });
  const legacyOnPublicServerError = await dispatchFetch(getRequest(openFailurePublicUrl));
  assert.equal(legacyOnPublicServerError.status, 200,
    "legacy public snapshots should remain available when public cache open and upstream both fail");
  assert.equal(await legacyOnPublicServerError.text(),
    "legacy public snapshot while current cache is unavailable");
  caches.failOpen.delete(PUBLIC_CACHE);

  caches.failOpen.add(SHELL_CACHE);
  const directShellUrl = "./industry-heatmap.js";
  networkResponses.set(normalizeKey(directShellUrl), {
    status: 200,
    body: "shell resource works without Cache Storage"
  });
  const directShell = await dispatchFetch(getRequest(directShellUrl));
  assert.equal(directShell.status, 200);
  assert.equal(await directShell.text(), "shell resource works without Cache Storage");
  // If the current shell cache cannot open, readable legacy shell entries
  // remain available for offline navigation/resources and upstream 5xx.
  const openFailureShellName = "taiwan-stock-app-shell-v3";
  const openFailureShell = new FakeCache(openFailureShellName);
  const openFailureShellUrl = "./industry-heatmap.js";
  openFailureShell.entries.set(normalizeKey(openFailureShellUrl),
    new Response("legacy shell resource while current cache is unavailable", { status: 200 }));
  caches.stores.set(openFailureShellName, openFailureShell);
  // Force global cache lookup to reach the preserved legacy entry rather than
  // the current shell's copy of this module.
  shell.entries.delete(normalizeKey(openFailureShellUrl));
  networkOnline = false;
  self.navigator.onLine = false;
  const legacyShellOffline = await dispatchFetch(getRequest(openFailureShellUrl));
  assert.equal(legacyShellOffline.status, 200);
  assert.equal(await legacyShellOffline.text(),
    "legacy shell resource while current cache is unavailable");
  networkOnline = true;
  self.navigator.onLine = true;
  networkResponses.set(normalizeKey(openFailureShellUrl), {
    status: 503,
    body: "upstream shell error"
  });
  const legacyShellServerError = await dispatchFetch(getRequest(openFailureShellUrl));
  assert.equal(legacyShellServerError.status, 200,
    "legacy shell resources should be used when the current cache cannot open and upstream returns 5xx");
  assert.equal(await legacyShellServerError.text(),
    "legacy shell resource while current cache is unavailable");
  caches.failOpen.delete(SHELL_CACHE);

  const partialSnapshotUrl = "data/latest/partial_snapshot.json";
  networkResponses.set(normalizeKey(partialSnapshotUrl), {
    status: 206,
    body: "partial response"
  });
  const partialSnapshot = await dispatchFetch(getRequest(partialSnapshotUrl));
  assert.equal(partialSnapshot.status, 206,
    "a partial network response should be passed through rather than hidden");
  assert.equal(await publicAfterActivate.match(partialSnapshotUrl), undefined,
    "partial responses must never become durable public snapshot cache entries");

  // Cache.match failures are distinct from cache-open/quota errors. They
  // must not reject fetch events or make the app lose an otherwise live response.
  const unreadablePublicUrl = "data/latest/cache_read_failure.json";
  networkResponses.set(normalizeKey(unreadablePublicUrl), {
    status: 200,
    body: "network survives public cache read failure"
  });
  publicAfterActivate.failReads = true;
  const publicReadFailure = await dispatchFetch(getRequest(unreadablePublicUrl));
  assert.equal(publicReadFailure.status, 200);
  assert.equal(await publicReadFailure.text(), "network survives public cache read failure");
  publicAfterActivate.failReads = false;

  const unreadableShellUrl = "./holdings-risk.js";
  networkOnline = false;
  self.navigator.onLine = false;
  shell.failReads = true;
  const shellReadFailure = await dispatchFetch(getRequest(unreadableShellUrl));
  assert.equal(shellReadFailure.status, 503,
    "an unreadable offline shell cache should produce an explicit fallback response, not reject fetch");
  shell.failReads = false;
  networkOnline = true;
  self.navigator.onLine = true;

  // If the dedicated cache cannot be read during activation, do not mistake
  // the error for an empty cache and overwrite a possibly newer snapshot.
  const readFailureCacheName = "taiwan-stock-app-shell-v2";
  const readFailureCache = new FakeCache(readFailureCacheName);
  const readFailureUrl = "data/latest/legacy_read_failure.json";
  readFailureCache.entries.set(normalizeKey(readFailureUrl),
    new Response("legacy snapshot after read failure", { status: 200 }));
  caches.stores.set(readFailureCacheName, readFailureCache);
  publicAfterActivate.failReads = true;
  await dispatchActivate();
  assert.ok(caches.stores.has(readFailureCacheName),
    "activation must retain the old cache when the dedicated cache cannot be read");
  assert.equal(await (await readFailureCache.match(readFailureUrl)).text(),
    "legacy snapshot after read failure");
  publicAfterActivate.failReads = false;
  await dispatchActivate();
  assert.ok(!caches.stores.has(readFailureCacheName));
  assert.equal(await (await publicAfterActivate.match(readFailureUrl)).text(),
    "legacy snapshot after read failure",
    "a subsequent activation should retry and complete the deferred migration");

  // A failed migration must retain the old cache so the only copy of a public
  // snapshot is not destroyed during worker activation.
  const quotaOldShellName = "taiwan-stock-app-shell-v3";
  const quotaOldShell = new FakeCache(quotaOldShellName);
  const quotaLegacyUrl = "data/latest/legacy_quota_snapshot.json";
  quotaOldShell.entries.set(normalizeKey(quotaLegacyUrl),
    new Response("only legacy snapshot copy", { status: 200 }));
  caches.stores.set(quotaOldShellName, quotaOldShell);
  publicAfterActivate.failWrites = true;
  await dispatchActivate();
  assert.ok(caches.stores.has(quotaOldShellName),
    "worker activation must retain an old shell cache when snapshot migration is blocked");
  assert.equal(await (await quotaOldShell.match(quotaLegacyUrl)).text(),
    "only legacy snapshot copy", "a failed migration must keep its original snapshot intact");

  self.navigator.onLine = false;
  networkOnline = false;
  const legacyOffline = await dispatchFetch(getRequest(quotaLegacyUrl));
  assert.equal(legacyOffline.status, 200,
    "offline requests must still read a snapshot retained in an older shell cache");
  assert.equal(legacyOffline.headers.get("X-App-Data-Cache"), "offline");
  assert.equal(await legacyOffline.text(), "only legacy snapshot copy");

  publicAfterActivate.failWrites = false;
  self.navigator.onLine = true;
  networkOnline = true;
  networkResponses.set(normalizeKey(quotaLegacyUrl), {
    status: 503,
    body: "temporary upstream error"
  });
  const legacyAfterServerError = await dispatchFetch(getRequest(quotaLegacyUrl));
  assert.equal(legacyAfterServerError.status, 200,
    "an older cached snapshot should also be available when the network returns 5xx");
  assert.equal(legacyAfterServerError.headers.get("X-App-Data-Cache"), "cached");
  assert.equal(await legacyAfterServerError.text(), "only legacy snapshot copy");
  assert.equal(await quotaOldShell.match(quotaLegacyUrl), undefined,
    "when quota recovers, reading the old snapshot should migrate and retire its legacy copy");

  await dispatchActivate();
  assert.ok(!caches.stores.has(quotaOldShellName),
    "a later successful activation should clean up the obsolete shell cache");
  assert.equal(await (await publicAfterActivate.match(quotaLegacyUrl)).text(),
    "only legacy snapshot copy", "the retained legacy snapshot must migrate after storage recovers");


  // Cache Storage open/enumeration failures must not prevent the new worker
  // from claiming clients. Legacy snapshots remain in old shell caches so
  // fetch-time fallback can still serve them and a later activation can retry.
  const activationOpenFailureName = "taiwan-stock-app-shell-v2";
  const activationOpenFailureCache = new FakeCache(activationOpenFailureName);
  const activationOpenFailureUrl = "data/latest/activation_open_failure.json";
  activationOpenFailureCache.entries.set(normalizeKey(activationOpenFailureUrl),
    new Response("legacy snapshot after public-cache open failure", { status: 200 }));
  caches.stores.set(activationOpenFailureName, activationOpenFailureCache);
  caches.failOpen.add(PUBLIC_CACHE);
  self.claimed = false;
  await dispatchActivate();
  assert.equal(self.claimed, true,
    "a public cache open failure must not prevent the new worker from claiming clients");
  assert.ok(caches.stores.has(activationOpenFailureName),
    "a public cache open failure must leave every old shell cache untouched");
  caches.failOpen.delete(PUBLIC_CACHE);
  await dispatchActivate();
  assert.ok(!caches.stores.has(activationOpenFailureName),
    "a later activation must migrate and retire the preserved old shell cache");
  assert.equal(await (await publicAfterActivate.match(activationOpenFailureUrl)).text(),
    "legacy snapshot after public-cache open failure");

  const activationKeysFailureName = "taiwan-stock-app-shell-v1";
  const activationKeysFailureCache = new FakeCache(activationKeysFailureName);
  const activationKeysFailureUrl = "data/latest/activation_keys_failure.json";
  activationKeysFailureCache.entries.set(normalizeKey(activationKeysFailureUrl),
    new Response("legacy snapshot after cache-key enumeration failure", { status: 200 }));
  caches.stores.set(activationKeysFailureName, activationKeysFailureCache);
  caches.failKeys = 2;
  self.claimed = false;
  await dispatchActivate();
  assert.equal(self.claimed, true,
    "cache-key enumeration failure must not block worker activation");
  assert.ok(caches.stores.has(activationKeysFailureName),
    "failed cache enumeration must preserve every old shell cache");
  assert.equal(await (await activationKeysFailureCache.match(activationKeysFailureUrl)).text(),
    "legacy snapshot after cache-key enumeration failure");
  caches.failKeys = 0;
  await dispatchActivate();
  assert.ok(!caches.stores.has(activationKeysFailureName),
    "the next successful activation must retry migration after enumeration recovers");
  assert.equal(await (await publicAfterActivate.match(activationKeysFailureUrl)).text(),
    "legacy snapshot after cache-key enumeration failure");

  const activationDeleteFailureName = "taiwan-stock-app-shell-v5";
  const activationDeleteFailureCache = new FakeCache(activationDeleteFailureName);
  const activationDeleteFailureUrl = "data/latest/activation_delete_failure.json";
  activationDeleteFailureCache.entries.set(normalizeKey(activationDeleteFailureUrl),
    new Response("legacy snapshot after cache deletion failure", { status: 200 }));
  caches.stores.set(activationDeleteFailureName, activationDeleteFailureCache);
  caches.failDelete.add(activationDeleteFailureName);
  self.claimed = false;
  await dispatchActivate();
  assert.equal(self.claimed, true,
    "obsolete cache deletion failure must not prevent the new worker from claiming clients");
  assert.ok(caches.stores.has(activationDeleteFailureName),
    "failed cleanup must leave the old cache available for a later retry");
  assert.equal(await (await publicAfterActivate.match(activationDeleteFailureUrl)).text(),
    "legacy snapshot after cache deletion failure",
    "the snapshot must be safely migrated before its old cache can be deleted");
  caches.failDelete.delete(activationDeleteFailureName);
  self.claimed = false;
  await dispatchActivate();
  assert.equal(self.claimed, true);
  assert.ok(!caches.stores.has(activationDeleteFailureName),
    "a later activation should retry and finish best-effort cache cleanup");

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
    assert.equal(intercepted, null,
      "private, external, historical, and non-GET requests must not be intercepted: " + request.url);
  }

  console.log("PASS: Service Worker cache migration, quota and Cache Storage read/write failure recovery, legacy fallback, retryable migration, and privacy boundaries");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
