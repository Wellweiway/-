# 台股研究帖

一個以靜態網頁與 PWA 為主的台股研究工具。整合上市／上櫃公開行情、基本面資料、技術指標、持股風險與手動備份／同步，重點是讓每項分析都能追溯資料日期與缺漏狀態。

> **資料定位：收盤後研究輔助，不是即時報價平台，也不是自動交易系統。** 研究評分是規則式排序，不是報酬預測；目前沒有策略回測結果，也不保證獲利。

## 功能範圍

### 市場與個股研究

- 台股市場概況：加權指數、上市／上櫃廣度與成交資訊，資料來源日期分開顯示。
- 個股分析：收盤價走勢、MA5／MA20、RSI14、MACD、同市場／同產業估值比較。
- 三大法人：依上市／上櫃官方資料顯示買賣超；來源日期不同時不合併。
- 基本面與研究排序：PE、PB、EPS、營收成長、殖利率及成交量等欄位；缺值或日期／財報期間不一致的股票會排除，不會把缺值當成 0。
- 產業熱圖、自訂選股條件及價格提醒。
- 研究摘要與研究 Prompt：以 App 已取得的資料組成內容，供使用者自行複製到 ChatGPT；不是內建的即時 AI 投顧服務。
- 美股與國際市場區塊目前提供官方／公開資料來源連結，不代表 App 已內嵌即時海外報價。

### 持股、風險與備份

- 手動新增、修改及刪除持股；可用圖片 OCR 輔助辨識，但匯入前仍須人工確認。
- 交易成本、淨損益、部位 sizing、集中度與風險估算。
- JSON 備份／還原，包含持股、自選股、目標／停損、價格提醒、選股條件及同步復原快照。
- Google 帳號雲端同步採明確比較與選擇：資料不一致時暫停，讓使用者選擇本機或雲端版本，不會因匿名登入自動上傳持股。
- Firestore 文件依登入 UID 隔離；用戶端不能刪除雲端備份。價格提醒與自訂選股條件目前只存在本機，但可包含在手動備份中。

### PWA 與離線

- 支援瀏覽器安裝為 PWA、Service Worker shell cache、公開行情快照快取與離線讀取。
- App 更新需要使用者明確確認，避免直接覆蓋正在編輯的頁面。
- 暫存預覽分為兩種：QA Preview 使用隔離 Firebase 專案驗證登入／同步；Safe Preview 移除 Firebase Auth／Firestore，僅供公開畫面測試。兩種網址都可能公開，僅能放測試資料。

## 資料來源與解讀限制

- 每日市場資料由 GitHub Actions 抓取公開來源；涵蓋 TWSE、TPEx 與相關公開財務資料。
- 每份快照保留來源資料日期與抓取時間。單日快照若混入不同日期、欄位無效或部分紀錄格式錯誤，會拒絕更新並保留上次可用資料。
- `data/series/closes.json` 是近期收盤價序列；五年逐月歷史資料由唯讀 R2 客戶端讀取。
- 五年歷史範圍目前為 2021-12 至 2026-11。資料是原始 OHLCV，沒有還原除權息、減資或其他公司行動，不等於含息總報酬。
- 歷史檔的 `normal` 狀態才會形成收盤價；無成交、只有成交量、停牌與缺漏日不會補出虛構價格。未知資料狀態會直接拒絕，不靜默略過。
- 日期、行情新鮮度與上市／上櫃資料日期都會影響分析是否可用；過期或混合日期時，相關風險警示與比較會停用或顯示不完整。
- 研究排序目前是透明的規則式評分，沒有回測，也不是未來報酬預測。

## 券商帳戶整合狀態

目前**沒有**華南 e 指沖或其他券商的自動帳戶連線、即時庫存 API、成交事件推播或自動下單功能。e 指沖 App 內的「自選股／庫存透視」是券商自己的盤後／公告資料觀察功能，不代表第三方可透過 API 讀取個人庫存。只有在券商正式確認可撤銷、完全唯讀的帳戶介面後，才會評估 API connector；不使用畫面爬取、模擬登入、私有 API 或繞過 MFA。

詳細規劃見 [證券戶資料唯讀整合規劃](docs/SECURITIES_ACCOUNT_READ_ONLY_PLAN.md)。

## 本機執行

需要 Python 3（只用於提供本機 HTTP server；App 本身是靜態 HTML／CSS／JavaScript）。

在專案根目錄執行：

```powershell
py -m http.server 5000
```

再用瀏覽器開啟：

```text
http://localhost:5000
```

結束本機伺服器按 `Ctrl+C`。Service Worker 在 HTTPS 或 localhost 等安全來源才會啟用。若要測試 Google 登入，請先檢查對應 Firebase 專案的 Authorized domains；不要把正式帳戶資料放進公開 QA／Safe Preview。

## 自動化測試

主要 App／資料結構／單元測試：

```powershell
python scripts/check_app.py
```

其中包含數值解析、研究評分、技術指標、持股風險、費用、Firebase 同步、熱圖、選股器、價格提醒、Service Worker、跨分頁保護、備份還原、OCR、官方資料抓取、歷史序列產生、工作流程併發、Firebase 工具鏈與預覽隔離測試。

R2 歷史讀取器測試：

```powershell
node scripts/test_r2_history.cjs
```

Firebase Auth／Firestore Emulator 測試需要 Node.js 24、Java 25 與 Firebase 工具鏈：

```powershell
npm install --no-save --package-lock=false firebase@13.5.1 firebase-tools@16.0.1
npx firebase emulators:exec --config firebase.emulator.json --only auth,firestore --project demo-taiwan-stock-sync "node tests/test_firebase_emulator.js && node tests/test_firebase_sync_emulator.js"
```

GitHub Actions 會對 Push 與 PR 執行 App Smoke、QA Preview、Safe Hosting Preview 與 R2 唯讀檢查。資料寫入型排程共用併發鎖，推送前同步遠端分支。

## 重要文件

- [每日公開行情資料更新](docs/DATA-UPDATE.md)
- [Google 登入設定](docs/FIREBASE_GOOGLE_SIGN_IN_SETUP.md)
- [Firebase 雲端同步安全邊界](docs/FIREBASE-SYNC-SECURITY.md)
- [PWA 離線快取與更新](docs/PWA-OFFLINE-CACHE.md)
- [R2 歷史資料讀取與 CORS](docs/R2-FIREBASE-CORS-SETUP.md)
- [安全預覽部署](docs/SAFE_PREVIEW.md)
- [券商帳戶唯讀整合規劃](docs/SECURITIES_ACCOUNT_READ_ONLY_PLAN.md)

## 安全與部署原則

- 不在 Git、前端 bundle、Actions Artifact 或一般日誌保存券商密碼、OTP、私鑰或 Firebase Service Account。
- 不將公開行情資料與個人持股資料放在同一個公開 R2 bucket。
- 不放寬 Firestore 使用者隔離規則，不自動刪除雲端文件。
- PR 預覽與本機測試不等於正式部署；正式站更新必須另行審查與授權。
- 本專案供個人研究與資料整理使用；所有行情、財務資料與試算都應以來源日期、資料完整度及券商實際帳務為準。
