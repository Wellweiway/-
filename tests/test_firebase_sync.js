const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const HoldingsManagement = require("../holdings-management.js");

const source = fs.readFileSync("firebase-sync.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.disabled = false;
    this._text = "";
    this.id = "";
    this.attributes = {};
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent || "").join("");
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = [...items]; }
  insertAdjacentElement(_where, element) { this.children.push(element); }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  async click() {
    if (this.disabled) throw new Error("Attempted to click a disabled control");
    if (this.listeners.click) return await this.listeners.click();
  }
}

class FakeStorage {
  constructor(initial = {}) {
    this.values = new Map(Object.entries(initial));
  }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(String(key), String(value)); }
  removeItem(key) { this.values.delete(String(key)); }
}

const clone = value => JSON.parse(JSON.stringify(value));
const delay = () => new Promise(resolve => setTimeout(resolve, 0));

function makeHarness({ local, cloudByUid, cachedCloudByUid, serverReadMetadata, cloudUpdatedAtByUid, initialUser, initialObserverError, googleUser, linkError, signOutError, onSignOutError, popupError, confirmResult, beforeTransaction, afterTransaction, beforeRead, beforeLink, failStorageKey, onStorageWrite, failSnapshotRefresh, throwSnapshotRefresh } = {}) {
  const elements = [];
  const header = new FakeElement("header");
  const storage = new FakeStorage({
    hd: JSON.stringify(local?.hd || []),
    wl: JSON.stringify(local?.wl || []),
    tg: JSON.stringify(local?.tg || {})
  });
  if (failStorageKey || onStorageWrite) {
    const originalSetItem = storage.setItem.bind(storage);
    storage.setItem = (key, value) => {
      if (key === failStorageKey) throw new Error("simulated storage quota failure");
      originalSetItem(key, value);
      if (onStorageWrite) onStorageWrite(key, String(value), storage);
    };
  }
  const portfolioWriteSnapshots = Object.create(null);
  ["hd", "wl", "tg"].forEach(key => {
    portfolioWriteSnapshots[key] = storage.getItem(key);
  });
  const cloud = new Map(Object.entries(cloudByUid || {}).map(([uid, payload]) => [uid, clone(payload)]));
  const cachedCloud = new Map(Object.entries(cachedCloudByUid || {}).map(([uid, payload]) => [uid, clone(payload)]));
  const cloudUpdatedAt = new Map(Object.entries(cloudUpdatedAtByUid || {}));
  const writes = [];
  const reads = [];
  const prompts = [];
  const popupCalls = [];
  let currentUser = initialUser;
  let initialObserverErrorDelivered = false;
  const authListeners = new Set();
  const authErrorListeners = new Set();
  const emitAuthState = user => {
    currentUser = user;
    for (const callback of authListeners) queueMicrotask(() => callback(user));
  };
  const emitAuthError = error => {
    for (const callback of authErrorListeners) queueMicrotask(() => callback(error));
  };

  const auth = {
    get currentUser() { return currentUser; },
    async setPersistence(value) { assert.equal(value, "local"); },
    onAuthStateChanged(callback, errorCallback) {
      authListeners.add(callback);
      if (typeof errorCallback === "function") authErrorListeners.add(errorCallback);
      queueMicrotask(() => callback(initialUser || null));
      if (initialObserverError && !initialObserverErrorDelivered &&
          typeof errorCallback === "function") {
        initialObserverErrorDelivered = true;
        // Deliver an observer error immediately after its first state callback
        // to exercise the startup promise / observer race.
        queueMicrotask(() => errorCallback(initialObserverError));
      }
      return () => {
        authListeners.delete(callback);
        if (typeof errorCallback === "function") authErrorListeners.delete(errorCallback);
      };
    },
    async signInWithCredential(credential) {
      assert.equal(credential, "test-google-credential");
      currentUser = googleUser;
      emitAuthState(googleUser);
      return { user: googleUser };
    },
    async signInAnonymously() {
      currentUser = initialUser;
      emitAuthState(initialUser);
      return { user: initialUser };
    },
    async signInWithPopup(provider) {
      popupCalls.push(provider);
      if (popupError) throw popupError;
      if (!googleUser) throw new Error("No fake Google account configured");
      currentUser = googleUser;
      emitAuthState(googleUser);
      return { user: googleUser };
    },
    async signOut() {
      if (signOutError) {
        if (onSignOutError) onSignOutError(emitAuthState);
        throw signOutError;
      }
      emitAuthState(null);
    }
  };

  const db = {
    collection(collectionName) {
      assert.equal(collectionName, "users");
      return {
        doc(uid) {
          return {
            collection(subcollection) {
              assert.equal(subcollection, "private");
              return {
                doc(documentName) {
                  assert.equal(documentName, "appData");
                  return {
                    uid,
                    async get(options) {
                      reads.push({ uid, source: options && options.source ? options.source : "default" });
                      if (beforeRead) await beforeRead(uid, options);
                      const payload = options && options.source === "server"
                        ? cloud.get(uid)
                        : (cachedCloud.has(uid) ? cachedCloud.get(uid) : cloud.get(uid));
                      return {
                        exists: payload !== undefined,
                        metadata: {
                          fromCache: !(options && options.source === "server"),
                          hasPendingWrites: false,
                          ...(serverReadMetadata || {})
                        },
                        data: () => ({ payload: clone(payload), updatedAt: cloudUpdatedAt.get(uid) })
                      };
                    }
                  };
                }
              };
            }
          };
        }
      };
    },
    async runTransaction(callback) {
      if (beforeTransaction) await beforeTransaction(cloud);
      const result = await callback({
        async get(ref) {
          const payload = cloud.get(ref.uid);
          return {
            exists: payload !== undefined,
            data: () => ({ payload: clone(payload) })
          };
        },
        set(ref, value) {
          writes.push({ uid: ref.uid, payload: clone(value.payload) });
          cloud.set(ref.uid, clone(value.payload));
        }
      });
      if (afterTransaction) await afterTransaction(cloud);
      return result;
    }
  };

  function GoogleAuthProvider() {
    this.setCustomParameters = () => {};
  }
  GoogleAuthProvider.credentialFromError = error =>
    error.code === "auth/credential-already-in-use" ? "test-google-credential" : null;

  const firebaseAuth = function () { return auth; };
  firebaseAuth.GoogleAuthProvider = GoogleAuthProvider;
  firebaseAuth.Auth = { Persistence: { LOCAL: "local" } };

  const firebase = {
    apps: [],
    auth: firebaseAuth,
    firestore: { FieldValue: { serverTimestamp: () => "test-server-timestamp" } },
    initializeApp() {
      const app = { auth: () => auth, firestore: () => db };
      this.apps.push(app);
      return app;
    },
    app() { return this.apps[0]; }
  };

  if (initialUser && initialUser.isAnonymous) {
    initialUser.linkWithPopup = async () => {
      // Firebase linkWithPopup keeps the existing anonymous UID and upgrades
      // that same user to a non-anonymous Google-linked account.
      if (beforeLink) await beforeLink();
      if (currentUser && currentUser.uid === initialUser.uid) {
        initialUser.isAnonymous = false;
        initialUser.email = initialUser.email || "linked-google@example.com";
        currentUser = initialUser;
      }
      return { user: initialUser };
    };
  }

  if (initialUser && linkError) {
    initialUser.linkWithPopup = async () => { throw linkError; };
  }

  const document = {
    querySelector(selector) {
      assert.equal(selector, "header");
      return header;
    },
    createElement(tag) {
      const element = new FakeElement(tag);
      elements.push(element);
      return element;
    }
  };

  const windowListeners = {};
  const navigatorObject = { onLine: true };
  const windowObject = {
    firebaseConfig: { projectId: "test-project" },
    firebase,
    refreshAppStorageWriteSnapshots(values) {
      if (throwSnapshotRefresh) throw new Error("simulated snapshot refresh exception");
      if (failSnapshotRefresh) return { ok: false, reason: "simulated snapshot refresh failure" };
      return HoldingsManagement.refreshStorageWriteSnapshots(
        values, portfolioWriteSnapshots, Object.create(null)
      );
    },
    addEventListener(name, callback) {
      (windowListeners[name] || (windowListeners[name] = [])).push(callback);
    }
  };
  const context = vm.createContext({
    window: windowObject,
    firebase,
    HoldingsManagement,
    document,
    Storage: FakeStorage,
    localStorage: storage,
    navigator: navigatorObject,
    confirm(message) { prompts.push(message); return confirmResult !== false; },
    setTimeout,
    clearTimeout,
    console: { error() {}, log() {} },
    queueMicrotask,
    Promise,
    JSON,
    Date
  });

  vm.runInContext(source, context, { filename: "firebase-sync.js" });

  const statusBox = header.children[0];
  const message = statusBox.children[0];
  const authArea = statusBox.children[1];

  function findButton(root, label) {
    const stack = [...root.children];
    while (stack.length) {
      const item = stack.shift();
      if (item.tagName === "button" && item.textContent === label) return item;
      stack.push(...(item.children || []));
    }
    return null;
  }

  return {
    storage, cloud, writes, reads, prompts, popupCalls, message, authArea, findButton, emitAuthState, emitAuthError,
    portfolioWriteSnapshots,
    authObserverCount() { return authListeners.size + authErrorListeners.size; },
    emitStorageEvent(key) {
      for (const callback of windowListeners.storage || []) {
        callback({ key, storageArea: storage });
      }
    },
    emitLocalSyncDataChanged() {
      for (const callback of windowListeners["app-local-sync-data-changed"] || []) {
        callback();
      }
    },
    emitOffline() {
      navigatorObject.onLine = false;
      for (const callback of windowListeners.offline || []) callback();
    },
    emitOnline() {
      navigatorObject.onLine = true;
      for (const callback of windowListeners.online || []) callback();
    },
    async ready() { await delay(); await delay(); }
  };
}



