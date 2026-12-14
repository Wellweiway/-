# 安全預覽版部署說明

## 預覽環境的保護方式

PR 預覽只發布靜態畫面與公開行情資料。建置程式會：

- 移除 Firebase App、Authentication、Firestore SDK，以及 `firebase-config.js`、`firebase-sync.js` 兩個載入標籤。
- 不把 Firebase 設定檔與同步程式複製到預覽輸出目錄。
- 將頁面文字改為清楚標示「安全預覽版」，說明 Google 登入及雲端同步已停用。
- 不複製五年歷史回補資料夾，只複製 App 目前使用的 `data/latest`、`data/series/closes.json`、`data/meta.json` 及 `data/status.json`。
- 加上 `noindex,nofollow` 與 `robots.txt`，避免一般搜尋引擎索引預覽頁。

**預覽必須使用獨立 Firebase 專案，不得使用正式專案 `taiwan-stock-research-7d037`。** Workflow 會拒絕正式專案 ID，也會檢查 Service Account JSON 中的 `project_id` 必須與預覽專案變數相符。

Firebase 官方說明：一般 Hosting preview URL 的網站仍會與 Firebase 專案的真實後端資源互動。因此這個預覽建置會移除 Firebase SDK，且部署到另一個專案，雙層隔離正式 Auth／Firestore 與 Hosting。參考：<https://firebase.google.com/docs/hosting/test-preview-deploy>

## 公開網址與資料範圍

Firebase Hosting Preview Channel 是公開網址；知道網址的人都可能開啟。即使已設定 `noindex,nofollow` 和 `robots.txt`，也不代表有登入保護或存取控制。預覽只包含公開行情與研究頁面的靜態資源，不得放入持股、自選股、個人資訊、Firebase 設定、API Key 或任何私密資料。Firebase 官方亦明確說明 Preview URL 是公開的：<https://firebase.google.com/docs/hosting/test-preview-deploy>。

GitHub Actions Artifact 也只放同一份安全預覽輸出，保留 7 天；不要把 Service Account JSON 或其他憑證放進 Artifact。

Firebase Hosting Admin 在所屬專案內具有完整 Hosting 讀寫權限，可能修改該預覽專案自己的 Live Channel。Firebase 目前也不支援用自訂 IAM 角色限制 Hosting 資源。因此該 Service Account 必須只屬於隔離預覽專案，絕對不要加到正式專案。正式網站與正式 Firebase 後端不應與預覽專案共用任何部署憑證。

## 啟用預覽 Channel（只需設定一次）

目前 Workflow 已成功建置預覽 ZIP，但不會在未設定獨立預覽專案時部署。

### 一、建立新的 Firebase 預覽專案

1. 開啟 <https://console.firebase.google.com/>。
2. 新增一個專案，建議名稱：`taiwan-stock-research-preview`（若 ID 已被使用，建立時選擇其他專案 ID）。
3. **不要把正式專案 `taiwan-stock-research-7d037` 選作預覽專案。**
4. 在新專案啟用 Firebase Hosting；不需要建立 Web App，不需要啟用 Authentication，也不需要建立 Firestore。
5. 記下新專案的 Project ID。

這個預覽專案只負責 Hosting 靜態預覽，不應放入正式使用者資料。

### 二、建立專用 Service Account

在新預覽專案的 Google Cloud Console → IAM & Admin → Service Accounts 建立帳號，例如 `github-hosting-preview`。

只需授予：

- **Firebase Hosting Admin** — `roles/firebasehosting.admin`
- **Service Usage API Keys Viewer** — `roles/serviceusage.apiKeysViewer`

不要授予 Owner、Editor、Firebase Authentication Admin、Firestore、Storage 或 R2 權限。

Firebase Hosting Admin 本身是 Hosting 資源完整讀寫權限；Firebase 文件指出目前不能使用自訂 IAM 角色來限制 Hosting 權限。因此它只應存在於獨立預覽專案，絕不可授予正式專案。Firebase 官方角色說明：<https://firebase.google.com/docs/projects/iam/permissions/>。

此 Workflow 使用 Firebase CLI 直接部署靜態內容，不會自動把預覽網址加入 Auth Authorized domains，所以不需要 Firebase Authentication Admin。專案沒有 Hosting rewrites 到 Cloud Run／Cloud Functions，也不需要 Cloud Run Viewer。Firebase CLI 部署所需 API Keys Viewer 角色參考 Firebase Hosting Action 的 Service Account 說明：<https://github.com/FirebaseExtended/action-hosting-deploy/blob/main/docs/service-account.md>。

### 三、設定 GitHub Repository Variable 與 Secret

打開 GitHub Repository → Settings：

**Variables → Actions → New repository variable**

- Name：`FIREBASE_PREVIEW_PROJECT_ID`
- Value：剛建立的獨立預覽專案 Project ID（不可填正式專案 ID）。

**Secrets → Actions → New repository secret**

- Name：`FIREBASE_PREVIEW_SERVICE_ACCOUNT`
- Secret：專用 Service Account 的完整 JSON 內容。

請勿把 JSON Key 貼進程式碼、Issue、PR、聊天或一般 Repository Variables。Workflow 會檢查 Service Account 專案與 Project ID 變數一致。

### 四、部署範圍

Workflow 只執行：

`firebase hosting:channel:deploy pr-<PR編號> --config firebase.preview.json --project <FIREBASE_PREVIEW_PROJECT_ID> --expires 7d`

沒有 `firebase deploy`、沒有正式 Live Channel 部署，也沒有 Auth、Firestore Rules、Firestore Data、Storage 或 R2 部署步驟。

每次 PR 更新都會更新同一個 `pr-<PR編號>` 預覽 Channel，預設 7 天到期。Workflow 也會把安全預覽 ZIP 上傳為 7 天有效的 GitHub Actions Artifact；即使憑證尚未設定，建置和隔離測試仍會執行。
