"use strict";

function numericInput(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || !/^[+-]?(?:(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:[.][0-9]*)?|[.][0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(text)) {
    return null;
  }
  const parsed = Number(text.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function marketValue(price, shares) {
  const p = numericInput(price);
  const s = numericInput(shares);
  if (p === null || s === null || p <= 0 ||
      !Number.isSafeInteger(s) || s <= 0) return null;
  const value = p * s;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function concentrationReduction(input) {
  const positionValue = numericInput(input && input.positionValue);
  const portfolioValue = numericInput(input && input.portfolioValue);
  const price = numericInput(input && input.price);
  const shares = numericInput(input && input.shares);
  const thresholdPct = numericInput(input && input.thresholdPct);

  const representedValue = price * shares;
  const valueTolerance = Math.max(0.01, positionValue * 1e-9);
  if (![positionValue, portfolioValue, price, shares, thresholdPct].every(Number.isFinite) ||
      positionValue <= 0 || portfolioValue <= 0 || positionValue > portfolioValue ||
      price <= 0 || !Number.isSafeInteger(shares) || shares <= 0 ||
      !Number.isFinite(representedValue) ||
      Math.abs(positionValue - representedValue) > valueTolerance ||
      thresholdPct <= 0 || thresholdPct >= 100) {
    return { sharesToReduce: 0, currentPct: null, projectedPct: null, valid: false };
  }

  const currentPct = positionValue / portfolioValue * 100;
  if (!Number.isFinite(currentPct)) {
    return { sharesToReduce: 0, currentPct: null, projectedPct: null, valid: false };
  }
  if (currentPct <= thresholdPct + 1e-9) {
    return { sharesToReduce: 0, currentPct, projectedPct: currentPct, valid: true };
  }

  const target = thresholdPct / 100;
  const requiredSaleValue = (positionValue - target * portfolioValue) / (1 - target);
  if (!Number.isFinite(requiredSaleValue) || requiredSaleValue <= 0) {
    return { sharesToReduce: 0, currentPct: null, projectedPct: null, valid: false };
  }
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

  if (!Number.isFinite(projectedPct)) {
    return { sharesToReduce: 0, currentPct: null, projectedPct: null, valid: false };
  }
  return {
    sharesToReduce,
    currentPct,
    projectedPct,
    valid: true,
    allSharesRequired: sharesToReduce >= shares
  };
}

function CostsParamsValid(params) {
  return !!params && [params.rate, params.disc, params.minFee, params.tax].every(value =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
  );
}

function positionSizing(input, costs) {
  const buy = numericInput(input && input.buy);
  const stop = numericInput(input && input.stop);
  const mode = input && input.mode;
  const rawParams = input && input.params;
  const params = rawParams && {
    rate: numericInput(rawParams.rate),
    disc: numericInput(rawParams.disc),
    minFee: numericInput(rawParams.minFee),
    tax: numericInput(rawParams.tax)
  };
  const rawMaxPct = input && input.maxPct;
  const maxPct = rawMaxPct == null || rawMaxPct === ""
    ? 0
    : numericInput(rawMaxPct);
  const base = {
    invest: numericInput(input && input.invest),
    capital: numericInput(input && input.capital),
    maxLoss: numericInput(input && input.maxLoss),
    maxPct,
    buy,
    stop
  };

  if (!costs || typeof costs.size !== "function" ||
      ![base.invest, base.capital, base.maxLoss, base.maxPct, buy, stop].every(Number.isFinite) ||
      base.invest <= 0 || base.capital <= 0 || base.maxLoss <= 0 ||
      base.maxPct < 0 || base.maxPct > 100 || buy < 0.01 || stop < 0.01 ||
      buy <= stop || !CostsParamsValid(params) || !["auto", "1000", "1"].includes(mode)) {
    return { shares: 0, unit: mode === "1000" ? 1000 : 1, riskLimited: false, valid: false };
  }

  let shares = 0;
  let unit = 1000;
  if (mode !== "1") shares = costs.size({ ...base, unit: 1000 }, params);
  if (!shares && mode !== "1000") {
    unit = 1;
    shares = costs.size({ ...base, unit: 1 }, params);
  }
  if (shares > 0) {
    if (!Number.isSafeInteger(shares)) {
      return { shares: 0, unit, riskLimited: false, valid: false };
    }
    return { shares, unit, riskLimited: false, valid: true };
  }

  // Diagnostic only: never return a relaxed quantity as a buy suggestion.
  unit = mode === "1000" ? 1000 : 1;
  const affordableShares = costs.size({
    ...base, maxLoss: 1e15, maxPct: 0, unit
  }, params);
  return {
    shares: 0, unit,
    affordableShares: Number.isSafeInteger(affordableShares) && affordableShares > 0
      ? affordableShares
      : 0,
    riskLimited: Number.isSafeInteger(affordableShares) && affordableShares > 0,
    valid: true
  };
}


function dailyChangeTotal(positions) {
  if (!Array.isArray(positions)) return { valid: false, value: null };
  let total = 0;
  for (const position of positions) {
    const shares = numericInput(position && position.shares);
    const change = numericInput(position && position.change);
    if (shares === null || !Number.isSafeInteger(shares) || shares <= 0 ||
        change === null) {
      return { valid: false, value: null };
    }
    total += shares * change;
    if (!Number.isFinite(total)) return { valid: false, value: null };
  }
  return { valid: true, value: total };
}

function weightedDividendYield(positions) {
  if (!Array.isArray(positions)) return { valid: false, value: null };
  let weightedTotal = 0;
  let eligibleValue = 0;
  for (const position of positions) {
    if (position && position.etf === true) continue;
    const value = numericInput(position && position.marketValue);
    const yieldPct = numericInput(position && position.yieldPct);
    if (value === null || value <= 0 || yieldPct === null || yieldPct < 0) {
      return { valid: false, value: null };
    }
    weightedTotal += value * yieldPct;
    eligibleValue += value;
    if (!Number.isFinite(weightedTotal) || !Number.isFinite(eligibleValue)) {
      return { valid: false, value: null };
    }
  }
  if (eligibleValue === 0) return { valid: true, value: null };
  const result = weightedTotal / eligibleValue;
  return Number.isFinite(result)
    ? { valid: true, value: result }
    : { valid: false, value: null };
}

const HoldingsRisk = { marketValue, concentrationReduction, positionSizing, dailyChangeTotal, weightedDividendYield };
if (typeof module !== "undefined") module.exports = HoldingsRisk;
