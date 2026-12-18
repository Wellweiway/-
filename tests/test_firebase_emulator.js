"use strict";

const assert = require("node:assert/strict");
const firebase = require("firebase/compat/app");
require("firebase/compat/auth");
require("firebase/compat/firestore");

const PROJECT_ID = "demo-taiwan-stock-sync";
const LOCAL = {
  hd: [{ code: "2330", sh: 10, avg: 900 }],
  wl: ["2317"],
  tg: { "2330": { t: 1000, s: null } }
};
const NEWER = {
  hd: [{ code: "2330", sh: 35, avg: 750 }],
  wl: ["2603"],
  tg: { "2330": { t: 1200, s: null } }
};

function samePayload(a, b) {
  return JSON.stringify({
    hd: a.hd,
    wl: a.wl,
    tg: Object.fromEntries(Object.keys(a.tg).sort().map(key => [key, a.tg[key]]))
  }) === JSON.stringify({
    hd: b.hd,
    wl: b.wl,
    tg: Object.fromEntries(Object.keys(b.tg).sort().map(key => [key, b.tg[key]]))
  });
}

async function main() {
  const app = firebase.initializeApp({
    apiKey: "demo-api-key",
    authDomain: "localhost",
    projectId: PROJECT_ID
  }, "firebase-sync-emulator-test");
  const auth = app.auth();
  auth.useEmulator("http://127.0.0.1:9099");
  const db = app.firestore();
  db.useEmulator("127.0.0.1", 8080);

  const credential = await auth.signInAnonymously();
  assert.ok(credential.user.uid, "Auth emulator must issue a test UID");
  const ref = db.collection("users").doc(credential.user.uid)
    .collection("private").doc("appData");

  async function guardedWrite(payload, expected, expectedExists, afterFirstRead) {
    let injected = false;
    return db.runTransaction(async transaction => {
      const snapshot = await transaction.get(ref);
      const exists = !!snapshot.exists;
      const current = exists ? snapshot.data().payload : null;
      if (afterFirstRead && !injected) {
        injected = true;
        await afterFirstRead();
      }
      if (exists !== expectedExists ||
          (exists && (!current || !samePayload(current, expected)))) {
        const error = new Error("cloud version changed");
        error.code = "sync/cloud-changed";
        throw error;
      }
      transaction.set(ref, {
        payload,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });
  }

  // First-device creation must work when the document is still absent.
  await guardedWrite(LOCAL, null, false);
  let snapshot = await ref.get();
  assert.equal(snapshot.exists, true);
  assert.deepEqual(snapshot.data().payload, LOCAL);

  // A second device updates after the first transaction reads its snapshot.
  // Firestore must retry the transaction; the retry must see NEWER and abort.
  let conflictSeen = false;
  try {
    await guardedWrite(
      { hd: [{ code: "2330", sh: 99, avg: 700 }], wl: [], tg: {} },
      LOCAL,
      true,
      async () => {
        await ref.set({
          payload: NEWER,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      }
    );
  } catch (error) {
    conflictSeen = error.code === "sync/cloud-changed";
    if (!conflictSeen) throw error;
  }
  assert.equal(conflictSeen, true,
    "transaction retry must detect a cloud update made after its initial read");
  snapshot = await ref.get();
  assert.deepEqual(snapshot.data().payload, NEWER,
    "stale local data must not overwrite the newer cloud version");

  // A stale snapshot must also be rejected before applying cloud data locally.
  const comparedSnapshot = LOCAL;
  const latestSnapshot = (await ref.get()).data().payload;
  assert.equal(samePayload(latestSnapshot, comparedSnapshot), false,
    "a second read must reveal that the cloud snapshot is stale");

  // The owner may only use the appData document; malformed writes and client
  // deletion of the cloud backup must be rejected by Firestore rules.
  const unexpectedRef = db.collection("users").doc(credential.user.uid)
    .collection("private").doc("unexpectedDocument");
  await assert.rejects(() => unexpectedRef.get(), /permission|PERMISSION_DENIED/i,
    "an owner must not be able to read arbitrary private documents");
  await assert.rejects(() => ref.set({
    payload: { hd: "not-a-list", wl: [], tg: {} },
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject malformed appData payload structure");
  await assert.rejects(() => ref.set({
    payload: NEWER,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    extraField: "not-allowed"
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject unrecognized top-level fields");

  await assert.rejects(() => ref.set({
    payload: { ...NEWER, unrecognized: "not-allowed" },
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject unrecognized fields inside the payload");

  const tooManyHoldings = Array.from({ length: 5001 }, () => ({
    code: "2330", sh: 1, avg: 1
  }));
  await assert.rejects(() => ref.set({
    payload: { hd: tooManyHoldings, wl: [], tg: {} },
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject more than 5,000 holdings");

  const tooManyWatchlistItems = Array.from({ length: 5001 }, () => "2330");
  await assert.rejects(() => ref.set({
    payload: { hd: [], wl: tooManyWatchlistItems, tg: {} },
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject more than 5,000 watchlist entries");

  const tooManyTargets = Object.fromEntries(
    Array.from({ length: 5001 }, (_, index) => ["stock" + index, { t: 2, s: 1 }])
  );
  await assert.rejects(() => ref.set({
    payload: { hd: [], wl: [], tg: tooManyTargets },
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject more than 5,000 target/stop entries");
  await assert.rejects(() => ref.set({
    payload: NEWER,
    updatedAt: new Date()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must require a server-generated update timestamp");

  // Failed writes must not disturb the only valid cloud backup.
  snapshot = await ref.get();
  assert.deepEqual(snapshot.data().payload, NEWER,
    "every rejected malformed / oversized write must preserve the existing cloud backup");
  await assert.rejects(() => unexpectedRef.set({
    payload: LOCAL,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "Firestore rules must reject creation of unrecognized private documents");
  await assert.rejects(() => ref.delete(), /permission|PERMISSION_DENIED/i,
    "client-side deletion of the user's cloud backup must be denied");
  snapshot = await ref.get();
  assert.equal(snapshot.exists, true, "a denied delete must leave the cloud backup present");
  assert.deepEqual(snapshot.data().payload, NEWER);

  // A user may only read/write their own private document under emulator rules.
  await auth.signOut();
  const otherUser = await auth.signInAnonymously();
  const otherRef = db.collection("users").doc(credential.user.uid)
    .collection("private").doc("appData");
  await assert.rejects(() => otherRef.get(), /permission|PERMISSION_DENIED/i);
  await assert.rejects(() => otherRef.set({
    payload: LOCAL,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "a different UID must not write into another user's appData document");

  await auth.signOut();
  await assert.rejects(() => ref.get({ source: "server" }), /permission|PERMISSION_DENIED/i,
    "an unauthenticated client must not read the user's cloud backup from the server");
  await assert.rejects(() => ref.set({
    payload: LOCAL,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  }), /permission|PERMISSION_DENIED/i,
  "an unauthenticated client must not create or modify a cloud backup");
  snapshot = await ref.get({ source: "server" }).catch(() => null);
  assert.equal(snapshot, null,
    "a signed-out client must not recover access through a cached auth identity");
  await app.delete();
  console.log("PASS: Firebase Auth + Firestore Emulator (first create, concurrent update abort, schema and 5,000-entry limits, unauthenticated / per-user access rules)");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
