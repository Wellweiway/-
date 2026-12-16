"use strict";
const assert = require("node:assert/strict");
const Snapshot = require("../public-data-snapshot.js");

const current = {
  meta: { data_date: "2026-12-15", fetched_at: "2026-12-15T08:00:00Z" },
  records: [{ code: "2330" }]
};
const newerDate = {
  meta: { data_date: "2026-12-16", fetched_at: "2026-12-16T08:00:00Z" },
  records: []
};
const olderDate = {
  meta: { data_date: "2026-12-14", fetched_at: "2026-12-16T09:00:00Z" },
  records: []
};
const sameDayNewerFetch = {
  meta: { data_date: "2026-12-15", fetched_at: "2026-12-15T09:00:00Z" },
  records: []
};

assert.equal(Snapshot.validDate("2026-12-15"), "2026-12-15");
assert.equal(Snapshot.validDate("2026-02-30"), null);
assert.equal(Snapshot.shouldReplaceSnapshot(newerDate, current), true);
assert.equal(Snapshot.shouldReplaceSnapshot(olderDate, current), false,
  "a late fallback with an older trading date must not overwrite a newer in-memory snapshot");
assert.equal(Snapshot.shouldReplaceSnapshot(sameDayNewerFetch, current), true,
  "a same-day snapshot with a later fetched_at may replace the current snapshot");
assert.equal(Snapshot.shouldReplaceSnapshot(current, sameDayNewerFetch), false,
  "a same-day older snapshot must not roll data back");
assert.equal(Snapshot.shouldReplaceSnapshot({ meta: {}, records: [] }, current), false,
  "unknown snapshot dates cannot replace a known dated snapshot");
assert.equal(Snapshot.shouldReplaceSnapshot(current, null), true);

const seriesCurrent = {
  meta: { dates: ["2026-12-14", "2026-12-15"], fetched_at: "2026-12-15T08:00:00Z" },
  closes: { "2330": [1400, 1450] }
};
const seriesNewer = {
  meta: { dates: ["2026-12-14", "2026-12-16"], fetched_at: "2026-12-16T08:00:00Z" },
  closes: { "2330": [1400, 1460] }
};
const seriesOlder = {
  meta: { dates: ["2026-12-13", "2026-12-14"], fetched_at: "2026-12-16T09:00:00Z" },
  closes: { "2330": [1380, 1400] }
};
assert.equal(Snapshot.latestSeriesDate(seriesCurrent), "2026-12-15");
assert.equal(Snapshot.shouldReplaceSeries(seriesNewer, seriesCurrent), true);
assert.equal(Snapshot.shouldReplaceSeries(seriesOlder, seriesCurrent), false,
  "a fallback series ending earlier must not replace the newer in-memory series");
assert.equal(Snapshot.shouldReplaceSeries({ meta: { dates: [] }, closes: {} }, seriesCurrent), false);
assert.equal(Snapshot.shouldReplaceSeries(seriesNewer, null), true);

console.log("PASS: public snapshot selection never downgrades newer market or historical data");
