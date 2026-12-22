"use strict";

const assert = require("node:assert/strict");
const IndustryHeatmap = require("../industry-heatmap.js");

const now = Date.parse("2026-12-17T06:00:00.000Z");
const stocks = [
  { code: "2330", name: "台積電", mk: "上市", ind: "半導體業", close: 105, chg: 5, vol: 1000, pd: "2026-12-17" },
  { code: "2454", name: "聯發科", mk: "上市", ind: "半導體業", close: 102, chg: 2, vol: 800, pd: "2026-12-17" },
  { code: "2317", name: "鴻海", mk: "上市", ind: "其他電子業", close: 98, chg: -2, vol: 500, pd: "2026-12-17" },
  { code: "6488", name: "環球晶", mk: "上櫃", ind: "半導體業", close: 50, chg: 0, vol: 100, pd: "2026-12-17" },
  { code: "3105", name: "穩懋", mk: "上櫃", ind: "半導體業", close: 45, chg: -1, vol: 200, pd: "2026-12-17" },
  { code: "3000", name: "舊資料", mk: "上市", ind: "半導體業", close: 100, chg: 2, vol: 100, pd: "2026-12-01" },
  { code: "3001", name: "缺資料", mk: "上市", ind: "半導體業", close: 100, chg: null, vol: 100, pd: "2026-12-17" },
  { code: "3002", name: "無產業", mk: "上市", ind: "", close: 100, chg: 1, vol: 100, pd: "2026-12-17" },
  { code: "3003", name: "壞前收", mk: "上市", ind: "半導體業", close: 1, chg: 2, vol: 100, pd: "2026-12-17" }
];

