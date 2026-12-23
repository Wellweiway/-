"use strict";

const assert = require("node:assert/strict");
const PriceAlerts = require("../price-alerts.js");

const base = {
  id: "pa_test_1",
  code: "2330",
  name: "台積電",
  market: "上市",
  direction: "above",
  target: 1100,
  currentPrice: 1000,
  lastDate: "2026-12-16",
  createdAt: "2026-12-16T08:00:00.000Z"
};

function create(overrides = {}, alerts = []) {
  return PriceAlerts.createAlert(alerts, { ...base, ...overrides });
}

function main() {
  const created = create();
  assert.equal(created.ok, true);
  assert.equal(created.alert.status, "active");
  assert.equal(created.alert.lastPrice, 1000);
  assert.equal(PriceAlerts.validateAlerts(created.alerts), true);

  assert.equal(create({ target: 1000 }).ok, false, "up-cross target must be above current price");
  assert.equal(create({ direction: "below", target: 1000 }).ok, false,
    "down-cross target must be below current price");
  assert.equal(create({ code: "23A0" }).ok, false);
  assert.equal(create({ lastDate: "2026-02-30" }).ok, false);
  assert.equal(create({ currentPrice: Infinity }).ok, false);
  assert.equal(create({ target: true }).ok, false);
  assert.equal(create({ target: [1100] }).ok, false,
    "array-valued alert targets must not be coerced into prices");
  assert.equal(create({ currentPrice: [1000] }).ok, false,
    "array-valued current prices must be rejected");
  assert.equal(PriceAlerts.validateAlerts([
    { ...created.alert, target: [1100] }
  ]), false, "imported alerts with coercible array prices must fail validation");
  const coercedQuote = PriceAlerts.evaluate(created.alerts, {
    "2330": { price: [1200], date: "2026-12-17" }
  });
  assert.equal(coercedQuote.changed, false,
    "array-valued quote prices must not advance an alert baseline");
  assert.equal(create({ id: "bad id" }).ok, false);
  assert.equal(create({ id: base.id }, [created.alert]).ok, false, "duplicate IDs must be rejected");

  const untouched = PriceAlerts.evaluate(created.alerts, {
    "2330": { price: 1050, date: "2026-12-17" }
  });
  assert.equal(untouched.invalid, false);
  assert.equal(untouched.changed, true);
  assert.equal(untouched.triggered.length, 0);
  assert.equal(untouched.alerts[0].lastDate, "2026-12-17");

  const sameDate = PriceAlerts.evaluate(untouched.alerts, {
    "2330": { price: 1200, date: "2026-12-17" }
  });
  assert.equal(sameDate.changed, false, "same-day refresh must not retrigger or rewrite baseline");

  const olderDate = PriceAlerts.evaluate(untouched.alerts, {
    "2330": { price: 1200, date: "2026-12-15" }
  });
  assert.equal(olderDate.changed, false, "older snapshots must be ignored");

  const crossedUp = PriceAlerts.evaluate(untouched.alerts, {
    "2330": { price: 1105, date: "2026-12-18" }
  });
  assert.equal(crossedUp.triggered.length, 1);
  assert.equal(crossedUp.alerts[0].status, "triggered");
  assert.equal(crossedUp.alerts[0].triggeredDate, "2026-12-18");
  assert.equal(crossedUp.alerts[0].triggeredPrice, 1105);
  assert.equal(PriceAlerts.validateAlerts(crossedUp.alerts), true);

  const crossedDownCreated = create({ id: "pa_test_2", direction: "below", target: 900 });
  assert.equal(crossedDownCreated.ok, true);
  const crossedDown = PriceAlerts.evaluate(crossedDownCreated.alerts, {
    "2330": { price: 895, date: "2026-12-17" }
  });
  assert.equal(crossedDown.triggered.length, 1);
  assert.equal(crossedDown.alerts[0].status, "triggered");

  const untouchedCode = PriceAlerts.evaluate(created.alerts, {
    "2317": { price: 100, date: "2026-12-17" }
  });
  assert.equal(untouchedCode.changed, false, "other stocks must not affect this alert");

  const removed = PriceAlerts.removeAlert(crossedUp.alerts, "pa_test_1");
  assert.equal(removed.ok, true);
  assert.equal(removed.alerts.length, 0);
  assert.equal(PriceAlerts.removeAlert(removed.alerts, "missing").ok, false);

  assert.equal(PriceAlerts.validateAlerts([
    created.alert, { ...created.alert, id: "pa_duplicate" }, { ...created.alert, id: "pa_test_1" }
  ]), false, "duplicate IDs must invalidate an imported backup");
  assert.equal(PriceAlerts.validateAlerts({}), false);
  assert.equal(PriceAlerts.validateAlerts(new Array(1)), false,
    "sparse price-alert arrays must be rejected instead of skipping missing slots");
  assert.equal(PriceAlerts.validateAlerts(Array(501).fill(created.alert)), false);
  const fullAlertList = Array.from({ length: 500 }, (_, index) => ({
    ...created.alert, id: "pa_full_" + index
  }));
  assert.equal(PriceAlerts.createAlert(fullAlertList, { ...base, id: "pa_extra" }).ok, false,
    "the app must not create a 501st alert");

  console.log("PASS: close-price crossing alerts, date monotonicity, input validation, backup validation, and removal");
}

main();
