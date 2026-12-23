"use strict";
const assert = require("node:assert/strict");
const PortfolioDataStatus = require("../portfolio-data-status.js");
const { parseTimestamp, classifyTimestamp, formatTimestamp } = PortfolioDataStatus;
const now = Date.parse("2026-12-15T04:00:00Z");
assert.equal(parseTimestamp("2026-12-15T03:59:00Z"), now - 60000);
assert.equal(parseTimestamp("not-a-date"), null);
assert.equal(classifyTimestamp("2026-12-15T03:59:00Z", now, 120000), "fresh");
assert.equal(classifyTimestamp("2026-12-15T03:00:00Z", now, 120000), "stale");
assert.equal(classifyTimestamp(null, now, 120000), "unknown");
assert.equal(classifyTimestamp("2026-12-15T04:02:00Z", now, 120000), "unknown");
assert.equal(classifyTimestamp("2026-12-15T04:00:30Z", now, 120000), "fresh", "allow small clock skew");
assert.equal(classifyTimestamp("2026-12-15T03:59:00Z", now, -1), "unknown");
assert.match(formatTimestamp("2026-12-15T03:59:00Z"), /2026/);
assert.equal(formatTimestamp(null), "尚無成功抓取時間");
assert.equal(PortfolioDataStatus.classifyDate("2026-12-15", now, 5), "fresh");
assert.equal(PortfolioDataStatus.classifyDate("2026-12-01", now, 5), "stale");
assert.equal(PortfolioDataStatus.classifyDate("2026-12-16", now, 5), "unknown");
assert.equal(PortfolioDataStatus.classifyDate("2026-02-30", now, 5), "unknown");
assert.equal(PortfolioDataStatus.isFreshEnoughForRisk("2026-12-15", now), true);
assert.equal(PortfolioDataStatus.isFreshEnoughForRisk("2026-12-09", now), false, "stale close must not drive current risk alerts");
assert.equal(PortfolioDataStatus.isFreshEnoughForRisk("2026-12-16", now), false, "future close date is not trusted");
assert.equal(PortfolioDataStatus.isFreshEnoughForRisk(null, now), false, "unknown close date is not trusted");
assert.equal(PortfolioDataStatus.latestDate(["2026-12-01", "2026-12-10", "invalid"]), "2026-12-10");
const sparseLatestDates = ["2026-12-01"];
sparseLatestDates.length = 2;
assert.equal(PortfolioDataStatus.latestDate(sparseLatestDates), null,
  "the latest date must not be inferred from an incomplete source list");
assert.equal(PortfolioDataStatus.compareDates(["2026-12-16"]), "same",
  "a single holding has a consistent quote date");
assert.equal(PortfolioDataStatus.compareDates(["2026-12-16", "2026-12-16"]), "same");
assert.equal(PortfolioDataStatus.compareDates(["2026-12-16", "2026-12-15"]), "mixed",
  "TWSE/TPEx prices from different dates must be treated as mixed");
assert.equal(PortfolioDataStatus.compareDates(["2026-12-16", null]), "unknown",
  "an unknown holding date must not be called consistent");
assert.equal(PortfolioDataStatus.compareDates(["2026-02-30", "2026-02-30"]), "unknown");
assert.equal(PortfolioDataStatus.compareDates([]), "unknown");
assert.equal(PortfolioDataStatus.compareDates(new Array(1)), "unknown",
  "sparse date arrays must not be called consistent");
const sparseDates = ["2026-12-16"];
sparseDates.length = 2;
assert.equal(PortfolioDataStatus.compareDates(sparseDates), "unknown",
  "a missing date slot must not be skipped during cross-market date checks");
const taiwanMidnight = Date.parse("2026-12-15T16:00:00Z"); // 2026-12-16 00:00 in Taiwan
assert.equal(PortfolioDataStatus.classifyDate("2026-12-10", taiwanMidnight, 5), "stale",
  "six Taiwan calendar days old must be stale at Taiwan midnight");
assert.equal(PortfolioDataStatus.classifyDate("2026-12-11", taiwanMidnight, 5), "fresh",
  "five Taiwan calendar days old remains within the configured limit");
assert.equal(PortfolioDataStatus.classifyDate("2026-12-16", taiwanMidnight, 5), "fresh",
  "the current Taiwan calendar date is fresh at midnight");
console.log("PASS: portfolio data timestamp parsing and freshness classification");
