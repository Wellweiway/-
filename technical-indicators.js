(function (root) {
  "use strict";

  function validNumbers(values) {
    if (!Array.isArray(values)) return null;
    const numbers = values.map(Number);
    return numbers.every(Number.isFinite) ? numbers : null;
  }

  function wilderRsi14(values) {
    const numbers = validNumbers(values);
    if (!numbers || numbers.length < 15) return null;
    let averageGain = 0, averageLoss = 0;
    for (let i = 1; i <= 14; i++) {
      const change = numbers[i] - numbers[i - 1];
      averageGain += Math.max(change, 0);
      averageLoss += Math.max(-change, 0);
    }
    averageGain /= 14;
    averageLoss /= 14;
    for (let i = 15; i < numbers.length; i++) {
      const change = numbers[i] - numbers[i - 1];
      averageGain = (averageGain * 13 + Math.max(change, 0)) / 14;
      averageLoss = (averageLoss * 13 + Math.max(-change, 0)) / 14;
    }
    if (averageLoss === 0) return averageGain === 0 ? 50 : 100;
    return 100 - 100 / (1 + averageGain / averageLoss);
  }

  // EMA uses a simple-average seed and keeps the original index alignment.
  function ema(values, period) {
    if (!Array.isArray(values) || !Number.isInteger(period) || period < 1 || values.length < period) return [];
    const numbers = validNumbers(values);
    if (!numbers) return [];
    const output = Array(numbers.length).fill(null);
    let current = numbers.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
    output[period - 1] = current;
    const alpha = 2 / (period + 1);
    for (let i = period; i < numbers.length; i++) {
      current = (numbers[i] - current) * alpha + current;
      output[i] = current;
    }
    return output;
  }

  // Standard MACD(12,26,9). The first signal value needs 34 contiguous closes.
  // Histogram uses the common doubled convention: 2 * (DIF - DEA).
  function macd(values, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    const numbers = validNumbers(values);
    if (!numbers || !Number.isInteger(fastPeriod) || !Number.isInteger(slowPeriod) ||
        !Number.isInteger(signalPeriod) || fastPeriod < 1 ||
        slowPeriod <= fastPeriod || signalPeriod < 1) return null;
    const fast = ema(numbers, fastPeriod);
    const slow = ema(numbers, slowPeriod);
    const dif = [];
    for (let i = slowPeriod - 1; i < numbers.length; i++) {
      if (fast[i] != null && slow[i] != null) dif.push(fast[i] - slow[i]);
    }
    if (dif.length < signalPeriod) return null;
    const deaSeries = ema(dif, signalPeriod);
    const difValue = dif[dif.length - 1];
    const deaValue = deaSeries[deaSeries.length - 1];
    if (!Number.isFinite(difValue) || !Number.isFinite(deaValue)) return null;
    return {
      fastPeriod, slowPeriod, signalPeriod, observations: numbers.length,
      dif: difValue, dea: deaValue, histogram: 2 * (difValue - deaValue)
    };
  }

  // Merge monthly R2 bars with the latest daily close series.
  // The daily series wins on duplicate dates, and missing/non-positive rows are skipped.
  function mergePricePoints(monthlyBars, seriesValues, dates) {
    const merged = new Map();
    if (Array.isArray(monthlyBars)) {
      monthlyBars.forEach(bar => {
        if (!bar || typeof bar.data_date !== "string" ||
            !/^\\d{4}-\\d{2}-\\d{2}$/.test(bar.data_date)) return;
        const value = Number(bar.close);
        if (!Number.isFinite(value) || value <= 0) return;
        merged.set(bar.data_date, { date: bar.data_date, v: value, source: "R2" });
      });
    }
    if (Array.isArray(seriesValues) && Array.isArray(dates) &&
        seriesValues.length === dates.length) {
      seriesValues.forEach((raw, index) => {
        const date = dates[index], value = Number(raw);
        if (raw == null || typeof date !== "string" ||
            !/^\\d{4}-\\d{2}-\\d{2}$/.test(date) ||
            !Number.isFinite(value) || value <= 0) return;
        merged.set(date, { date, v: value, source: "daily" });
      });
    }
    return Array.from(merged.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  const api = { wilderRsi14, ema, macd, mergePricePoints };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TechnicalIndicators = api;
})(typeof window !== "undefined" ? window : globalThis);