async function testSwitchGoogleAccountBacksUpAndComparesExistingCloud() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const newCloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const oldUser = { uid: "old-google-user", isAnonymous: false, email: "old@example.com" };
  const newUser = { uid: "new-google-user", isAnonymous: false, email: "new@example.com" };
  const h = makeHarness({
    local,
    cloudByUid: { "old-google-user": local, "new-google-user": newCloud },
    initialUser: oldUser,
    googleUser: newUser
  });
  await h.ready();

  const switchAccount = h.findButton(h.authArea, "切換 Google 帳號");
  assert.ok(switchAccount, "a signed-in Google user should have a direct account-switch action");
  await switchAccount.click();
  await h.ready();

  const backup = JSON.parse(h.storage.getItem("stockAppState.preGoogleLoginBackup.v1"));
  assert.equal(backup.previousUid, "old-google-user");
  assert.deepEqual(backup.local, local);
  assert.equal(h.prompts.length, 1, "switching Google accounts must require explicit confirmation");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the app must compare the destination account before offering overwrite/load choices");
  assert.equal(h.writes.length, 0,
    "switching to an account with existing cloud data must not silently overwrite it");
  assert.deepEqual(h.cloud.get("old-google-user"), local,
    "the previous Google account's cloud document must remain untouched");
  assert.deepEqual(h.cloud.get("new-google-user"), newCloud,
    "the destination Google account's cloud document must remain untouched before a choice");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.ok(h.findButton(h.authArea, "登出 Google 帳號（保留本機資料）"));
}

async function testSwitchToEmptyGoogleAccountBacksUpBeforeFirstCloudWrite() {
  const local = {
    hd: [{ code: "2330", sh: 18, avg: 850 }],
    wl: ["2317"],
    tg: { "2330": { t: 1080, s: 950 } }
  };
  const oldUser = { uid: "old-google-user", isAnonymous: false };
  const newUser = { uid: "new-google-user", isAnonymous: false };
  let backupWasPresentBeforeWrite = false;
  const h = makeHarness({
    local,
    cloudByUid: { "old-google-user": local },
    initialUser: oldUser,
    googleUser: newUser,
    beforeTransaction() {
      backupWasPresentBeforeWrite =
        !!h.storage.getItem("stockAppState.preGoogleLoginBackup.v1");
    }
  });
  await h.ready();

  await h.findButton(h.authArea, "切換 Google 帳號").click();
  await h.ready();

  assert.equal(backupWasPresentBeforeWrite, true,
    "the local pre-switch snapshot must exist before the first write to a new account");
  assert.equal(h.writes.length, 1,
    "an explicit, confirmed switch may create the destination account's first backup");
  assert.equal(h.writes[0].uid, "new-google-user");
  assert.deepEqual(h.cloud.get("new-google-user"), local);
  assert.deepEqual(h.cloud.get("old-google-user"), local,
    "creating a first backup on the new account must not alter the previous account");
  const backup = JSON.parse(h.storage.getItem("stockAppState.preGoogleLoginBackup.v1"));
  assert.equal(backup.previousUid, "old-google-user");
  assert.deepEqual(backup.local, local);
}



async function testSyncStatusUsesAccessibleLiveRegionAndMobileControls() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  const statusText = h.message.children[0];
  assert.equal(statusText.attributes.role, "status",
    "the live status text must expose the status role without wrapping interactive controls");
  assert.equal(statusText.attributes["aria-live"], "polite");
  assert.equal(statusText.attributes["aria-atomic"], "true");
  assert.equal(h.authArea.attributes.role, "group");
  assert.match(h.authArea.attributes["aria-label"], /雲端同步/);
  const compare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(compare);
  assert.match(compare.style.cssText, /min-height:44px/,
    "sync controls must have a mobile-friendly touch target");
  assert.match(h.message.textContent, /本機與此帳號的雲端資料一致/);
}

async function testGoogleAccountSwitchCancellationAndPopupBlockedFailure() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const oldUser = { uid: "old-google-user", isAnonymous: false };
  const newUser = { uid: "new-google-user", isAnonymous: false };

  const cancelled = makeHarness({
    local,
    cloudByUid: { "old-google-user": local },
    initialUser: oldUser,
    googleUser: newUser,
    confirmResult: false
  });
  await cancelled.ready();
  await cancelled.findButton(cancelled.authArea, "切換 Google 帳號").click();
  await cancelled.ready();
  assert.equal(cancelled.prompts.length, 1);
  assert.equal(cancelled.popupCalls.length, 0,
    "cancelling the account-switch confirmation must not open a Google popup");
  assert.equal(cancelled.storage.getItem("stockAppState.preGoogleLoginBackup.v1"), null,
    "cancelling before the backup step must not create a false account-switch snapshot");
  assert.equal(cancelled.writes.length, 0);
  assert.deepEqual(cancelled.cloud.get("old-google-user"), local);
  assert.ok(cancelled.findButton(cancelled.authArea, "切換 Google 帳號"));
  assert.ok(cancelled.findButton(cancelled.authArea, "登出 Google 帳號（保留本機資料）"));

  const popupBlocked = Object.assign(new Error("popup blocked by browser"), {
    code: "auth/popup-blocked"
  });
  const blocked = makeHarness({
    local,
    cloudByUid: { "old-google-user": local },
    initialUser: oldUser,
    googleUser: newUser,
    popupError: popupBlocked
  });
  await blocked.ready();
  await blocked.findButton(blocked.authArea, "切換 Google 帳號").click();
  await blocked.ready();

  assert.equal(blocked.popupCalls.length, 1);
  assert.match(blocked.message.textContent, /登入視窗被瀏覽器封鎖/);
  assert.match(blocked.message.textContent, /一般瀏覽器/);
  assert.ok(blocked.storage.getItem("stockAppState.preGoogleLoginBackup.v1"),
    "the local snapshot must be retained when the popup cannot open");
  assert.equal(blocked.writes.length, 0);
  assert.deepEqual(blocked.cloud.get("old-google-user"), local);
  assert.equal(blocked.cloud.has("new-google-user"), false);
  assert.ok(blocked.findButton(blocked.authArea, "切換 Google 帳號"),
    "the original account controls must remain available after a blocked popup");
}


async function testGoogleAccountSwitchPopupClosedByUserPreservesOriginalSession() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const oldUser = { uid: "old-google-user", isAnonymous: false };
  const newUser = { uid: "new-google-user", isAnonymous: false };
  const popupClosed = Object.assign(new Error("popup closed by user"), {
    code: "auth/popup-closed-by-user"
  });
  const h = makeHarness({
    local,
    cloudByUid: { "old-google-user": local },
    initialUser: oldUser,
    googleUser: newUser,
    popupError: popupClosed
  });
  await h.ready();

  await h.findButton(h.authArea, "切換 Google 帳號").click();
  await h.ready();

  assert.match(h.message.textContent, /你已關閉登入視窗，資料沒有變更/);
  assert.ok(h.storage.getItem("stockAppState.preGoogleLoginBackup.v1"),
    "the pre-switch snapshot remains available after the user closes the popup");
  assert.ok(h.findButton(h.authArea, "切換 Google 帳號"),
    "closing the popup must leave the original account available");
  assert.ok(h.findButton(h.authArea, "登出 Google 帳號（保留本機資料）"));
  assert.deepEqual(h.cloud.get("old-google-user"), local);
  assert.equal(h.cloud.has("new-google-user"), false);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg);
  assert.equal(h.writes.length, 0,
    "closing the Google popup must never trigger account switching or cloud writes");
}

