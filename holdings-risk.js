"use strict";

function marketValue(price, shares) {
  const p = Number(price);
  const s = Number(shares);
  if (!Number.isFinite(p) || !Number.isFinite(s) ||
      p <= 0 || s <= 0 || !Number.isInteger(s)) return null;
  return p * s;
}

function concentrationReduction(input) {
  const positionValue = Number(input && input.positionValue);
  const portfolioValue = Number(input && input.portfolioValue);
  const price = Number(input && input.price);
  const shares = Number(input && input.shares);
  const thresholdPct = Number(input && input.thresholdPct);

  if (![positionValue, portfolioValue, price, shares, thresholdPct].every(Number.isFinite) ||
      positionValue <= 0 || portfolioValue <= 0 || price <= 0 ||
      shares <= 0 || !Number.isInteger(shares) ||
      thresholdPct <= 0 || thresholdPct >= 100) {
    return { sharesToReduce: 0, currentPct: null, projectedPct: null, valid: false };
  }

  const currentPct = positionValue / portfolioValue * 100;
  if (currentPct <= thresholdPct + 1e-9) {
    return { sharesToReduce: 0, currentPct, projectedPct: currentPct, valid: true };
  }

  const target = thresholdPct / 100;
  const requiredSaleValue = (positionValue - target * portfolioValue) / (1 - target);
  let sharesToReduce = Math.max(1, Math.ceil(requiredSaleValue / price - 1e-10));
  sharesToReduce = Math.min(shares, sharesToReduce);

  const remainingPosition = Math.max(0, positionValue - sharesToReduce * price);
  const remainingPortfolio = Math.max(0, portfolioValue - sharesToReduce * price);
  let projectedPct = remainingPortfolio > 0
    ? remainingPosition / remainingPortfolio * 100
    : 0;

  while (sharesToReduce < shares &&
         projectedPct > thresholdPct + 1e-7) {
    sharesToReduce += 1;
    const nextPosition = Math.max(0, positionValue - sharesToReduce * price);
    const nextPortfolio = Math.max(0, portfolioValue - sharesToReduce * price);
    // If this is the only holding, selling it all is the only way to remove
    // the concentration; the empty portfolio has no remaining position weight.
    if (nextPortfolio <= 0) {
      projectedPct = 0;
      break;
    }
    projectedPct = nextPosition / nextPortfolio * 100;
    if (projectedPct <= thresholdPct + 1e-7) break;
  }

  return {
    sharesToReduce,
    currentPct,
    projectedPct,
    valid: true,
    allSharesRequired: sharesToReduce >= shares
  };
}

function positionSizing(input, costs) {
  const buy = Number(input && input.buy);
  const stop = Number(input && input.stop);
  const mode = input && input.mode;
  const params = input && input.params;
  const base = {
    invest: Number(input && input.invest),
    capital: Number(input && input.capital),
    maxLoss: Number(input && input.maxLoss),
    maxPct: Number(input && input.maxPct) || 0,
    buy,
    stop
  };

  if (!costs || typeof costs.size !== "function" ||
      ![base.invest, base.capital, base.maxLoss, base.maxPct, buy, stop].every(Number.isFinite) ||
      base.invest <= 0 || base.capital <= 0 || base.maxLoss <= 0 ||
      base.maxPct < 0 || base.maxPct > 100 || buy <= stop || stop <= 0 ||
      !params || !["auto", "1000", "1"].includes(mode)) {
    return { shares: 0, unit: mode === "1000" ? 1000 : 1, riskLimited: false, valid: false };
  }

  let shares = 0;
  let unit = 1000;
  if (mode !== "1") shares = costs.size({ ...base, unit: 1000 }, params);
  if (!shares && mode !== "1000") {
    unit = 1;
    shares = costs.size({ ...base, unit: 1 }, params);
  }
  if (shares > 0) return { shares, unit, riskLimited: false, valid: true };

  // Diagnostic only: never return a relaxed quantity as a buy suggestion.
  unit = mode === "1000" ? 1000 : 1;
  const affordableShares = costs.size({
    ...base, maxLoss: 1e15, maxPct: 0, unit
  }, params);
  return {
    shares: 0, unit, affordableShares,
    riskLimited: affordableShares > 0, valid: true
  };
}

const HoldingsRisk = { marketValue, concentrationReduction, positionSizing };
if (typeof module !== "undefined") module.exports = HoldingsRisk;
