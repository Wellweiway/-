"use strict";
const assert = require("node:assert/strict");
const { marketValue, concentrationReduction, positionSizing } = require("../holdings-risk.js");
const Costs = require("../costs.js");
const params = { rate: 0.001425, disc: 1, minFee: 20, tax: 0.003 };

assert.equal(marketValue(123.45, 10), 1234.5);
assert.equal(marketValue(0, 10), null);
assert.equal(marketValue(123.45, 0), null);
assert.equal(marketValue(123.45, 1.5), null);
assert.equal(marketValue(true, 10), null, "boolean prices are not valid market observations");
assert.equal(marketValue(123.45, true), null, "boolean share counts are not valid");
assert.equal(marketValue(123.45, Number.MAX_SAFE_INTEGER + 1), null,
  "unsafe share counts must not enter portfolio valuation");
assert.equal(marketValue(1e308, 2), null, "overflowed position values must be rejected");
assert.equal(marketValue("1,234.5", "10"), 12345,
  "valid grouped numeric strings remain supported");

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
assert.equal(concentrationReduction({
  positionValue: 120000, portfolioValue: 100000,
  price: 100, shares: 1200, thresholdPct: 30
}).valid, false, "a position cannot exceed the total portfolio value");
assert.equal(concentrationReduction({
  positionValue: 50000, portfolioValue: 100000,
  price: 900, shares: 50, thresholdPct: 30
}).valid, false, "the position value must agree with its price and share count");
assert.equal(concentrationReduction({
  positionValue: true, portfolioValue: 100000,
  price: 100, shares: 1200, thresholdPct: 30
}).valid, false, "boolean amounts are not valid");
assert.equal(concentrationReduction({
  positionValue: 50000, portfolioValue: 100000,
  price: 100, shares: Number.MAX_SAFE_INTEGER + 1, thresholdPct: 30
}).valid, false, "unsafe share counts must be rejected");

const safeSize = positionSizing({
  buy: 100, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: 0, mode: "auto", params
}, Costs);
assert.equal(safeSize.valid, true);
assert.ok(safeSize.shares > 0);
assert.equal(safeSize.riskLimited, false);
const safeLoss = Costs.trade(100, 90, safeSize.shares, params);
assert.ok(-safeLoss.pnl <= 10000);

const riskLimited = positionSizing({
  buy: 100, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10, maxPct: 0, mode: "auto", params
}, Costs);
assert.equal(riskLimited.valid, true);
assert.equal(riskLimited.shares, 0, "must not expose relaxed shares as a buy suggestion");
assert.equal(riskLimited.riskLimited, true);
assert.ok(riskLimited.affordableShares > 0);

const noAffordableBoardLot = positionSizing({
  buy: 100, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: 0, mode: "1000", params
}, Costs);
assert.equal(noAffordableBoardLot.shares, 0);
assert.equal(noAffordableBoardLot.riskLimited, false);

const fullAllocationLimit = positionSizing({
  buy: 100, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: 100, mode: "auto", params
}, Costs);
assert.equal(fullAllocationLimit.valid, true);
assert.ok(fullAllocationLimit.shares > 0);

const invalidPctSizing = positionSizing({
  buy: 100, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: 101, mode: "auto", params
}, Costs);
assert.equal(invalidPctSizing.valid, false);

const invalidBooleanSizing = positionSizing({
  buy: true, stop: 90, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: false, mode: "auto", params
}, Costs);
assert.equal(invalidBooleanSizing.valid, false,
  "boolean values must not be coerced into investment amounts");

const invalidSizing = positionSizing({
  buy: 100, stop: 100, invest: 20000, capital: 100000,
  maxLoss: 10000, maxPct: 0, mode: "auto", params
}, Costs);
assert.equal(invalidSizing.valid, false);
assert.equal(invalidSizing.shares, 0);

console.log("PASS: strict portfolio arithmetic and risk-constrained position sizing");
