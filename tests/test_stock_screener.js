"use strict";

const assert = require("node:assert/strict");
const StockScreener = require("../stock-screener.js");

const stocks = [
  { code: "2330", name: "台積電", mk: "上市", ind: "半導體業", pe: 22, pb: 5, eps: 12, ry: 18, dy: 2.5, vol: 30000000, chg: 1.2 },
  { code: "2454", name: "聯發科", mk: "上市", ind: "半導體業", pe: 18, pb: 3, eps: 20, ry: 25, dy: 4, vol: 5000000, chg: 2.1 },
  { code: "2317", name: "鴻海", mk: "上市", ind: "其他電子業", pe: 12, pb: 1.5, eps: 11, ry: -3, dy: 5, vol: 12000000, chg: -0.5 },
  { code: "6488", name: "環球晶", mk: "上櫃", ind: "半導體業", pe: null, pb: 2, eps: 8, ry: 10, dy: 0, vol: 800000, chg: 0.1 },
  { code: "3105", name: "穩懋", mk: "上櫃", ind: "半導體業", pe: 40, pb: 4, eps: -1, ry: 30, dy: null, vol: 2000000, chg: 3 }
];

function main() {
  const filtered = StockScreener.runScreener(stocks, {
    market: "上市",
    industry: "半導體業",
    maxPe: 25,
    maxPb: 5,
    minEps: 10,
    minRevenueGrowth: 15,
    minDividendYield: 2,
    minVolume: 1000000,
    sortBy: "growth"
  });
  assert.equal(filtered.ok, true);
  assert.deepEqual(filtered.results.map(stock => stock.code), ["2454", "2330"]);
  assert.equal(filtered.scanned, 2);
  assert.equal(filtered.totalMatches, 2);

  const excludesMissing = StockScreener.runScreener(stocks, {
    market: "上櫃",
    minDividendYield: 0,
    minVolume: 0,
    sortBy: "volume"
  });
  assert.equal(excludesMissing.ok, true);
  assert.deepEqual(excludesMissing.results.map(stock => stock.code), ["6488"]);
  assert.equal(excludesMissing.excludedMissing, 1);
  assert.equal(excludesMissing.missing.dy, 1);

  const sortByPe = StockScreener.runScreener(stocks, { sortBy: "pe" });
  assert.deepEqual(sortByPe.results.slice(0, 3).map(stock => stock.code), ["2317", "2454", "2330"]);


  const percentSorted = StockScreener.runScreener([
    { code: "1001", mk: "上市", close: 102, chg: 2 },
    { code: "1002", mk: "上市", close: 105, chg: 1 }
  ], { sortBy: "change" });
  assert.deepEqual(percentSorted.results.map(stock => stock.code), ["1001", "1002"],
    "change sorting must compare percentage returns, not raw point changes");

  const zeroValues = StockScreener.runScreener([
    { code: "0001", mk: "上市", ind: "X", pe: 10, pb: 1, eps: 0, ry: -5, dy: 0, vol: 0, chg: 0 }
  ], { minEps: 0, minRevenueGrowth: -5, minDividendYield: 0, minVolume: 0 });
  assert.equal(zeroValues.totalMatches, 1, "observed zero yield and volume and negative revenue growth remain valid");

  assert.equal(StockScreener.runScreener(stocks, { maxPe: 0 }).ok, false);
  assert.equal(StockScreener.runScreener(stocks, { minVolume: -1 }).ok, false);
  assert.equal(StockScreener.runScreener(stocks, { sortBy: "random" }).ok, false);
  assert.equal(StockScreener.runScreener({}, {}).ok, false);
  assert.equal(StockScreener.runScreener(stocks, {}, 0).ok, false);
  assert.equal(StockScreener.numeric(Infinity), null);
  assert.equal(StockScreener.numeric(true), null);
  assert.equal(StockScreener.numeric(""), null);
  assert.equal(StockScreener.normalizeCriteria({ maxPe: "1,2" }).errors.length > 0, true);
  assert.equal(StockScreener.numeric([20]), null,
    "arrays must not be coerced into numeric stock observations");
  assert.equal(StockScreener.normalizeCriteria({ maxPe: [20] }).errors.length > 0, true,
    "array-valued thresholds must not pass input validation");
  const coercedStock = StockScreener.runScreener([
    { code: "9999", mk: "上市", pe: [10] }
  ], { maxPe: 20 });
  assert.equal(coercedStock.totalMatches, 0);
  assert.equal(coercedStock.excludedMissing, 1);
  assert.equal(coercedStock.missing.pe, 1,
    "array-valued PE must be reported as missing rather than accepted as 10");
  const sparseUniverse = stocks.slice();
  delete sparseUniverse[1];
  const sparseUniverseResult = StockScreener.runScreener(sparseUniverse, {});
  assert.equal(sparseUniverseResult.ok, false,
    "a sparse stock universe must be rejected instead of silently omitting a security");
  assert.match(sparseUniverseResult.errors[0], /包含缺漏項目/);


  const now = Date.parse("2026-12-17T06:00:00.000Z");
  const expectedPeriods = {
    "上市": { revenueMonth: "11510", fiscalPeriod: "115年第3季" },
    "上櫃": { revenueMonth: "11510", fiscalPeriod: "115年第3季" }
  };
  const strictUniverse = stocks.map(stock => ({
    ...stock, pd: "2026-12-17", vd: "2026-12-17",
    rm: "11510", rd: "2026-11-17",
    ep: "115年第3季", ed: "2026-11-24"
  }));
  const strictOptions = {
    validatePeriods: true, expectedPeriods, now, maxAgeDays: 5
  };
  const strictFiltered = StockScreener.runScreener(strictUniverse, {
    market: "上市", maxPe: 25, minEps: 10,
    minRevenueGrowth: 15, minDividendYield: 2, sortBy: "growth"
  }, 100, strictOptions);
  assert.deepEqual(strictFiltered.results.map(stock => stock.code), ["2454", "2330"]);
  assert.equal(strictFiltered.excludedInconsistent, 0);

  const inconsistentUniverse = [
    { ...strictUniverse[0], code: "9901", vd: "2026-12-16" },
    { ...strictUniverse[0], code: "9902", rm: "11509" },
    { ...strictUniverse[0], code: "9903", ep: "115年第2季" },
    { ...strictUniverse[0], code: "9904", pd: "2026-12-01", vd: "2026-12-01" },
    { ...strictUniverse[0], code: "9905", pd: "2026-12-18", vd: "2026-12-18" }
  ];
  const inconsistentResult = StockScreener.runScreener(inconsistentUniverse, {
    minEps: 0, minRevenueGrowth: -100, minDividendYield: 0, sortBy: "volume"
  }, 100, strictOptions);
  assert.equal(inconsistentResult.totalMatches, 0);
  assert.equal(inconsistentResult.excludedInconsistent, 5);
  assert.equal(inconsistentResult.inconsistent.valuationDate, 1);
  assert.equal(inconsistentResult.inconsistent.revenuePeriod, 1);
  assert.equal(inconsistentResult.inconsistent.fiscalPeriod, 1);
  assert.equal(inconsistentResult.inconsistent.quoteDate, 2);

  const invalidDateResult = StockScreener.runScreener([
    { ...strictUniverse[0], pd: "2026-02-30", vd: "2026-02-30" }
  ], {}, 100, strictOptions);
  assert.equal(invalidDateResult.excludedInconsistent, 1);
  assert.equal(StockScreener.validDate("2026-02-30"), false);
  assert.equal(StockScreener.validRevenueMonth("11513"), false);
  assert.equal(StockScreener.validFiscalPeriod("115年第5季"), false);
  assert.equal(StockScreener.quoteIsFresh("2026-12-01", now, 5), false);


  const presetCriteria = {
    market: "上市", industry: "半導體業", sortBy: "growth",
    maxPe: 25, maxPb: null, minEps: 5,
    minRevenueGrowth: 10, minDividendYield: null, minVolume: 1000000
  };
  const saved = StockScreener.savePreset([], "成長型半導體", presetCriteria, "sc_growth");
  assert.equal(saved.ok, true);
  assert.equal(StockScreener.validatePresets(saved.presets), true);
  assert.equal(saved.preset.criteria.market, "上市");
  assert.equal(StockScreener.savePreset(saved.presets, "成長型半導體", presetCriteria, "sc_duplicate").ok, false,
    "preset names must be unique");
  assert.equal(StockScreener.savePreset(saved.presets, "另一組", presetCriteria, "sc_growth").ok, false,
    "preset IDs must be unique");
  assert.equal(StockScreener.savePreset([], "  ", presetCriteria, "sc_blank").ok, false);
  assert.equal(StockScreener.savePreset([], "條件", { ...presetCriteria, maxPe: 0 }, "sc_invalid").ok, false);
  assert.equal(StockScreener.validPreset({ ...saved.preset, criteria: null }), false);
  assert.equal(StockScreener.validPreset({ ...saved.preset, criteria: {} }), false);
  assert.equal(StockScreener.validPreset({ ...saved.preset, name: "bad\u0001name" }), false);
  const fullPresetList = Array.from({ length: 50 }, (_, index) => ({
    ...saved.preset, id: "sc_full_" + index, name: "組合 " + index
  }));
  assert.equal(StockScreener.savePreset(fullPresetList, "第 51 組", presetCriteria, "sc_51").ok, false,
    "the app must not create more than 50 saved screeners");

  assert.equal(StockScreener.validatePresets([
    saved.preset, { ...saved.preset, id: "sc_second", name: "成長型半導體" }
  ]), false, "duplicate preset names invalidate imported backups");
  assert.equal(StockScreener.validatePresets(Array(51).fill(saved.preset)), false);
  assert.equal(StockScreener.validatePresets(new Array(1)), false,
    "sparse saved-screener arrays must be rejected instead of skipping missing slots");
  const removedPreset = StockScreener.removePreset(saved.presets, "sc_growth");
  assert.equal(removedPreset.ok, true);
  assert.equal(removedPreset.presets.length, 0);
  assert.equal(StockScreener.removePreset([], "missing").ok, false);

  const before = JSON.stringify(stocks);
  StockScreener.runScreener(stocks, { minEps: 0 });
  assert.equal(JSON.stringify(stocks), before, "screener must not mutate source stock objects");
  console.log("PASS: custom stock screening, missing-data exclusion, zero/negative observations, filters, sorting, and input validation");
}

main();
