(function (root) {
  "use strict";

  const Numbers = typeof module !== "undefined" && module.exports
    ? require("./numeric-values.js")
    : root.AppNumbers;
  const SORTS = new Set(["volume", "growth", "yield", "pe", "change"]);
  const MARKETS = new Set(["all", "上市", "上櫃", "上市ETF"]);

  function numeric(value) {
    return Numbers ? Numbers.parse(value) : null;
  }

  function denseArray(values) {
    if (!Array.isArray(values)) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
    }
    return true;
  }

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function validRevenueMonth(value) {
    return typeof value === "string" && /^\d{2,3}(0[1-9]|1[0-2])$/.test(value) &&
      Number(value.slice(0, -2)) > 0;
  }

  function validFiscalPeriod(value) {
    return typeof value === "string" && /^\d{2,3}年第[1-4]季$/.test(value);
  }

  function quoteIsFresh(value, now, maxAgeDays) {
    if (!validDate(value)) return false;
    const [year, month, day] = value.split("-").map(Number);
    const date = Date.UTC(year, month - 1, day);
    const current = new Date(now + 8 * 60 * 60 * 1000);
    const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
    const age = Math.floor((today - date) / 86400000);
    return age >= 0 && age <= maxAgeDays;
  }

  function qualityReason(stock, criteria, options, now, maxAgeDays) {
    if (options.validatePeriods !== true) return null;
    if (!quoteIsFresh(stock.pd, now, maxAgeDays)) return "quoteDate";

    const usesValuation = criteria.maxPe !== null || criteria.maxPb !== null ||
      criteria.minDividendYield !== null || criteria.sortBy === "pe" || criteria.sortBy === "yield";
    if (usesValuation && (!validDate(stock.vd) || stock.vd !== stock.pd)) {
      return "valuationDate";
    }

    const expected = options.expectedPeriods && options.expectedPeriods[stock.mk];
    const usesRevenue = criteria.minRevenueGrowth !== null || criteria.sortBy === "growth";
    if (usesRevenue && (
      !validRevenueMonth(stock.rm) || !validDate(stock.rd) ||
      !expected || !validRevenueMonth(expected.revenueMonth) ||
      stock.rm !== expected.revenueMonth
    )) return "revenuePeriod";

    const usesEps = criteria.minEps !== null;
    if (usesEps && (
      !validFiscalPeriod(stock.ep) || !validDate(stock.ed) ||
      !expected || !validFiscalPeriod(expected.fiscalPeriod) ||
      stock.ep !== expected.fiscalPeriod
    )) return "fiscalPeriod";

    return null;
  }

  function threshold(value, name, rule, errors) {
    if (value === null || value === undefined || value === "") return null;
    const result = numeric(value);
    if (result === null) {
      errors.push(name + " 必須是有限數字。");
      return null;
    }
    if (rule === "positive" && result <= 0) errors.push(name + " 必須大於 0。");
    if (rule === "nonnegative" && result < 0) errors.push(name + " 不可小於 0。");
    return result;
  }

  function normalizeCriteria(input) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const errors = [];
    const market = source.market == null ? "all" : source.market;
    const industry = source.industry == null ? "all" : String(source.industry).trim();
    const sortBy = source.sortBy == null ? "volume" : source.sortBy;
    if (!MARKETS.has(market)) errors.push("市場條件無效。");
    if (industry.length > 100) errors.push("產業名稱太長。");
    if (!SORTS.has(sortBy)) errors.push("排序欄位無效。");

    const criteria = {
      market,
      industry: industry || "all",
      sortBy,
      maxPe: threshold(source.maxPe, "本益比上限", "positive", errors),
      maxPb: threshold(source.maxPb, "股價淨值比上限", "positive", errors),
      minEps: threshold(source.minEps, "EPS 下限", "any", errors),
      minRevenueGrowth: threshold(source.minRevenueGrowth, "營收年增下限", "any", errors),
      minDividendYield: threshold(source.minDividendYield, "殖利率下限", "nonnegative", errors),
      minVolume: threshold(source.minVolume, "成交量下限", "nonnegative", errors)
    };
    return { criteria, errors };
  }

  function validPreset(preset) {
    if (!preset || typeof preset !== "object" || Array.isArray(preset)) return false;
    if (typeof preset.id !== "string" || !/^sc_[A-Za-z0-9_-]{1,80}$/.test(preset.id)) return false;
    if (typeof preset.name !== "string" || !preset.name.trim() ||
        preset.name.trim().length > 40 || /[\u0000-\u001f]/.test(preset.name)) return false;
    if (!preset.criteria || typeof preset.criteria !== "object" || Array.isArray(preset.criteria)) return false;
    const required = ["market", "industry", "sortBy", "maxPe", "maxPb", "minEps",
      "minRevenueGrowth", "minDividendYield", "minVolume"];
    if (!required.every(key => Object.prototype.hasOwnProperty.call(preset.criteria, key))) return false;
    const normalized = normalizeCriteria(preset.criteria);
    return normalized.errors.length === 0;
  }

  function validatePresets(presets) {
    if (!Array.isArray(presets) || presets.length > 50) return false;
    const ids = new Set();
    const names = new Set();
    for (let index = 0; index < presets.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(presets, index)) return false;
      const preset = presets[index];
      if (!validPreset(preset)) return false;
      const id = preset.id;
      const name = preset.name.trim().toLocaleLowerCase();
      if (ids.has(id) || names.has(name)) return false;
      ids.add(id);
      names.add(name);
    }
    return true;
  }

  function savePreset(presets, name, criteria, id) {
    if (!validatePresets(presets)) {
      return { ok: false, reason: "已儲存的選股條件格式有誤；為避免覆蓋資料，無法新增。" };
    }
    const label = typeof name === "string" ? name.trim() : "";
    if (!label || label.length > 40 || /[\u0000-\u001f]/.test(label)) {
      return { ok: false, reason: "條件組合名稱需為 1 到 40 個字元。" };
    }
    if (presets.length >= 50) {
      return { ok: false, reason: "最多儲存 50 組條件；請先刪除不再使用的組合。" };
    }
    if (presets.some(preset => preset.name.trim().toLocaleLowerCase() === label.toLocaleLowerCase())) {
      return { ok: false, reason: "已有相同名稱的條件組合，請改用其他名稱。" };
    }
    if (typeof id !== "string" || !/^sc_[A-Za-z0-9_-]{1,80}$/.test(id) ||
        presets.some(preset => preset.id === id)) {
      return { ok: false, reason: "條件組合識別碼無效或重複，請重新操作。" };
    }
    const normalized = normalizeCriteria(criteria);
    if (normalized.errors.length) {
      return { ok: false, reason: normalized.errors.join(" ") };
    }
    const preset = { id, name: label, criteria: normalized.criteria };
    const next = presets.concat(preset);
    return { ok: true, preset, presets: next };
  }

  function removePreset(presets, id) {
    if (!validatePresets(presets)) {
      return { ok: false, reason: "已儲存的選股條件格式有誤；未修改任何資料。" };
    }
    if (typeof id !== "string" || !presets.some(preset => preset.id === id)) {
      return { ok: false, reason: "找不到這組已儲存的選股條件。" };
    }
    return { ok: true, presets: presets.filter(preset => preset.id !== id) };
  }

  function runScreener(stocks, input, limit = 100, options = {}) {
    if (!Array.isArray(stocks)) {
      return { ok: false, errors: ["股票資料格式無效。"], results: [], totalMatches: 0, scanned: 0, missing: {} };
    }
    if (!denseArray(stocks)) {
      return { ok: false, errors: ["股票資料包含缺漏項目；為避免少算，暫不執行選股。"], results: [], totalMatches: 0, scanned: 0, missing: {} };
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return { ok: false, errors: ["顯示筆數必須介於 1 到 500。"], results: [], totalMatches: 0, scanned: 0, missing: {} };
    }
    const normalized = normalizeCriteria(input);
    if (normalized.errors.length) {
      return { ok: false, errors: normalized.errors, criteria: normalized.criteria,
        results: [], totalMatches: 0, scanned: 0, missing: {} };
    }

    const criteria = normalized.criteria;
    options = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const maxAgeDays = Number.isFinite(options.maxAgeDays) && options.maxAgeDays >= 0 &&
      options.maxAgeDays <= 31 ? options.maxAgeDays : 5;
    const missing = {};
    const inconsistent = {};
    const candidates = [];
    let scanned = 0;
    let excludedMissing = 0;
    let excludedInconsistent = 0;

    const conditions = [
      ["maxPe", "pe", value => value > 0 && value <= criteria.maxPe],
      ["maxPb", "pb", value => value > 0 && value <= criteria.maxPb],
      ["minEps", "eps", value => value >= criteria.minEps],
      ["minRevenueGrowth", "ry", value => value >= criteria.minRevenueGrowth],
      ["minDividendYield", "dy", value => value >= criteria.minDividendYield],
      ["minVolume", "vol", value => value >= criteria.minVolume]
    ].filter(([key]) => criteria[key] !== null);

    stocks.forEach(stock => {
      if (!stock || typeof stock !== "object" || Array.isArray(stock)) return;
      if (criteria.market !== "all" && stock.mk !== criteria.market) return;
      if (criteria.industry !== "all" && stock.ind !== criteria.industry) return;
      scanned += 1;

      const reason = qualityReason(stock, criteria, options, now, maxAgeDays);
      if (reason) {
        inconsistent[reason] = (inconsistent[reason] || 0) + 1;
        excludedInconsistent += 1;
        return;
      }

      let eligible = true;
      let missingThisStock = false;
      conditions.forEach(([key, field, predicate]) => {
        const value = numeric(stock[field]);
        if (value === null || ((field === "pe" || field === "pb") && value <= 0)) {
          missing[field] = (missing[field] || 0) + 1;
          eligible = false;
          missingThisStock = true;
          return;
        }
        if (!predicate(value)) eligible = false;
      });
      if (missingThisStock) excludedMissing += 1;
      if (eligible) candidates.push(stock);
    });

    const sortValue = stock => {
      if (criteria.sortBy === "change") {
        const close = numeric(stock.close), delta = numeric(stock.chg);
        const previous = close !== null && delta !== null ? close - delta : null;
        return previous !== null && previous > 0 ? delta / previous * 100 : null;
      }
      const field = { volume: "vol", growth: "ry", yield: "dy", pe: "pe" }[criteria.sortBy];
      return numeric(stock[field]);
    };
    candidates.sort((a, b) => {
      const av = sortValue(a), bv = sortValue(b);
      if (av === null && bv === null) return String(a.code || "").localeCompare(String(b.code || ""));
      if (av === null) return 1;
      if (bv === null) return -1;
      if (criteria.sortBy === "pe") return av - bv || String(a.code || "").localeCompare(String(b.code || ""));
      return bv - av || String(a.code || "").localeCompare(String(b.code || ""));
    });

    return {
      ok: true,
      criteria,
      results: candidates.slice(0, limit),
      totalMatches: candidates.length,
      scanned,
      excludedMissing,
      excludedInconsistent,
      inconsistent,
      missing
    };
  }

  const api = { numeric, validDate, validRevenueMonth, validFiscalPeriod, quoteIsFresh, normalizeCriteria, validPreset, validatePresets, savePreset, removePreset, runScreener };
  root.StockScreener = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
