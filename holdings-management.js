"use strict";

function updateHolding(holdings, index, shares, average) {
  if (!Array.isArray(holdings) || !Number.isInteger(index) || index < 0 || index >= holdings.length) {
    return { ok: false, reason: "找不到要修改的持股資料" };
  }
  const quantity = numericValue(shares);
  const cost = numericValue(average);
  if (quantity === null || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return { ok: false, reason: "股數必須是大於 0 的安全整數" };
  }
  if (cost === null || cost <= 0) {
    return { ok: false, reason: "成交均價必須是大於 0 的有效數字" };
  }
  const next = holdings.map((item, i) => i === index
    ? { ...item, sh: quantity, avg: cost }
    : { ...item });
  return { ok: true, holdings: next };
}

function removeHolding(holdings, index) {
  if (!Array.isArray(holdings) || !Number.isInteger(index) || index < 0 || index >= holdings.length) {
    return { ok: false, reason: "找不到要刪除的持股資料" };
  }
  return { ok: true, holdings: holdings.filter((item, i) => i !== index) };
}

function writeStorageAtomically(storage, values, expectedRawByKey) {
  if (!storage || typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" || !values ||
      typeof values !== "object" || Array.isArray(values)) {
    return { ok: false, reason: "無法使用本機儲存空間" };
  }

  const keys = Object.keys(values);
  const previous = Object.create(null);
  const serialized = Object.create(null);
  try {
    // Capture every original value and serialize every replacement before the
    // first write. Circular / unsupported values cannot partially restore.
    keys.forEach(key => {
      previous[key] = storage.getItem(key);
      serialized[key] = JSON.stringify(values[key]);
      if (typeof serialized[key] !== "string") {
        throw new TypeError("還原資料無法序列化：" + key);
      }
    });
  } catch (cause) {
    return { ok: false, reason: "讀取或準備還原資料失敗；原資料未變更", cause };
  }

  const hasExpectedSnapshot = expectedRawByKey &&
    typeof expectedRawByKey === "object" && !Array.isArray(expectedRawByKey);
  if (hasExpectedSnapshot) {
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(expectedRawByKey, key) &&
          previous[key] !== expectedRawByKey[key]) {
        return {
          ok: false,
          concurrentChange: true,
          reason: "你確認還原期間，其他分頁已更新資料；為避免覆蓋新內容，還原已取消，原資料保持不變"
        };
      }
    }
  }

  const written = [];
  try {
    for (const key of keys) {
      // Recheck immediately before each key is written to narrow the race
      // window after the initial all-key snapshot comparison.
      if (hasExpectedSnapshot &&
          Object.prototype.hasOwnProperty.call(expectedRawByKey, key) &&
          storage.getItem(key) !== expectedRawByKey[key]) {
        const error = new Error("其他分頁在還原途中更新了資料：" + key);
        error.code = "storage/concurrent-change";
        throw error;
      }
      storage.setItem(key, serialized[key]);
      written.push(key);
    }

    // Recheck the complete set after the last write. Another tab can still
    // update an earlier key while a later key is being written; without this
    // pass a restore could report success with a mixed old/new portfolio.
    for (const key of keys) {
      if (storage.getItem(key) !== serialized[key]) {
        const error = new Error("其他分頁在整組還原完成前更新了資料：" + key);
        error.code = "storage/concurrent-change";
        throw error;
      }
    }
    return { ok: true };
  } catch (cause) {
    let rollbackFailed = false;
    let concurrentChange = !!(cause && cause.code === "storage/concurrent-change");
    for (let index = written.length - 1; index >= 0; index -= 1) {
      const key = written[index];
      try {
        // Never roll back over a value another tab changed after our write.
        if (storage.getItem(key) !== serialized[key]) {
          concurrentChange = true;
          continue;
        }
        if (previous[key] == null) {
          if (typeof storage.removeItem !== "function") {
            rollbackFailed = true;
          } else {
            storage.removeItem(key);
          }
        } else {
          storage.setItem(key, previous[key]);
        }
      } catch (rollbackError) {
        rollbackFailed = true;
      }
    }
    return {
      ok: false,
      concurrentChange,
      reason: rollbackFailed
        ? "還原失敗，而且部分原始資料回復失敗"
        : (concurrentChange
          ? "還原期間偵測到其他分頁更新；已保留偵測到的較新資料，請重新讀取後再操作"
          : "儲存失敗；已回復寫入前的資料"),
      rollbackFailed,
      cause
    };
  }
}

