"use strict";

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

const HoldingsRisk = { concentrationReduction };
if (typeof module !== "undefined") module.exports = HoldingsRisk;
