"use strict";
const assert = require("node:assert/strict");
const HoldingsManagement = require("../holdings-management.js");
const { updateHolding, removeHolding, writeStorageAtomically } = HoldingsManagement;


const portfolioWriteSnapshots = {
  hd: '"old-holdings"',
  wl: '"old-watchlist"',
  tg: '"old-targets"'
};
const listWriteSnapshots = { pa: '"old-alerts"', sc: '"old-screeners"' };
const restoredWriteValues = {
  hd: [{ code: "2330", sh: 20, avg: 900 }],
  wl: ["2317"],
  tg: { "2330": { t: 1200, s: 900 } },
  pa: [{ id: "alert-1", code: "2330", above: 1100 }],
  sc: [],
  "stockAppState.syncConflictBackup.v1": null
};
const refreshedWriteSnapshots = HoldingsManagement.refreshStorageWriteSnapshots(
  restoredWriteValues, portfolioWriteSnapshots, listWriteSnapshots
);
assert.equal(refreshedWriteSnapshots.ok, true);
assert.deepEqual(refreshedWriteSnapshots.updatedKeys, ["hd", "wl", "tg", "pa", "sc"]);
for (const key of ["hd", "wl", "tg"]) {
  assert.equal(portfolioWriteSnapshots[key], JSON.stringify(restoredWriteValues[key]),
    "a successful backup restore must refresh the in-memory compare-before-write snapshot for " + key);
}
for (const key of ["pa", "sc"]) {
  assert.equal(listWriteSnapshots[key], JSON.stringify(restoredWriteValues[key]),
    "a successful backup restore must refresh the list snapshot for " + key);
}
const unchangedPortfolioSnapshots = { ...portfolioWriteSnapshots };
const unchangedListSnapshots = { ...listWriteSnapshots };
const malformedCacheRefresh = HoldingsManagement.refreshStorageWriteSnapshots({
  hd: [{ code: "2330", sh: 30, avg: 800 }],
  pa: (() => { const circular = []; circular.push(circular); return circular; })()
}, portfolioWriteSnapshots, listWriteSnapshots);
assert.equal(malformedCacheRefresh.ok, false,
  "unserializable cache input must be rejected");
assert.deepEqual(portfolioWriteSnapshots, unchangedPortfolioSnapshots,
  "cache refresh must be all-or-nothing across portfolio snapshot updates");
assert.deepEqual(listWriteSnapshots, unchangedListSnapshots,
  "a failed portfolio/list refresh must not partially update either cache");

const original = [
  { code: "2330", sh: 100, avg: 900, note: "keep" },
  { code: "0050", sh: 1000, avg: 150 }
];
assert.equal(HoldingsManagement.isPortfolioStorageKey("hd"), true);
assert.equal(HoldingsManagement.isPortfolioStorageKey("wl"), true);
assert.equal(HoldingsManagement.isPortfolioStorageKey("tg"), true);
assert.equal(HoldingsManagement.isPortfolioStorageKey("pa"), false);
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", [
  { code: "2330", sh: 100, avg: 900 }
]), true);
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", [
  { code: "2330", sh: Number.MAX_SAFE_INTEGER + 1, avg: 900 }
]), false);
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", [
  { code: "2330", sh: "1,000", avg: "950.50" }
]), true, "valid grouped legacy numbers must share the same parser as market and risk modules");
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", [
  { code: "2330", sh: "1,00", avg: 950 }
]), false, "malformed grouping must never pass portfolio storage validation");
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", [
  { code: "2330", sh: [100], avg: 950 }
]), false, "array-valued holdings must never pass portfolio storage validation");
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", null), false);
const sparseHoldings = new Array(1);
const sparseWatchlist = new Array(1);
assert.equal(HoldingsManagement.validPortfolioStorageValue("hd", sparseHoldings), false,
  "sparse holding arrays must not pass Array.every by skipping missing slots");
assert.equal(HoldingsManagement.validPortfolioStorageValue("wl", sparseWatchlist), false,
  "sparse watchlists must not pass validation");
assert.equal(HoldingsManagement.validPortfolioStorageValue("wl", ["2317", "0050"]), true);
assert.equal(HoldingsManagement.validPortfolioStorageValue("wl", ["2317", "invalid code"]), false);
assert.equal(HoldingsManagement.validPortfolioStorageValue("tg", {
  "2330": { t: 1200, s: 900 }
}), true);
assert.equal(HoldingsManagement.validPortfolioStorageValue("tg", {
  "2330": { t: 900, s: 1000 }
}), false);
assert.equal(HoldingsManagement.validPortfolioStorageValue("pa", { legacy: true }), true,
  "non-portfolio keys retain their existing storage behavior");

