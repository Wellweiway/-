(function (root) {
  "use strict";

  function wilderRsi14(values) {
    if (!Array.isArray(values) || values.length < 15) return null;
    const numbers = values.map(Number);
    if (numbers.some(value => !Number.isFinite(value))) return null;

    let averageGain = 0;
    let averageLoss = 0;
    for (let i = 1; i <= 14; i++) {
      const change = numbers[i] - numbers[i - 1];
      averageGain += Math.max(change, 0);
      averageLoss += Math.max(-change, 0);
    }
    averageGain /= 14;
    averageLoss /= 14;

    for (let i = 15; i < numbers.length; i++) {
      const change = numbers[i] - numbers[i - 1];
      const gain = Math.max(change, 0);
      const loss = Math.max(-change, 0);
      averageGain = (averageGain * 13 + gain) / 14;
      averageLoss = (averageLoss * 13 + loss) / 14;
    }

    if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
    const relativeStrength = averageGain / averageLoss;
    return 100 - 100 / (1 + relativeStrength);
  }

  const api = { wilderRsi14 };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TechnicalIndicators = api;
})(typeof window !== "undefined" ? window : globalThis);
