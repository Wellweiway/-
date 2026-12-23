(function (root) {
  "use strict";

  const MAX_BYTES = 5 * 1024 * 1024;

  function utf8ByteLength(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff &&
          index + 1 < value.length &&
          value.charCodeAt(index + 1) >= 0xdc00 &&
          value.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    }
    return bytes;
  }

  function summarize(value) {
    return {
      watchlist: value.wl.length,
      holdings: value.hd.length,
      targets: Object.keys(value.tg || {}).length,
      alerts: Array.isArray(value.pa) ? value.pa.length : null,
      screeners: Array.isArray(value.sc) ? value.sc.length : null,
      hasConflictSnapshot: Object.prototype.hasOwnProperty.call(value, "syncConflictBackup"),
      hasAccountSnapshot: Object.prototype.hasOwnProperty.call(value, "preGoogleLoginBackup")
    };
  }

  function validate(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, reason: "備份根目錄必須是 JSON 物件。" };
    }
    if (value.v !== 1) {
      return { ok: false, reason: "不支援這個備份版本；目前只支援版本 1。" };
    }
    if (!root.HoldingsManagement ||
        typeof root.HoldingsManagement.validateBackup !== "function" ||
        !root.HoldingsManagement.validateBackup(value)) {
      return { ok: false, reason: "自選股、持股、目標價或帳號快照資料格式不正確。" };
    }
    if (Object.prototype.hasOwnProperty.call(value, "pa") &&
        (!root.PriceAlerts || !root.PriceAlerts.validateAlerts(value.pa))) {
      return { ok: false, reason: "價格提醒資料格式不正確，已取消匯入。" };
    }
    if (Object.prototype.hasOwnProperty.call(value, "sc") &&
        (!root.StockScreener || !root.StockScreener.validatePresets(value.sc))) {
      return { ok: false, reason: "自訂選股條件資料格式不正確，已取消匯入。" };
    }
    return { ok: true, summary: summarize(value) };
  }

  function buildRestoreValues(value) {
    const checked = validate(value);
    if (!checked.ok) throw new TypeError(checked.reason);
    const portfolio = root.HoldingsManagement.backupPortfolioRestoreValues(value);
    const values = {
      wl: portfolio.wl,
      hd: portfolio.hd,
      tg: portfolio.tg
    };
    if (Object.prototype.hasOwnProperty.call(value, "pa")) values.pa = value.pa;
    if (Object.prototype.hasOwnProperty.call(value, "sc")) values.sc = value.sc;
    Object.assign(values, root.HoldingsManagement.backupSnapshotRestoreValues(value));
    return values;
  }

  function parse(raw) {
    if (typeof raw !== "string") {
      return { ok: false, reason: "請提供 JSON 備份文字。" };
    }
    const bytes = utf8ByteLength(raw);
    if (bytes > MAX_BYTES) {
      return { ok: false, reason: "備份檔超過 5 MiB 安全上限；尚未解析或修改任何資料。" };
    }
    const normalized = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    if (!normalized.trim()) {
      return { ok: false, reason: "備份內容是空白的。" };
    }
    let value;
    try {
      value = JSON.parse(normalized);
    } catch (error) {
      return { ok: false, reason: "不是有效的 JSON 備份；請確認複製完整，或重新選擇備份檔。" };
    }
    const result = validate(value);
    if (!result.ok) return result;
    return { ok: true, value, bytes, summary: result.summary };
  }

  function serialize(value) {
    const result = validate(value);
    if (!result.ok) return result;
    let text;
    try {
      text = JSON.stringify(value);
    } catch (error) {
      return { ok: false, reason: "備份內容無法安全轉換成 JSON。" };
    }
    if (typeof text !== "string") {
      return { ok: false, reason: "備份內容無法安全轉換成 JSON。" };
    }
    const bytes = utf8ByteLength(text);
    if (bytes > MAX_BYTES) {
      return { ok: false, reason: "備份資料超過 5 MiB 安全上限；請先檢查過大的備註或資料欄位。" };
    }
    return { ok: true, text, bytes, summary: result.summary };
  }

  function createImportGuard() {
    let sequence = 0;
    let pending = null;
    return {
      begin() {
        pending = ++sequence;
        return pending;
      },
      cancel() {
        sequence += 1;
        pending = null;
      },
      isCurrent(token) {
        return pending === token && token === sequence;
      },
      finish(token) {
        if (pending !== token || token !== sequence) return false;
        pending = null;
        return true;
      },
      hasPending() {
        return pending !== null;
      }
    };
  }

  root.ManualBackup = {
    MAX_BYTES,
    utf8ByteLength,
    summarize,
    validate,
    buildRestoreValues,
    parse,
    serialize,
    createImportGuard
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.ManualBackup;
})(typeof window !== "undefined" ? window : globalThis);
