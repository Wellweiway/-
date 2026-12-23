(function (root) {
  "use strict";

  const DEFAULT_BASE_URL = "https://pub-0cd9b590d8e7489db206ea912f9aa5e7.r2.dev/history";
  const FIRST_MONTH = "2021-12";
  const LAST_MONTH = "2026-11";
  const CODE_RE = /^\d{4,6}$/;
  const MARKETS = new Set(["TWSE", "TPEx"]);
  const BAR_STATUSES = new Set(["normal", "no_trade", "volume_only", "suspended", "missing"]);

  function buildMonths(start = FIRST_MONTH, end = LAST_MONTH) {
    if (!/^\d{4}-\d{2}$/.test(start) || !/^\d{4}-\d{2}$/.test(end)) {
      throw new TypeError("月份必須使用 YYYY-MM 格式");
    }
    const [sy, sm] = start.split("-").map(Number);
    const [ey, em] = end.split("-").map(Number);
    if (sm < 1 || sm > 12 || em < 1 || em > 12 || start > end) {
      throw new RangeError("歷史資料月份範圍無效");
    }
    const months = [];
    let year = sy;
    let month = sm;
    while (year < ey || (year === ey && month <= em)) {
      months.push(year + "-" + String(month).padStart(2, "0"));
      month += 1;
      if (month === 13) {
        year += 1;
        month = 1;
      }
    }
    return months;
  }

  function validDate(value) {
    if (typeof value !== "string") return false;
    const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(value);
    if (!match) return false;
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day;
  }

  function validateDocument(document, code, market, month) {
    if (!document || document.schema_version !== 1 ||
        document.code !== code || document.market !== market ||
        document.price_basis !== "raw" || !Array.isArray(document.bars)) {
      throw new Error("R2 歷史檔案格式或股票代碼不符合預期：" + month);
    }
    const seen = new Set();
    const bars = [];
    for (const bar of document.bars) {
      if (!bar || !validDate(bar.data_date) ||
          !bar.data_date.startsWith(month + "-")) {
        throw new Error("R2 歷史檔案日期不符合月份：" + month);
      }
      if (seen.has(bar.data_date)) {
        throw new Error("R2 歷史檔案有重複日期：" + bar.data_date);
      }
      seen.add(bar.data_date);

      // Unknown statuses indicate schema drift. Never silently interpret a
      // new status as a non-trading day and return a partial five-year chart.
      if (!BAR_STATUSES.has(bar.status)) {
        throw new Error("R2 歷史檔案交易狀態無效：" + bar.data_date);
      }
      // Only normal rows may carry a close; special/non-trading rows must
      // never smuggle a price into the source archive.
      if (bar.status !== "normal") {
        if (bar.close !== null && bar.close !== undefined) {
          throw new Error("R2 非一般行情不可含收盤價：" + bar.data_date);
        }
        continue;
      }
      if (typeof bar.close !== "number" || !Number.isFinite(bar.close) || bar.close <= 0) {
        throw new Error("R2 一般行情收盤價無效：" + bar.data_date);
      }
      if (bar.volume !== null && bar.volume !== undefined &&
          (typeof bar.volume !== "number" || !Number.isFinite(bar.volume) || bar.volume < 0)) {
        throw new Error("R2 一般行情成交量無效：" + bar.data_date);
      }
      bars.push({
        data_date: bar.data_date,
        close: bar.close,
        volume: bar.volume == null ? null : bar.volume
      });
    }
    return bars;
  }

  function createClient(options = {}) {
    const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, "");
    const fetchImpl = options.fetchImpl || root.fetch.bind(root);
    const parallel = Math.max(1, Math.min(4, Number(options.parallel) || 3));
    const months = options.months == null ? buildMonths() : (() => {
      if (!Array.isArray(options.months) || options.months.length < 1 || options.months.length > 60) {
        throw new TypeError("months 必須是 1 到 60 個 YYYY-MM 月份");
      }
      const allowed = new Set(buildMonths());
      const values = [];
      for (let index = 0; index < options.months.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(options.months, index)) {
          throw new TypeError("months 不可包含空缺項目");
        }
        const value = options.months[index];
        if (typeof value !== "string" || !allowed.has(value)) {
          throw new RangeError("歷史資料月份超出 2021-12 到 2026-11 範圍：" + value);
        }
        values.push(value);
      }
      if (new Set(values).size !== values.length) {
        throw new Error("歷史資料月份不可重複");
      }
      return values.slice().sort();
    })();
    const cache = new Map();

    async function getMonth(code, market, month) {
      const url = baseUrl + "/" + month + "/" + market + "/" + code + ".json";
      let response;
      try {
        response = await fetchImpl(url, { method: "GET", cache: "force-cache" });
      } catch (error) {
        if (error instanceof TypeError) {
          const corsError = new Error("歷史資料跨網域讀取失敗；請確認 R2 CORS 已允許目前 App 網域。");
          corsError.code = "HISTORY_NETWORK_OR_CORS";
          throw corsError;
        }
        throw error;
      }
      if (response.status === 404) return { month, missing: true, bars: [] };
      if (!response.ok) {
        const error = new Error("R2 歷史資料讀取失敗：" + month + "（HTTP " + response.status + "）");
        error.code = "HISTORY_HTTP_ERROR";
        throw error;
      }
      let document;
      try {
        document = await response.json();
      } catch (error) {
        throw new Error("R2 歷史資料 JSON 無法解析：" + month);
      }
      return { month, missing: false, bars: validateDocument(document, code, market, month) };
    }

    async function loadStockHistory(code, market) {
      code = String(code);
      if (!CODE_RE.test(code)) throw new TypeError("股票代碼格式無效");
      if (!MARKETS.has(market)) throw new TypeError("市場代碼無效");
      const key = market + ":" + code;
      if (cache.has(key)) return cache.get(key);

      const task = (async () => {
        const results = new Array(months.length);
        let cursor = 0;
        async function worker() {
          while (true) {
            const index = cursor++;
            if (index >= months.length) return;
            results[index] = await getMonth(code, market, months[index]);
          }
        }
        await Promise.all(Array.from(
          { length: Math.min(parallel, months.length) },
          () => worker()
        ));
        const bars = results.flatMap(item => item.bars).sort((a, b) =>
          a.data_date.localeCompare(b.data_date)
        );
        const dateSet = new Set();
        for (const bar of bars) {
          if (dateSet.has(bar.data_date)) throw new Error("跨月資料出現重複日期：" + bar.data_date);
          dateSet.add(bar.data_date);
        }
        return {
          code, market, months_requested: months.length,
          monthly_files_found: results.filter(item => !item.missing).length,
          months_missing: results.filter(item => item.missing).length,
          bars
        };
      })();
      cache.set(key, task);
      try {
        return await task;
      } catch (error) {
        cache.delete(key);
        throw error;
      }
    }

    return { loadStockHistory, months: months.slice() };
  }

  function renderHistoryHtml(result) {
    const bars = result && Array.isArray(result.bars) ? result.bars : [];
    if (!bars.length) return '<div class="mu">這個區間沒有可繪製的一般收盤價資料；無成交、特殊成交及缺漏日期不會補值。</div>';

    const width = 320;
    const height = 142;
    const pad = 12;
    const values = bars.map(bar => bar.close);
    const min = Math.min.apply(null, values);
    const max = Math.max.apply(null, values);
    const span = max - min || Math.max(max * 0.02, 1);
    const points = bars.map((bar, index) => {
      const x = pad + (bars.length === 1 ? 0 : index * (width - pad * 2) / (bars.length - 1));
      const y = height - pad - ((bar.close - min) / span) * (height - pad * 2);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    const first = bars[0];
    const last = bars[bars.length - 1];
    const change = (last.close / first.close - 1) * 100;
    const sign = change > 0 ? "+" : "";
    const fmt = value => Number(value).toLocaleString("zh-TW", { maximumFractionDigits: 2 });
    const changeText = sign + change.toFixed(2) + "%";
    const changeColor = change > 0 ? "var(--up)" : change < 0 ? "var(--dn)" : "var(--mu)";

    return '<div class="r2-history">' +
      '<svg viewBox="0 0 ' + width + " " + height + '" role="img" aria-label="五年歷史收盤價走勢圖" style="display:block;width:100%;height:auto;max-height:190px">' +
      '<line x1="' + pad + '" y1="' + (height / 2) + '" x2="' + (width - pad) + '" y2="' + (height / 2) + '" stroke="var(--bd)" stroke-dasharray="3 4"/>' +
      '<polyline fill="none" stroke="var(--ac2)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="' + points + '"/>' +
      '</svg>' +
      '<div class="row"><span class="mu">' + first.data_date + " → " + last.data_date + '</span><b style="color:' + changeColor + '">' + changeText + '</b></div>' +
      '<div class="row"><span class="mu">起點 ' + fmt(first.close) + '</span><span class="mu">最新 ' + fmt(last.close) + '</span></div>' +
      '<div class="mu">' + bars.length + " 筆一般收盤價・找到 " + result.monthly_files_found + " 個月檔案；" + result.months_missing + " 個月未找到該股月檔（可能是上市前、下市後或當月官方來源未列出）</div>" +
      '<div class="mu">原始收盤價，未還原除權息、減資或其他公司行動；圖表不代表含息報酬。</div>' +
      '</div>';
  }

  const api = { buildMonths, createClient, renderHistoryHtml };
  root.R2History = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