async function testGoogleSignOutCancellationAndFailureAreSafe() {
  const local = {
    hd: [{ code: "2330", sh: 12, avg: 880 }],
    wl: ["2317"],
    tg: { "2330": { t: 1050, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };

  const cancelled = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user,
    confirmResult: false
  });
  await cancelled.ready();
  await cancelled.findButton(cancelled.authArea, "登出 Google 帳號（保留本機資料）").click();
  await cancelled.ready();
  assert.equal(cancelled.prompts.length, 1);
  assert.ok(cancelled.findButton(cancelled.authArea, "登出 Google 帳號（保留本機資料）"),
    "cancelling the confirmation must keep the current Google session active");
  assert.ok(cancelled.findButton(cancelled.authArea, "重新比較雲端資料"));
  assert.deepEqual(cancelled.cloud.get("google-user"), local);
  assert.deepEqual(JSON.parse(cancelled.storage.getItem("hd")), local.hd);
  assert.equal(cancelled.writes.length, 0);

  const failure = Object.assign(new Error("simulated sign-out failure"), {
    code: "auth/network-request-failed"
  });
  const failed = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user,
    signOutError: failure
  });
  await failed.ready();
  await failed.findButton(failed.authArea, "登出 Google 帳號（保留本機資料）").click();
  await failed.ready();
  assert.match(failed.message.textContent, /Google 帳號登出失敗/);
  assert.match(failed.message.textContent, /網路連線中斷/);
  assert.ok(failed.findButton(failed.authArea, "登出 Google 帳號（保留本機資料）"),
    "a failed sign-out must restore the controls for the still-active account");
  assert.ok(failed.findButton(failed.authArea, "重新比較雲端資料"));
  assert.deepEqual(failed.cloud.get("google-user"), local);
  assert.deepEqual(JSON.parse(failed.storage.getItem("hd")), local.hd);
  assert.equal(failed.writes.length, 0);

  const newUser = {
    uid: "new-google-user",
    isAnonymous: false,
    email: "new@example.com"
  };
  const switchedDuringFailure = makeHarness({
    local,
    cloudByUid: {
      "google-user": local,
      "new-google-user": local
    },
    initialUser: user,
    signOutError: failure,
    onSignOutError(emitAuthState) {
      // Simulate the shared Firebase Auth state changing in another tab
      // immediately before the old sign-out request rejects.
      emitAuthState(newUser);
    }
  });
  await switchedDuringFailure.ready();
  await switchedDuringFailure.findButton(
    switchedDuringFailure.authArea,
    "登出 Google 帳號（保留本機資料）"
  ).click();
  await switchedDuringFailure.ready();

  assert.match(switchedDuringFailure.authArea.textContent, /new@example\.com/,
    "a newer account selected in another tab must remain the active account");
  assert.ok(switchedDuringFailure.findButton(
    switchedDuringFailure.authArea, "重新比較雲端資料"
  ), "a stale sign-out failure must not replace the new account controls with reconnect");
  assert.ok(switchedDuringFailure.findButton(
    switchedDuringFailure.authArea, "切換 Google 帳號"
  ));
  assert.ok(switchedDuringFailure.findButton(
    switchedDuringFailure.authArea, "登出 Google 帳號（保留本機資料）"
  ));
  assert.equal(switchedDuringFailure.findButton(
    switchedDuringFailure.authArea, "重新連線"
  ), null);
  assert.deepEqual(switchedDuringFailure.cloud.get("google-user"), local);
  assert.deepEqual(switchedDuringFailure.cloud.get("new-google-user"), local);
  assert.equal(switchedDuringFailure.writes.length, 0,
    "recovering a newer account must not create any blind cloud write");
  await switchedDuringFailure.findButton(
    switchedDuringFailure.authArea, "重新比較雲端資料"
  ).click();
  await switchedDuringFailure.ready();
  assert.match(switchedDuringFailure.message.textContent, /本機與此帳號的雲端資料一致/,
    "the new account must remain usable after the stale sign-out request fails");

}

async function testGoogleAccountSwitchStopsWhenPreSwitchBackupFails() {
  const local = {
    hd: [{ code: "2330", sh: 8, avg: 920 }],
    wl: ["2317"],
    tg: {}
  };
  const oldUser = { uid: "old-google-user", isAnonymous: false };
  const newUser = { uid: "new-google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "old-google-user": local },
    initialUser: oldUser,
    googleUser: newUser,
    failStorageKey: "stockAppState.preGoogleLoginBackup.v1"
  });
  await h.ready();
  await h.findButton(h.authArea, "切換 Google 帳號").click();
  await h.ready();

  assert.match(h.message.textContent, /無法保存切換前的本機快照；已取消切換/);
  assert.equal(h.popupCalls.length, 0,
    "the Google account chooser must not open until the local pre-switch snapshot is saved");
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("old-google-user"), local);
  assert.equal(h.cloud.has("new-google-user"), false);
  assert.ok(h.findButton(h.authArea, "切換 Google 帳號"),
    "the current account remains active when a pre-switch backup cannot be saved");
}

async function testConflictUiSummarizesBothCopiesAndCloudTimestamp() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }, { code: "2454", sh: 5, avg: 1200 }],
    wl: ["2454"],
    tg: {
      "2330": { t: 1100, s: 950 },
      "2454": { t: 1300, s: 1150 }
    }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    cloudUpdatedAtByUid: { "google-user": "2026-12-21T06:00:00.000Z" },
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /本機快照比較時間：/);
  assert.match(h.message.textContent, /雲端資料最後更新：2026-12-21/);
  assert.match(h.message.textContent, /持股：本機 1、雲端 2；僅本機 0、僅雲端 1、內容不同 1/);
  assert.match(h.message.textContent, /自選股：本機 1、雲端 1；僅本機 1、僅雲端 1、內容不同 0/);
  assert.match(h.message.textContent, /目標價／停損：本機 1、雲端 2；僅本機 0、僅雲端 1、內容不同 1/);
  assert.equal(h.writes.length, 0, "showing a conflict summary must remain read-only");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.deepEqual(h.cloud.get("google-user"), cloud);
}

async function testConflictUiExplainsMissingCloudTimestamp() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: {}
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: {}
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  assert.match(h.message.textContent, /雲端資料最後更新：未提供/);
  assert.equal(h.writes.length, 0);
}

async function testExplicitGoogleSignOutPreservesLocalAndCloudData() {
  const local = {
    hd: [{ code: "2330", sh: 12, avg: 880 }],
    wl: ["2317"],
    tg: { "2330": { t: 1050, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  const signOut = h.findButton(h.authArea, "登出 Google 帳號（保留本機資料）");
  assert.ok(signOut, "a Google account should have an explicit in-app sign-out action");
  await signOut.click();
  await h.ready();

  assert.match(h.message.textContent, /已登出 Google 帳號/);
  assert.match(h.message.textContent, /本機資料保留/);
  assert.ok(h.findButton(h.authArea, "重新連線"),
    "after sign-out, old-account cloud controls must be replaced by reconnect");
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);
  assert.equal(h.findButton(h.authArea, "登出 Google 帳號（保留本機資料）"), null);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), local,
    "sign-out must not delete or modify the Firebase cloud document");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "sign-out must preserve local holdings");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg);
}

async function testConflictDoesNotSilentlyOverwrite() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloudPayload }, initialUser: user });
  await h.ready();

  assert.match(h.message.textContent, /本機與雲端資料不同/);
  assert.equal(h.writes.length, 0, "a detected conflict must not write to Firestore");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg);

  const later = h.findButton(h.message, "先不要同步");
  assert.ok(later, "conflict UI must offer a do-nothing choice");
  await later.click();
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), cloudPayload);
}

async function testConflictBackupFailurePreventsCloudWrite() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloudPayload },
    initialUser: user,
    failStorageKey: "stockAppState.syncConflictBackup.v1"
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.equal(h.writes.length, 0,
    "the app must refuse to overwrite cloud data when its safety backup cannot be saved");
  assert.deepEqual(h.cloud.get("google-user"), cloudPayload);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.match(h.message.textContent, /備份失敗，已取消覆寫/);
}

async function testExplicitKeepLocalBacksUpBothSidesBeforeWrite() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloudPayload }, initialUser: user });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.local, local);
  assert.deepEqual(backup.cloud, cloudPayload);
  assert.deepEqual(h.cloud.get("google-user"), local);
  assert.equal(h.writes.length, 1);
  assert.match(h.message.textContent, /已保留本機資料並更新雲端/);
}

async function testConcurrentCloudUpdateIsNeverOverwritten() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const comparedCloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const newerCloud = {
    hd: [{ code: "2330", sh: 35, avg: 750 }],
    wl: ["2603"],
    tg: { "2330": { t: 1200, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let changed = false;
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": comparedCloud },
    initialUser: user,
    beforeTransaction(cloud) {
      if (changed) return;
      changed = true;
      // Simulate another device writing after the comparison UI was shown,
      // but immediately before this device's Firestore transaction reads.
      cloud.set("google-user", clone(newerCloud));
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.deepEqual(h.cloud.get("google-user"), newerCloud,
    "a newer cloud version from another device must never be overwritten");
  assert.equal(h.writes.length, 0,
    "transaction must abort without writing when the cloud changed after comparison");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the UI must refresh and present the newly observed conflict");
  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.local, local);
  assert.deepEqual(backup.cloud, comparedCloud);
}

async function testExplicitLoadCloudBacksUpBeforeReplacingLocal() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloudPayload }, initialUser: user });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  await loadCloud.click();

  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.local, local);
  assert.deepEqual(backup.cloud, cloudPayload);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), cloudPayload.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), cloudPayload.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), cloudPayload.tg);
  assert.equal(h.writes.length, 0, "loading cloud must not write over the cloud copy");
}

async function testSimultaneousFirstCloudCreationBecomesConflict() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const firstCloud = {
    hd: [{ code: "2330", sh: 18, avg: 850 }],
    wl: ["2454"],
    tg: { "2330": { t: 1080, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let created = false;
  const h = makeHarness({
    local,
    cloudByUid: {},
    initialUser: user,
    beforeTransaction(cloud) {
      if (created) return;
      created = true;
      // Another device creates appData between our initial missing-doc read
      // and the transaction's compare-and-create operation.
      cloud.set("google-user", clone(firstCloud));
    }
  });
  await h.ready();

  assert.deepEqual(h.cloud.get("google-user"), firstCloud,
    "the first device must not overwrite a document created by another device");
  assert.equal(h.writes.length, 0,
    "compare-and-create must abort when the expected missing document now exists");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the user must be shown the normal conflict choices");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
}

async function testLoadCloudRefreshesSnapshotBeforeReplacingLocal() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const comparedCloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const newerCloud = {
    hd: [{ code: "2330", sh: 30, avg: 760 }],
    wl: ["2603"],
    tg: { "2330": { t: 1180, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": comparedCloud }, initialUser: user });
  await h.ready();

  h.cloud.set("google-user", clone(newerCloud));
  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  await loadCloud.click();

  assert.deepEqual(h.cloud.get("google-user"), newerCloud,
    "the cloud copy must remain unchanged");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "a stale cloud snapshot must not replace local data");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the UI must refresh and show the latest cloud version before user chooses again");
  assert.equal(h.storage.getItem("stockAppState.syncConflictBackup.v1"), null,
    "do not create a misleading backup for a load that was cancelled as stale");
}

async function testLocalEditsRequireExplicitCloudComparison() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  const changedHoldings = [{ code: "2330", sh: 99, avg: 700 }];
  h.storage.setItem("hd", JSON.stringify(changedHoldings));
  await delay();

  assert.equal(h.writes.length, 0, "local edits must not silently auto-write to Firestore");
  assert.deepEqual(h.cloud.get("google-user"), local);

  const compare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(compare, "Google users must have an explicit compare action");
  await compare.click();

  assert.match(h.message.textContent, /本機與雲端資料不同/);
  assert.equal(h.writes.length, 0, "comparison must pause and ask before changing either copy");
  assert.deepEqual(h.cloud.get("google-user"), local);
}

async function testStaleAccountReadCannotApplyAfterSwitch() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const userA = { uid: "google-user-a", isAnonymous: false };
  const userB = { uid: "google-user-b", isAnonymous: false };
  const cloudB = {
    hd: [{ code: "2330", sh: 60, avg: 680 }],
    wl: ["2603"],
    tg: { "2330": { t: 1350, s: null } }
  };
  let releaseA;
  const delayedA = new Promise(resolve => { releaseA = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: { "google-user-a": local, "google-user-b": cloudB },
    initialUser: userA,
    beforeRead(uid) {
      if (uid === "google-user-a") return delayedA;
    }
  });

  // User A's initial read is deliberately left pending.
  await h.ready();
  h.emitAuthState(userB);
  await h.ready();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the new account must be reconciled while the previous account read is pending");

  // A late response for user A must not change user B's visible state or data.
  releaseA();
  await h.ready();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "a stale account read must not replace the new account's conflict state");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "a stale account read must not apply old cloud holdings");
  assert.deepEqual(h.cloud.get("google-user-b"), cloudB);
  assert.equal(h.writes.length, 0);
}

