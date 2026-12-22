const assert = require("node:assert/strict");
const { buildMonths, createClient, renderHistoryHtml } = require("../r2-history.js");

async function main() {
  const months = buildMonths();
  assert.equal(months.length, 60);
  assert.equal(months[0], "2021-12");
  assert.equal(months[59], "2026-11");

  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const fetchImpl = async url => {
    active += 1;
    calls += 1;
    maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active -= 1;
    const match = url.match(/history\/(\d{4}-\d{2})\/(TWSE|TPEx)\/(\d{4,6})\.json$/);
    assert.ok(match, "request URL should use the allowlisted history key shape");
    const month = match[1];
    const code = match[3];
    if (month !== "2021-12" && month !== "2022-01") return { status: 404, ok: false };
    return {
      status: 200,
      ok: true,
      json: async () => ({
        schema_version: 1, market: "TWSE", code, price_basis: "raw",
        bars: month === "2021-12" ? [
          { data_date: "2021-12-01", status: "normal", close: 100, volume: 1000 },
          { data_date: "2021-12-02", status: "volume_only", close: null, volume: 100 },
          { data_date: "2021-12-03", status: "no_trade", close: null, volume: 0 }
        ] : [
          { data_date: "2022-01-03", status: "normal", close: 110, volume: 2000 }
        ]
      })
    };
  };

  const client = createClient({ fetchImpl, parallel: 3 });
  const result = await client.loadStockHistory("2330", "TWSE");
  assert.equal(calls, 60);
  assert.ok(maxActive <= 3);
  assert.deepEqual(result.bars.map(bar => bar.data_date), ["2021-12-01", "2022-01-03"]);
  assert.deepEqual(result.bars.map(bar => bar.close), [100, 110]);
  assert.equal(result.monthly_files_found, 2);
  assert.equal(result.months_missing, 58);
  const html = renderHistoryHtml(result);
  assert.match(html, /五年歷史收盤價走勢圖/);
  assert.match(html, /\+10\.00%/);
  assert.match(html, /未還原除權息/);
  assert.match(html, /可能是上市前、下市後或當月官方來源未列出/);

  const again = await client.loadStockHistory("2330", "TWSE");
  assert.equal(again.bars.length, 2);
  assert.equal(calls, 60, "loaded histories should be cached in memory");

  const wrongCodeClient = createClient({
    fetchImpl: async () => ({
      status: 200, ok: true,
      json: async () => ({
        schema_version: 1, market: "TWSE", code: "0050", price_basis: "raw", bars: []
      })
    })
  });
  await assert.rejects(() => wrongCodeClient.loadStockHistory("2330", "TWSE"), /格式或股票代碼/);

  const impossibleDateClient = createClient({
    months: ["2026-02"],
    fetchImpl: async () => ({
      status: 200, ok: true,
      json: async () => ({
        schema_version: 1, market: "TWSE", code: "2330", price_basis: "raw",
        bars: [{ data_date: "2026-02-31", status: "normal", close: 100, volume: 1000 }]
      })
    })
  });
  await assert.rejects(
    () => impossibleDateClient.loadStockHistory("2330", "TWSE"),
    /日期不符合月份/,
    "R2 must reject impossible calendar dates even when they match the month prefix"
  );

  const impossibleLeapDayClient = createClient({
    months: ["2025-02"],
    fetchImpl: async () => ({
      status: 200, ok: true,
      json: async () => ({
        schema_version: 1, market: "TWSE", code: "2330", price_basis: "raw",
        bars: [{ data_date: "2025-02-29", status: "normal", close: 100, volume: 1000 }]
      })
    })
  });
  await assert.rejects(
    () => impossibleLeapDayClient.loadStockHistory("2330", "TWSE"),
    /日期不符合月份/,
    "R2 must reject non-leap-year February 29"
  );

  const nonTradingStatusClient = createClient({
    months: ["2026-02"],
    fetchImpl: async () => ({
      status: 200, ok: true,
      json: async () => ({
        schema_version: 1, market: "TWSE", code: "2330", price_basis: "raw",
        bars: [
          { data_date: "2026-02-02", status: "no_trade", close: null, volume: 0 },
          { data_date: "2026-02-03", status: "volume_only", close: null, volume: 100 },
          { data_date: "2026-02-04", status: "suspended", close: null, volume: null },
          { data_date: "2026-02-05", status: "missing", close: null, volume: null }
        ]
      })
    })
  });
  const nonTradingResult = await nonTradingStatusClient.loadStockHistory("2330", "TWSE");
  assert.equal(nonTradingResult.bars.length, 0,
    "all documented non-trading statuses must be accepted but never create close-price observations");

  for (const invalidBar of [
    { data_date: "2026-02-06", status: "future_new_status", close: null, volume: null },
    { data_date: "2026-02-06", status: "no_trade", close: 99, volume: 0 },
    { data_date: "2026-02-06", status: "normal", close: 100, volume: "1,000" }
  ]) {
    const invalidStatusClient = createClient({
      months: ["2026-02"],
      fetchImpl: async () => ({
        status: 200, ok: true,
        json: async () => ({
          schema_version: 1, market: "TWSE", code: "2330", price_basis: "raw",
          bars: [invalidBar]
        })
      })
    });
    await assert.rejects(
      () => invalidStatusClient.loadStockHistory("2330", "TWSE"),
      /狀態無效|不可含收盤價|成交量無效/,
      "unknown status and inconsistent special/normal price fields must fail closed"
    );
  }

  const corsClient = createClient({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  await assert.rejects(
    () => corsClient.loadStockHistory("2330", "TWSE"),
    error => error.code === "HISTORY_NETWORK_OR_CORS"
  );

  const sparseMonths = new Array(1);
  assert.throws(() => createClient({ months: sparseMonths }),
    /不可包含空缺項目/,
    "R2 history options must reject sparse month lists before any network request");

  assert.throws(() => buildMonths("2024-13", "2025-01"), RangeError);
  console.log("R2 history client tests passed: 60-month range, bounded requests, raw-only bars, schema validation, cache, and CORS errors.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
