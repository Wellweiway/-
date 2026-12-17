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

  const before = JSON.stringify(stocks);
  StockScreener.runScreener(stocks, { minEps: 0 });
  assert.equal(JSON.stringify(stocks), before, "screener must not mutate source stock objects");
  console.log("PASS: custom stock screening, missing-data exclusion, zero/negative observations, filters, sorting, and input validation");
}

main();
