(function (root) {
  "use strict";

  function validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = new Date(value + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
      ? value
      : null;
  }

  function denseArray(values) {
    if (!Array.isArray(values)) return false;
    for (let index = 0; index < values.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
    }
    return true;
  }

  function timestamp(value) {
    if (typeof value !== "string" || !value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function isNewer(candidateDateValue, currentDateValue, candidateMeta, currentMeta) {
    const candidateDate = validDate(candidateDateValue);
    const currentDate = validDate(currentDateValue);
    const candidateFetched = timestamp(candidateMeta && candidateMeta.fetched_at);
    const currentFetched = timestamp(currentMeta && currentMeta.fetched_at);

    // Sources without a usable data_date (for example an empty announcement
    // list) can still be refreshed successfully. Compare successful fetch times
    // when both snapshots lack a valid source date.
    if (!candidateDate && !currentDate) {
      return candidateFetched !== null &&
        (currentFetched === null || candidateFetched > currentFetched);
    }
    if (!candidateDate) return false;
    if (!currentDate) return true;
    if (candidateDate > currentDate) return true;
    if (candidateDate < currentDate) return false;
    return candidateFetched !== null && currentFetched !== null &&
      candidateFetched > currentFetched;
  }

  function shouldReplaceSnapshot(candidate, current) {
    if (!candidate || !candidate.meta || !denseArray(candidate.records)) return false;
    if (!current || !current.meta || !denseArray(current.records)) return true;
    return isNewer(candidate.meta.data_date, current.meta.data_date, candidate.meta, current.meta);
  }

  function validDateList(dates) {
    if (!denseArray(dates) || dates.length === 0) return false;
    for (let index = 0; index < dates.length; index += 1) {
      const date = dates[index];
      if (validDate(date) !== date ||
          (index > 0 && date <= dates[index - 1])) return false;
    }
    return true;
  }

  function latestSeriesDate(series) {
    if (!series || !series.meta || !validDateList(series.meta.dates)) return null;
    return series.meta.dates[series.meta.dates.length - 1];
  }

  function validCloseMap(closes, dateCount) {
    if (!closes || typeof closes !== "object" || Array.isArray(closes)) return false;
    const entries = Object.entries(closes);
    if (!entries.length) return false;
    return entries.every(([code, values]) => {
      if (!code.trim() || !Array.isArray(values) || values.length !== dateCount) return false;
      let hasObservedPrice = false;
      for (let index = 0; index < values.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
        const value = values[index];
        if (value === null) continue;
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return false;
        hasObservedPrice = true;
      }
      return hasObservedPrice;
    });
  }

  function shouldReplaceSeries(candidate, current) {
    if (!candidate || !candidate.meta || !validDateList(candidate.meta.dates) ||
        !validCloseMap(candidate.closes, candidate.meta.dates.length)) {
      return false;
    }
    if (!current || !current.meta || !validDateList(current.meta.dates) ||
        !validCloseMap(current.closes, current.meta.dates.length)) {
      return true;
    }

    const candidateLatest = latestSeriesDate(candidate);
    const currentLatest = latestSeriesDate(current);
    if (candidateLatest > currentLatest) return true;
    if (candidateLatest < currentLatest) return false;

    // Prefer the same-end-date snapshot that covers more valid trading dates.
    // Some compact close-series metadata has no fetched_at timestamp.
    if (candidate.meta.dates.length > current.meta.dates.length) return true;
    if (candidate.meta.dates.length < current.meta.dates.length) return false;
    if (candidate.meta.dates[0] < current.meta.dates[0]) return true;
    if (candidate.meta.dates[0] > current.meta.dates[0]) return false;

    return isNewer(candidateLatest, currentLatest, candidate.meta, current.meta);
  }

  const api = { validDate, isNewer, shouldReplaceSnapshot, latestSeriesDate, validCloseMap, shouldReplaceSeries };
  root.PublicDataSnapshot = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
