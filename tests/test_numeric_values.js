"use strict";
const assert = require("node:assert/strict");
const Numbers = require("../numeric-values.js");

assert.equal(Numbers.parse(0), 0);
assert.equal(Numbers.parse(-12.5), -12.5);
assert.equal(Numbers.parse(" 1,234.56 "), 1234.56);
assert.equal(Numbers.parse("-.25"), -0.25);
assert.equal(Numbers.parse("1.2e3"), 1200);

for (const value of [
  null, undefined, true, false, {}, [], [1], "", "   ",
  "123abc", "Infinity", "-Infinity", "NaN", "1e309", "0x10", "N/A", "----",
  "1,2", "1,23", "--1"
]) {
  assert.equal(Numbers.parse(value), null, `must reject ${String(value)}`);
}
assert.equal(Numbers.isFinite("1,000"), true);
assert.equal(Numbers.isFinite(true), false);
console.log("PASS: strict numeric parsing rejects coercion, partial strings, malformed grouping, and non-finite values");
