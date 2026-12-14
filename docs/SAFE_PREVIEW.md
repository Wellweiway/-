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
4. 在新專案啟用 Firebase Hosting，並記下 Project ID。
5. 若只需要純畫面預覽，不需要建立 Web App、啟用 Authentication 或建立 Firestore；若要測試真正的 Google 登入與跨裝置同步，請再完成下方「QA 登入與同步測試環境」。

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

## QA 登入與同步測試環境（用於 iPhone／Windows 真正登入）

純畫面預覽會移除 Firebase SDK，因此不能測試登入。若要在手機與 Windows 上測試 Google 登入、匿名帳號連結及跨裝置同步，請在**同一個獨立預覽 Firebase 專案**啟用測試用 Authentication 與 Firestore。這些資料和正式專案完全分離。

### 一、建立 QA Web App 與 Auth／Firestore

1. 在獨立預覽 Firebase 專案的 Project settings → Your apps 新增一個 Web App。
2. 複製該 Web App 的 SDK configuration，只在自己電腦／Firebase Console 內保存，不要放進 GitHub 程式碼或 PR。
3. 在 Authentication → Sign-in method 啟用 **Anonymous** 與 **Google** 兩種登入提供者。
4. 在 Firestore Database 建立資料庫。
5. 在 Firestore → Rules 貼上本 Repository 的 `firestore.rules` 內容並發布。這份規則只允許登入使用者讀寫自己的 `users/{uid}/private/{documentId}` 文件；不要在測試專案使用公開讀寫規則。
6. 不需要 Storage、Cloud Functions 或 Cloud Run。

### 二、設定 QA Web App Repository Variables

GitHub Repository → Settings → Secrets and variables → Actions → Variables，設定以下變數。值全部取自**獨立預覽專案的 Web App SDK configuration**；API Key 是瀏覽器端 Firebase 設定值，會被載入網頁，不是資料庫管理憑證。

| Variable 名稱 | 來源 |
|---|---|
| `FIREBASE_PREVIEW_PROJECT_ID` | 獨立預覽專案 Project ID |
| `FIREBASE_PREVIEW_API_KEY` | QA Web App 的 `apiKey` |
| `FIREBASE_PREVIEW_AUTH_DOMAIN` | QA Web App 的 `authDomain`（通常為 `<project-id>.firebaseapp.com`） |
| `FIREBASE_PREVIEW_APP_ID` | QA Web App 的 `appId` |
| `FIREBASE_PREVIEW_MESSAGING_SENDER_ID` | QA Web App 的 `messagingSenderId` |

`FIREBASE_PREVIEW_PROJECT_ID` 不得是正式專案 `taiwan-stock-research-7d037`。QA Builder 與 Workflow 都會拒絕正式專案設定，並核對 Auth domain 與 Project ID。

部署仍使用上一節建立的 `FIREBASE_PREVIEW_SERVICE_ACCOUNT` Secret。它只屬於獨立預覽專案，角色為 Firebase Hosting Admin 與 Service Usage API Keys Viewer；不授予 Firebase Authentication Admin 或 Firestore 權限。Auth 與 Firestore 是由瀏覽器端登入狀態及 Firestore Rules 控制，不是由部署帳號存取。

### 三、首次部署後授權 QA 網域

1. 設定好五個 Repository Variables 後，推送會觸發 `qa-firebase-preview` Workflow。
2. Workflow 會部署到獨立專案的 `qa-pr-<PR編號>` Preview Channel，並在 GitHub Actions 摘要提供 QA Preview URL。
3. 開啟 URL，複製網址中的完整主機名稱（只複製網域，不包含路徑）。
4. 在 QA 專案 Firebase Console → Authentication → Settings → Authorized domains，加入這個 QA Preview hostname。
5. 後續同一 PR 更新會沿用同一個 Preview Channel URL；若重新建立不同 Channel，需重新加入新 hostname。
6. 在 QA 專案的 Google Cloud Console → APIs & Services → Credentials，找到這個 QA Web App 的 Browser API Key。API restrictions 應允許 **Identity Toolkit API** 與 **Token Service API**；若使用 HTTP referrer 限制，加入 `https://<QA Preview hostname>/*`。不要使用正式專案 API Key。
7. 確認 QA 專案的 Google Provider 已啟用，且 Authorized domains 包含剛才的 QA Preview hostname。Firebase Google 登入說明：<https://firebase.google.com/docs/auth/web/google-signin>；API Key 限制說明：<https://firebase.google.com/docs/projects/api-keys>。

Firebase Hosting Preview URLs 是公開網址；`noindex` 不是登入保護。QA 頁面只供測試帳號及測試持股使用，請勿輸入正式投資資料。

### 四、iPhone／Windows 實際測試順序

1. Windows Chrome 開啟 QA Preview URL，確認畫面頂端有「QA 測試環境」提示。
2. 在同步區按「使用 Google 帳號保護／同步資料」，使用你的 Google 帳號連結目前匿名帳號。此操作只發生在獨立 QA Firebase 專案。
3. 在 QA 網站新增一筆明確的測試自選或測試持股，按「重新比較雲端資料」；本機與雲端不同時，選擇「保留本機並更新雲端」。
4. iPhone 用 Safari 開啟相同 QA Preview URL，登入同一 Google 帳號。這個網域的本機儲存空間是新的，與正式 App、Safari 其他網域及「加入主畫面」的正式 App 儲存空間分離。
5. 確認 iPhone 載入 QA 雲端測試資料；再於 iPhone 新增一筆測試項目，重新比較並按明確選項保存。
6. 回到 Windows 重新比較，確認能看到另一台裝置的更新；也測試本機與雲端不同時是否暫停並提供選擇。
7. 測試完成後，可以在 QA Firebase 專案刪除測試使用者與 Firestore 測試資料；不要刪除或修改正式專案資料。

正式網站仍不會被這個 QA Preview Workflow 部署、登入或讀寫。