function refreshStorageWriteSnapshots(values, portfolioSnapshots, listSnapshots) {
  if (!values || typeof values !== "object" || Array.isArray(values) ||
      !portfolioSnapshots || typeof portfolioSnapshots !== "object" || Array.isArray(portfolioSnapshots) ||
      !listSnapshots || typeof listSnapshots !== "object" || Array.isArray(listSnapshots)) {
    return { ok: false, reason: "無法更新本機資料版本快照" };
  }

  const portfolioUpdates = Object.create(null);
  const listUpdates = Object.create(null);
  try {
    Object.keys(values).forEach(key => {
      const isPortfolioKey = isPortfolioStorageKey(key);
      const isListKey = key === "pa" || key === "sc";
      if (!isPortfolioKey && !isListKey) return;
      if (isPortfolioKey && !validPortfolioStorageValue(key, values[key])) {
        throw new TypeError("還原後的核心資料格式不正確：" + key);
      }
      const serialized = JSON.stringify(values[key]);
      if (typeof serialized !== "string") {
        throw new TypeError("還原後的資料無法建立版本快照：" + key);
      }
      if (isPortfolioKey) portfolioUpdates[key] = serialized;
      else listUpdates[key] = serialized;
    });
  } catch (cause) {
    return {
      ok: false,
      reason: "還原已寫入本機，但無法安全更新畫面資料版本快照；請重新載入 App 後再編輯",
      cause
    };
  }

  // Serialize every relevant value before touching either cache so a malformed
  // item cannot leave only some in-memory write guards refreshed.
  Object.keys(portfolioUpdates).forEach(key => {
    portfolioSnapshots[key] = portfolioUpdates[key];
  });
  Object.keys(listUpdates).forEach(key => {
    listSnapshots[key] = listUpdates[key];
  });
  return {
    ok: true,
    updatedKeys: Object.keys(portfolioUpdates).concat(Object.keys(listUpdates))
  };
}

function validStockCode(value) {
  return typeof value === "string" && /^[0-9A-Za-z]{2,8}$/.test(value);
}

function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function finitePositive(value) {
  const number = numericValue(value);
  return number !== null && number > 0;
}

function positiveSafeInteger(value) {
  const number = numericValue(value);
  return number !== null && Number.isSafeInteger(number) && number > 0;
}

function validHoldingRecord(item) {
  return !!item && typeof item === "object" && !Array.isArray(item) &&
    validStockCode(item.code) && positiveSafeInteger(item.sh) && finitePositive(item.avg);
}

function denseArrayEvery(values, predicate) {
  if (!Array.isArray(values) || typeof predicate !== "function") return false;
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(values, index) ||
        !predicate(values[index], index)) return false;
  }
  return true;
}

function isPortfolioStorageKey(key) {
  return key === "hd" || key === "wl" || key === "tg";
}

function validPortfolioStorageValue(key, value) {
  if (key === "hd") return denseArrayEvery(value, validHoldingRecord);
  if (key === "wl") return denseArrayEvery(value, validStockCode);
  if (key === "tg") return validTargetMap(value);
  return true;
}

