#!/usr/bin/env python3
"""Read-only smoke checks for the Taiwan stock research PWA."""
from __future__ import annotations

import hashlib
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


def check_public_snapshots() -> None:
    status_path = ROOT / "data" / "status.json"
    if not status_path.is_file():
        fail("data/status.json is missing")
    try:
        status = json.loads(status_path.read_text(encoding="utf-8"))
    except Exception as exc:
        fail(f"data/status.json is invalid JSON: {exc}")

    def valid_date(value: object) -> bool:
        if not isinstance(value, str) or re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) is None:
            return False
        try:
            from datetime import date
            return date.fromisoformat(value).isoformat() == value
        except ValueError:
            return False

    fetch_date = status.get("fetch_date")
    if not valid_date(fetch_date):
        fail("data/status.json fetch_date must be a valid ISO calendar date")
    try:
        from datetime import datetime
        run_at = datetime.fromisoformat(status.get("run_at", ""))
        if run_at.tzinfo is None:
            fail("data/status.json run_at must include a timezone")
    except (TypeError, ValueError):
        fail("data/status.json run_at must be a valid timezone-aware timestamp")

    datasets = status.get("datasets")
    if not isinstance(datasets, list) or not datasets:
        fail("data/status.json datasets must be a non-empty list")
    names = set()
    snapshots = {}
    for item in datasets:
        if not isinstance(item, dict):
            fail("data/status.json contains a non-object dataset status")
        name = item.get("name")
        if not isinstance(name, str) or re.fullmatch(r"[a-z0-9_]+", name) is None:
            fail(f"Invalid dataset name in status: {name!r}")
        if name in names:
            fail(f"Duplicate dataset status: {name}")
        names.add(name)

        result = item.get("result")
        if result not in (
            "ok", "unchanged", "fallback", "stale_skipped", "failed",
            "fallback_cached", "unavailable_optional"
        ):
            fail(f"Unknown dataset result for {name}: {result!r}")
        raw_count = item.get("raw_count")
        kept_count = item.get("kept_count")
        for field, value in (("raw_count", raw_count), ("kept_count", kept_count)):
            if value is not None and (type(value) is not int or value < 0):
                fail(f"{name} {field} must be a non-negative integer")
        if result not in ("fallback_cached", "unavailable_optional") and (
            raw_count is None or kept_count is None
        ):
            fail(f"{name} successful fetch status must include raw_count and kept_count")
        data_date = item.get("data_date")
        if data_date is not None and not valid_date(data_date):
            fail(f"{name} data_date is not a valid ISO calendar date: {data_date!r}")

        snapshot_path = ROOT / "data" / "latest" / f"{name}.json"
        if result == "unavailable_optional" and not snapshot_path.is_file():
            if name not in ("twse_institutional", "twse_delisted"):
                fail(f"Unexpected unavailable optional dataset without a snapshot: {name}")
            if data_date is not None or kept_count not in (None, 0):
                fail(f"{name} unavailable_optional status must not claim an available snapshot")
            continue
        if not snapshot_path.is_file():
            fail(f"{name} is listed in status but its latest snapshot is missing")
        try:
            snapshot = json.loads(snapshot_path.read_text(encoding="utf-8"))
        except Exception as exc:
            fail(f"{name} latest snapshot is invalid JSON: {exc}")
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("meta"), dict):
            fail(f"{name} latest snapshot must contain a metadata object")
        meta = snapshot["meta"]
        records = snapshot.get("records")
        if meta.get("name") != name:
            fail(f"{name} snapshot metadata names another dataset: {meta.get('name')!r}")
        if not isinstance(records, list) or any(not isinstance(row, dict) for row in records):
            fail(f"{name} snapshot records must be a list of objects")
        if len(records) != meta.get("kept_count"):
            fail(f"{name} metadata and actual record counts do not match")
        if kept_count is not None and len(records) != kept_count:
            fail(f"{name} status and actual record counts do not match")
        if raw_count is not None and result not in ("stale_skipped", "fallback_cached", "failed"):
            if meta.get("raw_count") != raw_count:
                fail(f"{name} status and snapshot raw_count do not match")
        if data_date is not None and meta.get("data_date") != data_date:
            fail(f"{name} status and snapshot data_date do not match")
        fetched_at = meta.get("fetched_at")
        try:
            fetched_time = datetime.fromisoformat(fetched_at)
            if fetched_time.tzinfo is None:
                raise ValueError("timezone missing")
        except (TypeError, ValueError):
            fail(f"{name} fetched_at must be a valid timezone-aware timestamp")
        expected_hash = hashlib.sha256(
            json.dumps(records, ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        if meta.get("content_hash") != expected_hash:
            fail(f"{name} content_hash does not match its records")
        snapshots[name] = (data_date, records)

    # These daily market sources must agree on the same trading date.
    market_price_names = ("twse_price", "tpex_price")
    market_dates = {}
    for name in market_price_names:
        if name not in snapshots:
            fail(f"Required market quote snapshot is not listed: {name}")
        data_date, records = snapshots[name]
        if not valid_date(data_date):
            fail(f"{name} must have a valid data_date")
        row_dates = {parse_source_date(row.get("Date")) for row in records}
        if None in row_dates or row_dates != {data_date}:
            fail(f"{name} records do not all match snapshot data_date {data_date}")
        market_dates[name] = data_date

    # Each market's valuation belongs to its own quote date. TWSE and TPEx
    # feeds can publish at different times; do not mark a legitimate one-day
    # lag as corruption. The UI already blocks cross-market aggregates when
    # source dates differ.
    for name, market_name, code_key in (
        ("twse_valuation", "twse_price", "Code"),
        ("tpex_valuation", "tpex_price", "SecuritiesCompanyCode"),
    ):
        if name not in snapshots:
            fail(f"Required valuation snapshot is not listed: {name}")
        data_date, records = snapshots[name]
        if data_date != market_dates[market_name]:
            fail(f"{name} date does not match its own market quote date")
        if not records:
            fail(f"{name} has no valuation observations")
        if code_key not in records[0]:
            fail(f"{name} source code field is missing")

    latest_market_date = max(market_dates.values())

    series_path = ROOT / "data" / "series" / "closes.json"
    try:
        series = json.loads(series_path.read_text(encoding="utf-8"))
    except Exception as exc:
        fail(f"closes.json is invalid JSON: {exc}")
    series_dates = series.get("meta", {}).get("dates")
    series_values = series.get("closes")
    if not isinstance(series_dates, list) or not series_dates:
        fail("closes.json must contain a non-empty dates list")
    if series_dates[-1] != latest_market_date:
        fail("closes.json latest date must match the newest valid TWSE / TPEx quote date")
    if not isinstance(series_values, dict) or not series_values:
        fail("closes.json closes must be a non-empty object")
    for index, day in enumerate(series_dates):
        if not valid_date(day):
            fail(f"closes.json contains an invalid date: {day!r}")
        if not any(values[index] is not None for values in series_values.values()):
            fail(f"closes.json contains an empty market date: {day}")

    # The TWSE T86 file is intentionally not fabricated when the official
    # source has not yet been loaded; surface the gap in the Actions log.
    if "twse_institutional" not in snapshots:
        print("WARN: TWSE institutional T86 snapshot is not loaded; UI must label this source unavailable")
    if status.get("failed_count", 0):
        print(f"WARN: data/status.json reports {status['failed_count']} failed datasets or range checks")
    if status.get("fallback_count", 0):
        print(f"WARN: data/status.json reports {status['fallback_count']} datasets using cached fallback data")
    print(
        "PASS: public snapshot integrity "
        f"({len(snapshots)} datasets, TWSE quote {market_dates['twse_price']}, "
        f"TPEx quote {market_dates['tpex_price']}, "
        f"{len(series_dates)} non-empty close dates, {len(series_values)} symbols)"
    )


def parse_source_date(value: object):
    if not isinstance(value, str):
        return None
    normalized = value.translate(str.maketrans("０１２３４５６７８９", "0123456789")).strip()
    match = re.fullmatch(r"(\d{3,4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?", normalized)
    if match:
        year, month, day = map(int, match.groups())
    elif re.fullmatch(r"\d{7,8}", normalized):
        if len(normalized) == 7:
            year, month, day = int(normalized[:3]), int(normalized[3:5]), int(normalized[5:])
        else:
            year, month, day = int(normalized[:4]), int(normalized[4:6]), int(normalized[6:])
    else:
        return None
    if len(str(year)) == 3:
        year += 1911
    try:
        from datetime import date
        return date(year, month, day).isoformat()
    except ValueError:
        return None


if __name__ == "__main__":
    check_inline_javascript()
    check_firestore_emulator_rules()
    check_python_scripts()
    check_series()
    check_public_snapshots()
