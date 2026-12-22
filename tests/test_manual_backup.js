"use strict";

const assert = require("node:assert/strict");
global.HoldingsManagement = require("../holdings-management.js");
global.PriceAlerts = require("../price-alerts.js");
global.StockScreener = require("../stock-screener.js");
const ManualBackup = require("../manual-backup.js");

const validBackup = {
  v: 1,
  wl: ["2317", "0050"],
  hd: [{ code: "2330", sh: 100, avg: 950.5, memo: "長期持有" }],
  tg: { "2330": { t: 1200, s: 900 } },
  pa: [],
  sc: [],
  syncConflictBackup: null,
  preGoogleLoginBackup: null
};

const exported = ManualBackup.serialize(validBackup);
assert.equal(exported.ok, true);
assert.ok(exported.bytes > 0);
assert.deepEqual(exported.summary, {
  watchlist: 2, holdings: 1, targets: 1, alerts: 0, screeners: 0,
  hasConflictSnapshot: true, hasAccountSnapshot: true
});
const imported = ManualBackup.parse(exported.text);
assert.equal(imported.ok, true);
assert.deepEqual(imported.value, validBackup);
assert.deepEqual(imported.summary, exported.summary);

const unicode = ManualBackup.serialize({
  ...validBackup,
  hd: [{ code: "2330", sh: 1, avg: 1, memo: "繁體中文🙂".repeat(20) }]
});
assert.equal(unicode.ok, true);
assert.equal(unicode.bytes, ManualBackup.utf8ByteLength(unicode.text));
assert.ok(unicode.bytes > unicode.text.length,
  "UTF-8 byte checks must account for multibyte Traditional Chinese and emoji");

const legacyBackup = {
  v: 1, wl: ["2317"], hd: [], tg: {}
};
assert.equal(ManualBackup.validate(legacyBackup).ok, true,
  "older version-1 backups without optional local-only categories remain restorable");
assert.equal(ManualBackup.parse("\uFEFF" + JSON.stringify(legacyBackup)).ok, true,
  "a UTF-8 BOM at the start of a JSON file must be tolerated");
assert.equal(ManualBackup.parse("   ").reason, "備份內容是空白的。");
assert.match(ManualBackup.parse("{broken").reason, /不是有效的 JSON/);
assert.match(ManualBackup.parse(JSON.stringify({ v: 2 })).reason, /不支援這個備份版本/);
assert.match(ManualBackup.parse("[]").reason, /根目錄必須是 JSON 物件/);

for (const invalid of [
  { ...validBackup, pa: [{ broken: true }] },
  { ...validBackup, sc: [{ broken: true }] },
  { ...validBackup, hd: [{ code: "2330", sh: 0, avg: 100 }] },
  { ...validBackup, syncConflictBackup: { savedAt: "bad", local: {}, cloud: {} } }
]) {
  assert.equal(ManualBackup.validate(invalid).ok, false,
    "a bad category must reject the whole archive rather than partially restoring it");
}


const restorePayload = {
  hd: [{ code: "2330", sh: 20, avg: 900 }],
  wl: ["2317", "0050"],
  tg: { "2330": { t: 1200, s: 900 } }
};
const restoreAlertResult = PriceAlerts.createAlert([], {
  id: "pa_restore_1", code: "2330", name: "台積電", market: "上市",
  direction: "above", target: 1100, currentPrice: 1000,
  lastDate: "2026-12-21", createdAt: "2026-12-22T04:30:00.000Z"
});
assert.equal(restoreAlertResult.ok, true);
const restoreCriteria = {
  market: "all", industry: "all", sortBy: "volume",
  maxPe: null, maxPb: null, minEps: null,
  minRevenueGrowth: null, minDividendYield: null, minVolume: null
};
const restorePresetResult = StockScreener.savePreset(
  [], "還原測試條件", restoreCriteria, "sc_restore_1"
);
assert.equal(restorePresetResult.ok, true);
const conflictRecovery = {
  savedAt: "2026-12-22T04:00:00.000Z",
  local: restorePayload,
  cloud: {
    hd: [{ code: "2330", sh: 10, avg: 950 }],
    wl: ["2317"],
    tg: { "2330": { t: 1150, s: 880 } }
  }
};
const accountRecovery = {
  savedAt: "2026-12-22T04:10:00.000Z",
  previousUid: "previous-google-account",
  previousAccountWasAnonymous: false,
  local: restorePayload
};
const completeBackup = {
  v: 1,
  wl: restorePayload.wl,
  hd: restorePayload.hd,
  tg: restorePayload.tg,
  pa: restoreAlertResult.alerts,
  sc: restorePresetResult.presets,
  syncConflictBackup: conflictRecovery,
  preGoogleLoginBackup: accountRecovery
};
const completeRestore = ManualBackup.buildRestoreValues(completeBackup);
const conflictKey = "stockAppState.syncConflictBackup.v1";
const accountKey = "stockAppState.preGoogleLoginBackup.v1";
assert.deepEqual(Object.keys(completeRestore), [
  "wl", "hd", "tg", "pa", "sc", conflictKey, accountKey
], "a complete archive must map every supported local and recovery category to its storage key");
assert.throws(() => ManualBackup.buildRestoreValues({ ...completeBackup, pa: [{ broken: true }] }),
  /價格提醒資料格式不正確/,
  "the restore-value builder must validate all categories before producing any storage mutation");
