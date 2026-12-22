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
      up: 0, down: 0, flat: 0, validRows: 0, volume: 0, volumeCount: 0
    };
    if (!records) return result;
    records.forEach(record => {
      if (!record || typeof record !== "object" || Array.isArray(record)) return;
      const change = number(record.Change);
      if (change === null) return;
      result.validRows += 1;
      if (change > 0) result.up += 1;
      else if (change < 0) result.down += 1;
      else result.flat += 1;
      const shares = number(record[volumeField]);
      if (shares !== null && shares > 0) {
        result.volume += shares;
        result.volumeCount += 1;
      }
    });
    return result;
  }

  function sumField(records, field) {
    if (!denseArray(records) || typeof field !== "string" || !field) return null;
    let total = 0;
    let count = 0;
    for (const record of records) {
      if (!record || typeof record !== "object" || Array.isArray(record)) continue;
      const value = number(record[field]);
      if (value === null) continue;
      total += value;
      if (!Number.isFinite(total)) return null;
      count += 1;
    }
    return count ? { total, count } : null;
  }

  function combine(left, right) {
    return {
      available: true, date: left.date,
      up: left.up + right.up, down: left.down + right.down,
      flat: left.flat + right.flat, validRows: left.validRows + right.validRows,
      volume: left.volume + right.volume, volumeCount: left.volumeCount + right.volumeCount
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