const groupedEdit = updateHolding(original, 0, "1,000", "950.5");
assert.equal(groupedEdit.ok, true,
  "a correctly grouped copied quantity must be parsed without changing its magnitude");
assert.equal(groupedEdit.holdings[0].sh, 1000);
assert.equal(updateHolding(original, 0, "1,00", "950").ok, false,
  "a malformed grouped quantity must be rejected");
const changed = updateHolding(original, 0, "200", "950.5");
assert.equal(changed.ok, true);
assert.deepEqual(changed.holdings[0], { code: "2330", sh: 200, avg: 950.5, note: "keep" });
assert.deepEqual(changed.holdings[1], original[1]);
assert.deepEqual(original[0], { code: "2330", sh: 100, avg: 900, note: "keep" });

for (const [index, shares, average, reason] of [
  [3, 10, 100, /找不到/],
  [0, 0, 100, /股數/],
  [0, 1.5, 100, /股數/],
  [0, true, 100, /股數/],
  [0, Number.MAX_SAFE_INTEGER + 1, 100, /股數/],
  [0, 10, 0, /均價/],
  [0, 10, "abc", /均價/],
  [0, 10, true, /均價/],
  [0, 10, "0x10", /均價/]
]) {
  const result = updateHolding(original, index, shares, average);
  assert.equal(result.ok, false);
  assert.match(result.reason, reason);
}
assert.equal(updateHolding(null, 0, 1, 1).ok, false);

const removed = removeHolding(original, 0);
assert.equal(removed.ok, true);
assert.deepEqual(removed.holdings, [original[1]]);
assert.equal(original.length, 2);
assert.equal(removeHolding(original, 9).ok, false);
assert.equal(removeHolding(null, 0).ok, false);

class FakeStorage {
  constructor(values = {}) { this.values = new Map(Object.entries(values)); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(String(key), String(value)); }
  removeItem(key) { this.values.delete(String(key)); }
}

const coreWriteRecord = [{ code: "2330", sh: 100, avg: 900 }];
const corruptJsonPortfolioStorage = new FakeStorage({ hd: "{broken-json" });
const blockedCorruptWrite = HoldingsManagement.writePortfolioStorageValue(
  corruptJsonPortfolioStorage, "hd", coreWriteRecord
);
assert.equal(blockedCorruptWrite.ok, false);
assert.equal(blockedCorruptWrite.code, "portfolio/existing-json-invalid");
assert.equal(corruptJsonPortfolioStorage.getItem("hd"), "{broken-json",
  "a write must not replace malformed existing portfolio JSON with a fresh array");

const corruptShapePortfolioStorage = new FakeStorage({ wl: "null" });
const blockedWrongShapeWrite = HoldingsManagement.writePortfolioStorageValue(
  corruptShapePortfolioStorage, "wl", ["2317"]
);
assert.equal(blockedWrongShapeWrite.ok, false);
assert.equal(blockedWrongShapeWrite.code, "portfolio/existing-value-invalid");
assert.equal(corruptShapePortfolioStorage.getItem("wl"), "null",
  "a write must not replace an existing core key with the wrong JSON type");

const invalidNewPortfolioStorage = new FakeStorage({ tg: "{}" });
const blockedInvalidNewValue = HoldingsManagement.writePortfolioStorageValue(
  invalidNewPortfolioStorage, "tg", { "2330": { t: 900, s: 1000 } }
);
assert.equal(blockedInvalidNewValue.ok, false);
assert.equal(blockedInvalidNewValue.code, "portfolio/invalid-new-value");
assert.equal(invalidNewPortfolioStorage.getItem("tg"), "{}");

const validPortfolioStorage = new FakeStorage({ hd: JSON.stringify(coreWriteRecord) });
const validPortfolioWrite = HoldingsManagement.writePortfolioStorageValue(
  validPortfolioStorage, "hd", [{ code: "2330", sh: 200, avg: 950 }]
);
assert.equal(validPortfolioWrite.ok, true);
assert.deepEqual(JSON.parse(validPortfolioStorage.getItem("hd")), [
  { code: "2330", sh: 200, avg: 950 }
]);

const unreadablePortfolioStorage = new FakeStorage({ hd: JSON.stringify(coreWriteRecord) });
unreadablePortfolioStorage.getItem = () => { throw new Error("simulated read permission failure"); };
assert.equal(HoldingsManagement.writePortfolioStorageValue(
  unreadablePortfolioStorage, "hd", [{ code: "2330", sh: 300, avg: 925 }]
).code, "portfolio/storage-read-failed");
assert.deepEqual(unreadablePortfolioStorage.values.get("hd"), JSON.stringify(coreWriteRecord),
  "storage read failures must block the write and retain the prior bytes");