assert.throws(() => ManualBackup.buildRestoreValues({ ...completeBackup, preGoogleLoginBackup: { broken: true } }),
  /帳號快照資料格式不正確/,
  "the restore-value builder must reject malformed recovery snapshots before writing");

class BackupRestoreStorage {
  constructor(values) { this.values = new Map(Object.entries(values)); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(String(key), String(value)); }
  removeItem(key) { this.values.delete(String(key)); }
}
const previousPayload = {
  hd: [{ code: "2454", sh: 5, avg: 100 }],
  wl: ["2454"],
  tg: { "2454": { t: 130, s: 100 } }
};
const previousAlertResult = PriceAlerts.createAlert([], {
  id: "pa_previous_1", code: "2454", name: "聯發科", market: "上市",
  direction: "above", target: 120, currentPrice: 100,
  lastDate: "2026-12-21", createdAt: "2026-12-22T04:20:00.000Z"
});
assert.equal(previousAlertResult.ok, true);
const previousPresetResult = StockScreener.savePreset(
  [], "原有條件", restoreCriteria, "sc_previous_1"
);
assert.equal(previousPresetResult.ok, true);
const previousConflict = {
  savedAt: "2026-12-21T04:00:00.000Z",
  local: previousPayload,
  cloud: previousPayload
};
const previousAccount = {
  savedAt: "2026-12-21T04:10:00.000Z",
  previousUid: "older-google-account",
  previousAccountWasAnonymous: false,
  local: previousPayload
};
const originalStorageValues = {
  hd: JSON.stringify(previousPayload.hd),
  wl: JSON.stringify(previousPayload.wl),
  tg: JSON.stringify(previousPayload.tg),
  pa: JSON.stringify(previousAlertResult.alerts),
  sc: JSON.stringify(previousPresetResult.presets),
  [conflictKey]: JSON.stringify(previousConflict),
  [accountKey]: JSON.stringify(previousAccount)
};
const restoreKeys = Object.keys(completeRestore);
const rawSnapshot = storage => Object.fromEntries(
  restoreKeys.map(key => [key, storage.getItem(key)])
);

const fullRestoreStorage = new BackupRestoreStorage(originalStorageValues);
const fullRestoreResult = HoldingsManagement.writeStorageAtomically(
  fullRestoreStorage, completeRestore, rawSnapshot(fullRestoreStorage)
);
assert.equal(fullRestoreResult.ok, true,
  "all seven backup categories must restore in one atomic operation");
for (const key of restoreKeys) {
  assert.deepEqual(JSON.parse(fullRestoreStorage.getItem(key)), completeRestore[key],
    "the restored local value must match the archive for " + key);
}
const portfolioCache = { hd: "old-hd", wl: "old-wl", tg: "old-tg" };
const listCache = { pa: "old-pa", sc: "old-sc" };
const cacheRefresh = HoldingsManagement.refreshStorageWriteSnapshots(
  completeRestore, portfolioCache, listCache
);
assert.equal(cacheRefresh.ok, true);
for (const key of ["hd", "wl", "tg"]) {
  assert.equal(portfolioCache[key], JSON.stringify(completeRestore[key]));
}
for (const key of ["pa", "sc"]) {
  assert.equal(listCache[key], JSON.stringify(completeRestore[key]));
}
assert.deepEqual(cacheRefresh.updatedKeys, ["wl", "hd", "tg", "pa", "sc"],
  "all five editable categories must refresh their in-memory write guards after restore");

