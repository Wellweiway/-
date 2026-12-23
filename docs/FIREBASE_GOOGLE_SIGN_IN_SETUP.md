# Firebase Google 登入設定與安全檢查

本文件適用於本專案的 Firebase Authentication 設定。

- Firebase Hosting App：`https://taiwan-stock-research-7d037.web.app/`
- GitHub Pages（若仍使用此部署）：`https://wellweiway.github.io/-/`
- Firebase 專案：`taiwan-stock-research-7d037`
- Firebase Auth 預設網域：`taiwan-stock-research-7d037.firebaseapp.com`

請以實際開啟 App 的網址為準；若兩個部署網址都會使用，兩個主機名稱都必須加入 Authorized domains。

## 重要：先保留現有資料

目前程式會先恢復 Firebase Auth 的持續登入狀態。第一次沒有登入狀態時才使用匿名登入；如果新匿名 UID 尚無雲端文件，程式不會在頁面啟動時自動上傳本機持股、自選或目標價。使用者明確按下 Google 連結／登入後，才會為沒有雲端文件的 Google 帳號建立首次備份。匿名帳號可以透過 Google Provider 連結成正式帳號，連結成功時會沿用原 Firebase UID。

如果 Google 帳號早已連結另一個 Firebase UID，程式會先在這台裝置建立本機快照，要求使用者確認後才切換；切換後若本機與該 Google UID 的雲端資料不同，會暫停同步並提供明確選擇。**本機持股、自選股或目標價變更不會在背景自動寫入雲端**；使用者必須按「重新比較雲端資料」，確認差異後明確選擇保留哪一份。程式不會刪除舊匿名帳號或其 Firestore 文件。雲端寫入會使用 Firestore transaction 再比對一次剛才讀取的雲端快照；若另一台裝置已更新，寫入會中止並重新顯示最新衝突。載入雲端前也會重新讀取，避免把已過期的雲端快照套用到本機。 Firebase Auth 會持續監聽登入狀態；若同一瀏覽器的另一個分頁切換帳號，本分頁會改用新 UID 重新比較；若另一個分頁登出，本分頁會停用舊帳號的同步操作，不會繼續把資料寫入舊帳號。

### 哪些資料會進入 Google 雲端同步

目前 Firestore 的同步內容只有三類：持股（`hd`）、自選股（`wl`）及目標價／停損（`tg`）。價格提醒（`pa`）與自訂選股條件（`sc`）仍保存在目前瀏覽器，不會因登入 Google 就自動出現在另一台裝置。

手動「產生備份文字」會另外包含價格提醒、自訂選股條件、雲端衝突快照及 Google 登入前快照。換裝置或更換瀏覽器前，請先在原裝置產生並妥善保存備份，再於新裝置貼上還原；還原只會更新新裝置的本機資料，不會自動上傳雲端，雲端仍須透過「重新比較雲端資料」流程處理。 備份可複製成文字、下載 JSON 檔，或從 JSON 檔匯入；iPhone 若支援檔案分享，可在系統分享選單選擇「儲存到檔案」。匯入時會先驗證版本與資料格式，檔案上限為 5 MiB，檔案匯入不會自動還原，仍須由使用者確認。

衝突畫面會列出本機與雲端的持股、自選股、目標價／停損筆數，以及僅本機、僅雲端和內容不同的項目數；這是資料筆數摘要，不會列出個別持股明細。雲端最後更新時間取自 Firestore 文件的 `updatedAt`；舊版雲端文件若沒有時間欄位，畫面會標示未提供。本機顯示的是這次讀取快照的比較時間，不代表每筆本機資料真正的最後編輯時間。瀏覽器判斷為離線時，重新比較按鈕會暫時停用；網路恢復後仍須由使用者手動重新比較，不會自動同步。

已登入 Google 帳號時，可在同步區按 **切換 Google 帳號** 開啟 Google 帳號選擇器。切換前會先保存本機快照；若選到的帳號已有雲端資料，程式會先比較並顯示衝突，不會直接覆寫；若新帳號尚無雲端文件，只有在你已確認切換的前提下，才會用本機資料建立該帳號的首次備份。舊帳號雲端文件不會刪除。若不打算切換帳號，也可按 **登出 Google 帳號（保留本機資料）**。這只會登出目前瀏覽器的 Firebase Auth 工作階段；不會刪除 Google/Firebase 帳號、Firestore 雲端文件、雲端備份或本機持股。登出後舊帳號的比較／同步按鈕會移除，重新連線前不會再以舊 UID 操作。登出不等於刪除帳號，也不會自動清除本機資料。

請固定使用同一個瀏覽器／App 容器。iPhone Safari 與「加入主畫面」的 PWA 可能使用不同的本機儲存空間；在其中一邊建立的備份或登入狀態，不代表另一邊也有相同資料。

**不要刪除現有 Firebase 使用者、Firestore 文件或 Browser key，也不要先清除瀏覽器資料。**

## 一、啟用 Google 登入提供者

1. 開啟 Firebase Console，選取專案 `taiwan-stock-research-7d037`。
2. 進入 **Authentication**。
3. 開啟 **Sign-in method**（部分介面可能顯示為 Sign-in providers）。
4. 選擇 **Google**。
5. 啟用 Google Provider，設定支援電子郵件，按 Save。