const failedCoreWriteStorage = new FakeStorage({ hd: JSON.stringify(coreWriteRecord) });
failedCoreWriteStorage.setItem = () => { throw new Error("simulated quota exhaustion"); };
const failedCoreWrite = HoldingsManagement.writePortfolioStorageValue(
  failedCoreWriteStorage, "hd", [{ code: "2330", sh: 400, avg: 940 }]
);
assert.equal(failedCoreWrite.ok, false);
assert.equal(failedCoreWrite.code, "portfolio/storage-write-failed");
assert.equal(failedCoreWriteStorage.values.get("hd"), JSON.stringify(coreWriteRecord),
  "a failed single-key core write must preserve the previous serialized value");

const freshCoreStorage = new FakeStorage({ hd: JSON.stringify(coreWriteRecord) });
const expectedCoreRaw = freshCoreStorage.getItem("hd");
freshCoreStorage.setItem("hd", JSON.stringify([{ code: "2330", sh: 150, avg: 910 }]));
const staleCoreWrite = HoldingsManagement.writePortfolioStorageValue(
  freshCoreStorage, "hd", [{ code: "2330", sh: 300, avg: 925 }], expectedCoreRaw
);
assert.equal(staleCoreWrite.ok, false);
assert.equal(staleCoreWrite.code, "portfolio/concurrent-change");
assert.deepEqual(JSON.parse(freshCoreStorage.getItem("hd")), [
  { code: "2330", sh: 150, avg: 910 }
], "a tab with an old read snapshot must not overwrite a newer valid portfolio value");

const firstUseCoreStorage = new FakeStorage();
const firstUseCoreWrite = HoldingsManagement.writePortfolioStorageValue(
  firstUseCoreStorage, "hd", coreWriteRecord
);
assert.equal(firstUseCoreWrite.ok, true,
  "a first-use portfolio write without a prior read must still be allowed after validating current storage");
assert.deepEqual(JSON.parse(firstUseCoreStorage.getItem("hd")), coreWriteRecord);

const firstUseCoreRaceStorage = new FakeStorage();
const absentCoreSnapshot = firstUseCoreRaceStorage.getItem("hd");
firstUseCoreRaceStorage.setItem("hd", JSON.stringify([{ code: "2330", sh: 150, avg: 910 }]));
const staleFirstCoreWrite = HoldingsManagement.writePortfolioStorageValue(
  firstUseCoreRaceStorage, "hd", [{ code: "2330", sh: 300, avg: 925 }], absentCoreSnapshot
);
assert.equal(staleFirstCoreWrite.ok, false);
assert.equal(staleFirstCoreWrite.code, "portfolio/concurrent-change");
assert.deepEqual(JSON.parse(firstUseCoreRaceStorage.getItem("hd")), [
  { code: "2330", sh: 150, avg: 910 }
], "a captured empty snapshot must not overwrite a value another tab created");

const validList = value => Array.isArray(value) &&
  value.every(item => typeof item === "string" && item.length > 0);
const validListStorage = new FakeStorage({ pa: JSON.stringify(["pa_old"]) });
const expectedListRaw = validListStorage.getItem("pa");
const validListWrite = HoldingsManagement.writeValidatedListStorageValue(
  validListStorage, "pa", ["pa_old", "pa_new"], validList, expectedListRaw
);
assert.equal(validListWrite.ok, true);
assert.deepEqual(JSON.parse(validListStorage.getItem("pa")), ["pa_old", "pa_new"]);

const firstUseListStorage = new FakeStorage();
const firstUseListWrite = HoldingsManagement.writeValidatedListStorageValue(
  firstUseListStorage, "pa", ["pa_first"], validList
);
assert.equal(firstUseListWrite.ok, true,
  "a first-use alert list write without a prior read must still be allowed");
assert.deepEqual(JSON.parse(firstUseListStorage.getItem("pa")), ["pa_first"]);

const firstUseListRaceStorage = new FakeStorage();
const absentListSnapshot = firstUseListRaceStorage.getItem("sc");
firstUseListRaceStorage.setItem("sc", JSON.stringify(["sc_created_elsewhere"]));
const staleFirstListWrite = HoldingsManagement.writeValidatedListStorageValue(
  firstUseListRaceStorage, "sc", ["sc_local"], validList, absentListSnapshot
);
assert.equal(staleFirstListWrite.ok, false);
assert.equal(staleFirstListWrite.code, "list/concurrent-change");
assert.deepEqual(JSON.parse(firstUseListRaceStorage.getItem("sc")), ["sc_created_elsewhere"],
  "an empty saved-preset snapshot must not overwrite a list created by another tab");