function main() {
  const sparseStocks = stocks.slice();
  delete sparseStocks[1];
  const sparseResult = IndustryHeatmap.aggregate(sparseStocks, "上市", { now });
  assert.equal(sparseResult.ok, false,
    "industry heatmap must reject sparse stock arrays instead of silently omitting a security");
  assert.match(sparseResult.reason, /包含缺漏項目/);

  const listed = IndustryHeatmap.aggregate(stocks, "上市", { now });
  assert.equal(listed.ok, true);
  assert.equal(listed.dataDate, "2026-12-17");
  assert.equal(listed.eligibleStocks, 3);
  assert.equal(listed.excludedMissing, 2);
  assert.equal(listed.excludedStale, 1);
  assert.equal(listed.excludedNoIndustry, 1);
  assert.deepEqual(listed.groups.map(group => group.industry), ["半導體業", "其他電子業"]);
  assert.equal(listed.groups[0].stockCount, 2);
  assert.equal(listed.groups[0].advances, 2);
  assert.equal(listed.groups[0].medianChangePct, (5 / 100 * 100 + 2 / 100 * 100) / 2);
  assert.equal(listed.groups[1].declines, 1);
  assert.equal(listed.groups[0].totalVolume, 1800);
  assert.equal(listed.groups[0].volumeObservedCount, 2);
  assert.equal(listed.groups[0].missingVolumeCount, 0);

  const otc = IndustryHeatmap.aggregate(stocks, "上櫃", { now });
  assert.equal(otc.ok, true);
  assert.equal(otc.eligibleStocks, 2);
  assert.equal(otc.groups[0].unchanged, 1);
  assert.equal(otc.groups[0].declines, 1);

  assert.equal(IndustryHeatmap.finite([105]), null,
    "array values must not be coerced into numeric market observations");
  assert.equal(IndustryHeatmap.finite(true), null,
    "boolean values must not be coerced into numeric market observations");
  const coercedRows = IndustryHeatmap.aggregate([
    { code: "9901", mk: "上市", ind: "A", close: [105], chg: 5, pd: "2026-12-17" },
    { code: "9902", mk: "上市", ind: "A", close: 105, chg: true, pd: "2026-12-17" },
    { code: "9903", mk: "上市", ind: "A", close: "1,05", chg: 5, pd: "2026-12-17" }
  ], "上市", { now });
  assert.equal(coercedRows.ok, true);
  assert.equal(coercedRows.eligibleStocks, 0);
  assert.equal(coercedRows.excludedMissing, 3,
    "coercible arrays, booleans and malformed numeric grouping must be excluded");
  const nullOptions = IndustryHeatmap.aggregate(stocks, "上市", null);
  assert.equal(nullOptions.ok, true, "non-object optional settings should safely use defaults");

  const incompleteVolume = IndustryHeatmap.aggregate([
    { code: "9001", mk: "上市", ind: "A", close: 105, chg: 5, pd: "2026-12-17" },
    { code: "9002", mk: "上市", ind: "A", close: 102, chg: 2, vol: "1,2", pd: "2026-12-17" }
  ], "上市", { now });
  assert.equal(incompleteVolume.ok, true,
    "missing volume must not remove an otherwise valid price-return observation");
  assert.equal(incompleteVolume.eligibleStocks, 2);
  assert.equal(incompleteVolume.groups[0].medianChangePct, 3.5);
  assert.equal(incompleteVolume.groups[0].totalVolume, null,
    "partial or malformed industry volume must be unavailable, not displayed or returned as zero");
  assert.equal(incompleteVolume.groups[0].volumeObservedCount, 0);
  assert.equal(incompleteVolume.groups[0].missingVolumeCount, 2);

  const volumeOverflow = IndustryHeatmap.aggregate([
    { code: "9003", mk: "上市", ind: "B", close: 105, chg: 5, vol: Number.MAX_VALUE, pd: "2026-12-17" },
    { code: "9004", mk: "上市", ind: "B", close: 102, chg: 2, vol: Number.MAX_VALUE, pd: "2026-12-17" }
  ], "上市", { now });
  assert.equal(volumeOverflow.ok, true);
  assert.equal(volumeOverflow.groups[0].totalVolume, null,
    "overflowed industry volume totals must be marked unavailable");
  assert.equal(volumeOverflow.groups[0].volumeOverflow, true);

  const overflow = IndustryHeatmap.aggregate([
    { code: "9", mk: "上市", ind: "X", close: Number.MAX_VALUE, chg: -Number.MAX_VALUE, pd: "2026-12-17" }
  ], "上市", { now });
  assert.equal(overflow.ok, true);
  assert.equal(overflow.eligibleStocks, 0, "overflowed previous closes must be excluded");
  assert.equal(overflow.excludedMissing, 1);

  const taiwanMidnight = IndustryHeatmap.aggregate([
    { code: "2330", mk: "上市", ind: "半導體業", close: 105, chg: 5, vol: 1000, pd: "2026-12-17" }
  ], "上市", { now: Date.parse("2026-12-16T16:30:00.000Z"), maxAgeDays: 5 });
  assert.equal(taiwanMidnight.ok, true);
  assert.equal(taiwanMidnight.eligibleStocks, 1,
    "a Taiwan same-day quote must remain fresh just after Taiwan midnight");

  const mixed = IndustryHeatmap.aggregate([
    { code: "1", mk: "上市", ind: "A", close: 10, chg: 1, pd: "2026-12-16" },
    { code: "2", mk: "上市", ind: "B", close: 10, chg: 1, pd: "2026-12-17" }
  ], "上市", { now });
  assert.equal(mixed.ok, false);
  assert.ok(mixed.reason.includes("日期不一致"));

  assert.equal(IndustryHeatmap.aggregate(stocks, "上市ETF", { now }).ok, false);
  assert.equal(IndustryHeatmap.aggregate({}, "上市", { now }).ok, false);
  assert.equal(IndustryHeatmap.aggregate(stocks, "上市", { now, maxAgeDays: 99 }).ok, false);

  const snapshot = JSON.stringify(stocks);
  IndustryHeatmap.aggregate(stocks, "上市", { now });
  assert.equal(JSON.stringify(stocks), snapshot, "aggregation must not mutate stock objects");

  console.log("PASS: industry heatmap median returns, market isolation, freshness, mixed-date rejection, and missing data");
}

main();