async function testPendingOldAccountWriteAbortsWhenSessionChanges() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudA = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const cloudB = {
    hd: [{ code: "2330", sh: 40, avg: 720 }],
    wl: ["2881"],
    tg: { "2330": { t: 1250, s: null } }
  };
  const userA = { uid: "google-user-a", isAnonymous: false };
  const userB = { uid: "google-user-b", isAnonymous: false };
  let releaseTransaction;
  let transactionStarted;
  const started = new Promise(resolve => { transactionStarted = resolve; });
  const delayedTransaction = new Promise(resolve => { releaseTransaction = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: { "google-user-a": cloudA, "google-user-b": cloudB },
    initialUser: userA,
    beforeTransaction() {
      transactionStarted();
      return delayedTransaction;
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  const pendingWrite = keepLocal.click();
  await started;

  // Switch accounts while the old user's transaction is waiting to start.
  h.emitAuthState(userB);
  await h.ready();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the new account must have its own conflict state");

  releaseTransaction();
  await pendingWrite;

  assert.equal(h.writes.length, 0,
    "an old-account transaction must abort if the authenticated session changed before it ran");
  assert.deepEqual(h.cloud.get("google-user-a"), cloudA,
    "the previous account's cloud document must remain unchanged");
  assert.deepEqual(h.cloud.get("google-user-b"), cloudB,
    "the new account's cloud document must remain unchanged until an explicit choice");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the stale write handler must not replace the new account's UI");
}

async function testCrossTabAccountSwitchUsesTheNewUid() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const otherAccountCloud = {
    hd: [{ code: "2330", sh: 50, avg: 700 }],
    wl: ["2603"],
    tg: { "2330": { t: 1300, s: null } }
  };
  const userA = { uid: "google-user-a", isAnonymous: false };
  const userB = { uid: "google-user-b", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: {
      "google-user-a": local,
      "google-user-b": otherAccountCloud
    },
    initialUser: userA
  });
  await h.ready();

  // Another tab signs into a different Google account.
  h.emitAuthState(userB);
  await h.ready();

  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "this tab must reconcile against the newly active account");
  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].uid, "google-user-b",
    "explicit sync must target the account currently authenticated in another tab");
  assert.deepEqual(h.cloud.get("google-user-a"), local,
    "the previous account's cloud document must remain untouched");
  assert.deepEqual(h.cloud.get("google-user-b"), local);
}

async function testCrossTabSignOutDisablesOldAccountActions() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user
  });
  await h.ready();

  h.emitAuthState(null);
  await h.ready();

  assert.match(h.message.textContent, /帳號已登出/);
  assert.ok(h.findButton(h.authArea, "重新連線"),
    "the signed-out UI must offer reconnection instead of old-account sync");
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);
  assert.equal(h.writes.length, 0);
}

async function testAuthObserverFailurePausesSyncAndReconnectsWithoutDuplicateListeners() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  assert.match(h.message.textContent, /資料一致/);
  assert.equal(h.authObserverCount(), 2,
    "one auth state observer should register its state and error callbacks");

  h.emitAuthError({ code: "auth/network-request-failed", message: "simulated observer failure" });
  await delay();

  assert.match(h.message.textContent, /登入狀態監聽中斷/,
    "an Auth observer failure must be visible");
  assert.match(h.message.textContent, /網路連線中斷/,
    "common Auth network errors should be explained in Chinese instead of exposing only a raw Firebase code");
  assert.ok(h.findButton(h.authArea, "重新連線"),
    "a failed Auth observer must expose an explicit reconnect action");
  assert.equal(h.authObserverCount(), 0,
    "a failed observer must be unsubscribed instead of remaining active");
  assert.equal(h.writes.length, 0,
    "observer failure must never trigger an automatic cloud write");

  // Browser and local-data events must not resurrect controls tied to the
  // cached auth.currentUser after the observer has been detached.
  h.emitOffline();
  assert.ok(h.findButton(h.authArea, "重新連線"));
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);
  h.emitOnline();
  assert.ok(h.findButton(h.authArea, "重新連線"));
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);
  h.emitStorageEvent("hd");
  assert.ok(h.findButton(h.authArea, "重新連線"));
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);
  h.emitLocalSyncDataChanged();
  assert.ok(h.findButton(h.authArea, "重新連線"));
  assert.equal(h.findButton(h.authArea, "重新比較雲端資料"), null);

  const reconnect = h.findButton(h.authArea, "重新連線");
  assert.ok(reconnect);
  await reconnect.click();
  await h.ready();

  assert.match(h.message.textContent, /資料一致/,
    "explicit reconnect should restore a fresh authenticated comparison");
  assert.equal(h.authObserverCount(), 2,
    "reconnect must install exactly one replacement observer");
  assert.equal(h.writes.length, 0,
    "reconnecting to an unchanged cloud account must remain read-only");
}

async function testCommonAuthErrorsHaveDistinctChineseGuidance() {
  const cases = [
    ["auth/network-request-failed", "網路連線中斷"],
    ["auth/too-many-requests", "登入嘗試次數過多"],
    ["auth/user-disabled", "帳號目前遭停用"],
    ["auth/web-storage-unsupported", "瀏覽器不允許 Firebase 使用本機登入儲存空間"]
  ];
  for (const [code, expectedMessage] of cases) {
    const local = {
      hd: [{ code: "2330", sh: 10, avg: 900 }],
      wl: ["2317"],
      tg: { "2330": { t: 1000, s: 900 } }
    };
    const user = { uid: "google-user", isAnonymous: false };
    const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
    await h.ready();

    h.emitAuthError({ code, message: "simulated " + code });
    await delay();

    assert.ok(h.message.textContent.includes(expectedMessage),
      code + " must show a distinct Traditional Chinese recovery explanation");
    assert.ok(h.message.textContent.includes(code),
      code + " must remain available for technical troubleshooting");
    assert.equal(h.writes.length, 0,
      code + " must not cause any cloud writes");
    assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
      code + " must preserve the local portfolio");
    assert.ok(h.findButton(h.authArea, "重新連線"),
      code + " must leave an explicit reconnect action");
  }
}

async function testAuthObserverErrorDuringStartupDoesNotActivateStaleUser() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user,
    initialObserverError: {
      code: "auth/network-request-failed",
      message: "simulated initial observer failure"
    }
  });
  await h.ready();

  assert.equal(h.reads.length, 0,
    "if the Auth observer fails during initial restore, the startup continuation must not read or activate the stale account");
  assert.equal(h.authObserverCount(), 0,
    "the failed initial observer must be removed");
  assert.ok(h.findButton(h.authArea, "重新連線"),
    "initial observer failure must leave a reconnect action available");

  await h.findButton(h.authArea, "重新連線").click();
  await h.ready();

  assert.equal(h.reads.length, 1,
    "a fresh observer after explicit reconnect should perform exactly one account comparison");
  assert.match(h.message.textContent, /資料一致/);
  assert.equal(h.authObserverCount(), 2,
    "the recovered session must have only one state observer and one error observer");
  assert.equal(h.writes.length, 0,
    "recovery must compare existing data without creating a cloud write");
}