const corruptListJsonStorage = new FakeStorage({ pa: "{broken-json" });
const blockedCorruptList = HoldingsManagement.writeValidatedListStorageValue(
  corruptListJsonStorage, "pa", ["pa_new"], validList, "{broken-json"
);
assert.equal(blockedCorruptList.ok, false);
assert.equal(blockedCorruptList.code, "list/existing-json-invalid");
assert.equal(corruptListJsonStorage.getItem("pa"), "{broken-json",
  "a new alert list must not overwrite malformed existing JSON");

const corruptListShapeStorage = new FakeStorage({ sc: "null" });
const blockedCorruptListShape = HoldingsManagement.writeValidatedListStorageValue(
  corruptListShapeStorage, "sc", [], validList, "null"
);
assert.equal(blockedCorruptListShape.ok, false);
assert.equal(blockedCorruptListShape.code, "list/existing-value-invalid");
assert.equal(corruptListShapeStorage.getItem("sc"), "null",
  "an invalid existing preset list must be preserved byte-for-byte");

const invalidListWrite = HoldingsManagement.writeValidatedListStorageValue(
  new FakeStorage({ pa: "[]" }), "pa", "not-a-list", validList, "[]"
);
assert.equal(invalidListWrite.ok, false);
assert.equal(invalidListWrite.code, "list/invalid-new-value");

const failedListWriteStorage = new FakeStorage({ pa: JSON.stringify(["pa_existing"]) });
failedListWriteStorage.setItem = () => { throw new Error("simulated quota exhaustion"); };
const failedListWrite = HoldingsManagement.writeValidatedListStorageValue(
  failedListWriteStorage, "pa", ["pa_existing", "pa_new"], validList,
  JSON.stringify(["pa_existing"])
);
assert.equal(failedListWrite.ok, false);
assert.equal(failedListWrite.code, "list/storage-write-failed");
assert.equal(failedListWriteStorage.values.get("pa"), JSON.stringify(["pa_existing"]),
  "a failed single-key list write must preserve the previous serialized value");

const concurrentListStorage = new FakeStorage({ sc: JSON.stringify(["old"]) });
const expectedListSnapshot = concurrentListStorage.getItem("sc");
concurrentListStorage.setItem("sc", JSON.stringify(["new-from-other-tab"]));
const staleListWrite = HoldingsManagement.writeValidatedListStorageValue(
  concurrentListStorage, "sc", ["old", "new"], validList, expectedListSnapshot
);
assert.equal(staleListWrite.ok, false);
assert.equal(staleListWrite.code, "list/concurrent-change");
assert.deepEqual(JSON.parse(concurrentListStorage.getItem("sc")), ["new-from-other-tab"],
  "a stale tab must not replace a newer valid alert or preset list");

const unreadableListStorage = new FakeStorage({ pa: "[]" });
unreadableListStorage.getItem = () => { throw new Error("simulated list read failure"); };
assert.equal(HoldingsManagement.writeValidatedListStorageValue(
  unreadableListStorage, "pa", ["pa_new"], validList, "[]"
).code, "list/storage-read-failed");
assert.equal(unreadableListStorage.values.get("pa"), "[]",
  "a list storage read failure must preserve original bytes");

const validLocalStorage = new FakeStorage({
  hd: JSON.stringify([{ code: "2330", sh: 100, avg: 900 }]),
  wl: JSON.stringify(["2317"]),
  tg: JSON.stringify({ "2330": { t: 1200, s: 900 } })
});
assert.deepEqual(HoldingsManagement.readSyncPayloadFromStorage(validLocalStorage), {
  ok: true,
  value: {
    hd: [{ code: "2330", sh: 100, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1200, s: 900 } }
  }
});
assert.deepEqual(HoldingsManagement.readSyncPayloadFromStorage(new FakeStorage()), {
  ok: true, value: { hd: [], wl: [], tg: {} }
}, "missing core keys are valid for a first-use device");
for (const malformed of [
  { hd: "{broken", wl: "[]", tg: "{}" },
  { hd: "null", wl: "[]", tg: "{}" },
  { hd: "{}", wl: "[]", tg: "{}" },
  { hd: "[]", wl: "null", tg: "{}" },
  { hd: "[]", wl: "[]", tg: "[]" },
  { hd: JSON.stringify([{ code: "2330", sh: Number.MAX_SAFE_INTEGER + 1, avg: 900 }]), wl: "[]", tg: "{}" },
  { hd: JSON.stringify([{ code: "2330", sh: "100", avg: 900 }]), wl: "[]", tg: "{}" },
  { hd: "[]", wl: "[]", tg: JSON.stringify({ "2330": { t: 900, s: 1000 } }) }
]) {
  const result = HoldingsManagement.readSyncPayloadFromStorage(new FakeStorage(malformed));
  assert.equal(result.ok, false, "corrupt or non-canonical portfolio storage must fail closed");
  assert.ok(result.reason);
}
const inaccessibleStorage = new FakeStorage();
inaccessibleStorage.getItem = () => { throw new Error("simulated storage permission failure"); };
assert.equal(HoldingsManagement.readSyncPayloadFromStorage(inaccessibleStorage).ok, false,
  "storage access errors must block backup export rather than generating empty backup data");