const rollbackStorage = new BackupRestoreStorage(originalStorageValues);
const rollbackSetItem = rollbackStorage.setItem.bind(rollbackStorage);
rollbackStorage.setItem = (key, value) => {
  if (key === accountKey) throw new Error("simulated quota failure at final recovery key");
  rollbackSetItem(key, value);
};
const rollbackResult = HoldingsManagement.writeStorageAtomically(
  rollbackStorage, completeRestore, rawSnapshot(rollbackStorage)
);
assert.equal(rollbackResult.ok, false);
assert.equal(rollbackResult.rollbackFailed, false);
for (const key of restoreKeys) {
  assert.equal(rollbackStorage.getItem(key), originalStorageValues[key],
    "a late write failure must roll back every earlier category: " + key);
}

const concurrentStorage = new BackupRestoreStorage(originalStorageValues);
const concurrentSetItem = concurrentStorage.setItem.bind(concurrentStorage);
concurrentStorage.setItem = (key, value) => {
  if (key === accountKey) throw new Error("simulated final write failure");
  concurrentSetItem(key, value);
  if (key === "pa") concurrentStorage.values.set("pa", JSON.stringify([]));
};
const concurrentResult = HoldingsManagement.writeStorageAtomically(
  concurrentStorage, completeRestore, rawSnapshot(concurrentStorage)
);
assert.equal(concurrentResult.ok, false);
assert.equal(concurrentResult.concurrentChange, true,
  "restore rollback must detect a newer cross-tab edit in an optional local category");
assert.equal(concurrentResult.rollbackFailed, false);
assert.equal(concurrentStorage.getItem("pa"), JSON.stringify([]),
  "rollback must preserve the other tab's newer price-alert list");
for (const key of restoreKeys.filter(key => key !== "pa")) {
  assert.equal(concurrentStorage.getItem(key), originalStorageValues[key],
    "other keys must return to their prior state without overwriting the newer pa value: " + key);
}


const clearedBackup = {
  v: 1, wl: [], hd: [], tg: {}, pa: [], sc: [],
  syncConflictBackup: null,
  preGoogleLoginBackup: null
};
const clearedValues = ManualBackup.buildRestoreValues(clearedBackup);
assert.deepEqual(Object.keys(clearedValues), [
  "wl", "hd", "tg", "pa", "sc", conflictKey, accountKey
], "an explicit clear archive must include every category that it intends to clear");
const clearedStorage = new BackupRestoreStorage(originalStorageValues);
const clearedResult = HoldingsManagement.writeStorageAtomically(
  clearedStorage, clearedValues, rawSnapshot(clearedStorage)
);
assert.equal(clearedResult.ok, true);
for (const key of ["hd", "wl", "tg", "pa", "sc"]) {
  assert.deepEqual(JSON.parse(clearedStorage.getItem(key)), clearedValues[key],
    "explicit empty arrays/maps must clear the matching storage category: " + key);
}
assert.equal(JSON.parse(clearedStorage.getItem(conflictKey)), null,
  "an explicit null conflict snapshot must clear the previous local recovery snapshot");
assert.equal(JSON.parse(clearedStorage.getItem(accountKey)), null,
  "an explicit null account-switch snapshot must clear the previous local recovery snapshot");
const clearedCacheRefresh = HoldingsManagement.refreshStorageWriteSnapshots(
  clearedValues, { hd: "old", wl: "old", tg: "old" }, { pa: "old", sc: "old" }
);
assert.equal(clearedCacheRefresh.ok, true);
assert.deepEqual(clearedCacheRefresh.updatedKeys, ["wl", "hd", "tg", "pa", "sc"],
  "empty editable categories must refresh all in-memory stale-write guards");

const legacyRestoreValues = ManualBackup.buildRestoreValues(legacyBackup);
assert.deepEqual(Object.keys(legacyRestoreValues), ["wl", "hd", "tg"],
  "legacy v1 archives must not synthesize absent optional categories");
const legacyStorage = new BackupRestoreStorage(originalStorageValues);
const legacyOptionalBefore = Object.fromEntries(
  ["pa", "sc", conflictKey, accountKey].map(key => [key, legacyStorage.getItem(key)])
);
const legacyResult = HoldingsManagement.writeStorageAtomically(
  legacyStorage, legacyRestoreValues, {
    wl: legacyStorage.getItem("wl"),
    hd: legacyStorage.getItem("hd"),
    tg: legacyStorage.getItem("tg")
  }
);
assert.equal(legacyResult.ok, true);
for (const key of Object.keys(legacyOptionalBefore)) {
  assert.equal(legacyStorage.getItem(key), legacyOptionalBefore[key],
    "an older backup without " + key + " must preserve this device's existing value");
}