function writePortfolioStorageValue(storage, key, value, expectedRaw) {
  if (!isPortfolioStorageKey(key)) {
    return { ok: false, code: "portfolio/invalid-key", reason: "不是核心持股資料鍵" };
  }
  if (!validPortfolioStorageValue(key, value)) {
    return { ok: false, code: "portfolio/invalid-new-value", reason: "要儲存的新資料格式不正確" };
  }
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    return { ok: false, code: "portfolio/storage-unavailable", reason: "無法使用本機儲存空間" };
  }
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (cause) {
    return { ok: false, code: "portfolio/storage-read-failed", reason: "無法讀取既有資料", cause };
  }
  if (arguments.length >= 4 && raw !== expectedRaw) {
    return { ok: false, code: "portfolio/concurrent-change", reason: "資料已被其他分頁更新，請重新讀取後再操作" };
  }
  if (raw !== null) {
    let current;
    try {
      current = JSON.parse(raw);
    } catch (cause) {
      return { ok: false, code: "portfolio/existing-json-invalid", reason: "既有資料不是有效 JSON", cause };
    }
    if (!validPortfolioStorageValue(key, current)) {
      return { ok: false, code: "portfolio/existing-value-invalid", reason: "既有資料格式不正確" };
    }
  }
  try {
    storage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (cause) {
    return { ok: false, code: "portfolio/storage-write-failed", reason: "本機儲存失敗", cause };
  }
}

function writeValidatedListStorageValue(storage, key, value, validator, expectedRaw) {
  if (key !== "pa" && key !== "sc") {
    return { ok: false, code: "list/invalid-key", reason: "不是可驗證的清單資料鍵" };
  }
  if (typeof validator !== "function" || !validator(value)) {
    return { ok: false, code: "list/invalid-new-value", reason: "要儲存的清單格式不正確" };
  }
  if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
    return { ok: false, code: "list/storage-unavailable", reason: "無法使用本機儲存空間" };
  }
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (cause) {
    return { ok: false, code: "list/storage-read-failed", reason: "無法讀取既有清單", cause };
  }
  if (arguments.length >= 5 && raw !== expectedRaw) {
    return { ok: false, code: "list/concurrent-change", reason: "清單已被其他分頁更新，請重新讀取後再操作" };
  }
  if (raw !== null) {
    let current;
    try {
      current = JSON.parse(raw);
    } catch (cause) {
      return { ok: false, code: "list/existing-json-invalid", reason: "既有清單不是有效 JSON", cause };
    }
    if (!validator(current)) {
      return { ok: false, code: "list/existing-value-invalid", reason: "既有清單格式不正確" };
    }
  }
  try {
    storage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (cause) {
    return { ok: false, code: "list/storage-write-failed", reason: "本機清單儲存失敗", cause };
  }
}

function validTargetMap(targets) {
  if (!targets || typeof targets !== "object" || Array.isArray(targets)) return false;
  return Object.keys(targets).every(code => {
    const item = targets[code];
    if (!validStockCode(code) || !item || typeof item !== "object" || Array.isArray(item) ||
        (item.t != null && !finitePositive(item.t)) ||
        (item.s != null && !finitePositive(item.s))) return false;
    const target = item.t == null ? null : numericValue(item.t);
    const stop = item.s == null ? null : numericValue(item.s);
    return target === null || stop === null || target > stop;
  });
}

function validSyncPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      !denseArrayEvery(payload.wl, validStockCode) ||
      !denseArrayEvery(payload.hd, item =>
        validHoldingRecord(item) && typeof item.sh === "number" &&
        Number.isSafeInteger(item.sh) && typeof item.avg === "number")) {
    return false;
  }
  if (!payload.tg || typeof payload.tg !== "object" || Array.isArray(payload.tg)) return false;
  return Object.keys(payload.tg).every(code => {
    const item = payload.tg[code];
    return validStockCode(code) && !!item && typeof item === "object" && !Array.isArray(item) &&
      (item.t == null || (typeof item.t === "number" && Number.isFinite(item.t) && item.t > 0)) &&
      (item.s == null || (typeof item.s === "number" && Number.isFinite(item.s) && item.s > 0)) &&
      (item.t == null || item.s == null || item.t > item.s);
  });
}

