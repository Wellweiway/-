(function (root) {
  "use strict";
  const Numbers = typeof module !== "undefined" && module.exports
    ? require("./numeric-values.js")
    : root.AppNumbers;
  function numeric(value) { return Numbers ? Numbers.parse(value) : null; }
  function validDate(value) {
    if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  function normalizeSourceDate(value, fallback) {
    if (value === null || value === undefined || String(value).trim() === "") {
      return validDate(fallback) ? fallback : null;
    }
    const text = String(value).trim();
    let candidate = null;
    if (/^[0-9]{8}$/.test(text)) {
      candidate = text.slice(0, 4) + "-" + text.slice(4, 6) + "-" + text.slice(6, 8);
    } else if (/^[0-9]{7}$/.test(text)) {
      const year = Number(text.slice(0, 3)) + 1911;
      candidate = String(year).padStart(4, "0") + "-" + text.slice(3, 5) + "-" + text.slice(5, 7);
    } else if (validDate(text)) {
      candidate = text;
    }
    return validDate(candidate) ? candidate : null;
  }

  function validTaiwanMonth(value) {
    if (typeof value !== "string" || !/^[0-9]{2,3}(0[1-9]|1[0-2])$/.test(value)) return false;
    return Number(value.slice(0, -2)) > 0;
  }
  function validTaiwanFiscalPeriod(value) {
    return typeof value === "string" && /^[0-9]{2,3}年第[1-4]季$/.test(value);
  }
  function hasMatchingQuoteValuationDate(stock) {
    return !!stock && validDate(stock.pd) && validDate(stock.vd) && stock.pd === stock.vd;
  }
  function hasValidSnapshotDates(stock) {
    return !!stock && [stock.pd, stock.vd, stock.rd, stock.ed].every(validDate);
  }
  function taiwanMonthKey(value) {
    if (!validTaiwanMonth(value)) return null;
    return Number(value.slice(0, -2)) * 12 + Number(value.slice(-2));
  }

  function taiwanFiscalPeriodKey(value) {
    if (!validTaiwanFiscalPeriod(value)) return null;
    const match = /^([0-9]{2,3})年第([1-4])季$/.exec(value);
    return Number(match[1]) * 4 + Number(match[2]);
  }

  function denseArray(values) {
    if (!Array.isArray(values)) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
    }
    return true;
  }

  function latestTaiwanMonth(values) {
    if (!denseArray(values)) return null;
    return values.reduce((latest, value) => {
      const key = taiwanMonthKey(value);
      return key !== null && (latest === null || key > taiwanMonthKey(latest)) ? value : latest;
    }, null);
  }

  function latestTaiwanFiscalPeriod(values) {
    if (!denseArray(values)) return null;
    return values.reduce((latest, value) => {
      const key = taiwanFiscalPeriodKey(value);
      return key !== null && (latest === null || key > taiwanFiscalPeriodKey(latest)) ? value : latest;
    }, null);
  }

  function hasValidFinancialPeriods(stock, expected) {
    if (!stock || !validTaiwanMonth(stock.rm) || !validTaiwanFiscalPeriod(stock.ep)) return false;
    if (expected && (stock.rm !== expected.revenueMonth || stock.ep !== expected.fiscalPeriod)) return false;
    return true;
  }
  function hasValidNumbers(stock) {
    if (!stock || typeof stock !== "object") return false;
    const pe = numeric(stock.pe), pb = numeric(stock.pb), eps = numeric(stock.eps);
    const ry = numeric(stock.ry), dy = numeric(stock.dy), vol = numeric(stock.vol);
    return pe !== null && pe > 0 && pb !== null && pb > 0
      && eps !== null && eps > 0 && ry !== null
      && dy !== null && dy >= 0 && vol !== null && vol >= 0;
  }
  function isComplete(stock) {
    return hasValidNumbers(stock) && hasMatchingQuoteValuationDate(stock)
      && hasValidSnapshotDates(stock) && hasValidFinancialPeriods(stock);
  }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function score(stock) {
    const pe = numeric(stock && stock.pe), pb = numeric(stock && stock.pb);
    const eps = numeric(stock && stock.eps), ry = numeric(stock && stock.ry);
    const dy = numeric(stock && stock.dy), vol = numeric(stock && stock.vol);
    const p = {
      pe: pe !== null && pe > 0 ? clamp((30 - pe) / 20, 0, 1) * 15 : 0,
      pb: pb !== null && pb > 0 ? clamp((4 - pb) / 3, 0, 1) * 10 : 0,
      eps: eps !== null && eps > 0 ? 20 : 0,
      rv: ry !== null ? clamp(ry, 0, 30) / 30 * 25 : 0,
      dv: dy !== null ? clamp(dy, 0, 6) / 6 * 15 : 0,
      lq: vol !== null ? clamp(vol / 2000000, 0, 1) * 15 : 0
    };
    return {
      have: [pe, pb, eps, ry, dy, vol].filter(value => value !== null).length,
      p, t: p.pe + p.pb + p.eps + p.rv + p.dv + p.lq
    };
  }
  const api = {
    validDate, normalizeSourceDate, validTaiwanMonth, validTaiwanFiscalPeriod,
    taiwanMonthKey, taiwanFiscalPeriodKey, latestTaiwanMonth, latestTaiwanFiscalPeriod,
    hasMatchingQuoteValuationDate, hasValidSnapshotDates,
    hasValidFinancialPeriods, hasValidNumbers, isComplete, score
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ResearchScoring = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
