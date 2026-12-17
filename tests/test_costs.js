const assert = require("node:assert/strict");
const Costs = require("../costs.js");

const params = { rate: 0.001425, disc: 1, minFee: 20, tax: 0.003 };
const trade = Costs.trade(100, 110, 100, params);
assert.equal(trade.ba, 10000);
assert.equal(trade.bf, 20, "minimum buy fee applies");
assert.equal(trade.bc, 10020);
assert.equal(trade.sa, 11000);
assert.equal(trade.sf, 20, "minimum sell fee applies");
assert.equal(trade.st, 33, "sell-side tax is calculated");
assert.equal(trade.net, 10947);
assert.equal(trade.pnl, 927);

const shares = Costs.size({
  invest: 10000,
  capital: 100000,
  maxLoss: 1000,
  maxPct: 10,
  buy: 100,
  stop: 90,
  unit: 1
}, params);
assert.equal(shares, 93, "position size must satisfy investment and loss limits");
const loss = Costs.trade(100, 90, shares, params);
assert.ok(-loss.pnl <= 1000, "calculated stop loss must not exceed risk budget");

const boundedByTotalCapital = Costs.size({
  invest: 20000,
  capital: 1000,
  maxLoss: 10000,
  maxPct: 0,
  buy: 100,
  stop: 90,
  unit: 1
}, params);
const boundedTrade = Costs.trade(100, 100, boundedByTotalCapital, params);
assert.ok(boundedByTotalCapital > 0);
assert.ok(boundedTrade.bc <= 1000,
  "zero percent cap disables only the percentage cap; total capital remains an absolute ceiling");


const tinyPrice = Costs.size({
  invest: 1e308,
  capital: 1e308,
  maxLoss: 1e308,
  maxPct: 0,
  buy: 1e-308,
  stop: 5e-309,
  unit: 1
}, params);
assert.equal(tinyPrice, 0,
  "overflowing theoretical share bounds must return safely instead of entering an endless decrement loop");

assert.equal(Costs.size({
  invest: 10000, capital: 100000, maxLoss: 1000, maxPct: 0,
  buy: 100, stop: 90, unit: 0
}, params), 0, "invalid lot units must be rejected");
assert.equal(Costs.size({
  invest: 10000, capital: 100000, maxLoss: 1000, maxPct: 0,
  buy: 100, stop: 90, unit: 1
}, { rate: -0.01, disc: 1, minFee: 20, tax: 0.003 }), 0,
  "negative fee parameters must not create artificial buying power");
assert.equal(Costs.size({
  invest: 10000, capital: 100000, maxLoss: 1000, maxPct: 0,
  buy: 100, stop: 90, unit: 1
}, { rate: 0.001, disc: 1, minFee: 20, tax: NaN }), 0,
  "non-finite tax parameters must be rejected");
assert.equal(Costs.size({
  invest: 10000, capital: 100000, maxLoss: 1000, maxPct: 0,
  buy: 100, stop: 90, unit: 1
}, params), 93, "binary search must preserve the prior exact position-size result");

console.log("PASS: transaction fees, tax, net P&L, and position sizing");
