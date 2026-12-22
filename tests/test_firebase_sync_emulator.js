"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const firebaseSdk = require("firebase/compat/app");
require("firebase/compat/auth");
require("firebase/compat/firestore");

const PROJECT_ID = "demo-taiwan-stock-sync";
const source = fs.readFileSync("firebase-sync.js", "utf8");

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
}

const clone = value => JSON.parse(JSON.stringify(value));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function findButton(root, label) {
  const stack = [...root.children];
  while (stack.length) {
    const item = stack.shift();
    if (item.tagName === "button" && item.textContent === label) return item;
    stack.push(...(item.children || []));
  }
  return null;
}

async function main() {
  const watchdog = setTimeout(() => {
    console.error("FAIL: Firebase sync Emulator test exceeded 90 seconds.");
    process.exit(1);
  }, 90000);
  const app = firebaseSdk.initializeApp({
    apiKey: "demo-api-key",
    authDomain: "localhost",
    projectId: PROJECT_ID
  }, "firebase-sync-app-integration");
  const realAuth = app.auth();
  realAuth.useEmulator("http://127.0.0.1:9099");
  const db = app.firestore();
  db.useEmulator("127.0.0.1", 8080);

  const credential = await realAuth.createUserWithEmailAndPassword(
    "firebase-sync-app-integration@example.test",
    "integration-test-password"
  );
  const user = credential.user;
  assert.ok(user.uid, "Auth emulator must create a real test user");

  const cloudA = {
    hd: [{ code: "2330", sh: 20, avg: 800 }],
    wl: ["2454"],
    tg: { "2330": { t: 1100, s: null } }
  };
  const local = {
    hd: [{ code: "2330", sh: 10, avg: 900 }],
    wl: ["2317"],
    tg: { "2330": { t: 1000, s: null } }
  };
  const cloudB = {
    hd: [{ code: "2330", sh: 35, avg: 750 }],
    wl: ["2603"],
    tg: { "2330": { t: 1200, s: null } }
  };
  const cloudC = {
    hd: [{ code: "2330", sh: 40, avg: 720 }],
    wl: ["2881"],
    tg: { "2330": { t: 1250, s: null } }
  };

  const ref = db.collection("users").doc(user.uid)
    .collection("private").doc("appData");
  await ref.set({
    payload: cloudA,
    updatedAt: firebaseSdk.firestore.FieldValue.serverTimestamp()
  });

  // Keep the real Auth Emulator identity and real Firestore SDK/transactions,
  // while adapting only the auth-state callback to the browser app's VM.
  let activeAuthUser = realAuth.currentUser;
  const authStateListeners = new Set();
  const fakeAuth = {
    get currentUser() {
      return activeAuthUser;
    },
    async setPersistence(value) {
      assert.equal(value, "local");
    },
    onAuthStateChanged(callback) {
      authStateListeners.add(callback);
      queueMicrotask(() => callback(activeAuthUser));
      return () => authStateListeners.delete(callback);
    },
    async signOut() {
      console.log("CHECK: Firebase Auth Emulator signOut started");
      await realAuth.signOut();
      console.log("CHECK: Firebase Auth Emulator signOut resolved");
      activeAuthUser = realAuth.currentUser;
      for (const callback of authStateListeners) {
        queueMicrotask(() => callback(activeAuthUser));
      }
    }
  };
  const appFacade = { auth: () => fakeAuth, firestore: () => db };
  function GoogleAuthProvider() {}
  const firebaseFacade = {
    apps: [appFacade],
    app: () => appFacade,
    auth: {
      Auth: { Persistence: { LOCAL: "local" } },
      GoogleAuthProvider
    },
    firestore: {
      FieldValue: firebaseSdk.firestore.FieldValue
    }
  };

  const header = new FakeElement("header");
  const storage = new FakeStorage({
    hd: JSON.stringify(local.hd),
    wl: JSON.stringify(local.wl),
    tg: JSON.stringify(local.tg)
  });
  const document = {
    querySelector(selector) {
      assert.equal(selector, "header");
      return header;
    },
    createElement(tag) { return new FakeElement(tag); }
  };
  const context = vm.createContext({
    window: { firebaseConfig: { projectId: PROJECT_ID }, firebase: firebaseFacade },
    firebase: firebaseFacade,
    document,
    localStorage: storage,
    confirm: () => true,
    console: { error() {}, log() {} },
    queueMicrotask,
    Promise,
    JSON,
    Date
  });

  vm.runInContext(source, context, { filename: "firebase-sync.js" });
  const statusBox = header.children[0];
  const message = statusBox.children[0];
  await delay(100);

  assert.match(message.textContent, /本機與雲端資料不同/,
    "the actual app must detect the seeded local/cloud conflict");
  assert.deepEqual((await ref.get()).data().payload, cloudA,
    "startup comparison must not write either copy");

  // A second device changes Firestore after the app displayed cloudA.
  await ref.set({
    payload: cloudB,
    updatedAt: firebaseSdk.firestore.FieldValue.serverTimestamp()
  });
  const keepLocal = findButton(message, "保留本機並更新雲端");
  assert.ok(keepLocal, "the actual app must render the explicit keep-local action");
  await keepLocal.click();

  assert.deepEqual((await ref.get()).data().payload, cloudB,
    "the actual app transaction must not overwrite a newer cloud version");
  assert.match(message.textContent, /本機與雲端資料不同/,
    "the actual app must refresh and show the latest conflict");
  const conflictBackup = JSON.parse(storage.getItem("stockAppState.syncConflictBackup.v1"));
  assert.deepEqual(conflictBackup.local, local);
  assert.deepEqual(conflictBackup.cloud, cloudA);

  // The load-cloud action must also refuse to apply a snapshot that changed
  // after the conflict UI was rendered.
  await ref.set({
    payload: cloudC,
    updatedAt: firebaseSdk.firestore.FieldValue.serverTimestamp()
  });
  const staleLoad = findButton(message, "載入雲端（先備份本機）");
  assert.ok(staleLoad);
  await staleLoad.click();
  assert.deepEqual(JSON.parse(storage.getItem("hd")), local.hd,
    "stale cloud data must not replace local holdings");
  assert.deepEqual((await ref.get()).data().payload, cloudC,
    "the app must leave the newest cloud data untouched");
  assert.match(message.textContent, /本機與雲端資料不同/,
    "the app must refresh the conflict after rejecting a stale load");

  // With a fresh comparison, the user's explicit load-cloud choice is allowed.
  const loadLatest = findButton(message, "載入雲端（先備份本機）");
  assert.ok(loadLatest);
  await loadLatest.click();
  assert.deepEqual(JSON.parse(storage.getItem("hd")), cloudC.hd);
  assert.deepEqual(JSON.parse(storage.getItem("wl")), cloudC.wl);
  assert.deepEqual(JSON.parse(storage.getItem("tg")), cloudC.tg);
  assert.deepEqual((await ref.get()).data().payload, cloudC,
    "loading cloud must never write to or alter the cloud document");

  // A default Firestore get may fall back to a cached snapshot while offline.
  // The app's sync decisions must require a server-only read and leave local
  // data untouched when the server cannot be reached.
  const recompareBeforeOffline = findButton(statusBox.children[1], "重新比較雲端資料");
  assert.ok(recompareBeforeOffline, "the authenticated session must expose explicit re-comparison");
  await db.disableNetwork();
  try {
    await recompareBeforeOffline.click();
    await delay(100);
    assert.match(message.textContent, /讀取雲端失敗/,
      "an offline server-only comparison must fail instead of trusting Firestore's cached copy");
    assert.deepEqual(JSON.parse(storage.getItem("hd")), cloudC.hd,
      "offline re-comparison must not replace local holdings with cached data");
    assert.deepEqual(JSON.parse(storage.getItem("wl")), cloudC.wl,
      "offline re-comparison must preserve the local watchlist");
    assert.deepEqual(JSON.parse(storage.getItem("tg")), cloudC.tg,
      "offline re-comparison must preserve local target/stop rules");
  } finally {
    await db.enableNetwork();
  }

  await findButton(statusBox.children[1], "重新比較雲端資料").click();
  await delay(100);
  assert.match(message.textContent, /資料一致/,
    "a server-only comparison should recover after network connectivity returns");
  assert.deepEqual(JSON.parse(storage.getItem("hd")), cloudC.hd,
    "successful online re-comparison must retain the already-restored portfolio");

  // Exercise the actual app's in-product sign-out against the Firebase Auth
  // Emulator, and verify it leaves both local data and the Firestore document.
  const signOut = findButton(statusBox.children[1], "登出 Google 帳號（保留本機資料）");
  assert.ok(signOut, "the authenticated real-emulator user must see the sign-out control");
  const localBeforeSignOut = {
    hd: JSON.parse(storage.getItem("hd")),
    wl: JSON.parse(storage.getItem("wl")),
    tg: JSON.parse(storage.getItem("tg"))
  };
  const cloudBeforeSignOut = (await ref.get()).data().payload;
  console.log("CHECK: clicking in-app Firebase signOut control");
  await Promise.race([
    signOut.click(),
    delay(15000).then(() => { throw new Error("Timed out waiting for in-app Firebase sign-out after 15 seconds"); })
  ]);
  console.log("CHECK: in-app Firebase signOut control returned");
  await delay(100);
  assert.equal(realAuth.currentUser, null,
    "the app's sign-out control must sign out the actual Firebase Auth Emulator user");
  assert.match(message.textContent, /已登出 Google 帳號/);
  assert.ok(findButton(statusBox.children[1], "重新連線"),
    "the signed-out app must replace old-account actions with reconnect");
  assert.equal(findButton(statusBox.children[1], "重新比較雲端資料"), null,
    "the signed-out app must not retain an old-account comparison action");
  assert.deepEqual({
    hd: JSON.parse(storage.getItem("hd")),
    wl: JSON.parse(storage.getItem("wl")),
    tg: JSON.parse(storage.getItem("tg"))
  }, localBeforeSignOut, "sign-out must preserve the local portfolio and settings");
  assert.deepEqual((await ref.get()).data().payload, cloudBeforeSignOut,
    "sign-out must not delete or alter the Firestore account document");

  // A newly created anonymous session must not upload pre-existing local
  // holdings to Firestore before the user explicitly links a Google account.
  await realAuth.signOut();
  const anonymousCredential = await realAuth.signInAnonymously();
  const anonymousUser = anonymousCredential.user;
  assert.equal(anonymousUser.isAnonymous, true);
  const anonymousRef = db.collection("users").doc(anonymousUser.uid)
    .collection("private").doc("appData");
  const anonymousHeader = new FakeElement("header");
  const anonymousStorage = new FakeStorage({
    hd: JSON.stringify([{ code: "2330", sh: 12, avg: 880 }]),
    wl: JSON.stringify(["2317"]),
    tg: JSON.stringify({ "2330": { t: 1050, s: null } })
  });
  const anonymousFakeAuth = {
    currentUser: anonymousUser,
    async setPersistence(value) { assert.equal(value, "local"); },
    onAuthStateChanged(callback) {
      queueMicrotask(() => callback(anonymousUser));
      return () => {};
    }
  };
  const anonymousAppFacade = {
    auth: () => anonymousFakeAuth,
    firestore: () => db
  };
  const anonymousFirebaseFacade = {
    apps: [anonymousAppFacade],
    app: () => anonymousAppFacade,
    auth: {
      Auth: { Persistence: { LOCAL: "local" } },
      GoogleAuthProvider
    },
    firestore: { FieldValue: firebaseSdk.firestore.FieldValue }
  };
  const anonymousDocument = {
    querySelector(selector) {
      assert.equal(selector, "header");
      return anonymousHeader;
    },
    createElement(tag) { return new FakeElement(tag); }
  };
  const anonymousContext = vm.createContext({
    window: { firebaseConfig: { projectId: PROJECT_ID }, firebase: anonymousFirebaseFacade },
    firebase: anonymousFirebaseFacade,
    document: anonymousDocument,
    localStorage: anonymousStorage,
    confirm: () => true,
    console: { error() {}, log() {} },
    queueMicrotask,
    Promise,
    JSON,
    Date
  });
  vm.runInContext(source, anonymousContext, { filename: "firebase-sync-anonymous.js" });
  const anonymousMessage = anonymousHeader.children[0].children[0];
  await delay(100);
  assert.match(anonymousMessage.textContent, /匿名帳號尚無雲端備份/);
  assert.equal((await anonymousRef.get()).exists, false,
    "anonymous startup must not create appData or upload local holdings before Google linking");

  await realAuth.signOut();
  await app.delete();
  clearTimeout(watchdog);
  console.log("PASS: actual firebase-sync.js + Firebase Auth/Firestore Emulator (server-only reads, offline cache rejection, conflict UI, stale-write protection, explicit cloud choices, real Auth sign-out preserving local and cloud data, no anonymous auto-upload)");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
