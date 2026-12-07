"use strict";
const assert = require("node:assert/strict");
const { concentrationReduction } = require("../holdings-risk.js");

const over = concentrationReduction({
  positionValue: 50000, portfolioValue: 100000,
  price: 1000, shares: 50, thresholdPct: 30
});
assert.equal(over.valid, true);
assert.equal(over.sharesToReduce, 29);
assert.ok(over.projectedPct <= 30);
assert.ok((50000 - over.sharesToReduce * 1000) /
  (100000 - over.sharesToReduce * 1000) * 100 <= 30);

const within = concentrationReduction({
  positionValue: 20000, portfolioValue: 100000,
  price: 1000, shares: 20, thresholdPct: 30
});
assert.equal(within.sharesToReduce, 0);
assert.equal(within.currentPct, 20);

const duplicatedLotsAggregated = concentrationReduction({
  positionValue: 40000, portfolioValue: 100000,
  price: 100, shares: 400, thresholdPct: 30
});
assert.equal(duplicatedLotsAggregated.sharesToReduce, 143);
assert.ok(duplicatedLotsAggregated.projectedPct <= 30);

const invalid = concentrationReduction({
  positionValue: 50000, portfolioValue: 100000,
  price: 1000, shares: 50, thresholdPct: 100
});
assert.equal(invalid.valid, false);

console.log("PASS: user-defined concentration limit and required share reduction");