const oldState = {
  hd: JSON.stringify([{ code: "2330", sh: 100, avg: 900 }]),
  wl: JSON.stringify(["2317"]),
  tg: JSON.stringify({ "2330": { t: 1000, s: 900 } })
};
const nextState = {
  hd: [{ code: "2330", sh: 200, avg: 950 }],
  wl: ["2454"],
  tg: { "2330": { t: 1200, s: 1050 } }
};
const failingStorage = new FakeStorage(oldState);
const originalSetItem = failingStorage.setItem.bind(failingStorage);
failingStorage.setItem = (key, value) => {
  if (key === "wl") throw new Error("simulated quota failure");
  originalSetItem(key, value);
};
const failedRestore = writeStorageAtomically(failingStorage, nextState);
assert.equal(failedRestore.ok, false);
assert.equal(failedRestore.rollbackFailed, false);
assert.deepEqual(Object.fromEntries(failingStorage.values), oldState,
  "a failed multi-key restore must leave all original keys untouched");

// Another tab can update a later key after the initial snapshot read.
// The restore must detect that update before writing the key.
const interleavedLaterKeyStorage = new FakeStorage(oldState);
const interleavedSetItem = interleavedLaterKeyStorage.setItem.bind(interleavedLaterKeyStorage);
let changedLaterKey = false;
interleavedLaterKeyStorage.setItem = (key, value) => {
  interleavedSetItem(key, value);
  if (key === "hd" && !changedLaterKey) {
    changedLaterKey = true;
    interleavedLaterKeyStorage.values.set("wl", JSON.stringify(["2603"]));
  }
};
const interleavedLaterKeyResult = writeStorageAtomically(
  interleavedLaterKeyStorage, nextState, {
    hd: oldState.hd, wl: oldState.wl, tg: oldState.tg
  }
);
assert.equal(interleavedLaterKeyResult.ok, false);
assert.equal(interleavedLaterKeyResult.concurrentChange, true);
assert.equal(interleavedLaterKeyResult.rollbackFailed, false);
assert.equal(interleavedLaterKeyStorage.getItem("hd"), oldState.hd);
assert.deepEqual(JSON.parse(interleavedLaterKeyStorage.getItem("wl")), ["2603"],
  "a later key changed by another tab must not be overwritten");

// If a tab edits a key already written by the restore, rollback must preserve
// that newer edit rather than writing the older pre-restore snapshot over it.
const interleavedWrittenKeyStorage = new FakeStorage(oldState);
const interleavedWrittenSet = interleavedWrittenKeyStorage.setItem.bind(interleavedWrittenKeyStorage);
let changedWrittenKey = false;
interleavedWrittenKeyStorage.setItem = (key, value) => {
  if (key === "wl") throw new Error("simulated later write failure");
  interleavedWrittenSet(key, value);
  if (key === "hd" && !changedWrittenKey) {
    changedWrittenKey = true;
    interleavedWrittenKeyStorage.values.set(
      "hd", JSON.stringify([{ code: "2330", sh: 350, avg: 920 }])
    );
  }
};
const interleavedWrittenKeyResult = writeStorageAtomically(
  interleavedWrittenKeyStorage, nextState
);
assert.equal(interleavedWrittenKeyResult.ok, false);
assert.equal(interleavedWrittenKeyResult.concurrentChange, true);
assert.equal(interleavedWrittenKeyResult.rollbackFailed, false);
assert.deepEqual(JSON.parse(interleavedWrittenKeyStorage.getItem("hd")), [
  { code: "2330", sh: 350, avg: 920 }
], "rollback must preserve a newer cross-tab value");
assert.equal(interleavedWrittenKeyStorage.getItem("wl"), oldState.wl);