const tooLarge = " ".repeat(ManualBackup.MAX_BYTES + 1);
assert.match(ManualBackup.parse(tooLarge).reason, /超過 5 MiB/);
const oversizedRecord = {
  v: 1, wl: [], hd: [{ code: "2330", sh: 1, avg: 1, memo: "x".repeat(ManualBackup.MAX_BYTES) }], tg: {}
};
assert.match(ManualBackup.serialize(oversizedRecord).reason, /超過 5 MiB/);

const circular = { ...validBackup };
circular.hd = [{ code: "2330", sh: 1, avg: 1 }];
circular.hd[0].self = circular;
assert.match(ManualBackup.serialize(circular).reason, /無法安全轉換成 JSON/);


const importGuard = ManualBackup.createImportGuard();
const firstImport = importGuard.begin();
assert.equal(importGuard.hasPending(), true);
const secondImport = importGuard.begin();
assert.equal(importGuard.isCurrent(firstImport), false,
  "a later file selection must invalidate an earlier asynchronous read");
assert.equal(importGuard.finish(firstImport), false,
  "a stale file read must not write into the backup textbox");
assert.equal(importGuard.isCurrent(secondImport), true);
assert.equal(importGuard.finish(secondImport), true);
assert.equal(importGuard.hasPending(), false);
const cancelledImport = importGuard.begin();
importGuard.cancel();
assert.equal(importGuard.isCurrent(cancelledImport), false,
  "manual text editing or an export action must cancel a pending file read");
assert.equal(importGuard.finish(cancelledImport), false);
const latestImport = importGuard.begin();
assert.equal(importGuard.finish(latestImport), true,
  "the most recent valid import must still be allowed to complete");

const indexHtml = require("node:fs").readFileSync("index.html", "utf8");
const atomicRestorePosition = indexHtml.indexOf("HoldingsManagement.writeStorageAtomically(localStorage,values,storageSnapshot.value)");
const sharedSnapshotRefreshPosition = indexHtml.indexOf("window.refreshAppStorageWriteSnapshots=function(values)");
const snapshotRefreshPosition = indexHtml.indexOf("window.refreshAppStorageWriteSnapshots(values)", atomicRestorePosition);
const syncEventPosition = indexHtml.indexOf("window.dispatchEvent(new Event('app-local-sync-data-changed'))", atomicRestorePosition);
assert.ok(indexHtml.includes("values=ManualBackup.buildRestoreValues(o)"),
  "the restore UI must use the validated, directly tested key mapper");
assert.ok(sharedSnapshotRefreshPosition >= 0 &&
  atomicRestorePosition >= 0 && snapshotRefreshPosition > atomicRestorePosition &&
  syncEventPosition > snapshotRefreshPosition,
  "successful local restore must refresh the in-memory compare-before-write snapshots before notifying sync listeners");
for (const marker of [
  "const backupFileImportGuard=ManualBackup.createImportGuard()",
  "const importToken=backupFileImportGuard.begin()",
  "if(!backupFileImportGuard.isCurrent(importToken))return",
  "if(!backupFileImportGuard.finish(importToken))return",
  "$('bt').value=''",
  "$('bt').oninput=()=>cancelPendingBackupFileImport"
]) {
  assert.ok(indexHtml.includes(marker), "backup import UI must include: " + marker);
}
assert.match(indexHtml, /if\(!backupFileImportGuard\.finish\(importToken\)\)return;\s*\$\('bt'\)\.value='';\s*backupStatus\('匯入失敗/,
  "a failed replacement file must clear previous backup text to prevent accidental restore of stale content");

const firebaseSyncSource = require("node:fs").readFileSync("firebase-sync.js", "utf8");
assert.ok(firebaseSyncSource.includes("window.refreshAppStorageWriteSnapshots(payload)"),
  "cloud payload application must refresh local compare-before-write snapshots");
console.log("PASS: manual backup JSON validation, UTF-8 size limits, legacy compatibility, BOM handling, optional categories, malformed-file rejection, and stale async import protection");
