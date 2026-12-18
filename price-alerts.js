(function (root) {
  "use strict";

  const CODE_RE = /^\d{4,6}$/;
  const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
  const MARKETS = new Set(["上市", "上櫃", "上市ETF"]);
  const STATUSES = new Set(["active", "triggered"]);

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function positiveNumber(value) {
    if (value === null || value === undefined || typeof value === "boolean") return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function validAlert(alert) {
    if (!alert || typeof alert !== "object" || Array.isArray(alert)) return false;
    if (typeof alert.id !== "string" || !ID_RE.test(alert.id)) return false;
    if (typeof alert.code !== "string" || !CODE_RE.test(alert.code)) return false;
    if (typeof alert.name !== "string" || !alert.name.trim() || alert.name.length > 80) return false;
    if (!MARKETS.has(alert.market)) return false;
    if (!["above", "below"].includes(alert.direction)) return false;
    if (positiveNumber(alert.target) === null || positiveNumber(alert.lastPrice) === null) return false;
    if (!validDate(alert.lastDate) || !STATUSES.has(alert.status)) return false;
    if (typeof alert.createdAt !== "string" || !Number.isFinite(Date.parse(alert.createdAt))) return false;
    if (alert.status === "triggered") {
      if (!validDate(alert.triggeredDate) || positiveNumber(alert.triggeredPrice) === null) return false;
    } else if (alert.triggeredDate != null || alert.triggeredPrice != null) {
      return false;
    }
    return true;
  }

  function validateAlerts(alerts) {
    if (!Array.isArray(alerts) || alerts.length > 500) return false;
    const ids = new Set();
    for (let index = 0; index < alerts.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(alerts, index)) return false;
      const alert = alerts[index];
      if (!validAlert(alert) || ids.has(alert.id)) return false;
      ids.add(alert.id);
    }
    return true;
  }

  function createAlert(alerts, input) {
    if (!validateAlerts(alerts)) {
      return { ok: false, reason: "目前的提醒資料格式有誤，為避免覆蓋既有資料，無法新增。" };
    }
    if (alerts.length >= 500) {
      return { ok: false, reason: "最多只能建立 500 筆價格提醒；請先刪除不再使用的提醒。" };
    }
    if (!input || typeof input !== "object") {
      return { ok: false, reason: "提醒設定不完整。" };
    }

    const id = typeof input.id === "string" ? input.id.trim() : "";
    const code = typeof input.code === "string" ? input.code.trim() : "";
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const market = input.market;
    const direction = input.direction;
    const target = positiveNumber(input.target);
    const currentPrice = positiveNumber(input.currentPrice);
    const lastDate = input.lastDate;
    const createdAt = input.createdAt || new Date().toISOString();

    if (!ID_RE.test(id) || alerts.some(alert => alert.id === id)) {
      return { ok: false, reason: "提醒識別碼無效或重複，請重新操作。" };
    }
    if (!CODE_RE.test(code) || !name || name.length > 80 || !MARKETS.has(market)) {
      return { ok: false, reason: "請選擇有效的上市、上櫃股票或上市 ETF。" };
    }
    if (!["above", "below"].includes(direction) || target === null ||
        currentPrice === null || !validDate(lastDate)) {
      return { ok: false, reason: "提醒方向、目標價或最新收盤資料無效。" };
    }
    if (!Number.isFinite(Date.parse(createdAt))) {
      return { ok: false, reason: "提醒建立時間無效。" };
    }
    if (direction === "above" && target <= currentPrice) {
      return { ok: false, reason: "上穿提醒價必須高於目前收盤價。" };
    }
    if (direction === "below" && target >= currentPrice) {
      return { ok: false, reason: "下穿提醒價必須低於目前收盤價。" };
    }

    const alert = {
      id, code, name, market, direction, target,
      lastPrice: currentPrice, lastDate, status: "active",
      createdAt, triggeredDate: null, triggeredPrice: null
    };
    const next = alerts.concat(alert);
    return { ok: true, alert, alerts: next };
  }

  function removeAlert(alerts, id) {
    if (!validateAlerts(alerts)) {
      return { ok: false, reason: "提醒資料格式有誤，未修改任何資料。" };
    }
    if (typeof id !== "string" || !alerts.some(alert => alert.id === id)) {
      return { ok: false, reason: "找不到這筆價格提醒。" };
    }
    return { ok: true, alerts: alerts.filter(alert => alert.id !== id) };
  }

  function evaluate(alerts, quotes) {
    if (!validateAlerts(alerts)) {
      return { alerts: Array.isArray(alerts) ? alerts.slice() : [], triggered: [], changed: false, invalid: true };
    }
    const source = quotes && typeof quotes === "object" && !Array.isArray(quotes) ? quotes : {};
    let changed = false;
    const triggered = [];
    const next = alerts.map(alert => {
      if (alert.status !== "active") return { ...alert };
      const quote = source[alert.code];
      if (!quote || !validDate(quote.date)) return { ...alert };
      const price = positiveNumber(quote.price);
      if (price === null || quote.date <= alert.lastDate) return { ...alert };

      const crossed = alert.direction === "above"
        ? alert.lastPrice < alert.target && price >= alert.target
        : alert.lastPrice > alert.target && price <= alert.target;
      changed = true;
      const updated = {
        ...alert,
        lastPrice: price,
        lastDate: quote.date,
        status: crossed ? "triggered" : "active",
        triggeredDate: crossed ? quote.date : null,
        triggeredPrice: crossed ? price : null
      };
      if (crossed) triggered.push({ ...updated });
      return updated;
    });
    return { alerts: next, triggered, changed, invalid: false };
  }

  const api = { validDate, validAlert, validateAlerts, createAlert, removeAlert, evaluate };
  root.PriceAlerts = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
