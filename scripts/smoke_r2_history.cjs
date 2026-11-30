const assert = require("node:assert/strict");
const { createClient } = require("../r2-history.js");

async function main() {
  const client = createClient({
    baseUrl: "https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev/history",
    months: ["2021-12"],
    parallel: 1
  });
  const result = await client.loadStockHistory("2330", "TWSE");
  assert.equal(result.months_requested, 1);
  assert.equal(result.monthly_files_found, 1);
  assert.equal(result.months_missing, 0);
  assert.ok(result.bars.length >= 15, "December 2021 should include a substantial number of official trading-day closes");
  assert.ok(result.bars.every(bar => Number.isFinite(bar.close) && bar.close > 0));
  assert.ok(result.bars.every(bar => /^2021-12-\d{2}$/.test(bar.data_date)));
  console.log("LIVE_R2_SMOKE_OK");
  console.log("CODE=" + result.code);
  console.log("MARKET=" + result.market);
  console.log("MONTHS_FOUND=" + result.monthly_files_found);
  console.log("NORMAL_CLOSE_BARS=" + result.bars.length);
  console.log("FIRST_CLOSE=" + JSON.stringify(result.bars[0]));
  console.log("LAST_CLOSE=" + JSON.stringify(result.bars[result.bars.length - 1]));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
