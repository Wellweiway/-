"use strict";
const assert = require("node:assert/strict");
const { normalizeOcrText, parseOcrHoldings } = require("../holdings-image-import.js");

assert.equal(normalizeOcrText("２３３０　台積電，１,０００股，1,450．50"), "2330　台積電,1,000股,1,450.50");

const stocks = {
  "2330": { name: "台積電" },
  "2317": { name: "鴻海" },
  "0050": { name: "元大台灣50" }
};
const parsed = parseOcrHoldings(
  "2330 台積電 1,000 1,450.50 1,500.00\n2317 鴻海 200 185.25\n這是標題文字\n0050 元大台灣50 3,000 188.00",
  stocks
);
assert.equal(parsed.rows.length, 3);
assert.deepEqual(parsed.rows.map(x => [x.code, x.shares, x.average]), [
  ["2330", 1000, 1450.5],
  ["2317", 200, 185.25],
  ["0050", 3000, 188]
]);
assert.equal(parsed.skipped.length, 1);
assert.match(parsed.skipped[0].reason, /找不到/);

const fullWidth = parseOcrHoldings("２３３０ 台積電 １,０００ １,４５０．５０", stocks);
assert.equal(fullWidth.rows.length, 1);
assert.equal(fullWidth.rows[0].average, 1450.5);

const bad = parseOcrHoldings("2330 台積電 0 0\n2317 鴻海 200", stocks);
assert.equal(bad.rows.length, 0);
assert.equal(bad.skipped.length, 2);

console.log("PASS: image OCR holdings text parsing, full-width digits, unknown rows, and invalid values");