async function testAuthObserverFailureAbortsPendingCloudTransaction() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let releaseTransaction;
  let transactionStarted;
  const started = new Promise(resolve => { transactionStarted = resolve; });
  const delayedTransaction = new Promise(resolve => { releaseTransaction = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    beforeTransaction() {
      transactionStarted();
      return delayedTransaction;
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  const pendingWrite = keepLocal.click();
  await started;

  h.emitAuthError({ code: "auth/network-request-failed", message: "observer lost" });
  await delay();
  releaseTransaction();
  await pendingWrite;

  assert.equal(h.writes.length, 0,
    "a pending transaction must abort after the Auth observer becomes untrustworthy");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "the existing cloud document must remain unchanged after observer failure");
  assert.match(h.message.textContent, /登入狀態監聽中斷/);
  assert.ok(h.findButton(h.authArea, "重新連線"));
}

async function testPendingGoogleLinkCannotReactivateAfterAuthObserverFailure() {
  const local = {
    hd: [{ code: "2330", sh: 12, avg: 880 }],
    wl: ["2317"],
    tg: { "2330": { t: 1050, s: 900 } }
  };
  const anonymous = { uid: "anonymous-user", isAnonymous: true };
  let releaseLink;
  let linkStarted;
  const started = new Promise(resolve => { linkStarted = resolve; });
  const pendingLink = new Promise(resolve => { releaseLink = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: {},
    initialUser: anonymous,
    beforeLink() {
      linkStarted();
      return pendingLink;
    }
  });
  await h.ready();

  assert.equal(h.writes.length, 0,
    "anonymous startup must remain local-only before Google linking");
  const link = h.findButton(h.authArea, "使用 Google 帳號保護／同步資料");
  assert.ok(link);
  const linking = link.click();
  await started;

  h.emitAuthError({
    code: "auth/network-request-failed",
    message: "simulated Auth observer loss while popup is pending"
  });
  await delay();
  assert.ok(h.findButton(h.authArea, "重新連線"),
    "Auth observer loss must immediately disable the linked-account action");

  releaseLink();
  await linking;
  await delay();

  assert.equal(h.writes.length, 0,
    "a late successful popup result must not authorize a first cloud upload after observer loss");
  assert.equal(h.cloud.has("anonymous-user"), false,
    "the anonymous cloud account must not receive a stale write after listener failure");
  assert.equal(h.reads.length, 1,
    "the late popup result must not start another cloud reconciliation");
  assert.match(h.message.textContent, /登入狀態監聽已中斷/,
    "the app must require a fresh Auth observer after the popup returns");
  assert.ok(h.findButton(h.authArea, "重新連線"));
  assert.equal(h.authObserverCount(), 0,
    "the failed Auth observer must remain detached until explicit reconnect");
}

async function testFirestoreUnavailableShowsChineseRecoveryGuidance() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let failReads = true;
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user,
    beforeRead() {
      if (!failReads) return;
      const error = new Error("simulated Firestore outage");
      error.code = "unavailable";
      throw error;
    }
  });
  await h.ready();

  assert.match(h.message.textContent, /Firebase 暫時無法連線/);
  assert.match(h.message.textContent, /unavailable/);
  assert.equal(h.writes.length, 0,
    "a read outage must not create or overwrite any cloud record");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "a read outage must leave local holdings untouched");
  assert.ok(h.findButton(h.authArea, "重新比較雲端資料"),
    "the user should have an explicit comparison retry after the outage");

  failReads = false;
  await h.findButton(h.authArea, "重新比較雲端資料").click();
  await h.ready();

  assert.match(h.message.textContent, /資料一致/,
    "an explicit retry after connectivity returns should restore a trusted comparison");
  assert.equal(h.writes.length, 0,
    "recovery should remain read-only when both copies already match");
}

async function testCommonFirestoreErrorsHaveDistinctChineseGuidance() {
  const cases = [
    ["deadline-exceeded", "Firebase 請求逾時"],
    ["permission-denied", "Firestore 權限拒絕"],
    ["unauthenticated", "Firebase 登入憑證已失效"],
    ["resource-exhausted", "Firebase 資源或請求額度不足"],
    ["failed-precondition", "Firebase 前置條件不符"]
  ];
  for (const [code, expectedMessage] of cases) {
    const local = {
      hd: [{ code: "2330", sh: 10, avg: 900 }],
      wl: ["2317"],
      tg: { "2330": { t: 1000, s: 900 } }
    };
    const cloud = clone(local);
    const user = { uid: "google-user", isAnonymous: false };
    const h = makeHarness({
      local, cloudByUid: { "google-user": cloud }, initialUser: user,
      beforeRead() {
        const error = new Error("simulated " + code);
        error.code = code;
        throw error;
      }
    });
    await h.ready();

    assert.ok(h.message.textContent.includes(expectedMessage),
      code + " must have its own actionable Traditional Chinese explanation");
    assert.ok(h.message.textContent.includes(code),
      code + " must remain visible for technical troubleshooting");
    assert.equal(h.writes.length, 0,
      code + " must never trigger a cloud write while comparison has failed");
    assert.deepEqual(h.cloud.get("google-user"), cloud,
      code + " must preserve the cloud copy");
    assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
      code + " must preserve local holdings");
  }
}

async function testLocalChangeReconciliationOutageShowsChineseErrorAndPreservesBothCopies() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const changedLocal = {
    hd: [{ code: "2330", sh: 15, avg: 880 }],
    wl: ["2454"],
    tg: { "2330": { t: 1050, s: 850 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["0050"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let h;
  let readCount = 0;
  h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    beforeRead() {
      readCount += 1;
      if (readCount > 1) {
        const error = new Error("simulated outage during conflict refresh");
        error.code = "unavailable";
        throw error;
      }
    },
    beforeTransaction() {
      h.storage.setItem("hd", JSON.stringify(changedLocal.hd));
      h.storage.setItem("wl", JSON.stringify(changedLocal.wl));
      h.storage.setItem("tg", JSON.stringify(changedLocal.tg));
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.match(h.message.textContent, /重新比較失敗（Firebase 暫時無法連線/);
  assert.match(h.message.textContent, /unavailable/);
  assert.equal(h.writes.length, 0,
    "a local-change race must abort the original cloud write even if the follow-up read also fails");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "the cloud snapshot must remain unchanged when local-change reconciliation is offline");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), changedLocal.hd,
    "the user's newer local portfolio must remain untouched");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), changedLocal.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), changedLocal.tg);
}

async function testAnonymousStartupDoesNotUploadBeforeGoogleLink() {
  const local = {
    hd: [{ code: "2330", sh: 12, avg: 880 }],
    wl: ["2317"],
    tg: { "2330": { t: 1050, s: null } }
  };
  const anonymous = { uid: "fresh-anonymous-user", isAnonymous: true };
  const h = makeHarness({ local, cloudByUid: {}, initialUser: anonymous });
  await h.ready();

  assert.equal(h.writes.length, 0,
    "creating an anonymous session on page load must not upload local holdings");
  assert.equal(h.cloud.has("fresh-anonymous-user"), false,
    "an anonymous account without a cloud document must remain local-only");
  assert.match(h.message.textContent, /匿名帳號尚無雲端備份/);
  assert.ok(h.findButton(h.authArea, "使用 Google 帳號保護／同步資料"));

  const link = h.findButton(h.authArea, "使用 Google 帳號保護／同步資料");
  await link.click();

  assert.equal(anonymous.isAnonymous, false);
  assert.equal(h.writes.length, 1,
    "the explicit Google-link action may create the first cloud backup");
  assert.deepEqual(h.cloud.get("fresh-anonymous-user"), local);
  assert.match(h.message.textContent, /Google 已連結成功/);
}

async function testSuccessfulGoogleLinkPreservesAnonymousUid() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const anonymous = { uid: "original-anonymous-uid", isAnonymous: true };
  const h = makeHarness({
    local,
    cloudByUid: { "original-anonymous-uid": local },
    initialUser: anonymous
  });
  await h.ready();

  const link = h.findButton(h.authArea, "使用 Google 帳號保護／同步資料");
  assert.ok(link);
  await link.click();

  assert.equal(anonymous.uid, "original-anonymous-uid",
    "linkWithPopup must preserve the original anonymous UID");
  assert.equal(anonymous.isAnonymous, false,
    "the linked account must no longer be anonymous");
  assert.match(h.message.textContent, /Google 已連結成功/);
  assert.equal(h.writes.length, 0,
    "linking an existing anonymous account must not rewrite its cloud payload");
  assert.deepEqual(h.cloud.get("original-anonymous-uid"), local);
  assert.equal(h.storage.getItem("stockAppState.preGoogleLoginBackup.v1"), null,
    "linking the same account must not create an account-switch backup");
}

async function testStaleGooglePopupResultCannotReactivateOldAccount() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const anonymous = { uid: "anonymous-user", isAnonymous: true };
  const google = { uid: "google-user", isAnonymous: false };
  const cloud = {
    hd: [{ code: "2330", sh: 30, avg: 760 }],
    wl: ["2603"],
    tg: { "2330": { t: 1180, s: null } }
  };
  let releasePopup;
  let popupStarted;
  const started = new Promise(resolve => { popupStarted = resolve; });
  const delayedPopup = new Promise(resolve => { releasePopup = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: { "anonymous-user": local, "google-user": cloud },
    initialUser: anonymous,
    googleUser: google,
    beforeLink() {
      popupStarted();
      return delayedPopup;
    }
  });
  await h.ready();

  const link = h.findButton(h.authArea, "使用 Google 帳號保護／同步資料");
  assert.ok(link);
  const pendingLink = link.click();
  await started;

  // Another tab switches to an existing Google account while the popup is open.
  h.emitAuthState(google);
  await h.ready();
  assert.match(h.message.textContent, /本機與雲端資料不同/);

  // The old popup then resolves with the anonymous user's upgraded result.
  // It must not make that old UID active again.
  releasePopup();
  await pendingLink;
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "a stale popup result must not replace the newly active account's conflict UI");
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.equal(h.writes.length, 0);
}

