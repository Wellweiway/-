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
