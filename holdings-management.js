"use strict";

function updateHolding(holdings, index, shares, average) {
  if (!Array.isArray(holdings) || !Number.isInteger(index) || index < 0 || index >= holdings.length) {
    return { ok: false, reason: "找不到要修改的持股資料" };
  }
  const quantity = Number(shares);
  const cost = Number(average);
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return { ok: false, reason: "股數必須是大於 0 的整數" };
  }
  if (!Number.isFinite(cost) || cost <= 0) {
    return { ok: false, reason: "成交均價必須是大於 0 的數字" };
  }
  const next = holdings.map((item, i) => i === index
    ? { ...item, sh: quantity, avg: cost }
    : { ...item });
  return { ok: true, holdings: next };
}

const HoldingsManagement = { updateHolding };
if (typeof module !== "undefined") module.exports = HoldingsManagement;
