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

function validCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);
  const targetCheck = new Date(target);
  return targetCheck.getUTCFullYear() === year &&
    targetCheck.getUTCMonth() === month - 1 &&
    targetCheck.getUTCDate() === day;
}

function compareDates(values) {
  if (!Array.isArray(values) || values.length === 0) return "unknown";
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(values, index) ||
        !validCalendarDate(values[index])) return "unknown";
  }
  return new Set(values).size === 1 ? "same" : "mixed";
}

function classifyDate(value, now, maxAgeDays) {
  if (!validCalendarDate(value)) return "unknown";
  const [year, month, day] = value.split("-").map(Number);
  const target = Date.UTC(year, month - 1, day);

  const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  // Convert the current instant to a Taiwan calendar date (UTC+8) before
  // comparing against the YYYY-MM-DD dates supplied by TWSE / TPEx.
  const taiwanNow = new Date(current + 8 * 60 * 60 * 1000);
  const today = Date.UTC(
    taiwanNow.getUTCFullYear(),
    taiwanNow.getUTCMonth(),
    taiwanNow.getUTCDate()
  );
  const ageDays = Math.floor((today - target) / 86400000);
  const limit = Number(maxAgeDays);
  if (!Number.isFinite(limit) || limit < 0 || ageDays < 0) return "unknown";
  return ageDays <= limit ? "fresh" : "stale";
}

function isFreshEnoughForRisk(value, now, maxAgeDays) {
  const limit = maxAgeDays == null ? 5 : maxAgeDays;
  return classifyDate(value, now, limit) === "fresh";
}

function latestDate(values) {
  if (!Array.isArray(values)) return null;
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(values, index)) return null;
  }
  const valid = values
    .filter(value => classifyDate(value, Date.now(), 36500) !== "unknown")
    .sort();
  return valid.length ? valid[valid.length - 1] : null;
}

const PortfolioDataStatus = { parseTimestamp, classifyTimestamp, formatTimestamp, validCalendarDate, compareDates, classifyDate, isFreshEnoughForRisk, latestDate };
if (typeof module !== "undefined") module.exports = PortfolioDataStatus;