async function testExistingGoogleAccountSwitchCreatesPreLoginBackup() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const anonymous = { uid: "anonymous-user", isAnonymous: true };
  const google = { uid: "google-user", isAnonymous: false, email: "test@example.com" };
  const error = Object.assign(new Error("credential already in use"), {
    code: "auth/credential-already-in-use"
  });
  const h = makeHarness({
    local,
    cloudByUid: {
      "anonymous-user": local,
      "google-user": { hd: [], wl: ["2454"], tg: {} }
    },
    initialUser: anonymous,
    googleUser: google,
    linkError: error
  });
  await h.ready();

  const link = h.findButton(h.authArea, "使用 Google 帳號保護／同步資料");
  assert.ok(link);
  await link.click();
  await h.ready();

  const accountBackup = JSON.parse(h.storage.getItem("stockAppState.preGoogleLoginBackup.v1"));
  assert.equal(accountBackup.previousUid, "anonymous-user");
  assert.equal(accountBackup.previousAccountWasAnonymous, true);
  assert.deepEqual(accountBackup.local, local);
  assert.equal(h.prompts.length, 1, "switching to an existing Google account requires confirmation");
  assert.match(h.message.textContent, /本機與雲端資料不同/);
  assert.equal(h.writes.length, 0, "account switching must pause on a local/cloud conflict");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
}


async function testMalformedLocalJsonFailsClosed() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  h.storage.setItem("hd", "{broken-json");
  await h.ready();

  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), local);
  assert.equal(h.storage.getItem("hd"), "{broken-json",
    "corrupt local data must be preserved for recovery, not silently replaced");
  assert.match(h.message.textContent, /本機持股／自選／目標價資料格式異常/);
}

async function testInvalidCloudNestedRecordsFailClosed() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const malformedCloud = {
    hd: [{ code: "2330", sh: -10, avg: 800 }],
    wl: ["not a stock code"],
    tg: { "2330": { t: "not-a-price", s: -1 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": malformedCloud }, initialUser: user });
  await h.ready();

  assert.match(h.message.textContent, /雲端資料格式不符/);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), malformedCloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg);
  assert.equal(h.findButton(h.message, "載入雲端（先備份本機）"), null);
}


async function testCloudApplyRefreshesLocalWriteSnapshotForNextEdit() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud, "a differing local/cloud payload must offer the explicit load action");
  await loadCloud.click();
  await h.ready();
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), cloud.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), cloud.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), cloud.tg);

  const nextHoldings = [{ code: "2330", sh: 66, avg: 750 }];
  const edited = HoldingsManagement.writePortfolioStorageValue(
    h.storage, "hd", nextHoldings, h.portfolioWriteSnapshots.hd
  );
  assert.equal(edited.ok, true,
    "the local compare-before-write guard must accept the next edit after cloud data is applied");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), nextHoldings);
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "a local edit after loading cloud data must remain local until an explicit sync choice");
  assert.equal(h.writes.length, 0);
}


async function testCloudApplySnapshotRefreshFailureExplainsLocalState() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local, cloudByUid: { "google-user": cloud },
    initialUser: user, failSnapshotRefresh: true
  });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  await loadCloud.click();
  await h.ready();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), cloud.hd,
    "the storage apply is already complete when the in-memory snapshot refresh fails");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), cloud.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), cloud.tg);
  assert.match(h.message.textContent, /雲端資料已載入本機/);
  assert.match(h.message.textContent, /重新載入 App/);
  assert.doesNotMatch(h.message.textContent, /本機資料未變更|本機資料已回復/,
    "the error must not claim that local data was unchanged or rolled back after a completed write");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "the snapshot refresh failure must not write to Firestore");
  assert.equal(h.writes.length, 0);
}



async function testInitialCloudApplySnapshotRefreshFailureExplainsLocalState() {
  const local = { hd: [], wl: [], tg: {} };
  const cloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local, cloudByUid: { "google-user": cloud },
    initialUser: user, throwSnapshotRefresh: true
  });
  await h.ready();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), cloud.hd,
    "the first-login cloud payload is already written locally when snapshot refresh throws");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), cloud.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), cloud.tg);
  assert.match(h.message.textContent, /雲端資料已載入本機/);
  assert.match(h.message.textContent, /重新載入 App/);
  assert.match(h.message.textContent, /沒有寫入 Firestore/);
  assert.doesNotMatch(h.message.textContent, /本機資料未變更|本機資料已回復/,
    "automatic first-login load must not claim that already-applied local data was unchanged");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "a snapshot refresh exception must not write to Firestore");
  assert.equal(h.writes.length, 0);
}

async function testCloudApplyFailureRollsBackEarlierLocalKeys() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloudPayload },
    initialUser: user,
    failStorageKey: "wl"
  });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  await loadCloud.click();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "the first key written before quota failure must be rolled back");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl,
    "the key that failed must retain its original value");
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg);
  assert.deepEqual(h.cloud.get("google-user"), cloudPayload,
    "a local storage failure must never modify cloud data");
  assert.ok(h.storage.getItem("stockAppState.syncConflictBackup.v1"),
    "the safety snapshot must exist before attempting local replacement");
  assert.match(h.message.textContent, /本機資料已回復/);
}



async function testCloudApplyRollbackPreservesNewerCrossTabValue() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloudPayload = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const newerCrossTabHoldings = [{ code: "2330", sh: 77, avg: 730 }];
  let changedAnotherTab = false;
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloudPayload },
    initialUser: user,
    failStorageKey: "wl",
    onStorageWrite(key, value, storage) {
      if (key === "hd" && !changedAnotherTab) {
        changedAnotherTab = true;
        // Simulate another tab writing a newer value after this tab writes hd.
        storage.values.set("hd", JSON.stringify(newerCrossTabHoldings));
      }
    }
  });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  await loadCloud.click();
  await h.ready();

  assert.equal(changedAnotherTab, true);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), newerCrossTabHoldings,
    "rollback must not overwrite holdings another tab changed after the cloud apply began");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), local.wl,
    "the later failed key must retain its original value");
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg,
    "keys not reached before the failed write must remain unchanged");
  assert.deepEqual(h.cloud.get("google-user"), cloudPayload,
    "a local apply failure must never modify the cloud document");
  assert.ok(h.storage.getItem("stockAppState.syncConflictBackup.v1"),
    "the original local/cloud safety snapshot must exist before applying");
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "after detecting a cross-tab update the app must re-read and present a fresh conflict");
  assert.equal(h.writes.length, 0);
}

async function testAutomaticCloudRestoreRollsBackOnLocalStorageFailure() {
  const empty = { hd: [], wl: [], tg: {} };
  const cloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local: empty,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    failStorageKey: "wl"
  });
  await h.ready();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), empty.hd,
    "automatic startup restore must roll back a key written before a later key failed");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), empty.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), empty.tg);
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "a failed local restore must not change the remote document");
  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.local, empty);
  assert.deepEqual(backup.cloud, cloud,
    "the pre-restore local/cloud snapshots must remain available");
  assert.match(h.message.textContent, /本機資料已回復/);
}

async function testAutomaticCloudRestoreStopsWhenBackupCannotBeSaved() {
  const empty = { hd: [], wl: [], tg: {} };
  const cloud = {
    hd: [{ code: "2330", sh: 25, avg: 780 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local: empty,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    failStorageKey: "stockAppState.syncConflictBackup.v1"
  });
  await h.ready();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), empty.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), empty.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), empty.tg);
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.match(h.message.textContent, /無法備份本機快照；已取消套用/);
}


async function testKeepLocalRejectsLocalChangesAfterConflictComparison() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const newerLocal = {
    hd: [{ code: "2330", sh: 88, avg: 710 }],
    wl: ["2454"],
    tg: { "2330": { t: 1250, s: 1100 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2603"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  h.storage.setItem("hd", JSON.stringify(newerLocal.hd));
  h.storage.setItem("wl", JSON.stringify(newerLocal.wl));
  h.storage.setItem("tg", JSON.stringify(newerLocal.tg));

  await keepLocal.click();

  assert.equal(h.writes.length, 0,
    "an old conflict button must not write a local snapshot that changed after comparison");
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), newerLocal.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), newerLocal.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), newerLocal.tg);
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "the app must compare the latest local snapshot and show a fresh conflict");
}

async function testLoadCloudRejectsLocalChangesAfterConflictComparison() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const newerLocal = {
    hd: [{ code: "2330", sh: 66, avg: 740 }],
    wl: ["2881"],
    tg: { "2330": { t: 1220, s: 1080 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2603"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  const loadCloud = h.findButton(h.message, "載入雲端（先備份本機）");
  assert.ok(loadCloud);
  h.storage.setItem("hd", JSON.stringify(newerLocal.hd));
  h.storage.setItem("wl", JSON.stringify(newerLocal.wl));
  h.storage.setItem("tg", JSON.stringify(newerLocal.tg));

  await loadCloud.click();

  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), newerLocal.hd,
    "loading an old cloud comparison must not replace newer local holdings");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), newerLocal.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), newerLocal.tg);
  assert.match(h.message.textContent, /本機與雲端資料不同/);
}

async function testCrossTabStorageEventPausesOldSyncControls() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const newerLocal = {
    hd: [{ code: "2330", sh: 55, avg: 760 }],
    wl: ["2454"],
    tg: { "2330": { t: 1200, s: 1050 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2603"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  const staleAction = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(staleAction);
  h.storage.setItem("hd", JSON.stringify(newerLocal.hd));
  h.emitStorageEvent("hd");

  assert.match(h.message.textContent, /偵測到其他分頁修改本機持股/);
  assert.ok(h.findButton(h.authArea, "重新比較雲端資料"),
    "Google account controls must offer a fresh compare after a cross-tab local edit");

  await staleAction.click();
  assert.equal(h.writes.length, 0,
    "a previously rendered action must independently re-check the current local snapshot");
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), newerLocal.hd);
}


