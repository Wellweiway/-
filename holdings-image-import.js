"use strict";

const NumericValues = typeof module !== "undefined" && module.exports
  ? require("./numeric-values.js")
  : typeof window !== "undefined" ? window.AppNumbers : null;

function normalizeOcrText(value) {
  return String(value == null ? "" : value)
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[，,]/g, ",")
    .replace(/[．。]/g, ".")
    .replace(/[：]/g, ":")
    .replace(/[－–—]/g, "-")
    .replace(/\u00a0/g, " ");
}

function parseOcrHoldings(text, stocks) {
  const source = normalizeOcrText(text);
  const stockMap = stocks && typeof stocks === "object" ? stocks : {};
  const knownCodes = Object.keys(stockMap).sort((a, b) => b.length - a.length);
  const rows = [];
  const skipped = [];

  source.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return;
    let code = null;
    let codeStart = -1;
    let codeEnd = -1;

    for (const candidate of knownCodes) {
      const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = new RegExp("(^|[^0-9A-Za-z])(" + escaped + ")(?=$|[^0-9A-Za-z])").exec(line);
      if (match) {
        code = candidate;
        codeStart = match.index + match[1].length;
        codeEnd = codeStart + candidate.length;
        break;
      }
    }

    if (!code) {
      skipped.push({ line: index + 1, text: line, reason: "找不到與 App 股票清單相符的代號" });
      return;
    }

    // Only inspect numeric columns after the matched code. Values before it can
    // be account totals, market value, or page summaries and must never become
    // a guessed share count. Remove the known name because ETF names may contain
    // digits (for example, Taiwan 50).
    const knownName = String(stockMap[code].name || "").trim();
    const numericLine = knownName
      ? line.slice(codeEnd).replace(knownName, " ")
      : line.slice(codeEnd);
    const numberPattern = /\d[\d,]*(?:\.\d+)?/g;
    const numbers = [];
    let match;
    while ((match = numberPattern.exec(numericLine))) {
      const value = NumericValues ? NumericValues.parse(match[0]) : null;
      if (value !== null) numbers.push({ value, start: match.index, end: match.index + match[0].length, raw: match[0] });
    }
    const afterCode = numbers;
    const quantityIndex = afterCode.findIndex(item => Number.isInteger(item.value) && item.value > 0 && item.value <= 100000000);
    if (quantityIndex < 0 || !afterCode[quantityIndex + 1]) {
      skipped.push({ line: index + 1, text: line, reason: "未能同時辨識股數與均價" });
      return;
    }

    const quantity = afterCode[quantityIndex].value;
    const average = afterCode.slice(quantityIndex + 1).find(item => item.value > 0 && item.value <= 10000000);
    if (!average) {
      skipped.push({ line: index + 1, text: line, reason: "未能辨識成交均價" });
      return;
    }

    rows.push({
      code,
      name: stockMap[code].name || "",
      shares: quantity,
      average: average.value,
      sourceLine: line,
      line: index + 1
    });
  });

  return { rows, skipped };
}

function createRecognitionGuard() {
  let generation = 0;
  return {
    begin() {
      generation += 1;
      return generation;
    },
    invalidate() {
      generation += 1;
    },
    isCurrent(token) {
      return token === generation;
    }
  };
}

const HoldingsImageImport = {
  normalizeOcrText,
  parseOcrHoldings,
  createRecognitionGuard
};
if (typeof module !== "undefined") module.exports = HoldingsImageImport;