function readSyncPayloadFromStorage(storage) {
  if (!storage || typeof storage.getItem !== "function") {
    return { ok: false, reason: "無法讀取本機儲存空間" };
  }
  const payload = {};
  for (const [key, fallback] of [["hd", []], ["wl", []], ["tg", {}]]) {
    let raw;
    try {
      raw = storage.getItem(key);
    } catch (cause) {
      return { ok: false, reason: "無法讀取本機 " + key + " 資料", cause, key };
    }
    if (raw == null) {
      payload[key] = fallback;
      continue;
    }
    try {
      payload[key] = JSON.parse(raw);
    } catch (cause) {
      return { ok: false, reason: "本機 " + key + " 資料不是有效 JSON", cause, key };
    }
  }
  if (!validSyncPayload(payload)) {
    return { ok: false, reason: "本機持股、自選或目標價資料格式不正確" };
  }
  return { ok: true, value: payload };
}

function validBackupTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validateConflictBackup(backup) {
  return !!backup && typeof backup === "object" && !Array.isArray(backup) &&
    validBackupTimestamp(backup.savedAt) &&
    validSyncPayload(backup.local) && validSyncPayload(backup.cloud);
}

function validateAccountSwitchBackup(backup) {
  return !!backup && typeof backup === "object" && !Array.isArray(backup) &&
    validBackupTimestamp(backup.savedAt) &&
    (backup.previousUid === null ||
      (typeof backup.previousUid === "string" && backup.previousUid.length > 0)) &&
    typeof backup.previousAccountWasAnonymous === "boolean" &&
    validSyncPayload(backup.local);
}

function validateBackup(backup) {
  return !!backup && typeof backup === "object" && !Array.isArray(backup) &&
    backup.v === 1 && denseArrayEvery(backup.wl, validStockCode) &&
    denseArrayEvery(backup.hd, validHoldingRecord) &&
    (backup.tg === undefined || validTargetMap(backup.tg)) &&
    (backup.syncConflictBackup === undefined || backup.syncConflictBackup === null ||
      validateConflictBackup(backup.syncConflictBackup)) &&
    (backup.preGoogleLoginBackup === undefined || backup.preGoogleLoginBackup === null ||
      validateAccountSwitchBackup(backup.preGoogleLoginBackup));
}

function backupPortfolioRestoreValues(backup) {
  if (!validateBackup(backup)) {
    throw new TypeError("持股備份格式不正確");
  }
  const holdings = backup.hd.map(item => ({
    ...item,
    sh: numericValue(item.sh),
    avg: numericValue(item.avg)
  }));
  const targets = {};
  Object.keys(backup.tg || {}).forEach(code => {
    const item = backup.tg[code];
    targets[code] = {
      ...item,
      t: item.t == null ? null : numericValue(item.t),
      s: item.s == null ? null : numericValue(item.s)
    };
  });
  return {
    wl: backup.wl.slice(),
    hd: holdings,
    tg: targets
  };
}

function backupSnapshotRestoreValues(backup) {
  if (!backup || typeof backup !== "object" || Array.isArray(backup)) {
    throw new TypeError("備份內容格式不正確");
  }
  const values = {};
  if (Object.prototype.hasOwnProperty.call(backup, "syncConflictBackup")) {
    if (backup.syncConflictBackup !== null && !validateConflictBackup(backup.syncConflictBackup)) {
      throw new TypeError("雲端衝突備份格式不正確");
    }
    values["stockAppState.syncConflictBackup.v1"] = backup.syncConflictBackup;
  }
  if (Object.prototype.hasOwnProperty.call(backup, "preGoogleLoginBackup")) {
    if (backup.preGoogleLoginBackup !== null && !validateAccountSwitchBackup(backup.preGoogleLoginBackup)) {
      throw new TypeError("Google 登入前備份格式不正確");
    }
    values["stockAppState.preGoogleLoginBackup.v1"] = backup.preGoogleLoginBackup;
  }
  return values;
}

const HoldingsManagement = {
  updateHolding, removeHolding, writeStorageAtomically, refreshStorageWriteSnapshots,
  validateBackup, validHoldingRecord, validTargetMap,
  isPortfolioStorageKey, validPortfolioStorageValue, writePortfolioStorageValue,
  writeValidatedListStorageValue,
  validSyncPayload, readSyncPayloadFromStorage, validateConflictBackup, validateAccountSwitchBackup,
  backupPortfolioRestoreValues, backupSnapshotRestoreValues
};
if (typeof module !== "undefined") module.exports = HoldingsManagement;
