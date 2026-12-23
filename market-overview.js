(function (root) {
  "use strict";

  const Numbers = typeof module !== "undefined" && module.exports
    ? require("./numeric-values.js")
    : root.AppNumbers;

  function number(value) {
    return Numbers ? Numbers.parse(value) : null;
  }

  function validDate(value) {
    if (typeof value !== "string") return null;
    const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
    if (!match) return null;
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day ? value : null;
  }

  function denseArray(values) {
    if (!Array.isArray(values)) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
    }
    return true;
  }

  function summarize(snapshot, volumeField) {
    const records = snapshot && denseArray(snapshot.records) ? snapshot.records : null;
    const rawDate = snapshot && snapshot.meta ? snapshot.meta.data_date : null;
    const result = {
      available: !!records,
      date: validDate(rawDate),
      up: 0, down: 0, flat: 0, validRows: 0,
      volume: null, volumeCount: 0, volumeRows: records ? records.length : 0,
      volumeComplete: !!(records && records.length)
    };
    if (!records) return result;
    let volumeTotal = 0;
    records.forEach(record => {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        result.volumeComplete = false;
        return;
      }

      // Turnover is a source-wide total, not just the sum of rows whose
      // percentage change happened to parse. Include zero-volume observations;
      // if any source row lacks a valid non-negative volume, fail closed.
      const shares = number(record[volumeField]);
      if (shares === null || shares < 0) {
        result.volumeComplete = false;
      } else {
        volumeTotal += shares;
        result.volumeCount += 1;
        if (!Number.isFinite(volumeTotal)) result.volumeComplete = false;
      }

      const change = number(record.Change);
      if (change === null) return;
      result.validRows += 1;
      if (change > 0) result.up += 1;
      else if (change < 0) result.down += 1;
      else result.flat += 1;
    });
    result.volume = result.volumeComplete ? volumeTotal : null;
    return result;
  }

  function sumField(records, field) {
    if (!denseArray(records) || !records.length ||
        typeof field !== "string" || !field) return null;
    let total = 0;
    let count = 0;
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) return null;
      const value = number(record[field]);
      // Do not present a partial subtotal as the market-wide institutional
      // total. Missing, malformed, or coercible values invalidate the result.
      if (value === null) return null;
      total += value;
      if (!Number.isFinite(total)) return null;
      count += 1;
    }
    return count === records.length
      ? { total, count, totalRows: records.length, complete: true }
      : null;
  }

  function combine(left, right) {
    const volume = left.volumeComplete && right.volumeComplete
      ? left.volume + right.volume
      : null;
    const volumeComplete = volume !== null && Number.isFinite(volume);
    return {
      available: true, date: left.date,
      up: left.up + right.up, down: left.down + right.down,
      flat: left.flat + right.flat, validRows: left.validRows + right.validRows,
      volume: volumeComplete ? volume : null,
      volumeCount: left.volumeCount + right.volumeCount,
      volumeRows: left.volumeRows + right.volumeRows,
      volumeComplete
    };
  }

  function summarizePair(twse, tpex) {
    const listed = summarize(twse, "TradeVolume");
    const otc = summarize(tpex, "TradingShares");
    const datesMatch = !!listed.date && listed.date === otc.date;
    const combined = datesMatch && listed.available && otc.available &&
      listed.validRows > 0 && otc.validRows > 0 ? combine(listed, otc) : null;
    return { listed, otc, datesMatch, combined };
  }

  const api = { validDate, summarize, summarizePair, sumField };
  root.MarketOverview = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
