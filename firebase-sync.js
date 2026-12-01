(function () {
  "use strict";

  const BACKUP_KEY = "stockAppState.syncConflictBackup.v1";
  const box = document.createElement("div");
  box.id = "cloudSyncStatus";
  box.style.cssText =
    "margin:10px 12px;padding:10px 14px;border:1px solid #2c3441;border-radius:12px;background:#1c222d;color:#ece8df;font-size:13px";
  box.textContent = "雲端同步：準備連線中…";

  const header = document.querySelector("header");
  if (header) header.insertAdjacentElement("afterend", box);

  const keys = ["hd", "wl", "tg"];
  let db = null;
  let uid = null;
  let ready = false;
  let applying = false;
  let timer = null;

  const say = (message, error) => {
    box.textContent = "雲端同步：" + message;
    box.style.color = error ? "#ff8a80" : "#ece8df";
  };

  function readLocal() {
    return {
      hd: JSON.parse(localStorage.getItem("hd") || "[]"),
      wl: JSON.parse(localStorage.getItem("wl") || "[]"),
      tg: JSON.parse(localStorage.getItem("tg") || "{}")
    };
  }

  function valid(p) {
    return !!p &&
      Array.isArray(p.hd) &&
      Array.isArray(p.wl) &&
      p.tg &&
      typeof p.tg === "object" &&
      !Array.isArray(p.tg);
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

  function applyPayload(payload) {
    applying = true;
    try {
      keys.forEach(key => {
        localStorage.setItem(key, JSON.stringify(payload[key]));
      });
    } finally {
      applying = false;
    }
  }

  function updateApp() {
    if (typeof window.rw === "function") window.rw();
    if (typeof window.rh === "function") window.rh();
    if (typeof window.rdv === "function") window.rdv();
  }

  async function writeCloud(payload) {
    await db.collection("users").doc(uid)
      .collection("private").doc("appData")
      .set({
        payload: payload,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
  }

  function showConflict(local, cloud, ref) {
    ready = false;
    applying = false;
    box.style.color = "#e8b25e";
    box.innerHTML =
      '<div style="font-weight:700;margin-bottom:6px">雲端同步：本機與雲端資料不同，已暫停同步</div>' +
      '<div style="margin-bottom:8px">為避免自動覆蓋持股、自選或目標價，尚未更動任何資料。選擇前會先將兩邊快照保存在本機專用備份鍵。</div>' +
      '<button id="syncKeepLocal" style="margin:4px 4px 4px 0;padding:8px 10px;border:1px solid #8fb8d4;border-radius:8px;background:#263746;color:#ece8df">保留本機並更新雲端</button>' +
      '<button id="syncLoadCloud" style="margin:4px 4px 4px 0;padding:8px 10px;border:1px solid #e8b25e;border-radius:8px;background:#3a3022;color:#ece8df">載入雲端（先備份本機）</button>' +
      '<button id="syncLater" style="margin:4px 4px 4px 0;padding:8px 10px;border:1px solid #2c3441;border-radius:8px;background:#1c222d;color:#ece8df">先不要同步</button>';

    box.querySelector("#syncKeepLocal").addEventListener("click", async () => {
      if (!confirm("將本機資料寫入雲端，取代目前雲端版本。兩邊快照會先保存到本機。確定保留本機資料？")) return;
      if (!saveConflictBackup(local, cloud)) {
        say("備份快照失敗，已取消覆寫。請先使用 App 的備份功能保存資料。", true);
        return;
      }
      try {
        await writeCloud(local);
        ready = true;
        say("已保留本機資料並更新雲端；兩邊衝突快照已備份");
        updateApp();
      } catch (e) {
        console.error(e);
        say("更新雲端失敗；本機資料與衝突快照仍保留", true);
      }
    });

    box.querySelector("#syncLoadCloud").addEventListener("click", () => {
      if (!confirm("將雲端資料載入並取代本機目前資料。兩邊快照會先保存到本機。確定載入雲端？")) return;
      if (!saveConflictBackup(local, cloud)) {
        say("備份快照失敗，已取消載入雲端。請先使用 App 的備份功能保存資料。", true);
        return;
      }
      applyPayload(cloud);
      ready = true;
      say("已載入雲端資料；本機原資料與雲端快照已備份");
      updateApp();
    });

    box.querySelector("#syncLater").addEventListener("click", () => {
      say("已暫停同步；本機與雲端資料均未覆寫", true);
    });
  }

  async function saveCloud() {
    if (!ready || applying) return;
    try {
      await writeCloud(readLocal());
      say("同步成功");
    } catch (e) {
      console.error(e);
      say("同步失敗，本機資料仍保留，請檢查網路或資料庫規則", true);
    }
  }

  function scheduleSave() {
    if (!ready || applying) return;
    clearTimeout(timer);
    timer = setTimeout(saveCloud, 800);
  }

  async function start() {
    try {
      if (!window.firebaseConfig || !window.firebase) {
        throw new Error("Firebase 設定或 SDK 未載入");
      }

      const app = firebase.apps.length
        ? firebase.app()
        : firebase.initializeApp(window.firebaseConfig);

      db = app.firestore();
      await app.auth().signInAnonymously();
      uid = app.auth().currentUser.uid;

      const ref = db.collection("users").doc(uid)
        .collection("private").doc("appData");
      const snapshot = await ref.get();
      const local = readLocal();

      if (snapshot.exists) {
        const cloud = snapshot.data().payload;
        if (!valid(cloud)) {
          say("雲端資料格式不符，已暫停同步；沒有覆寫本機或雲端資料", true);
          return;
        }

        if (!hasData(local)) {
          applyPayload(cloud);
          ready = true;
          say("已載入雲端資料");
          updateApp();
          return;
        }

        if (samePayload(local, cloud)) {
          ready = true;
          say("本機與雲端資料一致");
          updateApp();
          return;
        }

        showConflict(local, cloud, ref);
        return;
      }

      await writeCloud(local);
      ready = true;
      say("首次備份完成");
      updateApp();
    } catch (e) {
      applying = false;
      console.error("Firebase sync error:", e);
      say("錯誤：" + (e.code || e.message || String(e)), true);
    }
  }

  const originalSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    originalSetItem.call(this, key, value);
    if (this === localStorage && keys.includes(key)) scheduleSave();
  };

  start();
})();