如果 Google Provider 尚未啟用，程式會回報 `auth/operation-not-allowed`，不會假裝登入成功。

官方說明：<https://firebase.google.com/docs/auth/web/google-signin>

## 二、檢查授權網域

1. 在 Firebase Authentication 中打開 **Settings**。
2. 找到 **Authorized domains**。
3. 確認清單包含以下主機名稱：

   - `taiwan-stock-research-7d037.web.app`
   - `wellweiway.github.io`（若仍使用 GitHub Pages）
   - `taiwan-stock-research-7d037.firebaseapp.com`

新增網域時只填主機名稱，不要填 `https://`，也不要加上 App 的 `/-/` 路徑。

如果日後改用其他正式網域，必須將新網域加入授權清單。

官方說明：<https://firebase.google.com/docs/auth/web/google-signin>

## 三、檢查既有 Web API Key（不要直接更換）

目前專案曾出現：

`auth/api-key-not-valid.-please-pass-a-valid-api-key.`

請先確認設定，不要先刪除或重新產生金鑰。

1. 在 Firebase Console 開啟 **Project settings**。
2. 在 **Your apps** 找到本專案的 Web App，查看 SDK setup/configuration。
3. 在本機編輯器開啟 `firebase-config.js`，只在自己電腦上比較 `apiKey` 與 Firebase Web App 設定中的值是否一致。
4. 不要把完整 API Key 貼到聊天、截圖、公開 Issue 或 PR。
5. 如果不一致，先確認目前網站是否仍使用舊設定；不要直接覆蓋檔案，應先確認正確的 Web App 與專案 ID。

官方說明指出，Firebase API Key 是用來識別專案，不是資料庫授權；但限制錯誤、金鑰被刪除或金鑰屬於不同專案，都可能造成無效金鑰或服務受阻。請勿任意放寬限制。

## 四、檢查 Google Cloud API 限制

1. 開啟 Google Cloud Console，選取與 Firebase 相同的專案。
2. 進入 **APIs & Services → Credentials**。
3. 找到 Firebase Web App 使用的既有 Browser key。
4. 查看 **API restrictions**，確認 Firebase Authentication 所需服務沒有被排除：
   - **Identity Toolkit API**（`identitytoolkit.googleapis.com`）
   - **Token Service API**（`securetoken.googleapis.com`）
5. 查看 **Application restrictions**。若使用 HTTP referrers，需確認允許目前實際開啟 App 的來源網址。若兩種部署都會使用，至少包含：
   - `https://taiwan-stock-research-7d037.web.app/*`（Firebase Hosting）
   - `https://wellweiway.github.io/*`（GitHub Pages）
6. 不要把 `firebaseapp.com` 誤當成 App 的來源網址；它是 Firebase Auth 的預設驗證網域。HTTP referrer 限制應依瀏覽器實際載入 App 的網址設定。
7. 先檢視，不要在未確認影響前更改正式金鑰限制。

官方 API Key 文件：<https://firebase.google.com/docs/projects/api-keys>

## 五、完成設定後的驗證流程

完成前四節後，重新載入 App：

1. 若畫面顯示匿名帳號，按 **使用 Google 帳號保護／同步資料**。
2. 在 Google 視窗選擇正確帳號。
3. 若帳號尚未在此 Firebase 專案使用，應連結目前匿名 UID。
4. 若帳號已存在，程式會先保存本機快照並要求確認；確認後才切換。
5. 若顯示本機與雲端資料不同，先不要急著選擇覆寫；依畫面檢查兩邊資料再決定。
6. 本機資料變更後，按 **重新比較雲端資料**；若兩邊不同，先確認備份與差異，再選擇保留本機、載入雲端或暫不同步。
7. 確認畫面顯示 Google 帳號及同步狀態後，再於另一台裝置登入同一帳號驗證。

## 常見錯誤

| 錯誤 | 檢查方向 |
|---|---|
| `auth/operation-not-allowed` | Firebase Authentication 尚未啟用 Google Provider |
| `auth/unauthorized-domain` | Firebase Authentication 的 Authorized domains 未包含目前網域，或 API Key 無效 |
| `auth/api-key-not-valid.-please-pass-a-valid-api-key.` | 檢查 Web App 的 apiKey、專案 ID、金鑰是否被刪除，以及 API／HTTP referrer 限制 |
| `auth/popup-blocked` | 瀏覽器封鎖登入彈出視窗；允許網站開啟彈出視窗，或改用 Safari／Chrome 一般瀏覽器，不要使用 App 內建瀏覽器 |
| `auth/popup-closed-by-user` | 使用者已關閉登入視窗；原帳號、本機資料及切換前快照均保留，可重新開啟帳號選擇器 |
| `auth/credential-already-in-use` | Google 帳號已連結另一個 Firebase UID；依程式備份與資料比較流程處理 |

**完成 Google Provider 與 API Key 修復之前，跨裝置 Google 同步仍不可視為已驗證。** 本 PR 只完成程式流程與安全檢查，沒有更動 Firebase Console 設定。