async function testLocalRestoreEventNeverCreatesFirstCloudBackupAutomatically() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  // Simulate a local backup restore after the cloud document has disappeared.
  // The restore event must pause sync and expose a manual action, not create
  // a replacement cloud document as a side effect of local data restoration.
  h.cloud.delete("google-user");
  const restoredHoldings = [{ code: "2330", sh: 25, avg: 850 }];
  h.storage.setItem("hd", JSON.stringify(restoredHoldings));
  h.emitLocalSyncDataChanged();
  await delay();

  assert.equal(h.writes.length, 0,
    "restoring local data must never create a first cloud backup automatically");
  assert.equal(h.cloud.has("google-user"), false,
    "the absent cloud document must remain absent until an explicit cloud action");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), restoredHoldings,
    "the restored local holdings must remain untouched");
  assert.match(h.message.textContent, /本機持股／自選／目標價已變更；雲端尚未更新/,
    "the app must clearly pause sync after a local restore");
  assert.ok(h.findButton(h.authArea, "重新比較雲端資料"),
    "the user must retain an explicit action to start cloud reconciliation");
}

async function testSameTabLocalEditsMarkCloudStaleAndRequireFreshComparison() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const updatedLocal = {
    hd: [{ code: "2330", sh: 25, avg: 850 }],
    wl: ["2454"],
    tg: { "2330": { t: 1150, s: 1000 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": local },
    initialUser: user
  });
  await h.ready();

  h.storage.setItem("hd", JSON.stringify(updatedLocal.hd));
  h.storage.setItem("wl", JSON.stringify(updatedLocal.wl));
  h.storage.setItem("tg", JSON.stringify(updatedLocal.tg));
  h.emitLocalSyncDataChanged();

  assert.match(h.message.textContent, /本機持股／自選／目標價已變更；雲端尚未更新/);
  const compare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(compare, "a same-tab local edit must leave a manual recompare action available");
  assert.equal(h.writes.length, 0,
    "same-tab edits must never trigger an automatic cloud upload");

  await compare.click();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "a fresh comparison must expose the difference rather than retaining a stale synced status");
  assert.deepEqual(h.cloud.get("google-user"), local,
    "recomparing must not overwrite the existing cloud snapshot");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), updatedLocal.hd,
    "the updated local holdings must remain untouched until the user explicitly chooses a side");
  assert.equal(h.writes.length, 0);
}

async function testPendingTransactionAbortsWhenLocalDataChanges() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const newerLocal = {
    hd: [{ code: "2330", sh: 77, avg: 725 }],
    wl: ["2603"],
    tg: { "2330": { t: 1280, s: 1120 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let h;
  h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    beforeTransaction() {
      // Simulate a second tab changing the local portfolio while this tab's
      // Firestore transaction is waiting to start.
      h.storage.setItem("hd", JSON.stringify(newerLocal.hd));
      h.storage.setItem("wl", JSON.stringify(newerLocal.wl));
      h.storage.setItem("tg", JSON.stringify(newerLocal.tg));
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.equal(h.writes.length, 0,
    "the transaction must re-check localStorage before writing a stale payload");
  assert.deepEqual(h.cloud.get("google-user"), cloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), newerLocal.hd);
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), newerLocal.wl);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), newerLocal.tg);
  assert.match(h.message.textContent, /本機與雲端資料不同/);
}


async function testOversizedPayloadIsRejectedBeforeAnyFirestoreTransaction() {
  const hugeMemo = "持股備註".repeat(190000);
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900, memo: hugeMemo }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: {},
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /本機同步資料超過雲端文件安全容量/);
  assert.equal(h.writes.length, 0,
    "an oversized payload must be rejected before a Firestore transaction can write");
  assert.equal(h.cloud.has("google-user"), false,
    "oversized local data must not create or partially replace a cloud document");
  const preserved = JSON.parse(h.storage.getItem("hd"));
  assert.equal(preserved[0].memo, hugeMemo,
    "the local oversized record must remain unchanged for manual backup/recovery");
}

async function testOversizedConflictChoicePreservesBothExistingCopies() {
  const hugeMemo = "跨裝置備註".repeat(145000);
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900, memo: hugeMemo }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": cloud }, initialUser: user });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal, "a normal local/cloud conflict must offer the explicit keep-local action");
  await keepLocal.click();

  assert.equal(h.writes.length, 0,
    "the keep-local conflict action must stop before Firestore writes for an oversized payload");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "the existing cloud copy must remain unchanged after the size guard blocks a write");
  assert.equal(JSON.parse(h.storage.getItem("hd"))[0].memo, hugeMemo,
    "the complete local record must remain unchanged");
  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.cloud, cloud,
    "the safety backup must retain the original cloud snapshot");
  assert.equal(backup.local.hd[0].memo, hugeMemo,
    "the safety backup must retain the full oversized local snapshot");
  assert.match(h.message.textContent, /同步資料超過雲端文件安全容量/);
}

async function testUnicodePayloadUnderGuardStillSyncs() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900, memo: "繁體中文備註".repeat(2000) }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: {}, initialUser: user });
  await h.ready();

  assert.equal(h.writes.length, 1,
    "a valid Unicode payload comfortably below the safety limit must still sync");
  assert.deepEqual(h.cloud.get("google-user"), local);
  assert.match(h.message.textContent, /已建立首次備份/);
}

async function testSyncRejectsSnapshotMarkedAsCachedOrPendingWrite() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  for (const metadata of [
    { fromCache: true, hasPendingWrites: false },
    { fromCache: false, hasPendingWrites: true }
  ]) {
    const h = makeHarness({
      local,
      cloudByUid: { "google-user": cloud },
      initialUser: user,
      serverReadMetadata: metadata
    });
    await h.ready();

    assert.match(h.message.textContent, /不是已確認的伺服器資料/,
      "sync must reject cached or unacknowledged Firestore snapshots");
    assert.equal(h.writes.length, 0,
      "a non-authoritative snapshot must never enable a cloud write");
    assert.deepEqual(h.cloud.get("google-user"), cloud,
      "a non-authoritative snapshot must never modify the cloud document");
    assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
      "a non-authoritative snapshot must never overwrite local holdings");
    assert.equal(h.findButton(h.message, "載入雲端（先備份本機）"), null,
      "a non-authoritative snapshot must not expose a destructive cloud-load action");
    assert.ok(h.reads.every(read => read.source === "server"),
      "the app must explicitly request server snapshots before validating their metadata");
  }
}

async function testSyncDecisionsUseServerNotStaleCachedFirestoreSnapshots() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cachedCloud = clone(local);
  const serverCloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": serverCloud },
    cachedCloudByUid: { "google-user": cachedCloud },
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "initial comparison must detect newer server data even when the local cache matches the portfolio");
  assert.ok(h.findButton(h.message, "載入雲端（先備份本機）"),
    "server-backed comparison must retain the explicit cloud-load choice");
  assert.deepEqual(h.reads, [{ uid: "google-user", source: "server" }],
    "the initial sync comparison must explicitly bypass Firestore's stale offline cache");

  await h.findButton(h.message, "載入雲端（先備份本機）").click();

  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), serverCloud.hd,
    "explicit cloud restore must apply the server's current portfolio, not the cached old copy");
  assert.deepEqual(JSON.parse(h.storage.getItem("wl")), serverCloud.wl);
  const backup = JSON.parse(h.storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(backup.local, local,
    "the local state replaced by the explicit restore must remain in the conflict backup");
  assert.deepEqual(backup.cloud, serverCloud,
    "the server-authoritative cloud copy must be included in the restore backup");
  assert.deepEqual(h.reads, [
    { uid: "google-user", source: "server" },
    { uid: "google-user", source: "server" }
  ], "both comparison and pre-restore refresh must bypass Firestore cache");
  assert.equal(h.writes.length, 0,
    "server-backed cloud restore remains read-only in Firestore");
}

async function testCommittedTransactionWithLostAcknowledgementIsVerifiedReadOnly() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let loseAcknowledgement = true;
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    afterTransaction() {
      if (!loseAcknowledgement) return;
      loseAcknowledgement = false;
      const error = new Error("simulated response lost after server commit");
      error.code = "unavailable";
      throw error;
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.equal(h.writes.length, 1,
    "the original compare-and-write transaction should be the only write attempt");
  assert.deepEqual(h.cloud.get("google-user"), local,
    "the server-committed payload must remain stored");
  assert.match(h.message.textContent, /重新讀取已確認本機與雲端一致/,
    "the app must verify a lost acknowledgement by reading the cloud document");
  assert.deepEqual(h.reads.at(-1), { uid: "google-user", source: "server" },
    "uncertain transaction outcome must be checked against a server-only snapshot");
  assert.doesNotMatch(h.message.textContent, /更新雲端失敗/,
    "the app must not misreport a committed transaction as definitely failed");
}

async function testAmbiguousWriteFailureKeepsBothCopiesAndOffersExplicitRetry() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let readCount = 0;
  let allowVerificationRead = false;
  const networkError = () => {
    const error = new Error("simulated network interruption");
    error.code = "unavailable";
    return error;
  };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    beforeRead() {
      readCount += 1;
      if (readCount > 1 && !allowVerificationRead) throw networkError();
    },
    beforeTransaction() {
      throw networkError();
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  await keepLocal.click();

  assert.equal(h.writes.length, 0,
    "a transaction rejected before commit must not write any cloud data");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "the existing cloud copy must remain unchanged while verification is offline");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "the local portfolio must remain unchanged after the failed attempt");
  assert.match(h.message.textContent, /無法確認雲端寫入結果/,
    "the app must distinguish an unknown result from a confirmed write failure");
  assert.ok(h.findButton(h.authArea, "重新比較雲端資料"),
    "the user must have an explicit retry/reconciliation action");

  allowVerificationRead = true;
  await h.findButton(h.authArea, "重新比較雲端資料").click();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "a successful explicit retry must refresh and show the still-existing conflict");
  assert.equal(h.writes.length, 0,
    "reconciliation must remain read-only when the cloud document already exists");
  assert.deepEqual(h.cloud.get("google-user"), cloud);
}