// Prepare all JSON before writing anything, so an unserializable object cannot
// leave the first few keys changed while a later key fails serialization.

const lateInterleavedWrittenKeyStorage = new FakeStorage(oldState);
const lateInterleavedSetItem = lateInterleavedWrittenKeyStorage.setItem.bind(lateInterleavedWrittenKeyStorage);
let changedEarlierKeyAfterLastWrite = false;
lateInterleavedWrittenKeyStorage.setItem = (key, value) => {
  lateInterleavedSetItem(key, value);
  if (key === "tg" && !changedEarlierKeyAfterLastWrite) {
    changedEarlierKeyAfterLastWrite = true;
    lateInterleavedWrittenKeyStorage.values.set(
      "hd", JSON.stringify([{ code: "2330", sh: 450, avg: 915 }])
    );
  }
};
const lateInterleavedWrittenKeyResult = writeStorageAtomically(
  lateInterleavedWrittenKeyStorage, nextState
);
assert.equal(lateInterleavedWrittenKeyResult.ok, false,
  "the all-key verification must reject a cross-tab update to an earlier key after the final write");
assert.equal(lateInterleavedWrittenKeyResult.concurrentChange, true);
assert.equal(lateInterleavedWrittenKeyResult.rollbackFailed, false);
assert.deepEqual(JSON.parse(lateInterleavedWrittenKeyStorage.getItem("hd")), [
  { code: "2330", sh: 450, avg: 915 }
], "the final verification rollback must preserve the other tab's newer holding value");
assert.equal(lateInterleavedWrittenKeyStorage.getItem("wl"), oldState.wl,
  "the final verification rollback must restore other keys from the interrupted backup operation");
assert.equal(lateInterleavedWrittenKeyStorage.getItem("tg"), oldState.tg,
  "the final verification rollback must restore the final key instead of leaving a mixed snapshot");

const circularRestore = { hd: [], wl: [], tg: {} };
circularRestore.hd.push({ code: "2330", sh: 1, avg: 1, self: circularRestore });
const circularRestoreStorage = new FakeStorage(oldState);
const circularRestoreResult = writeStorageAtomically(circularRestoreStorage, circularRestore);
assert.equal(circularRestoreResult.ok, false);
assert.deepEqual(Object.fromEntries(circularRestoreStorage.values), oldState,
  "an unserializable restore must fail before changing any original key");

const staleRestoreStorage = new FakeStorage(oldState);
const restoreConfirmationSnapshot = {
  hd: staleRestoreStorage.getItem("hd"),
  wl: staleRestoreStorage.getItem("wl"),
  tg: staleRestoreStorage.getItem("tg")
};
staleRestoreStorage.setItem("hd", JSON.stringify([{ code: "2330", sh: 350, avg: 920 }]));
const beforeStaleRestore = Object.fromEntries(staleRestoreStorage.values);
const staleRestore = writeStorageAtomically(
  staleRestoreStorage, nextState, restoreConfirmationSnapshot
);
assert.equal(staleRestore.ok, false);
assert.equal(staleRestore.concurrentChange, true);
assert.match(staleRestore.reason, /其他分頁已更新資料/);
assert.deepEqual(Object.fromEntries(staleRestoreStorage.values), beforeStaleRestore,
  "a backup restore confirmed against an old snapshot must not overwrite newer cross-tab data");

const validSnapshotRestoreStorage = new FakeStorage(oldState);
const validRestoreSnapshot = {
  hd: validSnapshotRestoreStorage.getItem("hd"),
  wl: validSnapshotRestoreStorage.getItem("wl"),
  tg: validSnapshotRestoreStorage.getItem("tg")
};
const validSnapshotRestore = writeStorageAtomically(
  validSnapshotRestoreStorage, nextState, validRestoreSnapshot
);
assert.equal(validSnapshotRestore.ok, true,
  "the atomic restore must still succeed when the confirmation snapshot remains current");
assert.deepEqual(JSON.parse(validSnapshotRestoreStorage.getItem("hd")), nextState.hd);

const missingKeyStorage = new FakeStorage({ hd: oldState.hd });
const failedAfterCreatingKey = writeStorageAtomically(missingKeyStorage, {
  hd: nextState.hd,
  wl: nextState.wl,
  tg: nextState.tg
});
assert.equal(failedAfterCreatingKey.ok, true);
assert.deepEqual(JSON.parse(missingKeyStorage.getItem("hd")), nextState.hd);
assert.deepEqual(JSON.parse(missingKeyStorage.getItem("wl")), nextState.wl);
assert.deepEqual(JSON.parse(missingKeyStorage.getItem("tg")), nextState.tg);

