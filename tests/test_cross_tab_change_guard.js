"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const listeners = new Map();
const children = [];
let confirmResult = false;
let reloads = 0;
function element(tag) {
  return {
    tagName: tag.toUpperCase(), textContent: "", style: {
      _cssText: "",
      set cssText(value) {
        this._cssText = value;
        const display = value.split(";").map(part => part.trim()).find(part => part.startsWith("display:"));
        if (display) this.display = display.slice("display:".length);
      },
      get cssText() { return this._cssText; }
    }, children: [], attributes: {},
    listeners: new Map(),
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.listeners.set(name, callback); },
    append(...items) { this.children.push(...items); },
    click() { const callback = this.listeners.get("click"); if (callback) callback(); }
  };
}
const document = {
  body: { appendChild(node) { children.push(node); } },
  createElement: element,
  addEventListener(name, callback) { listeners.set("document:" + name, callback); }
};
const window = {
  addEventListener(name, callback) { listeners.set(name, callback); },
  confirm() { return confirmResult; },
  location: { reload() { reloads += 1; } }
};
const source = fs.readFileSync(path.join(__dirname, "..", "cross-tab-change-guard.js"), "utf8");
vm.runInNewContext(source, { window, document, console });
assert.equal(children.length, 1);
const banner = children[0];
assert.equal(banner.style.display, "none");
assert.match(banner.children[1].style.cssText, /min-height:44px/,
  "the cross-tab reload control must be easy to tap on a phone");
listeners.get("storage")({ key: "unrelated-setting", newValue: "x" });
assert.equal(banner.style.display, "none", "unrelated keys must not interrupt the app");
listeners.get("storage")({ key: "hd", newValue: "[]" });
assert.equal(banner.style.display, "block");
assert.match(banner.children[0].textContent, /持股/);
banner.children[1].click();
assert.equal(reloads, 0, "declining reload must preserve the current page");
confirmResult = true;
banner.children[1].click();
assert.equal(reloads, 1, "reload requires explicit confirmation");
listeners.get("storage")({ key: null, newValue: null });
assert.match(banner.children[0].textContent, /網站儲存資料/,
  "localStorage.clear must also be detected");
console.log("PASS: cross-tab data-change warning, unrelated-key filtering, explicit reload confirmation, and storage clear");
