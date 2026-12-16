(function (root) {
  "use strict";

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
      ? value
      : null;
  }

  function timestamp(value) {
    if (typeof value !== "string" || !value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function isNewer(candidateDateValue, currentDateValue, candidateMeta, currentMeta) {
    const candidateDate = validDate(candidateDateValue);
    const currentDate = validDate(currentDateValue);
    if (!candidateDate) return false;
    if (!currentDate) return true;
    if (candidateDate > currentDate) return true;
    if (candidateDate < currentDate) return false;
    const candidateFetched = timestamp(candidateMeta && candidateMeta.fetched_at);
    const currentFetched = timestamp(currentMeta && currentMeta.fetched_at);
    return candidateFetched !== null && currentFetched !== null &&
      candidateFetched > currentFetched;
  }

  function shouldReplaceSnapshot(candidate, current) {
    if (!candidate || !candidate.meta || !Array.isArray(candidate.records)) return false;
    if (!current || !current.meta || !Array.isArray(current.records)) return true;
    return isNewer(candidate.meta.data_date, current.meta.data_date, candidate.meta, current.meta);
  }

  function latestSeriesDate(series) {
    if (!series || !series.meta || !Array.isArray(series.meta.dates) || !series.meta.dates.length) {
      return null;
    }
    return series.meta.dates[series.meta.dates.length - 1];
  }

  function shouldReplaceSeries(candidate, current) {
    if (!candidate || !candidate.meta || !Array.isArray(candidate.meta.dates) ||
        !candidate.meta.dates.length || !candidate.closes || typeof candidate.closes !== "object") {
      return false;
    }
    if (!current || !current.meta || !Array.isArray(current.meta.dates) ||
        !current.meta.dates.length || !current.closes) return true;
    return isNewer(
      latestSeriesDate(candidate),
      latestSeriesDate(current),
      candidate.meta,
      current.meta
    );
  }

  const api = { validDate, isNewer, shouldReplaceSnapshot, latestSeriesDate, shouldReplaceSeries };
  root.PublicDataSnapshot = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
