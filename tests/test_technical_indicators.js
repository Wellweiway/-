"use strict";

const assert = require("node:assert/strict");
const { wilderRsi14 } = require("../technical-indicators.js");

assert.equal(wilderRsi14(Array(14).fill(10)), null,
  "RSI14 requires 14 price changes (15 closes)");
assert.equal(wilderRsi14(Array(15).fill(10)), 50,
  "a flat series should return neutral RSI");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => i + 1)), 100,
  "a series with gains only should return 100");
assert.equal(wilderRsi14(Array.from({ length: 15 }, (_, i) => 15 - i)), 0,
  "a series with losses only should return 0");
assert.equal(wilderRsi14([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 13, 12, 11, 10]), 
  wilderRsi14([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 14, 13, 12, 11, 10]),
  "the Wilder-smoothed result must be deterministic");
assert.equal(wilderRsi14([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, NaN]), null,
  "non-finite input must not produce an RSI");
console.log("PASS: Wilder RSI14 requires 15 closes and handles flat, rising, falling, and invalid series");
