"use strict";

const assert = require("node:assert/strict");
const { wilderRsi14, ema, macd, macdSeries, mergePricePoints } = require("../technical-indicators.js");

assert.equal(wilderRsi14(Array(14).fill(10)), null, "RSI14 needs 15 closes");
assert.equal(wilderRsi14(Array(15).fill(10)), 50, "flat RSI should be neutral");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => i + 1)), 100, "rising RSI should be 100");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => 15 - i)), 0, "falling RSI should be 0");
assert.ok(Math.abs(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,14,13,12,11,10]) - 69.036153090974) < 1e-9);
assert.equal(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,NaN]), null);
assert.equal(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,null]), null,
  "missing close values must not be interpreted as zero");
assert.equal(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,""]), null,
  "blank close values must not be interpreted as zero");
assert.equal(wilderRsi14(Array.from({ length: 15 }, () => [10])), null,
  "array-valued observations must not be coerced into RSI close prices");
assert.deepEqual(ema([[1],[2],[3]], 2), [],
  "array-valued observations must not be coerced into EMA inputs");
assert.equal(macd(Array.from({ length: 34 }, (_, index) => [100 + index])), null,
  "array-valued observations must not be coerced into MACD prices");
const sparseCloses = Array(15).fill(10);
delete sparseCloses[7];
assert.equal(wilderRsi14(sparseCloses), null, "sparse price arrays must be rejected");
assert.deepEqual(ema([1,2,"",4], 2), [], "blank EMA inputs must be rejected");
assert.equal(macd([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,null]), null,
  "MACD must reject missing observations instead of treating them as zero");

assert.deepEqual(ema([1,2,3,4,5], 3), [null, null, 2, 3, 4], "EMA must use SMA seed and alpha=2/(period+1)");
assert.equal(macd(Array(33).fill(100)), null, "MACD(12,26,9) needs 34 contiguous closes");
const flat = macd(Array(34).fill(100));
assert.ok(flat);
assert.equal(flat.dif, 0);
assert.equal(flat.dea, 0);
assert.equal(flat.histogram, 0);
assert.equal(flat.observations, 34);
const steadyRise = macd(Array.from({ length: 60 }, (_, i) => 100 + i));
assert.ok(steadyRise && steadyRise.dif > 0 && steadyRise.dea > 0);
assert.ok(Math.abs(steadyRise.histogram) < 1e-9,
  "a constant-rate rise should converge to a zero MACD histogram");
const accelerating = macd(Array.from({ length: 60 }, (_, i) => 100 + i * i));
assert.ok(accelerating && accelerating.dif > accelerating.dea && accelerating.histogram > 0,
  "accelerating upward momentum should produce a positive histogram");
assert.equal(macd([1,2,3,4,NaN]), null);
assert.equal(macd(Array(40).fill(1), 12, 26, 0), null);


const flatSeries = macdSeries(Array(40).fill(100));
assert.equal(flatSeries.length, 40);
assert.ok(flatSeries.slice(0, 33).every(value => value === null));
assert.ok(flatSeries.slice(33).every(value => value && value.dif === 0 && value.dea === 0 && value.histogram === 0));
const accelSeries = macdSeries(Array.from({ length: 60 }, (_, i) => 100 + i * i));
assert.ok(accelSeries[33] && accelSeries[59]);
assert.ok(accelSeries[59].histogram > 0);
assert.equal(macdSeries(Array(40).fill(1), 12, 26, 0).length, 0);

const merged = mergePricePoints(
  [
    { data_date: "2024-01-03", close: 103 },
    { data_date: "2024-01-02", close: 102 },
    { data_date: "2024-01-04", close: null },
    { data_date: "bad-date", close: 999 }
  ],
  [104, null, -5],
  ["2024-01-03", "2024-01-05", "2024-01-06"]
);
assert.deepEqual(merged, [
  { date: "2024-01-02", v: 102, source: "R2" },
  { date: "2024-01-03", v: 104, source: "daily" }
], "daily series should override duplicate R2 date; invalid/missing rows are skipped");
assert.deepEqual(mergePricePoints([{data_date:"2024-01-01",close:10}],[11],[]),
  [{date:"2024-01-01",v:10,source:"R2"}],
  "mismatched daily arrays must not corrupt the archive series");
const sparseMonthly = [{ data_date: "2024-01-01", close: 10 }];
sparseMonthly.length = 2;
assert.deepEqual(mergePricePoints(sparseMonthly, [11], ["2024-01-02"]), [
  { date: "2024-01-02", v: 11, source: "daily" }
], "a malformed sparse monthly source must not prevent valid daily prices from being used");
const sparseDaily = [11, 12];
delete sparseDaily[1];
assert.deepEqual(mergePricePoints(
  [{ data_date: "2024-01-01", close: 10 }],
  sparseDaily,
  ["2024-01-02", "2024-01-03"]
), [{ date: "2024-01-01", v: 10, source: "R2" }],
"a sparse daily source must be ignored while valid monthly history remains available");
const sparseDates = ["2024-01-02", "2024-01-03"];
delete sparseDates[1];
assert.deepEqual(mergePricePoints(
  [{ data_date: "2024-01-01", close: 10 }],
  [11, 12],
  sparseDates
), [{ date: "2024-01-01", v: 10, source: "R2" }],
"a sparse daily date axis must not align or overwrite valid monthly observations");
assert.deepEqual(mergePricePoints(
  [{data_date:"2024-02-31",close:99},{data_date:"2024-02-29",close:20}],
  [21,22],["2024-02-30","2024-02-29"]
),[{date:"2024-02-29",v:22,source:"daily"}],
"impossible calendar dates must never enter chart indicators");
assert.deepEqual(mergePricePoints(
  [{data_date:"2024-01-01",close:true}],[false],["2024-01-01"]
),[],"boolean values must not be coerced into stock prices");
assert.deepEqual(mergePricePoints(
  [{data_date:"2024-01-01",close:[100]}],[[101]],["2024-01-01"]
),[],"array-valued monthly and daily closes must not be coerced into prices");

console.log("PASS: RSI14, EMA, MACD, and R2/daily historical-series merge");
