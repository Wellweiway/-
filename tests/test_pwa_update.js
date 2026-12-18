"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const documentListeners = new Map();
const windowListeners = new Map();
const serviceWorkerListeners = new Map();
const bodyChildren = [];
let confirmResult = false;
let reloadCount = 0;
let updateChecks = 0;
let postedMessages = [];

function element(tag) {
  return {
    tagName: tag.toUpperCase(),
    style: {
      _cssText: "",
      set cssText(value) {
        this._cssText = value;
        if (value.split(";").some(part => part.trim() === "display:none")) this.display = "none";
      },
      get cssText() { return this._cssText; }
    },
    attributes: {},
    children: [],
    listeners: new Map(),
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.listeners.set(name, callback); },
    append(...items) { this.children.push(...items); },
    click() { const callback = this.listeners.get("click"); if (callback) callback(); }
  };
}

const document = {
  body: { appendChild(node) { bodyChildren.push(node); } },
  visibilityState: "visible",
  createElement: element,
  addEventListener(name, callback) { documentListeners.set(name, callback); }
};
const waitingWorker = {
  postMessage(message) { postedMessages.push(message); }
};
const registrationListeners = new Map();
const installingListeners = new Map();
const installingWorker = {
  state: "installing",
  addEventListener(name, callback) { installingListeners.set(name, callback); }
};
const registration = {
  waiting: null,
  installing: installingWorker,
  addEventListener(name, callback) { registrationListeners.set(name, callback); },
  async update() { updateChecks += 1; }
};
const navigator = {
  onLine: true,
  serviceWorker: {
    controller: {},
    addEventListener(name, callback) { serviceWorkerListeners.set(name, callback); },
    async register(url, options) {
      assert.equal(url, "./sw.js");
      assert.equal(options.scope, "./");
      return registration;
    }
  }
};
const window = {
  confirm() { return confirmResult; },
  location: { reload() { reloadCount += 1; } },
  addEventListener(name, callback) { windowListeners.set(name, callback); }
};
const location = { protocol: "https:", hostname: "app.example.test" };
const source = fs.readFileSync(path.join(__dirname, "..", "pwa-update.js"), "utf8");
vm.runInNewContext(source, { navigator, location, document, window, console }, {
  filename: "pwa-update.js"
});

assert.equal(bodyChildren.length, 0, "the banner should wait until DOMContentLoaded");
documentListeners.get("DOMContentLoaded")();
assert.equal(bodyChildren.length, 1);
const banner = bodyChildren[0];
assert.equal(banner.style.display, "none");

(async () => {
  await windowListeners.get("load")();
  assert.equal(banner.style.display, "none",
    "an installing worker must not prompt before installation finishes");
  registrationListeners.get("updatefound")();
  installingWorker.state = "installed";
  registration.waiting = waitingWorker;
  installingListeners.get("statechange")();
  assert.equal(banner.style.display, "block",
    "an already-installing worker should show the prompt after installation completes");
  const updateButton = banner.children[1];

  confirmResult = false;
  updateButton.click();
  assert.equal(postedMessages.length, 0,
    "cancelling the confirmation must not activate the new worker");
  assert.equal(reloadCount, 0);

  confirmResult = true;
  updateButton.click();
  assert.equal(postedMessages.length, 1);
  assert.equal(postedMessages[0].type, "SKIP_WAITING",
    "only explicit confirmation should ask the worker to activate");
  assert.equal(reloadCount, 0,
    "the page must wait for controllerchange before reloading");

  serviceWorkerListeners.get("controllerchange")();
  serviceWorkerListeners.get("controllerchange")();
  assert.equal(reloadCount, 1,
    "the initiating page should reload exactly once after the new worker takes control");

  documentListeners.get("visibilitychange")();
  assert.equal(updateChecks, 1,
    "returning to the foreground should check for an available worker update");

  console.log("PASS: PWA update prompt, explicit confirmation, controller handoff, one-time reload, and foreground update check");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
