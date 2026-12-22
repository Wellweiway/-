(function () {
  "use strict";

  const BACKUP_KEY = "stockAppState.syncConflictBackup.v1";
  const ACCOUNT_BACKUP_KEY = "stockAppState.preGoogleLoginBackup.v1";
  const box = document.createElement("div");
  box.id = "cloudSyncStatus";
  box.style.cssText =
    "margin:10px 12px;padding:10px 14px;border:1px solid #2c3441;border-radius:12px;background:#1c222d;color:#ece8df;font-size:13px";
  const message = document.createElement("div");
  message.id = "cloudSyncMessage";
  const statusText = document.createElement("div");
  statusText.id = "cloudSyncStatusText";
  statusText.setAttribute("role", "status");
  statusText.setAttribute("aria-live", "polite");
  statusText.setAttribute("aria-atomic", "true");
  statusText.textContent = "雲端同步：準備連線中…";
  const interactionArea = document.createElement("div");
  interactionArea.id = "cloudSyncActions";
  message.append(statusText, interactionArea);
  const authArea = document.createElement("div");
  authArea.id = "cloudSyncAuth";
  authArea.setAttribute("role", "group");
  authArea.setAttribute("aria-label", "雲端同步帳號操作");
  authArea.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:8px";
  box.append(message, authArea);

  const header = document.querySelector("header");
  if (header) header.insertAdjacentElement("afterend", box);

  const keys = ["hd", "wl", "tg"];
  // Firestore documents have a hard 1 MiB limit. Keep a conservative client
  // budget to leave room for Firestore's map/field/document encoding overhead.
  const MAX_SYNC_PAYLOAD_BYTES = 700 * 1024;

  function utf8ByteLength(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) {
        bytes += 1;
      } else if (code <= 0x7ff) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff &&
          index + 1 < value.length &&
          value.charCodeAt(index + 1) >= 0xdc00 &&
          value.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function assertSyncPayloadWithinLimit(payload) {
    let serialized;
    try {
      serialized = JSON.stringify(payload);
    } catch (cause) {
      const error = new Error("同步資料無法安全序列化；已取消雲端寫入");
      error.code = "sync/payload-unserializable";
      error.cause = cause;
      throw error;
    }
    if (typeof serialized !== "string") {
      const error = new Error("同步資料無法安全序列化；已取消雲端寫入");
      error.code = "sync/payload-unserializable";
      throw error;
    }
    const sizeBytes = utf8ByteLength(serialized);
    if (sizeBytes > MAX_SYNC_PAYLOAD_BYTES) {
      const error = new Error("同步資料超過雲端文件安全容量");
      error.code = "sync/payload-too-large";
      error.sizeBytes = sizeBytes;
      error.maxBytes = MAX_SYNC_PAYLOAD_BYTES;
      throw error;
    }
    return sizeBytes;
  }

  let db = null;
  let auth = null;
  let uid = null;
  let activeUid = null;
  let ready = false;
  let applying = false;
  let starting = false;
  let sessionVersion = 0;
  let authObserverUnsubscribe = null;
  let authObserverVersion = 0;
  let authObserverHealthy = false;

  const say = (text, error) => {
    statusText.textContent = "雲端同步：" + text;
    interactionArea.replaceChildren();
    message.style.color = error ? "#ff8a80" : "#ece8df";
  };

  function browserIsOnline() {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }

  function formatDateTime(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return "無法辨識";
    const pad = number => String(number).padStart(2, "0");
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" +
      pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function formatCloudUpdatedAt(value) {
    if (value == null) return "未提供（可能是舊版雲端紀錄）";
    try {
      let date = null;
      if (value && typeof value.toDate === "function") date = value.toDate();
      else if (value instanceof Date) date = value;
      else if (value && Number.isFinite(value.seconds)) {
        date = new Date(value.seconds * 1000 + (Number(value.nanoseconds) || 0) / 1000000);
      } else if (typeof value === "string" || typeof value === "number") {
        date = new Date(value);
      }
      return date && Number.isFinite(date.getTime()) ? formatDateTime(date) : "無法辨識";
    } catch (error) {
      return "無法辨識";
    }
  }

  function compareRecordSets(localRecords, cloudRecords, keyOf) {
    const group = records => {
      const result = new Map();
      records.forEach(record => {
        const key = String(keyOf(record));
        const values = result.get(key) || [];
        values.push(JSON.stringify(record));
        result.set(key, values);
      });
      result.forEach(values => values.sort());
      return result;
    };
    const localMap = group(localRecords);
    const cloudMap = group(cloudRecords);
    let onlyLocal = 0;
    let onlyCloud = 0;
    let changed = 0;
    localMap.forEach((values, key) => {
      if (!cloudMap.has(key)) onlyLocal += 1;
      else if (JSON.stringify(values) !== JSON.stringify(cloudMap.get(key))) changed += 1;
    });
    cloudMap.forEach((_values, key) => {
      if (!localMap.has(key)) onlyCloud += 1;
    });
    return {
      localCount: localRecords.length,
      cloudCount: cloudRecords.length,
      onlyLocal,
      onlyCloud,
      changed
    };
  }

  function conflictSummaryLine(label, result) {
    return label + "：本機 " + result.localCount + "、雲端 " + result.cloudCount +
      "；僅本機 " + result.onlyLocal + "、僅雲端 " + result.onlyCloud +
      "、內容不同 " + result.changed;
  }

  function makeButton(label, handler, disabled) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.disabled = !!disabled;
    button.style.cssText =
      "min-height:44px;max-width:100%;padding:9px 12px;border:1px solid #8fb8d4;border-radius:9px;background:#263746;color:#ece8df;font-size:13px;line-height:1.4;white-space:normal;touch-action:manipulation" +
      (disabled ? ";opacity:.55;cursor:not-allowed" : ";cursor:pointer");
    button.addEventListener("click", handler);
    return button;
  }

  function updateAuthControls(user) {
    authArea.replaceChildren();
    if (!user || !authObserverHealthy) {
      authArea.append(makeButton("重新連線", start, false));
      return;
    }
    if (user.isAnonymous) {
      authArea.append(makeButton("使用 Google 帳號保護／同步資料", linkGoogle, false));
      const note = document.createElement("span");
      note.textContent = "目前為此裝置的匿名帳號；連結成功會保留原帳號 UID 與雲端資料。";
      note.style.cssText = "align-self:center;color:#a59d90;font-size:12px";
      authArea.append(note);
    } else {
      const account = document.createElement("span");
      account.textContent = "Google 帳號：" + (user.email || "已登入");
      account.style.cssText = "align-self:center;color:#7fd49a;font-size:12px";
      authArea.append(account);
      authArea.append(makeButton(
        "重新比較雲端資料",
        () => activateUser(user, true),
        !browserIsOnline()
      ));
      if (!browserIsOnline()) {
        const offlineNote = document.createElement("span");
        offlineNote.textContent = "目前離線；恢復網路後才能重新比較。";
        offlineNote.style.cssText = "align-self:center;color:#ffb36b;font-size:12px";
        authArea.append(offlineNote);
      }
      authArea.append(makeButton("切換 Google 帳號", switchGoogleAccount, false));
      authArea.append(makeButton("登出 Google 帳號（保留本機資料）", signOutGoogle, false));
    }
  }

  function validCode(value) {
    return typeof value === "string" && /^[0-9A-Za-z]{2,8}$/.test(value);
  }

  function validPositiveNumber(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
  }

  function validHolding(item) {
    return !!item && typeof item === "object" && !Array.isArray(item) &&
      validCode(item.code) &&
      Number.isSafeInteger(item.sh) && item.sh > 0 &&
      validPositiveNumber(item.avg);
  }

  function validTarget(target) {
    if (!target || typeof target !== "object" || Array.isArray(target) ||
        (target.t != null && !validPositiveNumber(target.t)) ||
        (target.s != null && !validPositiveNumber(target.s))) return false;
    const takeProfit = target.t == null ? null : target.t;
    const stopLoss = target.s == null ? null : target.s;
    return takeProfit === null || stopLoss === null || takeProfit > stopLoss;
  }

  function valid(p) {
    return !!p &&
      Array.isArray(p.hd) && p.hd.every(validHolding) &&
      Array.isArray(p.wl) && p.wl.every(validCode) &&
      p.tg && typeof p.tg === "object" && !Array.isArray(p.tg) &&
      Object.keys(p.tg).every(code => validCode(code) && validTarget(p.tg[code]));
  }

  function readLocal() {
    const payload = {};
    for (const [key, fallback] of [["hd", []], ["wl", []], ["tg", {}]]) {
      const raw = localStorage.getItem(key);
      try {
        payload[key] = raw == null ? fallback : JSON.parse(raw);
      } catch (cause) {
        const error = new Error("本機 " + key + " 資料不是有效 JSON");
        error.code = "sync/local-data-invalid";
        error.storageKey = key;
        error.cause = cause;
        throw error;
      }
    }
    if (!valid(payload)) {
      const error = new Error("本機持股、自選或目標價資料格式不正確");
      error.code = "sync/local-data-invalid";
      throw error;
    }
    return payload;
  }

  function hasData(p) {
    return p.hd.length > 0 || p.wl.length > 0 ||
      Object.keys(p.tg).length > 0;
  }

  function comparable(p) {
    const targets = {};
    Object.keys(p.tg).sort().forEach(k => { targets[k] = p.tg[k]; });
    return JSON.stringify({ hd: p.hd, wl: p.wl, tg: targets });
  }

  function samePayload(a, b) {
    return comparable(a) === comparable(b);
  }

  function ensureServerSnapshot(snapshot) {
    const metadata = snapshot && snapshot.metadata;
    if (metadata && metadata.fromCache === false && metadata.hasPendingWrites === false) return;
    const error = new Error("Firestore 快照仍來自本機快取或包含尚未確認的寫入；已取消同步");
    error.code = "sync/cloud-read-not-authoritative";
    throw error;
  }

  function localSnapshotMatches(expected) {
    try {
      return samePayload(readLocal(), expected);
    } catch (error) {
      return false;
    }
  }

  // A Firestore transaction can commit on the server even when the browser
  // loses the acknowledgement. After an ambiguous write error, inspect the
  // document with a read only; never blindly repeat the write.
  async function inspectCloudAfterWriteError(user, version, expectedLocal) {
    if (!sessionIsCurrent(user, version)) return;
    ready = false;
    try {
      const ref = db.collection("users").doc(user.uid)
        .collection("private").doc("appData");
      const snapshot = await ref.get({ source: "server" });
      ensureCurrentSession(user, version);
      ensureServerSnapshot(snapshot);
      const latestLocal = readLocal();
      if (!samePayload(latestLocal, expectedLocal)) {
        say("同步結果待確認期間，本機資料又有變更；不會自動重送或覆寫，正在重新比較目前資料…", true);
        await reconcileAfterLocalChange(user, version);
        return;
      }
      if (!snapshot.exists) {
        say("目前雲端尚無可確認的備份；本機資料與衝突快照均保留。請重新比較後再決定是否重試", true);
        return;
      }
      const cloudDocument = snapshot.data();
      const cloud = cloudDocument.payload;
      if (!valid(cloud)) {
        say("雲端資料格式不符；本機資料與衝突快照均保留，沒有再次寫入", true);
        return;
      }
      if (samePayload(latestLocal, cloud)) {
        ready = true;
        say("雲端寫入回應中斷；重新讀取已確認本機與雲端一致，資料已保存");
        updateApp();
        return;
      }
      showConflict(latestLocal, cloud, user, version, cloudDocument.updatedAt);
    } catch (readError) {
      if (!sessionIsCurrent(user, version)) return;
      console.error("Cloud write outcome could not be verified:", readError);
      if (readError && readError.code === "sync/local-data-invalid") {
        say("本機資料在同步結果查證期間發生格式異常；已停止同步，請先匯出備份", true);
      } else {
        say("目前無法確認雲端寫入結果（" + firebaseServiceErrorText(readError) + "）；本機資料與衝突快照均保留。網路恢復後請按「重新比較雲端資料」，不會自動重送", true);
      }
    }
  }

  async function reconcileAfterLocalChange(user, version) {
    if (!sessionIsCurrent(user, version)) return;
    try {
      await reconcileUserData(user, version);
    } catch (error) {
      if (!sessionIsCurrent(user, version)) return;
      console.error("Reconciliation after local change failed:", error);
      if (error && error.code === "sync/local-data-invalid") {
        say("本機資料在比較後又發生格式異常；已暫停同步，請先匯出備份", true);
      } else {
        say("本機資料已變更，但重新比較失敗（" + firebaseServiceErrorText(error) + "）；兩邊資料均未被覆寫，請確認網路後重新比較", true);
      }
    }
  }

  function sessionIsCurrent(user, version) {
    return !!user && version === sessionVersion && activeUid === user.uid &&
      authObserverHealthy && typeof authObserverUnsubscribe === "function" &&
      !!auth && !!auth.currentUser && auth.currentUser.uid === user.uid;
  }

  function ensureCurrentSession(user, version) {
    if (sessionIsCurrent(user, version)) return;
    const error = new Error("登入帳號已切換；舊帳號操作已取消");
    error.code = "sync/stale-session";
    throw error;
  }

  function saveConflictBackup(local, cloud) {
    try {
      localStorage.setItem(BACKUP_KEY, JSON.stringify({
        savedAt: new Date().toISOString(),
        local: local,
        cloud: cloud
      }));
      return true;
    } catch (e) {
      console.error("Conflict backup failed:", e);
      return false;
    }
  }

  function saveAccountSwitchBackup(user) {
    try {
      localStorage.setItem(ACCOUNT_BACKUP_KEY, JSON.stringify({
        savedAt: new Date().toISOString(),
        previousUid: user && user.uid ? user.uid : null,
        previousAccountWasAnonymous: !!(user && user.isAnonymous),
        local: readLocal()
      }));
      return true;
    } catch (e) {
      console.error("Pre-login backup failed:", e);
      return false;
    }
  }

  function applyPayload(payload) {
    if (!valid(payload)) {
      const invalid = new Error("雲端資料未通過格式檢查；已取消套用");
      invalid.code = "sync/cloud-data-invalid";
      throw invalid;
    }

    if (typeof window.refreshAppStorageWriteSnapshots !== "function") {
      const error = new Error("App 的本機資料版本快照功能尚未就緒；雲端資料沒有套用");
      error.code = "sync/local-snapshot-refresh-unavailable";
      throw error;
    }

    const previous = Object.create(null);
    try {
      keys.forEach(key => { previous[key] = localStorage.getItem(key); });
    } catch (cause) {
      const error = new Error("讀取套用前的本機資料失敗；雲端資料沒有套用");
      error.code = "sync/local-apply-failed";
      error.cause = cause;
      error.rollbackFailed = false;
      throw error;
    }

    applying = true;
    try {
      // Use the shared atomic restore helper so another tab's newer write
      // cannot be overwritten by rollback if a later local write fails.
      const result = HoldingsManagement.writeStorageAtomically(
        localStorage, payload, previous
      );
      if (!result.ok) {
        const error = new Error(result.reason || "雲端資料未能安全套用");
        error.code = "sync/local-apply-failed";
        error.cause = result.cause;
        error.rollbackFailed = !!result.rollbackFailed;
        error.concurrentChange = !!result.concurrentChange;
        throw error;
      }
      let refreshed;
      try {
        refreshed = window.refreshAppStorageWriteSnapshots(payload);
      } catch (cause) {
        const error = new Error(
          "雲端資料已載入本機，但畫面資料版本快照更新失敗；請重新載入 App 後再編輯。這次沒有寫入 Firestore"
        );
        error.code = "sync/local-snapshot-refresh-failed";
        error.snapshotRefreshFailed = true;
        error.cause = cause;
        throw error;
      }
      if (!refreshed || !refreshed.ok) {
        const error = new Error(
          "雲端資料已載入本機，但畫面資料版本快照更新失敗；請重新載入 App 後再編輯。這次沒有寫入 Firestore"
        );
        error.code = "sync/local-snapshot-refresh-failed";
        error.snapshotRefreshFailed = true;
        throw error;
      }
    } finally {
      applying = false;
    }
  }

  async function recoverConcurrentLocalApply(error, user, version, action) {
    if (!error || error.code !== "sync/local-apply-failed" ||
        !error.concurrentChange || !sessionIsCurrent(user, version)) return false;
    say("另一個分頁在" + action + "期間修改本機資料；已保留偵測到的較新內容。正在重新比較最新資料，請再確認兩邊差異…", true);
    await reconcileAfterLocalChange(user, version);
    return true;
  }

  function localApplyFailureText(error) {
    if (error && error.snapshotRefreshFailed) {
      return "雲端資料已載入本機，但畫面資料版本快照更新失敗；請重新載入 App 後再編輯。這次沒有寫入 Firestore";
    }
    if (error && error.concurrentChange) {
      return "另一個分頁已更新本機資料；較新的內容已保留，請重新比較後再決定";
    }
    return error && error.rollbackFailed
      ? "本機資料回復不完整，請立即匯出備份並勿再切換資料"
      : "本機資料已回復";
  }

  function cloudApplyFailureText(error, action) {
    if (error && error.snapshotRefreshFailed) return localApplyFailureText(error);
    if (error && error.code === "sync/local-snapshot-refresh-unavailable") {
      return "App 的本機資料版本快照功能尚未就緒；雲端資料沒有套用，請重新載入 App 後再試";
    }
    if (error && error.code === "sync/local-apply-failed") {
      return (action || "載入") + "雲端失敗；" + localApplyFailureText(error) + "。雲端資料未變更";
    }
    return "雲端資料未能安全套用；本機資料未變更";
  }

  function updateApp() {
    if (typeof window.rw === "function") window.rw();
    if (typeof window.rh === "function") window.rh();
    if (typeof window.rdv === "function") window.rdv();
  }

  async function writeCloud(payload, expectedCloud, expectedExists, user, version) {
    const targetUid = user && user.uid;
    if (!db || !targetUid) throw new Error("尚未取得登入帳號");
    ensureCurrentSession(user, version);
    assertSyncPayloadWithinLimit(payload);
    const ref = db.collection("users").doc(targetUid)
      .collection("private").doc("appData");

    // Compare-and-write in one Firestore transaction. A second device may
    // have updated the document after the user last compared the two copies.
    // Never let an old local snapshot overwrite that newer cloud version.
    await db.runTransaction(async transaction => {
      // A tab may switch accounts while a transaction is queued or retried.
      // Check the authenticated session inside every transaction attempt.
      ensureCurrentSession(user, version);
      const snapshot = await transaction.get(ref);
      ensureCurrentSession(user, version);
      const exists = !!snapshot.exists;
      const current = exists ? snapshot.data().payload : null;
      let latestLocal;
      try {
        latestLocal = readLocal();
      } catch (localError) {
        throw localError;
      }
      if (!samePayload(latestLocal, payload)) {
        const localChanged = new Error("本機資料在雲端交易開始前又被修改；為避免寫入舊快照，這次同步已取消");
        localChanged.code = "sync/local-changed";
        throw localChanged;
      }
      if (exists !== !!expectedExists ||
          (exists && (!valid(current) || !samePayload(current, expectedCloud)))) {
        const conflict = new Error("雲端資料在比較後又被其他裝置更新；為避免覆蓋，這次寫入已取消");
        conflict.code = "sync/cloud-changed";
        throw conflict;
      }
      transaction.set(ref, {
        payload: payload,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
  }

  function showConflict(local, cloud, user, version, cloudUpdatedAt) {
    ready = false;
    applying = false;
    say("本機與雲端資料不同，已暫停同步；尚未覆寫任何資料", true);

    const holdingDiff = compareRecordSets(local.hd, cloud.hd, item => item.code);
    const watchlistDiff = compareRecordSets(local.wl, cloud.wl, item => item);
    const localTargets = Object.keys(local.tg).map(code => ({ code, target: local.tg[code] }));
    const cloudTargets = Object.keys(cloud.tg).map(code => ({ code, target: cloud.tg[code] }));
    const targetDiff = compareRecordSets(localTargets, cloudTargets, item => item.code);
    const details = document.createElement("div");
    details.style.cssText = "white-space:pre-line;margin-top:8px;color:#e8b25e;line-height:1.55";
    details.textContent = [
      "資料差異摘要（顯示筆數，不列出個別持股明細）",
      "本機快照比較時間：" + formatDateTime(new Date()),
      "雲端資料最後更新：" + formatCloudUpdatedAt(cloudUpdatedAt),
      conflictSummaryLine("持股", holdingDiff),
      conflictSummaryLine("自選股", watchlistDiff),
      conflictSummaryLine("目標價／停損", targetDiff),
      "尚未覆寫任何資料；選擇前請確認兩邊資料與備份。"
    ].join("\n");
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-top:8px";
    const keepLocal = makeButton("保留本機並更新雲端", async () => {
      if (!confirm("將本機資料寫入目前登入帳號的雲端，取代該帳號雲端版本。會先備份兩邊快照。確定？")) return;
      if (!sessionIsCurrent(user, version)) return;
      let currentLocal;
      try {
        currentLocal = readLocal();
      } catch (error) {
        say("本機資料格式異常，已取消雲端更新；請先匯出備份並修復本機資料", true);
        return;
      }
      if (!samePayload(currentLocal, local)) {
        say("你上次比較後，本機資料已在其他分頁或視窗變更；舊快照未寫入雲端，正在重新比較…", true);
        await reconcileAfterLocalChange(user, version);
        return;
      }
      if (!saveConflictBackup(currentLocal, cloud)) {
        say("備份失敗，已取消覆寫；請先使用 App 備份功能保存資料", true);
        return;
      }
      try {
        await writeCloud(currentLocal, cloud, true, user, version);
        ensureCurrentSession(user, version);
        if (!localSnapshotMatches(currentLocal)) {
          ready = false;
          say("同步期間本機資料又被其他分頁修改；已寫入的是修改前快照，正在重新比較目前資料…", true);
          await reconcileAfterLocalChange(user, version);
          return;
        }
        ready = true;
        say("已保留本機資料並更新雲端；衝突快照已備份");
        updateApp();
      } catch (e) {
        if (!sessionIsCurrent(user, version)) return;
        console.error(e);
        if (e && (e.code === "sync/cloud-changed" || e.code === "sync/local-changed")) {
          say(e.code === "sync/local-changed"
            ? "本機資料在交易開始前又被修改；舊快照未寫入雲端，正在重新比較…"
            : "偵測到另一台裝置已更新雲端；本次覆寫已取消，正在重新讀取最新版本…", true);
          await reconcileAfterLocalChange(user, version);
          return;
        }
        if (e && e.code === "sync/payload-too-large") {
          say("同步資料超過雲端文件安全容量；沒有寫入雲端，本機資料與衝突備份均保留。請先匯出完整備份，再檢查是否有不必要的大型備註欄位。", true);
          return;
        }
        await inspectCloudAfterWriteError(user, version, currentLocal);
      }
    });
    const loadCloud = makeButton("載入雲端（先備份本機）", async () => {
      if (!confirm("將雲端資料載入並取代本機目前資料。會先備份兩邊快照。確定？")) return;
      if (!sessionIsCurrent(user, version)) return;
      try {
        const latest = await db.collection("users").doc(user.uid)
          .collection("private").doc("appData").get({ source: "server" });
        ensureCurrentSession(user, version);
        ensureServerSnapshot(latest);
        const latestPayload = latest.exists ? latest.data().payload : null;
        if (!latest.exists || !valid(latestPayload) || !samePayload(latestPayload, cloud)) {
          say("雲端資料在比較後又有變動；尚未更動本機，正在重新比較最新版本…", true);
          await reconcileUserData(auth.currentUser, version);
          return;
        }
      } catch (e) {
        if (!sessionIsCurrent(user, version)) return;
        console.error("Cloud refresh before load failed:", e);
        say("重新確認雲端資料失敗（" + firebaseServiceErrorText(e) + "），已取消載入；本機資料未變更", true);
        return;
      }
      if (!sessionIsCurrent(user, version)) return;
      let currentLocal;
      try {
        currentLocal = readLocal();
      } catch (error) {
        say("本機資料格式異常，已取消載入雲端；請先匯出備份並修復本機資料", true);
        return;
      }
      if (!samePayload(currentLocal, local)) {
        say("你上次比較後，本機資料已在其他分頁或視窗變更；舊雲端比較結果不可套用，正在重新比較…", true);
        await reconcileAfterLocalChange(user, version);
        return;
      }
      if (!saveConflictBackup(currentLocal, cloud)) {
        say("備份失敗，已取消載入；請先使用 App 備份功能保存資料", true);
        return;
      }
      ensureCurrentSession(user, version);
      try {
        applyPayload(cloud);
      } catch (error) {
        console.error("Explicit cloud payload apply failed:", error);
        if (await recoverConcurrentLocalApply(error, user, version, "載入雲端")) return;
        say(cloudApplyFailureText(error, "載入"), true);
        return;
      }
      ready = true;
      say("已載入雲端資料；原本機資料與雲端快照已備份");
      updateApp();
    });
    const later = makeButton("先不要同步", () => {
      say("已暫停同步；本機與雲端資料均未覆寫", true);
    });
    actions.append(keepLocal, loadCloud, later);
    interactionArea.append(details, actions);
  }

  async function reconcileUserData(user, version) {
    ensureCurrentSession(user, version);
    uid = user.uid;
    ready = false;
    const ref = db.collection("users").doc(uid)
      .collection("private").doc("appData");
    const snapshot = await ref.get({ source: "server" });
    ensureCurrentSession(user, version);
    ensureServerSnapshot(snapshot);
    const local = readLocal();

    if (snapshot.exists) {
      const cloudDocument = snapshot.data();
      const cloud = cloudDocument.payload;
      if (!valid(cloud)) {
        say("雲端資料格式不符，已暫停同步；沒有覆寫本機或雲端資料", true);
        return;
      }
      if (!hasData(local)) {
        if (!saveConflictBackup(local, cloud)) {
          say("載入雲端前無法備份本機快照；已取消套用，請先確認瀏覽器儲存空間", true);
          return;
        }
        try {
          applyPayload(cloud);
        } catch (error) {
          console.error("Initial cloud payload apply failed:", error);
          if (await recoverConcurrentLocalApply(error, user, version, "初次載入雲端")) return;
          say(cloudApplyFailureText(error, "初次載入"), true);
          return;
        }
        ready = true;
        say("已載入此帳號的雲端資料；載入前本機快照已備份");
        updateApp();
        return;
      }
      if (samePayload(local, cloud)) {
        ready = true;
        say("本機與此帳號的雲端資料一致");
        updateApp();
        return;
      }
      showConflict(local, cloud, user, version, cloudDocument.updatedAt);
      return;
    }

    // A fresh anonymous session must never upload local holdings merely
    // because Auth silently created an anonymous UID during page startup.
    // Wait until the user explicitly links or signs in with Google.
    if (user.isAnonymous) {
      ready = false;
      say("匿名帳號尚無雲端備份；本機資料仍保留。連結 Google 帳號後才會建立首次雲端備份");
      return;
    }

    // A Google account with no appData document can receive the local payload
    // only after the user explicitly initiated Google login / account linking.
    try {
      await writeCloud(local, null, false, user, version);
      ensureCurrentSession(user, version);
    } catch (e) {
      if (!sessionIsCurrent(user, version)) return;
      if (e && e.code === "sync/cloud-changed") {
        // Another device may have created the first document after our read.
        // Re-read it and present the normal conflict UI instead of failing
        // silently or attempting a blind second write.
        await reconcileUserData(user, version);
        return;
      }
      if (e && e.code === "sync/local-changed") {
        await reconcileUserData(user, version);
        return;
      }
      if (e && e.code === "sync/payload-too-large") throw e;
      await inspectCloudAfterWriteError(user, version, local);
      return;
    }
    ready = true;
    say("此帳號尚無雲端資料；已建立首次備份");
    updateApp();
  }

  async function activateUser(user, force) {
    if (!user) return;
    // Do not reactivate a cached auth.currentUser after the state observer has
    // failed. Only a fresh, live observer may authorize reads or writes.
    if (!authObserverHealthy || typeof authObserverUnsubscribe !== "function" ||
        !auth || !auth.currentUser || auth.currentUser.uid !== user.uid) {
      ready = false;
      activeUid = null;
      uid = null;
      updateAuthControls(null);
      say("Firebase 登入狀態尚未重新確認；雲端操作已停用，請按「重新連線」", true);
      return;
    }
    if (!force && activeUid === user.uid) return;
    activeUid = user.uid;
    uid = user.uid;
    const version = ++sessionVersion;
    ready = false;
    updateAuthControls(user);
    say(user.isAnonymous
      ? "匿名帳號已連線；可連結 Google 帳號以便跨裝置使用"
      : "Google 帳號已登入，正在比較本機與雲端資料…");
    try {
      await reconcileUserData(user, version);
    } catch (e) {
      if (!sessionIsCurrent(user, version)) return;
      console.error("Firebase data reconciliation error:", e);
      if (e && e.code === "sync/local-data-invalid") {
        say("本機持股／自選／目標價資料格式異常（" + (e.storageKey || "資料內容") + "）；已暫停雲端同步，沒有覆寫本機或雲端資料。請先使用 App 備份功能保存資料", true);
      } else if (e && e.code === "sync/payload-too-large") {
        say("本機同步資料超過雲端文件安全容量；沒有寫入雲端，完整本機資料仍保留。請先匯出完整備份，再檢查是否有不必要的大型備註欄位", true);
      } else if (e && (
        e.code === "sync/local-apply-failed" ||
        e.code === "sync/local-snapshot-refresh-failed" ||
        e.code === "sync/local-snapshot-refresh-unavailable"
      )) {
        say(cloudApplyFailureText(e, "載入"), true);
      } else {
        say("讀取雲端失敗：" + firebaseServiceErrorText(e), true);
      }
    }
  }

  function authErrorText(e) {
    const code = e && e.code ? e.code : "";
    const withCode = message => code ? message + "（" + code + "）" : message;
    if (code === "auth/api-key-not-valid.-please-pass-a-valid-api-key.") {
      return withCode("Firebase API Key 無效或未授權；Google 登入尚未完成，請先在 Firebase／Google Cloud 檢查既有 Web API Key。程式沒有修改金鑰。");
    }
    if (code === "auth/operation-not-allowed") {
      return withCode("Firebase 尚未啟用 Google 登入提供者；請在 Authentication → Sign-in method 啟用 Google。");
    }
    if (code === "auth/popup-blocked") return withCode("登入視窗被瀏覽器封鎖；請允許此網站開啟彈出視窗，或改用 Safari／Chrome 等一般瀏覽器開啟，不要使用 App 內建瀏覽器。");
    if (code === "auth/popup-closed-by-user") return withCode("你已關閉登入視窗，資料沒有變更。");
    if (code === "auth/unauthorized-domain") return withCode("目前網站網域尚未加入 Firebase Authentication 的授權網域。");
    if (code === "auth/network-request-failed") return withCode("網路連線中斷或瀏覽器無法連線 Firebase；資料仍保留，請確認網路後重新連線。");
    if (code === "auth/too-many-requests") return withCode("登入嘗試次數過多，請稍後再試；本機資料不受影響。");
    if (code === "auth/user-disabled") return withCode("此 Google／Firebase 帳號目前遭停用，請確認帳號狀態。");
    if (code === "auth/web-storage-unsupported") return withCode("瀏覽器不允許 Firebase 使用本機登入儲存空間；請改用一般瀏覽模式並允許網站儲存資料。");
    return code || (e && e.message) || String(e);
  }

  function firebaseServiceErrorText(e) {
    const code = e && e.code ? e.code : "";
    if (code === "unavailable") return "Firebase 暫時無法連線（unavailable）；請確認網路後重新比較";
    if (code === "deadline-exceeded") return "Firebase 請求逾時（deadline-exceeded）；資料未被自動覆寫，請稍後重新比較";
    if (code === "permission-denied") return "Firestore 權限拒絕（permission-denied）；請檢查 Firebase 專案與安全規則，資料仍保留";
    if (code === "unauthenticated") return "Firebase 登入憑證已失效（unauthenticated）；請重新連線後比較資料";
    if (code === "resource-exhausted") return "Firebase 資源或請求額度不足（resource-exhausted）；資料仍保留，請稍後再試";
    if (code === "failed-precondition") return "Firebase 前置條件不符（failed-precondition）；請確認專案設定後重試";
    if (code === "sync/cloud-read-not-authoritative") return "Firestore 回傳的快照不是已確認的伺服器資料，或仍包含未確認寫入；已取消載入，請重新連線後比較";
    return code || (e && e.message) || String(e);
  }

  async function linkGoogle() {
    if (!auth || !auth.currentUser) {
      say("尚未取得目前登入帳號，請重新整理後再試", true);
      return;
    }
    const current = auth.currentUser;
    if (!authObserverHealthy || typeof authObserverUnsubscribe !== "function") {
      say("Firebase 登入狀態監聽已中斷；請先重新連線，再連結 Google 帳號", true);
      updateAuthControls(null);
      return;
    }
    const observerVersionAtStart = authObserverVersion;
    const sessionVersionAtStart = sessionVersion;
    if (!current.isAnonymous) {
      updateAuthControls(current);
      say("目前已使用 Google 帳號登入");
      return;
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      say("正在開啟 Google 登入視窗…");
      const result = await current.linkWithPopup(provider);
      // The popup can remain open while another tab changes accounts or the
      // Auth observer fails. Its result must not authorize sync by itself.
      if (observerVersionAtStart !== authObserverVersion ||
          !authObserverHealthy || typeof authObserverUnsubscribe !== "function") {
        // A failed / replaced observer is not trustworthy. Require a fresh
        // observer before any account read or upload can resume.
        ready = false;
        activeUid = null;
        uid = null;
        updateAuthControls(null);
        say("Google 帳號連結視窗返回時，登入狀態監聽已中斷；尚未啟動雲端同步，請重新連線", true);
        return;
      }
      if (sessionVersionAtStart !== sessionVersion ||
          !auth.currentUser || auth.currentUser.uid !== result.user.uid) {
        // A newer Auth state has already started reconciling the destination
        // account. Ignore the stale popup result without touching its UI.
        return;
      }
      activeUid = null;
      await activateUser(result.user, true);
      // activateUser may intentionally pause on a local/cloud conflict or
      // a read/write error. Do not replace that actionable status with a
      // generic "success" message merely because Auth linking succeeded.
      if (ready) {
        say("Google 已連結成功；原匿名帳號 UID 與雲端資料均保留");
      }
    } catch (e) {
      if (observerVersionAtStart !== authObserverVersion ||
          sessionVersionAtStart !== sessionVersion ||
          !authObserverHealthy || typeof authObserverUnsubscribe !== "function" ||
          !auth.currentUser || auth.currentUser.uid !== current.uid) return;
      console.error("Google account linking error:", e);
      if (e && e.code === "auth/credential-already-in-use") {
        const credential = firebase.auth.GoogleAuthProvider.credentialFromError(e);
        if (!credential) {
          say("這個 Google 帳號已連結其他 Firebase 帳號，無法取得安全登入憑證；本機與原匿名帳號均未變更", true);
          return;
        }
        if (!saveAccountSwitchBackup(current)) {
          say("登入前本機備份失敗，已取消帳號切換；原帳號未變更", true);
          return;
        }
        const proceed = confirm(
          "這個 Google 帳號已經有自己的台股研究雲端帳號。\n\n" +
          "接下來會切換到該 Google 帳號，並先比較本機與該帳號雲端資料；不同時會暫停同步，讓你選擇保留哪一邊。\n\n" +
          "目前匿名帳號的本機資料已先備份在此裝置；匿名帳號雲端資料不會刪除。要繼續登入這個 Google 帳號嗎？"
        );
        if (!proceed) {
          say("已取消切換；仍使用原匿名帳號，本機資料未變更");
          return;
        }
        try {
          // The persistent Auth observer below handles the account transition.
          // Avoid a second concurrent reconciliation for the same new user.
          await auth.signInWithCredential(credential);
        } catch (signError) {
          console.error(signError);
          say("切換 Google 帳號失敗：" + authErrorText(signError) + "；登入前本機快照仍保留", true);
        }
        return;
      }
      say("Google 登入／連結失敗：" + authErrorText(e), true);
    }
  }

  async function switchGoogleAccount() {
    const current = currentObservedUser();
    if (!current || current.isAnonymous || !authObserverHealthy ||
        typeof auth.signInWithPopup !== "function") return;
    const startingVersion = sessionVersion;
    if (!sessionIsCurrent(current, startingVersion)) return;
    if (!confirm(
      "確定切換 Google 帳號？會先保存本機資料快照。若新帳號已有雲端資料，會先比較並讓你選擇；若新帳號尚無雲端備份，這次明確切換會以目前本機資料建立首次備份。原帳號的雲端資料不會被刪除。"
    )) return;
    if (!saveAccountSwitchBackup(current)) {
      say("無法保存切換前的本機快照；已取消切換，請先確認瀏覽器儲存空間或使用 App 備份功能", true);
      return;
    }

    const observerVersionAtStart = authObserverVersion;
    const previousUid = current.uid;
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    say("已保存切換前本機快照，正在開啟 Google 帳號選擇器…");
    try {
      const result = await auth.signInWithPopup(provider);
      if (observerVersionAtStart !== authObserverVersion ||
          !authObserverHealthy || typeof authObserverUnsubscribe !== "function") {
        say("Google 帳號切換完成前，登入狀態監聽已中斷；已保留切換前快照，請重新連線", true);
        return;
      }
      if (!result || !result.user || !auth.currentUser ||
          auth.currentUser.uid !== result.user.uid) {
        say("Google 帳號選擇結果與目前登入狀態不一致；未執行舊帳號同步，請重新比較", true);
        return;
      }
      if (result.user.uid === previousUid) {
        say("仍使用原本的 Google 帳號；已重新確認此帳號資料");
      } else {
        say("已切換 Google 帳號；正在比較新帳號的本機與雲端資料…");
      }
      if (activeUid !== result.user.uid) {
        await activateUser(result.user, true);
      } else {
        updateAuthControls(result.user);
      }
    } catch (error) {
      if (observerVersionAtStart !== authObserverVersion ||
          !authObserverHealthy || typeof authObserverUnsubscribe !== "function" ||
          (auth.currentUser && auth.currentUser.uid !== previousUid)) {
        return;
      }
      console.error("Firebase Google account switch failed:", error);
      say("切換 Google 帳號失敗：" + authErrorText(error) +
        "；原帳號、雲端資料與切換前本機快照均保留", true);
    }
  }

  async function signOutGoogle() {
    const user = currentObservedUser();
    if (!user || user.isAnonymous || !authObserverHealthy ||
        typeof auth.signOut !== "function") return;
    if (!confirm(
      "確定登出目前 Google 帳號？本機持股、自選、目標價與本機備份會保留；Firebase 雲端帳號及雲端備份不會被刪除。"
    )) return;
    const version = sessionVersion;
    if (!sessionIsCurrent(user, version)) return;

    // Invalidate pending reads/writes before asking Firebase to end the session.
    sessionVersion += 1;
    activeUid = null;
    uid = null;
    ready = false;
    updateAuthControls(null);
    say("正在登出 Google 帳號；本機資料不會清除…");
    try {
      await auth.signOut();
      if (auth.currentUser && auth.currentUser.uid !== user.uid) return;
      if (auth.currentUser && auth.currentUser.uid === user.uid) {
        activeUid = user.uid;
        uid = user.uid;
        updateAuthControls(user);
        say("Firebase 尚未確認登出；目前帳號仍保持登入，請重新操作", true);
        return;
      }
      activeUid = null;
      uid = null;
      ready = false;
      updateAuthControls(null);
      say("已登出 Google 帳號；本機資料保留，雲端帳號與雲端備份未刪除");
    } catch (error) {
      console.error("Firebase Google sign-out failed:", error);
      const current = currentObservedUser();
      if (current && current.uid !== user.uid && authObserverHealthy) {
        // Another tab may have switched the shared Firebase Auth session
        // while this sign-out request was pending. Never let the stale
        // request replace the newer account's controls with "reconnect".
        if (!sessionIsCurrent(current, sessionVersion)) {
          await activateUser(current, true);
        } else {
          updateAuthControls(current);
        }
        return;
      }
      if (current && current.uid === user.uid) {
        activeUid = user.uid;
        uid = user.uid;
        updateAuthControls(user);
      } else {
        updateAuthControls(null);
      }
      say("Google 帳號登出失敗：" + authErrorText(error) +
        "；本機資料與雲端備份均未刪除", true);
    }
  }

  function removeAuthStateObserver() {
    const unsubscribe = authObserverUnsubscribe;
    authObserverUnsubscribe = null;
    authObserverHealthy = false;
    if (typeof unsubscribe === "function") {
      try {
        unsubscribe();
      } catch (error) {
        console.error("Firebase Auth observer cleanup failed:", error);
      }
    }
  }

  function currentObservedUser() {
    if (typeof authObserverUnsubscribe !== "function" || !auth) return null;
    return auth.currentUser || null;
  }

  async function waitForRestoredUser() {
    // A previous observer may have terminated after an error. Never leave
    // duplicate listeners behind when the user explicitly reconnects.
    removeAuthStateObserver();
    const observerVersion = ++authObserverVersion;

    return new Promise((resolve, reject) => {
      let firstStateResolved = false;
      let requestedAnonymousLogin = false;

      // Keep observing auth changes after the initial restore. Firebase Auth
      // persistence is shared across tabs; another tab may switch accounts.
      // Without this observer, this tab could keep writing with a stale UID.
      authObserverUnsubscribe = auth.onAuthStateChanged(user => {
        if (observerVersion !== authObserverVersion) return;
        authObserverHealthy = true;
        if (user) {
          if (!firstStateResolved) {
            firstStateResolved = true;
            resolve({ user, observerVersion });
            return;
          }

          if (activeUid !== user.uid) {
            activeUid = null;
            activateUser(user, true);
          } else {
            updateAuthControls(user);
          }
          return;
        }

        if (!firstStateResolved) {
          if (!requestedAnonymousLogin) {
            requestedAnonymousLogin = true;
            auth.signInAnonymously().catch(error => {
              if (!firstStateResolved) reject(error);
              else {
                console.error("Anonymous re-authentication error:", error);
                say("重新登入失敗：" + authErrorText(error), true);
                updateAuthControls(null);
              }
            });
          }
          return;
        }

        // A sign-out in another tab must disable the old account context.
        // Do not silently create a new anonymous account after an established
        // session has been explicitly signed out.
        sessionVersion += 1;
        activeUid = null;
        uid = null;
        ready = false;
        updateAuthControls(null);
        say("帳號已登出；本機資料保留，請重新連線後再比較", true);
      }, error => {
        if (observerVersion !== authObserverVersion) return;
        removeAuthStateObserver();
        authObserverHealthy = false;
        authObserverVersion += 1;
        // Auth observation is no longer trustworthy. Invalidate every pending
        // account operation and require an explicit re-connection.
        sessionVersion += 1;
        activeUid = null;
        uid = null;
        ready = false;
        updateAuthControls(null);
        console.error("Firebase Auth state observer error:", error);
        const detail = authErrorText(error);
        const status = "Firebase 登入狀態監聽中斷；雲端操作已停用。請按「重新連線」恢復：" + detail;
        say(status, true);
        if (!firstStateResolved) reject(error);
      });
    });
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("storage", event => {
      if (applying || !event || (event.key !== null && keys.indexOf(event.key) === -1)) return;
      const user = currentObservedUser();
      ready = false;
      if (user) updateAuthControls(user);
      say("偵測到其他分頁修改本機持股／自選／目標價；雲端操作已暫停，請重新比較後再同步", true);
    });

    window.addEventListener("app-local-sync-data-changed", () => {
      if (applying) return;
      const user = currentObservedUser();
      if (!user) return;
      ready = false;
      updateAuthControls(user);
      say("本機持股／自選／目標價已變更；雲端尚未更新，請重新比較後再同步", true);
    });

    window.addEventListener("offline", () => {
      // Invalidate in-flight reads and transaction retries. Firestore may
      // resume a pending transaction after connectivity returns; its next
      // attempt must fail the captured session version instead of committing
      // an old user-approved snapshot silently after reconnect.
      sessionVersion += 1;
      ready = false;
      const user = currentObservedUser();
      updateAuthControls(user);
      say("網路已中斷；目前同步工作已失效並暫停，本機資料不受影響。恢復連線後請重新比較", true);
    });

    window.addEventListener("online", () => {
      ready = false;
      const user = currentObservedUser();
      updateAuthControls(user);
      say(user
        ? "網路已恢復；尚未執行同步，請按「重新比較雲端資料」確認最新狀態"
        : "網路已恢復；請按「重新連線」恢復雲端服務", true);
    });
  }

  async function start() {
    if (starting) return;
    starting = true;
    try {
      if (!window.firebaseConfig || !window.firebase) {
        throw new Error("Firebase 設定或 SDK 未載入");
      }
      const app = firebase.apps.length
        ? firebase.app()
        : firebase.initializeApp(window.firebaseConfig);
      auth = app.auth();
      db = app.firestore();
      await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL);
      const restored = await waitForRestoredUser();
      if (restored.observerVersion !== authObserverVersion) {
        throw new Error("Firebase 登入狀態監聽已中斷；請重新連線後再比較資料");
      }
      await activateUser(restored.user, true);
    } catch (e) {
      applying = false;
      console.error("Firebase sync error:", e);
      say("連線失敗：" + authErrorText(e), true);
      authArea.replaceChildren(makeButton("重新連線", start, false));
    } finally {
      starting = false;
    }
  }


  start();
})();
