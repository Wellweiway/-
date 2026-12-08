(function (root) {
  "use strict";

  function finite(value) {
    if (value === null || value === undefined || String(value).trim() === "") return false;
    return Number.isFinite(Number(value));
  }

  function isComplete(stock) {
    if (!stock || typeof stock !== "object") return false;
    return finite(stock.pe) && Number(stock.pe) > 0
      && finite(stock.pb) && Number(stock.pb) > 0
      && finite(stock.eps) && Number(stock.eps) > 0
      && finite(stock.ry)
      && finite(stock.dy) && Number(stock.dy) >= 0
      && finite(stock.vol) && Number(stock.vol) >= 0;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function score(stock) {
    const p = {
      pe: Number(stock.pe) > 0 ? clamp((30 - Number(stock.pe)) / 20, 0, 1) * 15 : 0,
      pb: Number(stock.pb) > 0 ? clamp((4 - Number(stock.pb)) / 3, 0, 1) * 10 : 0,
      eps: Number(stock.eps) > 0 ? 20 : 0,
      rv: finite(stock.ry) ? clamp(Number(stock.ry), 0, 30) / 30 * 25 : 0,
      dv: finite(stock.dy) ? clamp(Number(stock.dy), 0, 6) / 6 * 15 : 0,
      lq: finite(stock.vol) ? clamp(Number(stock.vol) / 2000000, 0, 1) * 15 : 0
    };
    return {
      have: ["pe", "pb", "eps", "ry", "dy", "vol"].filter(key => finite(stock[key])).length,
      p,
      t: p.pe + p.pb + p.eps + p.rv + p.dv + p.lq
    };
  }

  const api = { isComplete, score };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ResearchScoring = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
