"use strict";

const assert = require("node:assert/strict");
const { wilderRsi14, ema, macd } = require("../technical-indicators.js");

assert.equal(wilderRsi14(Array(14).fill(10)), null, "RSI14 needs 15 closes");
assert.equal(wilderRsi14(Array(15).fill(10)), 50, "flat RSI should be neutral");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => i + 1)), 100, "rising RSI should be 100");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => 15 - i)), 0, "falling RSI should be 0");
assert.ok(Math.abs(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,14,13,12,11,10]) - 69.036153090974) < 1e-9);
assert.equal(wilderRsi14([1,2,3,4,5,6,7,8,9,10,11,12,13,14,NaN]), null);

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

console.log("PASS: RSI14, EMA seed, and MACD(12,26,9) history requirements");
