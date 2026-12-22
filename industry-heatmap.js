(function (root) {
  "use strict";

  const Numbers = typeof module !== "undefined" && module.exports
    ? require("./numeric-values.js")
    : root.AppNumbers;
  const MARKETS = new Set(["上市", "上櫃"]);

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function finite(value) {
    return Numbers ? Numbers.parse(value) : null;
  }

  function denseArray(values) {
    if (!Array.isArray(values)) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
    }
    return true;
  }

  function median(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function aggregate(stocks, market, options = {}) {
    if (!Array.isArray(stocks)) {
      return { ok: false, reason: "股票資料格式無效。", groups: [], dataDate: null };
    }
    if (!denseArray(stocks)) {
      return { ok: false, reason: "股票資料包含缺漏項目；為避免少算，暫不產生產業熱圖。", groups: [], dataDate: null };
    }
    options = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    if (!MARKETS.has(market)) {
      return { ok: false, reason: "請分別選擇上市或上櫃市場。", groups: [], dataDate: null };
    }
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const maxAgeDays = Number.isFinite(options.maxAgeDays) ? options.maxAgeDays : 5;
    if (maxAgeDays < 0 || maxAgeDays > 31) {
      return { ok: false, reason: "資料新鮮度範圍無效。", groups: [], dataDate: null };
    }

    const candidates = stocks.filter(stock => stock && typeof stock === "object" &&
      !Array.isArray(stock) && stock.mk === market);
    const validRows = [];
    let excludedMissing = 0;
    let excludedStale = 0;
    let excludedNoIndustry = 0;

    candidates.forEach(stock => {
      if (typeof stock.ind !== "string" || !stock.ind.trim()) {
        excludedNoIndustry += 1;
        return;
      }
      const close = finite(stock.close);
      const change = finite(stock.chg);
      const previousClose = close === null || change === null ? null : close - change;
      if (close === null || change === null || close <= 0 ||
          previousClose === null || !Number.isFinite(previousClose) || previousClose <= 0 ||
          !validDate(stock.pd)) {
        excludedMissing += 1;
        return;
      }
      const [quoteYear, quoteMonth, quoteDay] = stock.pd.split("-").map(Number);
      const quoteTimestamp = Date.UTC(quoteYear, quoteMonth - 1, quoteDay);
      const taiwanNow = new Date(now + 8 * 60 * 60 * 1000);
      const taiwanToday = Date.UTC(
        taiwanNow.getUTCFullYear(), taiwanNow.getUTCMonth(), taiwanNow.getUTCDate()
      );
      const ageDays = Math.floor((taiwanToday - quoteTimestamp) / 86400000);
      if (ageDays < 0 || ageDays > maxAgeDays) {
        excludedStale += 1;
        return;
      }
      validRows.push({
        code: String(stock.code || ""),
        industry: stock.ind.trim(),
        date: stock.pd,
        changePct: change / previousClose * 100,
        volume: (() => {
          const value = finite(stock.vol);
          return value !== null && value >= 0 ? value : null;
        })()
      });
    });

    const dates = Array.from(new Set(validRows.map(row => row.date)));
    if (dates.length > 1) {
      return {
        ok: false,
        reason: "同一市場的行情日期不一致；為避免混算，暫不產生產業熱圖。",
        groups: [], dataDate: null, mixedDates: dates.sort(),
        eligibleStocks: 0, excludedMissing, excludedStale, excludedNoIndustry
      };
    }

    const grouped = new Map();
    validRows.forEach(row => {
      if (!grouped.has(row.industry)) {
        grouped.set(row.industry, {
          industry: row.industry, returns: [], stockCount: 0,
          advances: 0, declines: 0, unchanged: 0,
          totalVolume: 0, missingVolumeCount: 0, volumeOverflow: false
        });
      }
      const group = grouped.get(row.industry);
      group.returns.push(row.changePct);
      group.stockCount += 1;
      if (row.changePct > 0) group.advances += 1;
      else if (row.changePct < 0) group.declines += 1;
      else group.unchanged += 1;
      if (row.volume === null) {
        group.missingVolumeCount += 1;
      } else if (!group.volumeOverflow) {
        const nextVolume = group.totalVolume + row.volume;
        if (Number.isFinite(nextVolume)) group.totalVolume = nextVolume;
        else group.volumeOverflow = true;
      }
    });

    const groups = Array.from(grouped.values()).map(group => ({
      industry: group.industry,
      medianChangePct: median(group.returns),
      stockCount: group.stockCount,
      advances: group.advances,
      declines: group.declines,
      unchanged: group.unchanged,
      totalVolume: group.missingVolumeCount || group.volumeOverflow ? null : group.totalVolume,
      volumeObservedCount: group.stockCount - group.missingVolumeCount,
      missingVolumeCount: group.missingVolumeCount,
      volumeOverflow: group.volumeOverflow
    })).sort((a, b) =>
      b.medianChangePct - a.medianChangePct ||
      b.stockCount - a.stockCount ||
      a.industry.localeCompare(b.industry, "zh-Hant")
    );

    return {
      ok: true,
      market,
      dataDate: dates[0] || null,
      groups,
      eligibleStocks: validRows.length,
      excludedMissing,
      excludedStale,
      excludedNoIndustry
    };
  }

  const api = { validDate, finite, median, aggregate };
  root.IndustryHeatmap = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
