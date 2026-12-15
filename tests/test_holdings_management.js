"use strict";
const assert = require("node:assert/strict");
const { updateHolding, removeHolding } = require("../holdings-management.js");

const original = [
  { code: "2330", sh: 100, avg: 900, note: "keep" },
  { code: "0050", sh: 1000, avg: 150 }
];
const changed = updateHolding(original, 0, "200", "950.5");
assert.equal(changed.ok, true);
assert.deepEqual(changed.holdings[0], { code: "2330", sh: 200, avg: 950.5, note: "keep" });
assert.deepEqual(changed.holdings[1], original[1]);
assert.deepEqual(original[0], { code: "2330", sh: 100, avg: 900, note: "keep" });

for (const [index, shares, average, reason] of [
  [3, 10, 100, /找不到/],
  [0, 0, 100, /股數/],
  [0, 1.5, 100, /股數/],
  [0, 10, 0, /均價/],
  [0, 10, "abc", /均價/]
]) {
  const result = updateHolding(original, index, shares, average);
  assert.equal(result.ok, false);
  assert.match(result.reason, reason);
}
assert.equal(updateHolding(null, 0, 1, 1).ok, false);

const removed = removeHolding(original, 0);
assert.equal(removed.ok, true);
assert.deepEqual(removed.holdings, [original[1]]);
assert.equal(original.length, 2);
assert.equal(removeHolding(original, 9).ok, false);
assert.equal(removeHolding(null, 0).ok, false);
console.log("PASS: edit/delete holdings, validation, immutable updates, and invalid indexes");
