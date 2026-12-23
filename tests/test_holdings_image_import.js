"use strict";
const assert = require("node:assert/strict");
const HoldingsImageImport = require("../holdings-image-import.js");
const { normalizeOcrText, parseOcrHoldings } = HoldingsImageImport;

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

const prefixTotals = parseOcrHoldings(
  "帳戶市值 100,000 2330 台積電 100 900.5",
  stocks
);
assert.deepEqual(prefixTotals.rows.map(row => [row.code, row.shares, row.average]), [
  ["2330", 100, 900.5]
], "account totals before the stock code must never be mistaken for the holding's share count or average price");

const bad = parseOcrHoldings("2330 台積電 0 0\n2317 鴻海 200", stocks);
assert.equal(bad.rows.length, 0);
assert.equal(bad.skipped.length, 2);

const malformedGrouping = parseOcrHoldings("2330 台積電 1,2 900.5", stocks);
assert.equal(malformedGrouping.rows.length, 0,
  "malformed comma grouping must not be converted into a guessed quantity");
assert.equal(malformedGrouping.skipped.length, 1);
assert.match(malformedGrouping.skipped[0].reason, /股數/);


const recognitionGuard = HoldingsImageImport.createRecognitionGuard();
const oldImageRecognition = recognitionGuard.begin();
assert.equal(recognitionGuard.isCurrent(oldImageRecognition), true);
recognitionGuard.invalidate();
assert.equal(recognitionGuard.isCurrent(oldImageRecognition), false,
  "selecting another image must invalidate an in-flight OCR result");
const newImageRecognition = recognitionGuard.begin();
assert.equal(recognitionGuard.isCurrent(newImageRecognition), true,
  "the newly selected image may start a fresh recognition run");
const editedTextRecognition = recognitionGuard.begin();
assert.equal(recognitionGuard.isCurrent(newImageRecognition), false,
  "a later OCR attempt invalidates any earlier recognition");
recognitionGuard.invalidate();
assert.equal(recognitionGuard.isCurrent(editedTextRecognition), false,
  "editing OCR text or requesting a fresh parse must invalidate pending recognition");

const html = require("node:fs").readFileSync("index.html", "utf8");
for (const marker of [
  "const hiOcrGuard=HoldingsImageImport.createRecognitionGuard()",
  "hiOcrGuard.invalidate()",
  "hiOcrGuard.isCurrent(recognitionToken)",
  "const recognitionToken=hiOcrGuard.begin()",
  "辨識文字已修改；舊解析結果已清除"
]) {
  assert.ok(html.includes(marker), "OCR UI must include stale-result protection: " + marker);
}
assert.match(html, /const result=await worker\.recognize\(file\);\s*if\(!hiOcrGuard\.isCurrent\(recognitionToken\)\)return;\s*\$\('hiText'\)\.value=/,
  "a stale image recognition result must never overwrite the current OCR text");

console.log("PASS: image OCR parsing, invalid rows, stale-image race protection, and edited-text invalidation");
