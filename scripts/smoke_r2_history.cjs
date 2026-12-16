const assert = require("node:assert/strict");
const { createClient } = require("../r2-history.js");

async function check(code, market, month) {
  const smokeOrigin = "http://127.0.0.1:5000";
  const client = createClient({
    baseUrl: "https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev/history",
    months: [month],
    parallel: 1,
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
  assert.equal(result.months_requested, 1);
  assert.equal(result.monthly_files_found, 1);
  assert.equal(result.months_missing, 0);
  assert.ok(result.bars.length >= 15, code + " should contain many official trading-day closes");
  assert.ok(result.bars.every(bar => Number.isFinite(bar.close) && bar.close > 0));
  assert.ok(result.bars.every(bar => bar.data_date.startsWith(month + "-")));
  console.log("LIVE_R2_SMOKE_OK");
  console.log("CODE=" + result.code);
  console.log("MARKET=" + result.market);
  console.log("MONTH=" + month);
  console.log("NORMAL_CLOSE_BARS=" + result.bars.length);
  console.log("FIRST_CLOSE=" + JSON.stringify(result.bars[0]));
  console.log("LAST_CLOSE=" + JSON.stringify(result.bars[result.bars.length - 1]));
}

async function main() {
  await check("2330", "TWSE", "2021-12");
  await check("6488", "TPEx", "2021-12");
  console.log("LIVE_R2_TWSE_AND_TPEX_SMOKE_OK");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
