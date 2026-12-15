"use strict";

function parseTimestamp(value) {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function classifyTimestamp(value, now, maxAgeMs) {
  const timestamp = parseTimestamp(value);
  if (timestamp == null) return "unknown";
  const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const ageLimit = Number(maxAgeMs);
  if (!Number.isFinite(ageLimit) || ageLimit < 0) return "unknown";
  // A timestamp materially in the future is invalid source metadata, not stale data.
  if (timestamp > current + 60000) return "unknown";
  return current - timestamp <= ageLimit ? "fresh" : "stale";
}

function formatTimestamp(value) {
  const timestamp = parseTimestamp(value);
  if (timestamp == null) return "尚無成功抓取時間";
  return new Date(timestamp).toLocaleString("zh-TW", { hour12: false });
}

const PortfolioDataStatus = { parseTimestamp, classifyTimestamp, formatTimestamp };
if (typeof module !== "undefined") module.exports = PortfolioDataStatus;