const storageWithNewKeyFailure = new FakeStorage({ hd: oldState.hd });
const originalSetItemWithFailure = storageWithNewKeyFailure.setItem.bind(storageWithNewKeyFailure);
storageWithNewKeyFailure.setItem = (key, value) => {
  if (key === "tg") throw new Error("simulated quota failure");
  originalSetItemWithFailure(key, value);
};
const failedRestoreWithMissingOriginalKey = writeStorageAtomically(storageWithNewKeyFailure, {
  hd: nextState.hd,
  wl: nextState.wl,
  tg: nextState.tg
});
assert.equal(failedRestoreWithMissingOriginalKey.ok, false);
assert.equal(storageWithNewKeyFailure.getItem("wl"), null,
  "a key created before failure must be removed again when no original value existed");
assert.equal(storageWithNewKeyFailure.getItem("hd"), oldState.hd);

const unreadableStorage = new FakeStorage(oldState);
unreadableStorage.getItem = () => { throw new Error("simulated storage access failure"); };
const unreadableRestore = writeStorageAtomically(unreadableStorage, nextState);
assert.equal(unreadableRestore.ok, false);
assert.equal(unreadableRestore.rollbackFailed, undefined);
assert.deepEqual(Object.fromEntries(unreadableStorage.values), oldState,
  "if the pre-restore snapshot cannot be read, no write may begin");

const validBackup = {
  v: 1,
  wl: ["2317", "0050"],
  hd: [{ code: "2330", sh: 100, avg: 950.5 }],
  tg: { "2330": { t: 1200, s: 900 } }
};
assert.equal(HoldingsManagement.validateBackup(validBackup), true);
const extendedBackup = {
  ...validBackup,
  hd: [{ code: "2330", sh: "100", avg: "950.5", memo: "不可丟失的持股備註", source: "legacy-import" }],
  tg: { "2330": { t: "1200", s: "900", note: "使用者自訂風險規則" } }
};
const restoredPortfolio = HoldingsManagement.backupPortfolioRestoreValues(extendedBackup);
assert.deepEqual(restoredPortfolio.hd, [{
  code: "2330", sh: 100, avg: 950.5,
  memo: "不可丟失的持股備註", source: "legacy-import"
}], "restoring numeric-string backups must preserve extension fields on holding records");
assert.deepEqual(restoredPortfolio.tg, {
  "2330": { t: 1200, s: 900, note: "使用者自訂風險規則" }
}, "restoring target/stop maps must preserve extension fields while normalizing numeric values");
assert.deepEqual(restoredPortfolio.wl, validBackup.wl);
assert.deepEqual(HoldingsManagement.backupPortfolioRestoreValues({
  v: 1, wl: [], hd: [], tg: undefined
}), { wl: [], hd: [], tg: {} },
  "legacy backups without a target map must restore to an empty map");
assert.throws(() => HoldingsManagement.backupPortfolioRestoreValues({
  ...validBackup, hd: [{ code: "2330", sh: 0, avg: 950 }]
}), /持股備份格式不正確/);
assert.equal(HoldingsManagement.validateBackup({
  v: 1, wl: ["2317"], hd: [{ code: "2330", sh: "100", avg: "950.5" }],
  tg: { "2330": { t: "1200", s: null } }
}), true, "valid legacy numeric strings remain restorable");
assert.equal(HoldingsManagement.validateBackup({
  v: 1, wl: ["2317"], hd: [{ code: "2330", sh: 100, avg: 950 }],
  tg: { "2330": { t: "1200", s: "900" } }
}), true, "valid target must remain above stop even when backup values are numeric strings");
assert.equal(HoldingsManagement.validSyncPayload({
  hd: sparseHoldings, wl: [], tg: {}
}), false, "sync payloads must reject sparse holding arrays");
assert.equal(HoldingsManagement.validSyncPayload({
  hd: [], wl: sparseWatchlist, tg: {}
}), false, "sync payloads must reject sparse watchlists");

const syncPayload = {
  hd: [{ code: "2330", sh: 100, avg: 950 }],
  wl: ["2317"],
  tg: { "2330": { t: 1200, s: 900 } }
};
assert.equal(HoldingsManagement.validateBackup({
  v: 1, wl: [], hd: sparseHoldings, tg: {}
}), false, "manual backups must reject sparse holding arrays");
assert.equal(HoldingsManagement.validateBackup({
  v: 1, wl: sparseWatchlist, hd: [], tg: {}
}), false, "manual backups must reject sparse watchlists");

