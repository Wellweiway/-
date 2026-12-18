const assert = require("node:assert/strict");
const { createClient } = require("../r2-history.js");
const { macd } = require("../technical-indicators.js");

async function checkLatestMainData() {
  const base = "https://raw.githubusercontent.com/Wellweiway/-/main/data";
  const origin = "https://preview-check.invalid";
  for (const name of ["twse_price", "tpex_price"]) {
    const response = await fetch(base + "/latest/" + name + ".json", {
      headers: { Origin: origin },
      cache: "no-store"
    });
    assert.ok(response.ok, name + " latest main data should be reachable");
    const allowOrigin = response.headers.get("access-control-allow-origin");
    assert.ok(allowOrigin === "*" || allowOrigin === origin,
      name + " raw GitHub endpoint must allow browser cross-origin reads");
    const payload = await response.json();
    assert.ok(payload.meta && payload.meta.data_date > "2026-11-30",
      name + " must no longer serve the November 23 stale snapshot");
    console.log("MAIN_LATEST_FEED_OK " + name + " " + payload.meta.data_date);
  }
  const seriesResponse = await fetch(base + "/series/closes.json", {
    headers: { Origin: origin },
    cache: "no-store"
  });
  assert.ok(seriesResponse.ok, "main daily close series should be reachable");
  const seriesAllow = seriesResponse.headers.get("access-control-allow-origin");
  assert.ok(seriesAllow === "*" || seriesAllow === origin,
    "main daily close series must allow browser cross-origin reads");
  const series = await seriesResponse.json();
  assert.ok(series.meta && Array.isArray(series.meta.dates) &&
    series.meta.dates[series.meta.dates.length - 1] > "2026-11-30",
    "main daily close series must be newer than the old stale snapshot");
  console.log("MAIN_LATEST_SERIES_OK " + series.meta.dates[series.meta.dates.length - 1]);
}

async function check(code, market) {
  const smokeOrigin = "http://127.0.0.1:5000";
  const client = createClient({
    parallel: 4,
    fetchImpl: async (url, init = {}) => {
      const response = await fetch(url, {
        ...init,
        headers: { ...(init.headers || {}), Origin: smokeOrigin }
      });
      assert.equal(
        response.headers.get("access-control-allow-origin"),
        smokeOrigin,
        "R2 GET must return the exact allowed localhost origin"
      );
      return response;
    }
  });
  const result = await client.loadStockHistory(code, market);
  assert.equal(result.months_requested, 60);
  assert.ok(result.monthly_files_found >= 55,
    code + " should have at least 55 of the 60 monthly archive objects");
  assert.ok(result.months_missing <= 5,
    code + " should not have more than 5 missing monthly objects");
  assert.ok(result.bars.length >= 900,
    code + " should contain at least 900 official daily closes across the five-year window");
  assert.ok(result.bars.every(bar => Number.isFinite(bar.close) && bar.close > 0));
  assert.ok(result.bars.every(bar => bar.data_date >= "2021-12-01" && bar.data_date < "2026-12-01"));
  const indicator = macd(result.bars.map(bar => bar.close));
  assert.ok(indicator, code + " should calculate MACD from the real five-year history");
  assert.equal(indicator.observations, result.bars.length);
  assert.ok(Number.isFinite(indicator.dif) && Number.isFinite(indicator.dea) && Number.isFinite(indicator.histogram));
  assert.equal(result.bars[0].data_date.slice(0, 7), "2021-12");
  assert.equal(result.bars[result.bars.length - 1].data_date.slice(0, 7), "2026-11");
  console.log("LIVE_R2_FIVE_YEAR_OK");
  console.log("CODE=" + result.code);
  console.log("MARKET=" + result.market);
  console.log("MONTHS_REQUESTED=" + result.months_requested);
  console.log("MONTHLY_FILES_FOUND=" + result.monthly_files_found);
  console.log("MONTHS_MISSING=" + result.months_missing);
  console.log("NORMAL_CLOSE_BARS=" + result.bars.length);
  console.log("MACD_12_26_9=" + JSON.stringify(indicator));
  console.log("FIRST_CLOSE=" + JSON.stringify(result.bars[0]));
  console.log("LAST_CLOSE=" + JSON.stringify(result.bars[result.bars.length - 1]));
}

async function main() {
  await checkLatestMainData();
  await check("2330", "TWSE");
  await check("6488", "TPEx");
  console.log("LIVE_R2_FULL_FIVE_YEAR_TWSE_AND_TPEX_OK");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
