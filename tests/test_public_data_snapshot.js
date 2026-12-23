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
const recentUndated = {
  meta: { data_date: null, fetched_at: "2026-12-17T13:00:00+08:00" }, records: []
};
const oldUndated = {
  meta: { data_date: null, fetched_at: "2026-10-20T14:21:46+08:00" }, records: []
};
const undatedWithoutFetchTime = { meta: { data_date: null }, records: [] };
assert.equal(Snapshot.shouldReplaceSnapshot(recentUndated, oldUndated), true,
  "undated snapshots should refresh when the successful fetch time is newer");
assert.equal(Snapshot.shouldReplaceSnapshot(oldUndated, recentUndated), false,
  "an older undated snapshot must not roll the app back");
assert.equal(Snapshot.shouldReplaceSnapshot(recentUndated, undatedWithoutFetchTime), true,
  "a valid fetch timestamp may replace an undated snapshot with no timestamp");
assert.equal(Snapshot.shouldReplaceSnapshot(undatedWithoutFetchTime, recentUndated), false,
  "a snapshot without a fetch timestamp must not replace a timestamped snapshot");

assert.equal(Snapshot.shouldReplaceSnapshot({ meta: {}, records: [] }, current), false,
  "unknown snapshot dates cannot replace a known dated snapshot");
assert.equal(Snapshot.shouldReplaceSnapshot(current, null), true);
const sparseRecords = new Array(1);
assert.equal(Snapshot.shouldReplaceSnapshot({
  meta: newerDate.meta, records: sparseRecords
}, current), false, "a sparse public snapshot must not replace a valid current dataset");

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
assert.equal(Snapshot.validCloseMap(seriesCurrent.closes, 2), true);
assert.equal(Snapshot.validCloseMap({}, 2), false, "an empty close map is not a usable historical series");
assert.equal(Snapshot.validCloseMap({ "2330": [1400] }, 2), false,
  "each symbol series must align with the complete date axis");
assert.equal(Snapshot.validCloseMap({ "2330": [1400, Infinity] }, 2), false,
  "non-finite close values must be rejected");
assert.equal(Snapshot.validCloseMap({ "2330": [1400, "1450"] }, 2), false,
  "string close values must be rejected instead of silently coerced");
assert.equal(Snapshot.validCloseMap({ "2330": [1400, 0] }, 2), false,
  "zero is not a valid observed closing price");
const sparseCloses = [1400, 1450];
delete sparseCloses[1];
assert.equal(Snapshot.validCloseMap({ "2330": sparseCloses }, 2), false,
  "sparse close arrays must not be treated as complete date-aligned series");
assert.equal(Snapshot.shouldReplaceSeries({
  meta: { dates: ["2026-12-14", "2026-12-16"] },
  closes: { "2330": [1400] }
}, seriesCurrent), false, "a malformed newer series must not replace valid cached history");
assert.equal(Snapshot.shouldReplaceSeries({
  meta: { dates: ["2026-12-14", "2026-12-16"] },
  closes: { "2330": [1400, NaN] }
}, seriesCurrent), false, "a non-finite newer series must not replace valid cached history");
assert.equal(Snapshot.shouldReplaceSeries(seriesNewer, seriesCurrent), true);
assert.equal(Snapshot.shouldReplaceSeries(seriesOlder, seriesCurrent), false,
  "a fallback series ending earlier must not replace the newer in-memory series");
assert.equal(Snapshot.shouldReplaceSeries({ meta: { dates: [] }, closes: {} }, seriesCurrent), false);
const sparseDateAxis = ["2026-12-14"];
sparseDateAxis.length = 2;
assert.equal(Snapshot.latestSeriesDate({
  meta: { dates: sparseDateAxis }, closes: { "2330": [1400, 1450] }
}), null, "a sparse date axis must not yield an apparently valid latest date");
assert.equal(Snapshot.shouldReplaceSeries({
  meta: { dates: sparseDateAxis }, closes: { "2330": [1400, 1450] }
}, seriesCurrent), false, "sparse date axes must not replace valid cached history");
assert.equal(Snapshot.shouldReplaceSeries(seriesNewer, null), true);

const shorterSameEnd = {
  meta: { dates: ["2026-12-14", "2026-12-15"], fetched_at: "2026-12-15T10:00:00Z" },
  closes: { "2330": [1400, 1450] }
};
const longerSameEnd = {
  meta: {
    dates: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07",
      "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"]
  },
  closes: { "2330": [1350, 1360, 1370, 1380, 1400, 1410, 1420, 1430, 1440, 1445, 1450] }
};
assert.equal(Snapshot.shouldReplaceSeries(longerSameEnd, shorterSameEnd), true,
  "a series with the same final date but more historical trading dates must replace a shorter fallback");
assert.equal(Snapshot.shouldReplaceSeries(shorterSameEnd, longerSameEnd), false,
  "a shorter same-end-date series must never downgrade a more complete window");
assert.equal(Snapshot.latestSeriesDate({
  meta: { dates: ["2026-12-15", "2026-12-14"] }, closes: {}
}), null, "out-of-order date arrays must not be treated as valid series");

console.log("PASS: public snapshot selection prevents market rollback and prefers more complete same-date history");