const syncConflictBackup = {
  savedAt: "2026-12-17T08:00:00.000Z",
  local: syncPayload,
  cloud: { hd: [{ code: "0050", sh: 200, avg: 150 }], wl: ["0050"], tg: {} }
};
const accountSwitchBackup = {
  savedAt: "2026-12-17T08:00:00.000Z",
  previousUid: "anonymous-user",
  previousAccountWasAnonymous: true,
  local: syncPayload
};
assert.equal(HoldingsManagement.validateConflictBackup(syncConflictBackup), true);
assert.equal(HoldingsManagement.validateAccountSwitchBackup(accountSwitchBackup), true);
assert.deepEqual(HoldingsManagement.backupSnapshotRestoreValues({}), {},
  "legacy backups without nested snapshot fields must preserve existing device-local recovery snapshots");
assert.deepEqual(HoldingsManagement.backupSnapshotRestoreValues({
  syncConflictBackup: null,
  preGoogleLoginBackup: null
}), {
  "stockAppState.syncConflictBackup.v1": null,
  "stockAppState.preGoogleLoginBackup.v1": null
}, "explicit null fields in a new backup must clear stale snapshots from the destination device");
assert.deepEqual(HoldingsManagement.backupSnapshotRestoreValues({
  syncConflictBackup,
  preGoogleLoginBackup: accountSwitchBackup
}), {
  "stockAppState.syncConflictBackup.v1": syncConflictBackup,
  "stockAppState.preGoogleLoginBackup.v1": accountSwitchBackup
}, "valid nested snapshots must be restored with their exact values");
assert.throws(() => HoldingsManagement.backupSnapshotRestoreValues({
  syncConflictBackup: { savedAt: "bad", local: {}, cloud: {} }
}), /雲端衝突備份格式不正確/);
assert.equal(HoldingsManagement.validateBackup({
  ...validBackup,
  syncConflictBackup,
  preGoogleLoginBackup: accountSwitchBackup
}), true, "valid nested account and conflict snapshots must remain exportable/restorable");

const invalidNestedBackups = [
  {
    ...validBackup,
    syncConflictBackup: {
      ...syncConflictBackup,
      cloud: { ...syncPayload, hd: [{ code: "2330", sh: Number.MAX_SAFE_INTEGER + 1, avg: 900 }] }
    }
  },
  {
    ...validBackup,
    syncConflictBackup: {
      ...syncConflictBackup,
      cloud: { ...syncPayload, tg: { "2330": { t: 900, s: 1000 } } }
    }
  },
  {
    ...validBackup,
    preGoogleLoginBackup: { ...accountSwitchBackup, previousUid: "" }
  },
  {
    ...validBackup,
    preGoogleLoginBackup: { ...accountSwitchBackup, previousAccountWasAnonymous: "true" }
  },
  {
    ...validBackup,
    preGoogleLoginBackup: { ...accountSwitchBackup, local: { ...syncPayload, hd: "corrupt" } }
  }
];
for (const invalidBackup of invalidNestedBackups) {
  assert.equal(HoldingsManagement.validateBackup(invalidBackup), false,
    "malformed archived sync/account snapshots must be rejected instead of being restored unchecked");
}
assert.equal(HoldingsManagement.validateConflictBackup({
  ...syncConflictBackup, savedAt: "not-a-date"
}), false);
assert.equal(HoldingsManagement.validateAccountSwitchBackup({
  ...accountSwitchBackup, previousAccountWasAnonymous: 1
}), false);
for (const invalidBackup of [
  { ...validBackup, hd: [{ code: "2330", sh: "1e309", avg: 950 }] },
  { ...validBackup, hd: [{ code: "2330", sh: 100, avg: "Infinity" }] },
  { ...validBackup, hd: [{ code: "2330", sh: true, avg: 950 }] },
  { ...validBackup, tg: { "2330": { t: "1e309", s: 900 } } },
  { ...validBackup, tg: { "2330": { t: 1200, s: "Infinity" } } },
  { ...validBackup, tg: { "2330": { t: true, s: null } } },
  { ...validBackup, tg: { "2330": { t: 900, s: 1000 } } },
  { ...validBackup, tg: { "2330": [] } },
  { ...validBackup, wl: ["2330", ""] },
  { ...validBackup, hd: [{ code: "2330", sh: 1.5, avg: 950 }] }
]) {
  assert.equal(HoldingsManagement.validateBackup(invalidBackup), false,
    "backup with non-finite, boolean, malformed or non-integer portfolio values must be rejected");
}

console.log("PASS: strict holding edits, validation, immutable updates, and atomic multi-key storage restore");
