#!/usr/bin/env python3
"""Read-only smoke checks for the Taiwan stock research PWA."""
from __future__ import annotations

import json
import math
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]


def fail(message: str) -> None:
    print("FAIL:", message, file=sys.stderr)
    raise SystemExit(1)


def check_inline_javascript() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for required in (
        'font-family:Inter,"Noto Sans TC"',
        "max-width:var(--content)",
        "@media(max-width:600px)",
        "@media(max-width:360px)",
        "@media(prefers-reduced-motion:reduce)",
        "button:focus-visible",
        "backdrop-filter:blur(18px)",
        "section#c.on,section#r.on,section#w.on,section#h.on,section#d.on",
        "section#w>#res",
        'content="#111722"',
    ):
        if required not in html:
            fail("Responsive UI/accessibility styling is missing: " + required)
    refresh_block = html.split("async function refreshResearchData(){", 1)[1].split(
        "document.addEventListener('visibilitychange'", 1
    )[0]
    if "if(DATA_REFRESH.busy){DATA_REFRESH.refreshQueued=true;return false;}" not in refresh_block:
        fail("Market refresh must queue an online/foreground retry when another refresh is active")
    if refresh_block.index("try{") > refresh_block.index("renderPortfolioDataStatus();"):
        fail("Initial market status rendering must be inside the refresh try/finally boundary")
    if "DATA_REFRESH.busy=false;" not in refresh_block or "DATA_REFRESH.refreshQueued" not in refresh_block:
        fail("Market refresh must release its busy state and drain queued refresh requests")
    if '<script src="cross-tab-change-guard.js"></script>' not in html:
        fail("The app must load the cross-tab data-change guard.")
    if r"</script>\n<script" in html:
        fail("HTML script tags contain a literal escaped newline instead of a real line break")
    if "持股只存在這支手機的瀏覽器,不會上傳" in html:
        fail("App storage guidance is stale and contradicts the Firebase sync feature")
    markup = html.split('<script src="costs.js">', 1)[0]
    ids = re.findall(r'id="([^"]+)"', markup)
    seen, duplicates = set(), set()
    for value in ids:
        if value in seen:
            duplicates.add(value)
        seen.add(value)
    if duplicates:
        fail("Duplicate HTML id attributes: " + ", ".join(sorted(duplicates)))
    if """'+H+'" role="img" """ not in html:
        fail("Stock chart SVG viewBox attribute is malformed")
    for required in (
        "PortfolioDataStatus.classifyDate(date,Date.now(),5)",
        "PortfolioDataStatus.classifyDate(twDateRaw,Date.now(),5)!=='fresh'",
        "PortfolioDataStatus.classifyDate(otDateRaw,Date.now(),5)!=='fresh'",
    ):
        if required not in html:
            fail("Market freshness must use Taiwan-calendar date classification: " + required)
    blocks = re.findall(r"<script\b([^>]*)>(.*?)</script\s*>", html, re.I | re.S)
    inline = [body for attrs, body in blocks if not re.search(r"\bsrc\s*=", attrs, re.I) and body.strip()]
    if not inline:
        fail("index.html has no inline application script")
    node = subprocess.run(["node", "--version"], capture_output=True, text=True)
    if node.returncode:
        fail("Node.js is required for JavaScript syntax checks")
    with tempfile.TemporaryDirectory() as temp:
        for i, body in enumerate(inline):
            path = pathlib.Path(temp) / f"inline-{i}.js"
            path.write_text(body, encoding="utf-8")
            result = subprocess.run(["node", "--check", str(path)], capture_output=True, text=True)
            if result.returncode:
                fail(f"Inline JavaScript block {i} has a syntax error:\\n{result.stderr}")
    for script in ("numeric-values.js", "costs.js", "research-scoring.js", "technical-indicators.js", "r2-history.js", "holdings-risk.js", "portfolio-data-status.js", "public-data-snapshot.js", "market-overview.js", "holdings-image-import.js", "holdings-management.js", "price-alerts.js", "stock-screener.js", "industry-heatmap.js", "firebase-sync.js", "firebase-config.js", "sw.js", "pwa-update.js", "cross-tab-change-guard.js"):
        result = subprocess.run(["node", "--check", str(ROOT / script)], capture_output=True, text=True)
        if result.returncode:
            fail(f"{script} has a syntax error:\\n" + result.stderr)
    result = subprocess.run(["node", str(ROOT / "tests" / "test_numeric_values.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Strict numeric parsing tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_research_scoring.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Fundamental ranking tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "scripts" / "test_r2_history.cjs")], capture_output=True, text=True)
    if result.returncode:
        fail("Five-year R2 history client tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_technical_indicators.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Technical indicator tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_holdings_risk.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Holdings risk tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_costs.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Transaction-cost tests failed:\\n" + result.stderr)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_firebase_sync.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Firebase account-safety tests failed:\\n" + result.stderr)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_industry_heatmap.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Industry heatmap tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_stock_screener.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Custom stock screener tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_price_alerts.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Close-price alert tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_service_worker.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Service Worker offline/cache tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_cross_tab_change_guard.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Cross-tab data-change guard tests failed:\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_pwa_update.js")], capture_output=True, text=True)
    if result.returncode:
        fail("PWA update lifecycle tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_public_data_snapshot.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Public snapshot selection tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_market_overview.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Market overview aggregation tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_portfolio_data_status.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Portfolio data freshness tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_holdings_management.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Holding management tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_manual_backup.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Manual backup validation tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run(["node", str(ROOT / "tests" / "test_holdings_image_import.js")], capture_output=True, text=True)
    if result.returncode:
        fail("Image-import parser tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_fetch_daily.py")], capture_output=True, text=True)
    if result.returncode:
        fail("Official-data ingestion tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_build_series.py")], capture_output=True, text=True)
    if result.returncode:
        fail("Historical close-series parsing tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_data_workflow_guards.py")], capture_output=True, text=True)
    if result.returncode:
        fail("Data-update workflow concurrency / push-safety tests failed:\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_firebase_toolchain.py")], capture_output=True, text=True)
    if result.returncode:
        fail("Firebase SDK / CLI / emulator runtime version checks failed:\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_preview_build.py")], capture_output=True, text=True)
    if result.returncode:
        fail("Safe preview build tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    result = subprocess.run([sys.executable, str(ROOT / "tests" / "test_qa_preview_build.py")], capture_output=True, text=True)
    if result.returncode:
        fail("QA preview build tests failed:\\n" + result.stderr + result.stdout)
    print(result.stdout.strip())
    for required in ("research-scoring.js", "technical-indicators.js", "r2-history.js", "R2History.createClient", "loadR2History", "technicalPoints(s)", "TechnicalIndicators.wilderRsi14", "TechnicalIndicators.macd", "TechnicalIndicators.macdSeries", "TechnicalIndicators.mergePricePoints", "function trend(s)", "const t=trend(s),id='trend-'+s.code", "raw.githubusercontent.com/Wellweiway/-/main/data", "載入五年歷史並重算技術指標", "HoldingsRisk.marketValue", "cell('市值',f(o.marketValue))", "Number.isSafeInteger(n)", "!Number.isSafeInteger(sh)", "hasIncompleteHolding=h.some", "持股股數或均價資料無效", "HoldingsRisk.marketValue(stock.close,shares)===null", "HoldingsRisk.concentrationReduction", "HoldingsRisk.positionSizing", "HoldingsRisk.dailyChangeTotal", "HoldingsRisk.weightedDividendYield", "至少一檔持股缺少有效的當日漲跌資料", "0% 仍納入加權", "const hasMixedPriceDates=PortfolioDataStatus.compareDates", "const hasUnreliablePriceHolding=hasMixedPriceDates||hasIncompleteHolding||h.some", "!PortfolioDataStatus.isFreshEnoughForRisk(stock.pd,Date.now(),5)", "ruleTP(o.x.avg,s.etf,cfg(s.etf))", "const tag=!priceFreshForRisk?", "合併多筆庫存後占", "PublicDataSnapshot.shouldReplaceSnapshot", "PublicDataSnapshot.shouldReplaceSeries", "MarketOverview.summarizePair", "上市／上櫃漲跌與成交量", "AppNumbers.parse(x)", "ResearchScoring.normalizeSourceDate(r.Date", "ResearchScoring.latestTaiwanMonth", "ResearchScoring.latestTaiwanFiscalPeriod", "ResearchScoring.hasValidFinancialPeriods(s,RANK_PERIODS[s.mk])", "ResearchScoring.isComplete(s)", "function priceChart(s)", "MA5", "MA20", "RSI14", "function marketPulse()", "function peerTable(s)", "function researchSummary(s)", "hiRecognize", "hiParseText", "Tesseract.createWorker", "chi_tra+eng", "HoldingsImageImport.parseOcrHoldings", "createRecognitionGuard", "hiOcrGuard.isCurrent(recognitionToken)", "hiOcrGuard.invalidate()", "確認並匯入辨識結果", "修改股數/均價", "editHold", "saveHoldEdit", "HoldingsManagement.updateHolding", "HoldingsManagement.writeStorageAtomically", "function captureStorageSnapshot(keys)", "Object.keys(values)", "writeStorageAtomically(localStorage,values,storageSnapshot.value)", "storageSnapshot.value",  "ManualBackup.buildRestoreValues(o)", "HoldingsManagement.readSyncPayloadFromStorage(localStorage)", "function readOptionalBackupStorage(key,validator)", "const currentHoldings=LS.get('hd')", "const current=rp?[]:currentHoldings", "window.dispatchEvent(new Event('app-local-sync-data-changed'))", "HoldingsManagement.validateConflictBackup", "HoldingsManagement.validateAccountSwitchBackup",  "確定刪除", "HoldingsManagement.removeHolding", "?HoldingsManagement.writePortfolioStorageValue(localStorage,k,v,this.rawSnapshots[k])", ":HoldingsManagement.writePortfolioStorageValue(localStorage,k,v)", "?HoldingsManagement.writeValidatedListStorageValue(localStorage,k,v,validator,APP_LIST_STORAGE_SNAPSHOTS[k])", ":HoldingsManagement.writeValidatedListStorageValue(localStorage,k,v,validator)", "const hasSnapshot=Object.prototype.hasOwnProperty.call(this.rawSnapshots,k)", "?HoldingsManagement.writePortfolioStorageValue(localStorage,k,v,this.rawSnapshots[k])", ":HoldingsManagement.writePortfolioStorageValue(localStorage,k,v)", "const hasSnapshot=Object.prototype.hasOwnProperty.call(APP_LIST_STORAGE_SNAPSHOTS,k)", "?HoldingsManagement.writeValidatedListStorageValue(localStorage,k,v,validator,APP_LIST_STORAGE_SNAPSHOTS[k])", ":HoldingsManagement.writeValidatedListStorageValue(localStorage,k,v,validator)", "APP_LIST_STORAGE_SNAPSHOTS", "rawSnapshots:Object.create(null)", "HoldingsManagement.isPortfolioStorageKey(k)", "function researchPrompt(s)", "copyResearchPrompt(c)", "syncConflictBackup:", "if(!hasUnreliablePriceHolding&&th>0&&p.pct>th)", "暫停集中度警示及減碼股數試算", "priceFreshForRisk=PortfolioDataStatus.isFreshEnoughForRisk", "const hasMixedPriceDates=PortfolioDataStatus.compareDates", "資料日期不同", "舊價・暫停觸發判斷", "review.push", "加碼/重新試算", "twse_index_taiex", "twse_institutional", "tpex_institutional", "function stockInstitutional(s)", "function institutionalDetail(s)", "sourceUnavailable", "來源未載入", "PortfolioDataStatus.validCalendarDate(twDateRaw)", "twDateRaw", "otDateRaw", "個股三大法人買賣超", "三大法人買賣超股數", "TotalDifference", "外陸資買賣超股數(不含外資自營商)", "Index/History/SOX", "DGS10", "data/series/closes.json", "preGoogleLoginBackup", "stockAppState.preGoogleLoginBackup.v1", "pwa-update.js", "rememberPublicSnapshot", "X-App-Data-Cache", "目前離線", "登入 Google 後可按「重新比較雲端資料」手動備份／同步", "price-alerts.js", "PriceAlerts.createAlert", "PriceAlerts.evaluate", "function createPriceAlert()", "function checkPriceAlerts()", "paCode", "paList", "收盤價上穿目標價", "收盤價下穿目標價", "目前不屬於 Google 雲端同步資料", "stock-screener.js", "StockScreener.runScreener", "validatePeriods:true", "expectedPeriods:RANK_PERIODS", "function runCustomScreener()", "function populateScreenerIndustries()", "scMaxPe", "scMinGrowth", "scResults", "section#r>#customScreener", "scPreset", "scPresetStatus",
        "function saveCustomScreenerPreset()", "function loadCustomScreenerPreset()",
        "function deleteCustomScreenerPreset()", "renderSavedScreenerPresets()",
        "scState.value",   "industry-heatmap.js", "IndustryHeatmap.aggregate", "function renderIndustryHeatmap()", "function openIndustryScreener(market,industry)", "hmMarket", "industryHeatmap", "pa:paState.value",   "function readAppListStorage(key,validator)",
        "readAppListStorage('pa',PriceAlerts.validateAlerts)",
        "readAppListStorage('sc',StockScreener.validatePresets)", "paState.value", "scState.value"):
        if required not in html:
            fail(f"Expected app feature marker is missing: {required}")
    for required in ("從 JSON 檔匯入", "下載 JSON 備份", "navigator.canShare({files:[sharedFile]})", "navigator.share({files:[sharedFile]", "備份檔已儲存到安全位置",
                     "ManualBackup.parse", "ManualBackup.serialize",
                     "ManualBackup.MAX_BYTES", "function currentManualBackup()",
                     "function readBackupFile(file)", "備份檔超過 5 MiB 安全上限",
                     "ManualBackup.createImportGuard()", "const importToken=backupFileImportGuard.begin()",
                     "backupFileImportGuard.isCurrent(importToken)", "先前備份文字已清除",
                     "cancelPendingBackupFileImport(message)"):
        if required not in html:
            fail("Complete manual backup file import/export flow is missing: " + required)
    if "manual-backup.js" not in html:
        fail("Manual backup validator module is not loaded by the app")
    manual_backup_source = (ROOT / "manual-backup.js").read_text(encoding="utf-8")
    for required in ("root.HoldingsManagement.validateBackup(value)",
                     "root.PriceAlerts.validateAlerts(value.pa)", "root.StockScreener.validatePresets(value.sc)",
                     "root.StockScreener.validatePresets(value.sc)",
                     "const MAX_BYTES = 5 * 1024 * 1024",
                     "function utf8ByteLength(value)", "function parse(raw)",
                     "function buildRestoreValues(value)",
                     "root.HoldingsManagement.backupPortfolioRestoreValues(value)",
                     "root.HoldingsManagement.backupSnapshotRestoreValues(value)",
                     'hasOwnProperty.call(value, "pa")',
                     'hasOwnProperty.call(value, "sc")',
                     "function serialize(value)"):
        if required not in manual_backup_source:
            fail("Manual backup validator is missing a safety rule: " + required)
    pwa_update_source = (ROOT / "pwa-update.js").read_text(encoding="utf-8")
    if 'type: "SKIP_WAITING"' not in pwa_update_source:
        fail("PWA updates must require an explicit user message before skipWaiting")
    if "registration.waiting.postMessage" not in pwa_update_source:
        fail("PWA update prompt must activate the waiting worker through its message channel")
    if "約需 35 個交易日以上才算得出 MACD" in html:
        fail("The outdated hard-coded 35-trading-day ranking gate must not return")
    costs_source = (ROOT / "costs.js").read_text(encoding="utf-8")
    for required in ("function validParams(p)", "Number.MAX_SAFE_INTEGER/unit",
                     "let low=0,high=maxUnits", "Math.ceil((high-low)/2)"):
        if required not in costs_source:
            fail("Bounded, validated position sizing is missing: " + required)
    if "while(c>0&&!ok(c))" in costs_source:
        fail("Unbounded one-unit decrement loop returned to position sizing")
    fetch_daily = (ROOT / "scripts" / "fetch_daily.py").read_text(encoding="utf-8")
    for required in ("invalid_dates = sum(date is None for date in ds)",
                     "拒絕混入無法確認日期的紀錄"):
        if required not in fetch_daily:
            fail("Daily source row-date validation is missing: " + required)
    screener = (ROOT / "stock-screener.js").read_text(encoding="utf-8")
    for required in ("function qualityReason(stock, criteria, options, now, maxAgeDays)",
                     'if (options.validatePeriods !== true) return null;',
                     'stock.rm !== expected.revenueMonth',
                     'stock.ep !== expected.fiscalPeriod',
                     "function validPreset(preset)", "function validatePresets(presets)",
                     "function savePreset(presets, name, criteria, id)",
                     "function removePreset(presets, id)", "presets.length > 50",
                     "if (!Object.prototype.hasOwnProperty.call(presets, index)) return false;"):
        if required not in screener:
            fail("Stock screener source-date validation is missing: " + required)
    market_overview = (ROOT / "market-overview.js").read_text(encoding="utf-8")
    for required in ("function denseArray(values)", "snapshot && denseArray(snapshot.records) ? snapshot.records : null"):
        if required not in market_overview:
            fail("Market overview sparse-record validation is missing: " + required)
    heatmap = (ROOT / "industry-heatmap.js").read_text(encoding="utf-8")
    for required in ("function denseArray(values)", "if (!denseArray(stocks))", "股票資料包含缺漏項目"):
        if required not in heatmap:
            fail("Industry heatmap sparse-stock validation is missing: " + required)
    for required in ("mixedDates", "行情日期不一致", "taiwanToday", "quoteTimestamp", "medianChangePct", "maxAgeDays"):
        if required not in heatmap:
            fail("Industry heatmap date/aggregation safeguard is missing: " + required)
    scoring = (ROOT / "research-scoring.js").read_text(encoding="utf-8")
    for required in ("function denseArray(values)", "if (!denseArray(values)) return null;"):
        if required not in scoring:
            fail("Research ranking financial-period input validation is missing: " + required)
    portfolio_status = (ROOT / "portfolio-data-status.js").read_text(encoding="utf-8")
    for required in ("function compareDates(values)", "!Object.prototype.hasOwnProperty.call(values, index)", "function latestDate(values)", "if (!Object.prototype.hasOwnProperty.call(values, index)) return null;", 'return new Set(values).size === 1 ? "same" : "mixed"'):
        if required not in portfolio_status:
            fail("Portfolio date-consistency validation is missing: " + required)
    technical = (ROOT / "technical-indicators.js").read_text(encoding="utf-8")
    for required in ("function finiteNumeric(value)", "function validDate(value)", "function denseArray(values)", "!Object.prototype.hasOwnProperty.call(values, index)", "const useMonthly = Array.isArray(monthlyBars) && denseArray(monthlyBars)", "denseArray(seriesValues) && denseArray(dates)"):
        if required not in technical:
            fail("Technical indicator input/date validation is missing: " + required)
    public_snapshot = (ROOT / "public-data-snapshot.js").read_text(encoding="utf-8")
    for required in ("function denseArray(values)", "if (!denseArray(dates) || dates.length === 0) return false", "if (!Object.prototype.hasOwnProperty.call(values, index)) return false"):
        if required not in public_snapshot:
            fail("Public data snapshot sparse-array validation is missing: " + required)
    r2 = (ROOT / "r2-history.js").read_text(encoding="utf-8")
    for required in ("function validDate(value)", "!validDate(bar.data_date)", "months 不可包含空缺項目"):
        if required not in r2:
            fail("R2 historical date validation is missing: " + required)
    price_alerts = (ROOT / "price-alerts.js").read_text(encoding="utf-8")
    for required in ("function validateAlerts(alerts)",
                     "if (!Object.prototype.hasOwnProperty.call(alerts, index)) return false;"):
        if required not in price_alerts:
            fail("Price-alert sparse-array validation is missing: " + required)
    holdings_management = (ROOT / "holdings-management.js").read_text(encoding="utf-8")
    for required in ("function denseArrayEvery(values, predicate)",
                     "Object.create(null)", "storage/concurrent-change", "Never roll back over a value another tab changed",
                     "!Object.prototype.hasOwnProperty.call(values, index)",
                     "function validSyncPayload(payload)", "function readSyncPayloadFromStorage(storage)", "function isPortfolioStorageKey(key)", "function validPortfolioStorageValue(key, value)", "function writePortfolioStorageValue(storage, key, value, expectedRaw)", "function writeValidatedListStorageValue(storage, key, value, validator, expectedRaw)", "portfolio/concurrent-change", "list/concurrent-change", "本機持股、自選或目標價資料格式不正確", "function validateConflictBackup(backup)", "function validateAccountSwitchBackup(backup)", "function backupPortfolioRestoreValues(backup)", "function backupSnapshotRestoreValues(backup)", "Object.prototype.hasOwnProperty.call(backup, \"syncConflictBackup\")", "backup.syncConflictBackup === null", "backup.preGoogleLoginBackup === null"):
        if required not in holdings_management:
            fail("Nested backup validation is missing: " + required)
    sync = (ROOT / "firebase-sync.js").read_text(encoding="utf-8")
    if re.search(r"\.get\(\s*\)", sync):
        fail("Default Firestore document get() can fall back to stale cache; sync decisions must use source=server")
    for required in ("def fetch_twse_t86(fetch, fetch_date)", "TWSE T86 最近 8 個日曆日", "filt=False, min_rows=300"):
        if required not in (ROOT / "scripts" / "fetch_daily.py").read_text(encoding="utf-8"):
            fail(f"Expected official institutional-flow ingestion marker is missing: {required}")
    for required in ("function showConflict(local, cloud, user, version, cloudUpdatedAt)", "function compareRecordSets(localRecords, cloudRecords, keyOf)", "function formatCloudUpdatedAt(value)", "function signOutGoogle()", "function switchGoogleAccount()", "auth.signOut()", "auth.signInWithPopup(provider)", "切換 Google 帳號", "登出 Google 帳號（保留本機資料）", "重新比較雲端資料", "function browserIsOnline()", "function removeAuthStateObserver()", "function currentObservedUser()", "let authObserverUnsubscribe = null", "let authObserverVersion = 0", "let authObserverHealthy = false", "if (!user || !authObserverHealthy)", "function inspectCloudAfterWriteError(user, version, expectedLocal)", "function ensureServerSnapshot(snapshot)", "metadata.fromCache === false", "metadata.hasPendingWrites === false", "ref.get({ source: \"server\" })", "doc(\"appData\").get({ source: \"server\" })", "window.addEventListener(\"offline\"", "// Invalidate in-flight reads and transaction retries.", "sessionVersion += 1;", "window.addEventListener(\"online\"", "不會自動重送", "function sessionIsCurrent(user, version)", "authObserverHealthy && typeof authObserverUnsubscribe === \"function\"", "observerVersionAtStart !== authObserverVersion", "sessionVersionAtStart !== sessionVersion", "async function activateUser(user, force)", "function ensureCurrentSession(user, version)", "localSnapshotMatches(currentLocal)", "sync/local-changed", "window.addEventListener(\"storage\"", "window.addEventListener(\"app-local-sync-data-changed\"", "reconcileAfterLocalChange(user, version)", "auth.currentUser.uid !== result.user.uid", "const BACKUP_KEY", "const ACCOUNT_BACKUP_KEY", "saveConflictBackup(local, cloud)", "saveAccountSwitchBackup(user)", "current.linkWithPopup(provider)", "auth.signInWithCredential(credential)", "waitForRestoredUser()", "auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL)", "Number.isSafeInteger(item.sh)", "takeProfit > stopLoss", "const MAX_SYNC_PAYLOAD_BYTES = 700 * 1024", "function utf8ByteLength(value)", "assertSyncPayloadWithinLimit(payload)", "sync/payload-too-large", "if (user.isAnonymous)", "匿名帳號尚無雲端備份", "ready = false"):
        if required not in sync:
            fail(f"Expected sync-safety marker is missing: {required}")
    emulator_sync = (ROOT / "tests" / "test_firebase_sync_emulator.js").read_text(encoding="utf-8")
    for required in ("disableNetwork()", "enableNetwork()", "offline server-only comparison must fail"):
        if required not in emulator_sync:
            fail("Real Firebase Emulator offline-cache regression test is missing: " + required)
    print("PASS: real Firestore Emulator rejects cached data during offline sync decisions")
    worker = (ROOT / "sw.js").read_text(encoding="utf-8")
    for required in ("taiwan-stock-app-shell-v8", "quota exhaustion", "Cache Storage is optional", "cachedLegacyPublicSnapshot", "async function safeCacheMatch(cache, key)", "async function safeGlobalCacheMatch(key)", "retainShellCaches", "response.type !== \"opaque\"", "./price-alerts.js", "./stock-screener.js", "./industry-heatmap.js"):
        if required not in worker:
            fail("PWA app-shell cache is missing a required version/module: " + required)
    print("PASS: PWA shell cache version and new offline modules")
    print("PASS: inline JavaScript, costs/Firebase syntax, app features, and sync-safety markers")



def check_firestore_emulator_rules() -> None:
    config_path = ROOT / "firebase.emulator.json"
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
    except Exception as exc:
        fail(f"Firebase emulator config is invalid JSON: {exc}")
    rules_name = config.get("firestore", {}).get("rules")
    if rules_name != "firestore.rules":
        fail("Firebase emulator must test the production firestore.rules file")
    rules_path = ROOT / rules_name
    if not rules_path.is_file():
        fail("Production Firestore rules file is missing")
    rules = rules_path.read_text(encoding="utf-8")
    for required in (
        "request.auth != null",
        "request.auth.uid == userId",
        "documentId == 'appData'",
        "allow delete: if false",
        "payload.hd is list",
        "payload.wl is list",
        "payload.tg is map",
        "payload.hd.size() <= 5000",
    ):
        if required not in rules:
            fail(f"Production Firestore rules are missing required access/schema safeguard: {required}")
    emulator_rules_tests = (ROOT / "tests" / "test_firebase_emulator.js").read_text(encoding="utf-8")
    for required in (
        "more than 5,000 holdings",
        "more than 5,000 watchlist entries",
        "more than 5,000 target/stop entries",
        "unrecognized fields inside the payload",
        "unauthenticated client must not read",
        "unauthenticated client must not create or modify",
    ):
        if required not in emulator_rules_tests:
            fail("Firestore Emulator security-boundary regression test is missing: " + required)
    print("PASS: Firebase emulator uses production Firestore rules and tests the 5,000-entry / unauthenticated boundaries")


def check_python_scripts() -> None:
    files = sorted((ROOT / "scripts").rglob("*.py"))
    if not files:
        fail("No Python scripts found")
    for path in files:
        try:
            compile(path.read_text(encoding="utf-8"), str(path), "exec")
        except SyntaxError as exc:
            fail(f"Python syntax error in {path.relative_to(ROOT)}: {exc}")
    print(f"PASS: Python syntax ({len(files)} scripts)")


def check_series() -> None:
    path = ROOT / "data" / "series" / "closes.json"
    if not path.exists():
        print("SKIP: closes.json is not present in this checkout")
        return
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        fail(f"closes.json is invalid JSON: {exc}")
    dates = data.get("meta", {}).get("dates")
    closes = data.get("closes")
    if not isinstance(dates, list) or not dates:
        fail("closes.json meta.dates must be a non-empty list")
    if dates != sorted(dates) or len(set(dates)) != len(dates):
        fail("closes.json dates must be unique and ascending")
    if not isinstance(closes, dict) or not closes:
        fail("closes.json closes must be a non-empty object")
    for code, values in closes.items():
        if not isinstance(values, list) or len(values) != len(dates):
            fail(f"Series length mismatch for {code}")
        for value in values:
            if value is not None and (
                type(value) not in (int, float) or not math.isfinite(value) or value <= 0
            ):
                fail(f"Invalid close value for {code}: {value!r}")
    print(f"PASS: historical series shape ({len(dates)} dates, {len(closes)} symbols)")


if __name__ == "__main__":
    check_inline_javascript()
    check_firestore_emulator_rules()
    check_python_scripts()
    check_series()
