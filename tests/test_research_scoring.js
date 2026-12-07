"use strict";
const assert = require("node:assert/strict");
const { isComplete, score } = require("../research-scoring");

const complete = { pe: 10, pb: 1, eps: 2, ry: 15, dy: 3, vol: 1000000 };
assert.equal(isComplete(complete), true);
assert.equal(score(complete).have, 6);
assert.equal(score(complete).t, 72.5);

assert.equal(isComplete({ ...complete, dy: null }), false, "missing dividend yield must exclude a stock");
assert.equal(isComplete({ ...complete, vol: undefined }), false, "missing volume must exclude a stock");
assert.equal(isComplete({ ...complete, pe: 0 }), false, "non-positive PE is not a comparable valuation input");
assert.equal(isComplete({ ...complete, pb: -1 }), false, "negative PB is not a comparable valuation input");
assert.equal(isComplete({ ...complete, eps: 0 }), false, "non-positive EPS is not eligible");
assert.equal(isComplete({ ...complete, ry: "" }), false, "blank revenue growth is missing data");

const zeroYieldAndVolume = { ...complete, dy: 0, vol: 0 };
assert.equal(isComplete(zeroYieldAndVolume), true, "zero yield and zero volume are valid observed values");
assert.equal(score(zeroYieldAndVolume).p.dv, 0);
assert.equal(score(zeroYieldAndVolume).p.lq, 0);

const negativeRevenue = { ...complete, ry: -12 };
assert.equal(isComplete(negativeRevenue), true, "negative revenue growth is valid data, not missing data");
assert.equal(score(negativeRevenue).p.rv, 0);

console.log("PASS: fundamental ranking requires six valid inputs and scores known zero/negative observations correctly");
