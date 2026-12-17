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

function writeStorageAtomically(storage, values) {
  if (!storage || typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" || !values ||
      typeof values !== "object" || Array.isArray(values)) {
    return { ok: false, reason: "無法使用本機儲存空間" };
  }

  const keys = Object.keys(values);
  const previous = {};
  const written = [];
  try {
    keys.forEach(key => { previous[key] = storage.getItem(key); });
  } catch (cause) {
    return { ok: false, reason: "讀取還原前資料失敗；原資料未變更", cause };
  }

  try {
    keys.forEach(key => {
      storage.setItem(key, JSON.stringify(values[key]));
      written.push(key);
    });
    return { ok: true };
  } catch (cause) {
    let rollbackFailed = false;
    for (let i = written.length - 1; i >= 0; i -= 1) {
      const key = written[i];
      try {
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
      reason: rollbackFailed
        ? "儲存失敗，而且部分原始資料回復失敗"
        : "儲存失敗；已回復寫入前的資料",
      rollbackFailed,
      cause
    };
  }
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
  return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
    Array.isArray(payload.hd) && payload.hd.every(validHoldingRecord) &&
    Array.isArray(payload.wl) && payload.wl.every(validStockCode) &&
    validTargetMap(payload.tg);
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
    backup.v === 1 && Array.isArray(backup.wl) && backup.wl.every(validStockCode) &&
    Array.isArray(backup.hd) && backup.hd.every(validHoldingRecord) &&
    (backup.tg === undefined || validTargetMap(backup.tg)) &&
    (backup.syncConflictBackup === undefined || backup.syncConflictBackup === null ||
      validateConflictBackup(backup.syncConflictBackup)) &&
    (backup.preGoogleLoginBackup === undefined || backup.preGoogleLoginBackup === null ||
      validateAccountSwitchBackup(backup.preGoogleLoginBackup));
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
  updateHolding, removeHolding, writeStorageAtomically,
  validateBackup, validHoldingRecord, validTargetMap,
  validSyncPayload, validateConflictBackup, validateAccountSwitchBackup,
  backupSnapshotRestoreValues
};
if (typeof module !== "undefined") module.exports = HoldingsManagement;
