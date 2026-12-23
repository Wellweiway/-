"use strict";
const assert = require("node:assert/strict");
const {
  normalizeSourceDate, validTaiwanMonth, validTaiwanFiscalPeriod,
  latestTaiwanMonth, latestTaiwanFiscalPeriod, hasMatchingQuoteValuationDate,
  hasValidSnapshotDates, hasValidFinancialPeriods, isComplete, score
} = require("../research-scoring");

const complete = {
  pe: 10, pb: 1, eps: 2, ry: 15, dy: 3, vol: 1000000,
  pd: "2026-12-16", vd: "2026-12-16", rd: "2026-12-16", ed: "2026-12-17",
  rm: "11511", ep: "115年第3季"
};
assert.equal(isComplete(complete), true);
assert.equal(score(complete).have, 6);
assert.equal(score(complete).t, 72.5);
assert.equal(normalizeSourceDate("20261216"), "2026-12-16");
assert.equal(normalizeSourceDate("1151216"), "2026-12-16");
assert.equal(normalizeSourceDate("2026-12-16"), "2026-12-16");
assert.equal(normalizeSourceDate("1150230"), null, "impossible ROC source dates must be rejected");
assert.equal(normalizeSourceDate("20260230"), null, "impossible Gregorian source dates must be rejected");
assert.equal(normalizeSourceDate("", "2026-12-16"), "2026-12-16", "missing row dates may use a valid snapshot fallback");
assert.equal(normalizeSourceDate("bad-date", "2026-12-16"), null, "malformed row dates must not fall back to snapshot dates");
assert.equal(validTaiwanMonth("11511"), true);
assert.equal(validTaiwanMonth("11513"), false);
assert.equal(validTaiwanMonth("202611"), false);
assert.equal(validTaiwanMonth("11500"), false);
assert.equal(validTaiwanFiscalPeriod("115年第3季"), true);
assert.equal(validTaiwanFiscalPeriod("115年第5季"), false);
assert.equal(hasMatchingQuoteValuationDate(complete), true);
assert.equal(hasValidSnapshotDates(complete), true);
assert.equal(hasValidFinancialPeriods(complete), true);
assert.equal(latestTaiwanMonth(["11510", "11511", "11509", "invalid"]), "11511");
assert.equal(latestTaiwanMonth(["invalid", "11513"]), null);
assert.equal(latestTaiwanFiscalPeriod(["115年第2季", "115年第3季", "114年第4季"]), "115年第3季");
assert.equal(latestTaiwanFiscalPeriod(["invalid", "115年第5季"]), null);
const sparseMonths = ["11510"];
sparseMonths.length = 2;
assert.equal(latestTaiwanMonth(sparseMonths), null,
  "the latest financial month must not be inferred from an incomplete source list");
const sparseQuarters = ["115年第2季"];
sparseQuarters.length = 2;
assert.equal(latestTaiwanFiscalPeriod(sparseQuarters), null,
  "the latest fiscal quarter must not be inferred from an incomplete source list");
assert.equal(hasValidFinancialPeriods(complete, { revenueMonth: "11511", fiscalPeriod: "115年第3季" }), true);
assert.equal(hasValidFinancialPeriods(complete, { revenueMonth: "11510", fiscalPeriod: "115年第3季" }), false,
  "a stock with an older revenue month must not be ranked alongside newer reports");
assert.equal(hasValidFinancialPeriods(complete, { revenueMonth: "11511", fiscalPeriod: "115年第2季" }), false,
  "a stock with an older EPS quarter must not be ranked alongside newer reports");

assert.equal(isComplete({ ...complete, dy: null }), false, "missing dividend yield must exclude a stock");
assert.equal(isComplete({ ...complete, vol: undefined }), false, "missing volume must exclude a stock");
assert.equal(isComplete({ ...complete, pe: 0 }), false, "non-positive PE is not eligible");
assert.equal(isComplete({ ...complete, pb: -1 }), false, "negative PB is not eligible");
assert.equal(isComplete({ ...complete, eps: 0 }), false, "non-positive EPS is not eligible");
assert.equal(isComplete({ ...complete, ry: "" }), false, "blank revenue growth is missing data");
assert.equal(isComplete({ ...complete, pe: true }), false, "boolean values must not coerce to numeric PE");
assert.equal(isComplete({ ...complete, dy: [] }), false, "arrays must not coerce to numeric yield");
assert.equal(isComplete({ ...complete, vol: "100abc" }), false, "partial numeric strings must be rejected");
assert.equal(isComplete({ ...complete, ry: "1e309" }), false, "overflow numeric strings must be rejected");
assert.equal(isComplete({ ...complete, pd: "2026-12-15" }), false, "quote and valuation dates must match");
assert.equal(isComplete({ ...complete, vd: "2026-02-30" }), false, "impossible valuation dates must be rejected");
assert.equal(isComplete({ ...complete, rm: "11513" }), false, "invalid revenue month must be rejected");
assert.equal(isComplete({ ...complete, ep: "115年第5季" }), false, "invalid fiscal quarter must be rejected");
assert.equal(isComplete({ ...complete, rd: null }), false, "missing revenue snapshot date must be rejected");

const zeroYieldAndVolume = { ...complete, dy: 0, vol: 0 };
assert.equal(isComplete(zeroYieldAndVolume), true, "zero yield and zero volume remain valid observed values");
assert.equal(score(zeroYieldAndVolume).p.dv, 0);
assert.equal(score(zeroYieldAndVolume).p.lq, 0);

const negativeRevenue = { ...complete, ry: -12 };
assert.equal(isComplete(negativeRevenue), true, "negative revenue growth is valid data, not missing data");
assert.equal(score(negativeRevenue).p.rv, 0);

console.log("PASS: ranking requires six strict numeric inputs, matched quote/valuation dates, valid source dates, and valid Taiwan financial periods");
