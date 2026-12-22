"use strict";
const assert = require("node:assert/strict");
const MarketOverview = require("../market-overview.js");
const date = "2026-12-16";
const listed = {meta:{data_date:date},records:[
 {Change:"1.20",TradeVolume:"1,000"},{Change:"-0.50",TradeVolume:"2,000"},
 {Change:"0.0000",TradeVolume:"500"},{Change:"",TradeVolume:"90000"},
 {Change:"invalid",TradeVolume:"90000"},{Change:"+2",TradeVolume:"0"}
]};
const otc = {meta:{data_date:date},records:[
 {Change:"+0.40",TradingShares:"8000"},{Change:"-1.10",TradingShares:"12,000"},
 {Change:"0",TradingShares:""}
]};
assert.equal(MarketOverview.validDate(date),date);
assert.equal(MarketOverview.validDate("2026-02-30"),null);
assert.equal(MarketOverview.validDate("2026-12-6"),null);
const malformedNumbers = MarketOverview.summarize({
 meta:{data_date:date},
 records:[
  {Change:"1,2",TradeVolume:"1,2"},
  {Change:true,TradeVolume:true},
  {Change:[1],TradeVolume:[100]},
  {Change:"1,000",TradeVolume:"2,000"}
 ]
},"TradeVolume");
assert.equal(malformedNumbers.validRows,1,
 "malformed grouping, booleans, and arrays must not become market observations");
assert.equal(malformedNumbers.up,1);
assert.equal(malformedNumbers.volume,null,
 "a partial turnover subtotal must not be presented as the complete market total");
assert.equal(malformedNumbers.volumeComplete,false);
assert.equal(malformedNumbers.volumeCount,1);
assert.equal(malformedNumbers.volumeRows,4);
const sparseMarketRecords = [...listed.records];
delete sparseMarketRecords[1];
const sparseMarketSnapshot = { ...listed, records: sparseMarketRecords };
assert.equal(MarketOverview.summarize(sparseMarketSnapshot, "TradeVolume").available, false,
  "sparse market source records must not be counted as a complete dataset");
assert.equal(MarketOverview.summarizePair(sparseMarketSnapshot, otc).combined, null,
  "cross-market totals must remain unavailable when one source record list has a hole");

const same=MarketOverview.summarizePair(listed,otc);
assert.equal(same.datesMatch,true);
assert.deepEqual([same.listed.up,same.listed.down,same.listed.flat,same.listed.validRows,same.listed.volume,
 same.listed.volumeCount,same.listed.volumeRows,same.listed.volumeComplete],
 [2,1,1,4,183500,6,6,true]);
assert.deepEqual([same.otc.up,same.otc.down,same.otc.flat,same.otc.validRows,same.otc.volume,
 same.otc.volumeCount,same.otc.volumeRows,same.otc.volumeComplete],
 [1,1,1,3,null,2,3,false]);
assert.deepEqual([same.combined.up,same.combined.down,same.combined.flat,same.combined.validRows,
 same.combined.volume,same.combined.volumeCount,same.combined.volumeRows,same.combined.volumeComplete],
 [3,2,2,7,null,8,9,false]);
const different=MarketOverview.summarizePair(listed,{...otc,meta:{data_date:"2026-12-15"}});
assert.equal(different.datesMatch,false);
assert.equal(different.combined,null,"cross-date market breadth and volume must never be combined");
assert.equal(different.listed.validRows,4);
assert.equal(different.otc.validRows,3);
assert.equal(MarketOverview.summarizePair(listed,{...otc,meta:{}}).combined,null);
assert.equal(MarketOverview.summarizePair(listed,{...otc,meta:{data_date:"2026-02-30"}}).combined,null);
assert.equal(MarketOverview.summarizePair(null,otc).listed.available,false);
assert.equal(MarketOverview.summarizePair(null,otc).combined,null);
assert.equal(MarketOverview.summarizePair(
 {meta:{data_date:date},records:[{Change:"",TradeVolume:10}]},otc
).combined,null,"empty change data must not be presented as a valid total");

const missingVolume = MarketOverview.summarize({
 meta:{data_date:date},
 records:[
  {Change:"1",TradeVolume:"1,000"},
  {Change:"",TradeVolume:"0"},
  {Change:"-1",TradeVolume:""}
 ]
},"TradeVolume");
assert.equal(missingVolume.validRows,2,
"breadth counts still use only rows with a valid daily change");
assert.equal(missingVolume.volume,null,
"market turnover must be unavailable if any source row lacks a valid volume");
assert.equal(missingVolume.volumeComplete,false);
assert.equal(missingVolume.volumeCount,2);
assert.equal(missingVolume.volumeRows,3);

const allZeroVolume = MarketOverview.summarize({
 meta:{data_date:date},records:[{Change:"0",TradeVolume:"0"}]
},"TradeVolume");
assert.equal(allZeroVolume.volume,0,
"an actual zero-volume observation is distinct from missing volume");
assert.equal(allZeroVolume.volumeComplete,true);

assert.deepEqual(MarketOverview.sumField([
 { flow: "1,234" }, { flow: "-500" }, { flow: "0" }
], "flow"), { total: 734, count: 3, totalRows: 3, complete: true },
"complete market totals must use strict parsing and accept negative and zero observations");
assert.equal(MarketOverview.sumField([
 { flow: "1,234" }, { flow: "bad" }, { flow: "100" }
], "flow"), null,
"a partially missing/invalid field must not produce a misleading subtotal");
assert.equal(MarketOverview.sumField([
 { flow: "1,234" }, { other: "500" }
], "flow"), null, "a missing per-row value must invalidate the source-wide total");
assert.equal(MarketOverview.sumField([
 { flow: "1,2" }, { flow: "bad" }, { flow: true }
], "flow"), null, "a flow with no valid observations must remain unavailable");
assert.equal(MarketOverview.sumField([], "flow"), null,
"an empty market source must not be presented as a valid zero total");
const sparseFlows = [{ flow: "100" }];
sparseFlows.length = 2;
assert.equal(MarketOverview.sumField(sparseFlows, "flow"), null,
"an incomplete flow source must not be partially summed");
console.log("PASS: listed/OTC breadth and turnover are separated and only combined on matching valid dates");