async function testOfflineAndOnlineEventsRequireExplicitRecomparison() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({ local, cloudByUid: { "google-user": local }, initialUser: user });
  await h.ready();

  h.emitOffline();
  assert.match(h.message.textContent, /網路已中斷/,
    "the offline event must visibly pause cloud operations");
  const offlineCompare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(offlineCompare);
  assert.equal(offlineCompare.disabled, true,
    "server-only comparison should be disabled while the browser is offline");

  h.emitOnline();
  assert.match(h.message.textContent, /網路已恢復；尚未執行同步/,
    "restoring connectivity must not silently resume synchronization");
  const onlineCompare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(onlineCompare);
  assert.equal(onlineCompare.disabled, false,
    "manual server comparison should become available again after connectivity returns");
  assert.equal(h.writes.length, 0,
    "online recovery must require an explicit comparison and never auto-write");
}

async function testOfflineInvalidatesPendingTransactionRetry() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: 950 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  let releaseTransaction;
  let transactionStarted;
  const started = new Promise(resolve => { transactionStarted = resolve; });
  const pausedTransaction = new Promise(resolve => { releaseTransaction = resolve; });
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user,
    beforeTransaction() {
      transactionStarted();
      return pausedTransaction;
    }
  });
  await h.ready();

  const keepLocal = h.findButton(h.message, "保留本機並更新雲端");
  assert.ok(keepLocal);
  const pendingWrite = keepLocal.click();
  await started;

  // A network loss invalidates the captured session generation before the
  // Firestore transaction callback can run or retry.
  h.emitOffline();
  releaseTransaction();
  await pendingWrite;

  assert.equal(h.writes.length, 0,
    "a transaction waiting during network loss must abort before writing");
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "offline invalidation must preserve the latest cloud snapshot");
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "offline invalidation must preserve local holdings");
  assert.match(h.message.textContent, /目前同步工作已失效/,
    "the offline state should explain that the in-flight operation was cancelled");

  h.emitOnline();
  assert.match(h.message.textContent, /網路已恢復；尚未執行同步/,
    "reconnecting must require a fresh user action");
  assert.equal(h.writes.length, 0,
    "reconnection must not resume the invalidated transaction");
  const recompare = h.findButton(h.authArea, "重新比較雲端資料");
  assert.ok(recompare);
  await recompare.click();
  assert.match(h.message.textContent, /本機與雲端資料不同/,
    "a manual comparison after reconnect must show the still-existing conflict");
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), cloud);
}

async function testFirebaseSyncRejectsUnsafeShareCounts() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const malformedCloud = {
    hd: [{ code: "2330", sh: Number.MAX_SAFE_INTEGER + 1, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": malformedCloud },
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /雲端資料格式不符/);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), malformedCloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("hd")), local.hd,
    "unsafe cloud share counts must not replace local holdings");
  assert.equal(h.findButton(h.message, "載入雲端（先備份本機）"), null);
}

async function testFirebaseSyncRejectsInvertedTargetAndStop() {
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const malformedCloud = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2317"],
    tg: { "2330": { t: 900, s: 1000 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": malformedCloud },
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /雲端資料格式不符/);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), malformedCloud);
  assert.deepEqual(JSON.parse(h.storage.getItem("tg")), local.tg,
    "a cloud target at or below its stop must not replace the local risk rules");
  assert.equal(h.findButton(h.message, "載入雲端（先備份本機）"), null);
}

async function testFirebaseSyncRejectsUnsafeLocalShareCounts() {
  const local = {
    hd: [{ code: "2330", sh: Number.MAX_SAFE_INTEGER + 1, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const cloud = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: 900 } }
  };
  const user = { uid: "google-user", isAnonymous: false };
  const h = makeHarness({
    local,
    cloudByUid: { "google-user": cloud },
    initialUser: user
  });
  await h.ready();

  assert.match(h.message.textContent, /本機持股／自選／目標價資料格式異常/);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.cloud.get("google-user"), cloud,
    "invalid local holdings must never be uploaded to the authenticated account");
  assert.equal(h.storage.getItem("hd"), JSON.stringify(local.hd),
    "invalid local data must remain untouched for recovery");
}

(async () => {
  await testGoogleAccountSwitchPopupClosedByUserPreservesOriginalSession();
  await testSyncStatusUsesAccessibleLiveRegionAndMobileControls();
  await testGoogleAccountSwitchCancellationAndPopupBlockedFailure();
  await testGoogleSignOutCancellationAndFailureAreSafe();
  await testGoogleAccountSwitchStopsWhenPreSwitchBackupFails();
  await testSwitchGoogleAccountBacksUpAndComparesExistingCloud();
  await testSwitchToEmptyGoogleAccountBacksUpBeforeFirstCloudWrite();
  await testConflictUiSummarizesBothCopiesAndCloudTimestamp();
  await testConflictUiExplainsMissingCloudTimestamp();
  await testExplicitGoogleSignOutPreservesLocalAndCloudData();
  await testConflictDoesNotSilentlyOverwrite();
  await testConflictBackupFailurePreventsCloudWrite();
  await testExplicitKeepLocalBacksUpBothSidesBeforeWrite();
  await testConcurrentCloudUpdateIsNeverOverwritten();
  await testExplicitLoadCloudBacksUpBeforeReplacingLocal();
  await testSimultaneousFirstCloudCreationBecomesConflict();
  await testLoadCloudRefreshesSnapshotBeforeReplacingLocal();
  await testLocalEditsRequireExplicitCloudComparison();
  await testStaleAccountReadCannotApplyAfterSwitch();
  await testPendingOldAccountWriteAbortsWhenSessionChanges();
  await testCrossTabAccountSwitchUsesTheNewUid();
  await testCrossTabSignOutDisablesOldAccountActions();
  await testAuthObserverFailurePausesSyncAndReconnectsWithoutDuplicateListeners();
  await testCommonAuthErrorsHaveDistinctChineseGuidance();
  await testAuthObserverErrorDuringStartupDoesNotActivateStaleUser();
  await testFirestoreUnavailableShowsChineseRecoveryGuidance();
  await testCommonFirestoreErrorsHaveDistinctChineseGuidance();
  await testLocalChangeReconciliationOutageShowsChineseErrorAndPreservesBothCopies();
  await testAuthObserverFailureAbortsPendingCloudTransaction();
  await testPendingGoogleLinkCannotReactivateAfterAuthObserverFailure();
  await testAnonymousStartupDoesNotUploadBeforeGoogleLink();
  await testSuccessfulGoogleLinkPreservesAnonymousUid();
  await testStaleGooglePopupResultCannotReactivateOldAccount();
  await testExistingGoogleAccountSwitchCreatesPreLoginBackup();
  await testMalformedLocalJsonFailsClosed();
  await testInvalidCloudNestedRecordsFailClosed();
  await testOversizedPayloadIsRejectedBeforeAnyFirestoreTransaction();
  await testOversizedConflictChoicePreservesBothExistingCopies();
  await testSyncRejectsSnapshotMarkedAsCachedOrPendingWrite();
  await testSyncDecisionsUseServerNotStaleCachedFirestoreSnapshots();
  await testCommittedTransactionWithLostAcknowledgementIsVerifiedReadOnly();
  await testAmbiguousWriteFailureKeepsBothCopiesAndOffersExplicitRetry();
  await testOfflineAndOnlineEventsRequireExplicitRecomparison();
  await testOfflineInvalidatesPendingTransactionRetry();
  await testUnicodePayloadUnderGuardStillSyncs();
  await testFirebaseSyncRejectsUnsafeShareCounts();
  await testFirebaseSyncRejectsInvertedTargetAndStop();
  await testFirebaseSyncRejectsUnsafeLocalShareCounts();
  await testCloudApplyRefreshesLocalWriteSnapshotForNextEdit();
  await testCloudApplySnapshotRefreshFailureExplainsLocalState();
  await testInitialCloudApplySnapshotRefreshFailureExplainsLocalState();
  await testCloudApplyFailureRollsBackEarlierLocalKeys();
  await testCloudApplyRollbackPreservesNewerCrossTabValue();
  await testAutomaticCloudRestoreRollsBackOnLocalStorageFailure();
  await testAutomaticCloudRestoreStopsWhenBackupCannotBeSaved();
  await testKeepLocalRejectsLocalChangesAfterConflictComparison();
  await testLoadCloudRejectsLocalChangesAfterConflictComparison();
  await testCrossTabStorageEventPausesOldSyncControls();
  await testLocalRestoreEventNeverCreatesFirstCloudBackupAutomatically();
  await testSameTabLocalEditsMarkCloudStaleAndRequireFreshComparison();
  await testPendingTransactionAbortsWhenLocalDataChanges();

  // Retain lightweight source guards for destructive operations and required flow.
  assert.doesNotMatch(source, /\.delete\s*\(/);
  assert.match(source, /auth\.setPersistence\(firebase\.auth\.Auth\.Persistence\.LOCAL\)/);
  assert.match(html, /stockAppState\.preGoogleLoginBackup\.v1/);

  console.log("PASS: Firebase sync behavior (accessible live status, mobile touch controls, popup blocked/closed/cancelled paths, Google account switch and backup-failure guards, sign-out cancel/failure/success, conflict summaries and cloud timestamps, offline-disabled comparison, Auth observer recovery, server-only reads, strict payload validation and atomic restore)");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
