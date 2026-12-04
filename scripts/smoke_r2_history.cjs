const assert = require("node:assert/strict");
const { createClient } = require("../r2-history.js");

async function check(code, market) {
  const smokeOrigin = "http://127.0.0.1:5000";
  const client = createClient({
    baseUrl: "https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev/history",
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

  assert.equal(client.months.length, 60);
  assert.equal(client.months[0], "2021-12");
  assert.equal(client.months[59], "2026-11");

  const result = await client.loadStockHistory(code, market);
  assert.equal(result.months_requested, 60);
  assert.equal(result.monthly_files_found, 60, code + " must have all 60 monthly files");
  assert.equal(result.months_missing, 0, code + " must not have missing monthly files");
  assert.ok(result.bars.length >= 900, code + " should contain five years of official closes");
  assert.ok(result.bars.every(bar => Number.isFinite(bar.close) && bar.close > 0));
  assert.ok(result.bars.every(bar => bar.data_date >= "2021-12-01" && bar.data_date <= "2026-11-30"));
  assert.equal(new Set(result.bars.map(bar => bar.data_date)).size, result.bars.length);

  console.log("LIVE_R2_60_MONTH_SMOKE_OK");
  console.log("CODE=" + result.code);
  console.log("MARKET=" + result.market);
  console.log("MONTHLY_FILES_FOUND=" + result.monthly_files_found);
  console.log("NORMAL_CLOSE_BARS=" + result.bars.length);
  console.log("FIRST_CLOSE=" + JSON.stringify(result.bars[0]));
  console.log("LAST_CLOSE=" + JSON.stringify(result.bars[result.bars.length - 1]));
}

async function main() {
  await check("2330", "TWSE");
  await check("6488", "TPEx");
  console.log("LIVE_R2_TWSE_AND_TPEX_60_MONTH_SMOKE_OK");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
