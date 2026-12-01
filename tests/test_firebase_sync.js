const assert = require("node:assert/strict");
const fs = require("node:fs");
const sync = fs.readFileSync("firebase-sync.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");

assert.match(sync, /current\.linkWithPopup\(provider\)/);
assert.match(sync, /if \(ready\) \{\s*say\("Google 已連結成功/);
assert.match(sync, /credential-already-in-use/);
assert.match(sync, /auth\.signInWithCredential\(credential\)/);
assert.match(sync, /auth\.setPersistence\(firebase\.auth\.Auth\.Persistence\.LOCAL\)/);

const backupAt = sync.indexOf("if (!saveAccountSwitchBackup(current))");
const switchAt = sync.indexOf("auth.signInWithCredential(credential)");
assert.ok(backupAt >= 0 && switchAt > backupAt,
  "local account-switch backup must happen before Google account switch");
assert.match(sync, /function saveAccountSwitchBackup\(user\)/);
assert.match(sync, /function showConflict\(local, cloud\)/);
assert.match(sync, /保留本機並更新雲端/);
assert.match(sync, /載入雲端（先備份本機）/);
assert.match(sync, /先不要同步/);

const startBody = sync.slice(sync.indexOf("async function start()"), sync.indexOf("async function saveCloud()"));
assert.doesNotMatch(startBody, /signInAnonymously/);
assert.match(sync, /function waitForRestoredUser\(\)/);
assert.match(sync, /if \(!requestedAnonymousLogin\)/);

assert.doesNotMatch(sync, /\.delete\s*\(/);
assert.match(html, /preGoogleLoginBackup/);
assert.match(html, /stockAppState\.preGoogleLoginBackup\.v1/);

console.log("PASS: Google linking, account-switch backup, conflict choices, auth restore, and no-delete guards");
