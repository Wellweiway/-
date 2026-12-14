# 安全預覽版部署說明

## 預覽環境的保護方式

這個 PR 的預覽部署只發布靜態畫面與公開行情資料。建置程式會：

- 移除 Firebase App、Authentication、Firestore SDK，以及 `firebase-config.js`、`firebase-sync.js` 兩個載入標籤。
- 不把 Firebase 設定檔與同步程式複製到預覽輸出目錄。
- 將頁面文字改為清楚標示「安全預覽版」，說明 Google 登入及雲端同步已停用。
- 不複製五年歷史回補資料夾，只複製 App 目前使用的 `data/latest`、`data/series/closes.json`、`data/meta.json` 及 `data/status.json`。
- 加上 `noindex,nofollow` 與 `robots.txt`，避免一般搜尋引擎索引預覽頁。

Firebase Hosting 的 Preview Channel 與正式站使用同一個 Firebase 專案。一般 Firebase 預覽頁仍可能連接真實後端，因此本專案刻意在建置階段移除 Firebase SDK；**不要在預覽頁測試 Google 登入，也不要把預覽頁誤認為正式同步環境。**

每次 PR 更新都會建立或更新 `pr-<PR編號>` 預覽 Channel，預設 7 天到期。若尚未設定部署憑證，GitHub Actions 仍會執行隔離測試，並將 `preview-dist/` 上傳為 7 天有效的 Artifact，但不會部署。

## 啟用預覽 Channel（只需設定一次）

GitHub Actions 目前回報沒有設定以下 Repository Secret：

`FIREBASE_SERVICE_ACCOUNT_TAIWAN_STOCK_RESEARCH_7D037`

要啟用自動預覽部署：

1. 在 Google Cloud Console 選取 Firebase 專案 `taiwan-stock-research-7d037)，建立專用 Service Account，例如 `github-hosting-preview`。
2. 僅授予以下角色：
   - **Firebase Hosting Admin** — `roles/firebasehosting.admin`
   - **Service Usage API Keys Viewer** — `roles/serviceusage.apiKeysViewer`
3. 不要授予 Firebase Authentication Admin、Owner、Editor 或 Firestore 權限。此預覽版不需要修改 Auth 授權網域，也不需要讀寫 Firestore。
4. 為該 Service Account 產生 JSON Key。將完整 JSON 原文加入 GitHub Repository → Settings → Secrets and variables → Actions → New repository secret。
5. Secret 名稱必須完全相同：`FIREBASE_SERVICE_ACCOUNT_TAIWAN_STOCK_RESEARCH_7D037`。

請勿把 JSON Key 貼進程式碼、Issue、PR、聊天或一般 Repository Variables。若組織政策禁止產生 Service Account Key，請改用 Workload Identity Federation，不要降低組織安全政策。

## 部署範圍

Workflow 只執行：

`firebase hosting:channel:deploy pr-<PR編號> --config firebase.preview.json --project taiwan-stock-research-7d037 --expires 7d`

沒有 `firebase deploy`、沒有 `--only hosting` 的正式 Live Channel 部署，也沒有 Auth、Firestore Rules、Firestore Data、Storage 或 R2 部署步驟。

Service Account 權限仍屬專案層級的 Hosting 部署權限，請只允許可信任的 Repository 維護者修改部署 Workflow。不要將憑證提供給不可信任的外部 PR。
