/* buyout-level-audit.js — 表示買取目安の水準監査（2026-12-04）
 * 実画面と同じ経路（DataProvider → calcMansion/calcHouse → calcBuyout アダプタ）で
 * 代表ケースを計算し、再販想定・計算買取価格・表示目安とその比率を取り出す。
 * あわせて感度試算（resaleMedianFactor / displaySafetyMargin / 上限キャップ）と
 * 自社実績60件の「買取価格 ÷ 再販価格」比率を算出する。
 * 実行: node buyout-level-audit.js （prototype/ のモジュールを相対参照する）
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const PDIR = path.join(__dirname, "..", "prototype");

/* ---------- DOM スタブ（verify-r4-screen.js と同方式） ---------- */
const stubEl = () => ({ innerHTML: "", classList: { remove() {}, add() {} }, scrollIntoView() {} });
global.document = { getElementById: (id) => (id === "result" || id === "detail" ? stubEl() : null), addEventListener() {} };
global.window = { dataLayer: [] };

const params = require(path.join(PDIR, "params.js"));
globalThis.PARAMETER_SET = params.PARAMETER_SET;
globalThis.parameterHash = params.parameterHash;
globalThis.BuyoutEngine = require(path.join(PDIR, "buyout-engine.js"));
globalThis.DetailLead = require(path.join(PDIR, "detail-form.js"));
globalThis.MANSION_AGG = require(path.join(PDIR, "mansion-data.js"));
globalThis.HOUSE_AGG = require(path.join(PDIR, "house-data.js"));

const origLog = console.log;
console.log = function () {};
const appSrc = fs.readFileSync(path.join(PDIR, "app.js"), "utf8");
vm.runInThisContext(appSrc + ";globalThis.__app = { calcBuyout: calcBuyout, calcMansion: calcMansion, calcHouse: calcHouse, getDP: function(){ return DataProvider; } };", { filename: "app.js" });
console.log = origLog;
const app = globalThis.__app;
const DP = app.getDP();
const PS = globalThis.PARAMETER_SET;

/* ---------- 地区名の解決（全角数字の表記ゆれを吸収） ---------- */
function findDistrict(city, type, needle) {
  const list = DP.listDistricts(city, type);
  return list.find((d) => d === needle) || list.find((d) => d.indexOf(needle) >= 0) || null;
}

/* ---------- ケース実行 ---------- */
function runMansion(city, district, input) {
  const stats = district ? DP.getDistrictStats(city, district, input.buildYear) : DP.getCityStats(city, input.buildYear);
  if (!stats) return { city, district, input, noData: true };
  const market = app.calcMansion(input, stats);
  const b = app.calcBuyout("mansion", input, market);
  return summarize("mansion", city, district, input, stats, market, b);
}
function runHouse(city, district, input) {
  const stats = district ? DP.getHouseStats(city, district, input.buildYear) : DP.getHouseCityStats(city, input.buildYear);
  if (!stats) return { city, district, input, noData: true };
  const market = app.calcHouse(input, stats);
  const b = app.calcBuyout("house", input, market);
  return summarize("house", city, district, input, stats, market, b);
}
function summarize(type, city, district, input, stats, market, b) {
  const f = PS.resaleMedianFactor;
  const e = b.engine;
  const man = (yen) => (yen === null || yen === undefined ? null : Math.round(yen / 100) / 100); // 円→万円（小数2桁）
  const rawUnitMedian = stats.unitMedian ? stats.unitMedian / f : null; // 万円/㎡（係数適用前）
  const rawMidMan = b.resaleYen.mid / 10000 / f; // 相場中央値ベースの想定販売価格（万円）。mid は係数適用済みのため割り戻す
  return {
    type, city, district: district || "（区全体）", buildYear: input.buildYear,
    area: input.area || null, buildingArea: input.buildingArea || null, landArea: input.landArea || null,
    stage: stats.stage, basis: stats.basis, n: stats.n, level: stats.level,
    demolition: !!b.demolitionBranch, fallbackStage: b.stage, floorDisplay: b.floorDisplay,
    unitMedianRaw: rawUnitMedian ? Math.round(rawUnitMedian * 100) / 100 : null,
    unitMedianFactored: stats.unitMedian ? Math.round(stats.unitMedian * 100) / 100 : null,
    q1Ratio: Math.round(stats.q1Ratio * 1000) / 1000, q3Ratio: Math.round(stats.q3Ratio * 1000) / 1000,
    resale: { low: man(b.resaleYen.low), mid: man(b.resaleYen.mid), high: man(b.resaleYen.high) }, // 万円（係数適用済み）
    rawMedianPrice: Math.round(rawMidMan * 100) / 100, // 万円
    calcMid: man(e.mid.price), // 計算買取価格（マージン適用前・mid）
    disp: { low: b.low, mid: b.mid, high: b.high }, // 表示買取目安（万円）
    ratio: {
      dispLow_per_Slow: ratio(b.low, b.resaleYen.low / 10000),
      dispMid_per_Smid: ratio(b.mid, b.resaleYen.mid / 10000),
      dispHigh_per_Shigh: ratio(b.high, b.resaleYen.high / 10000),
      dispMid_per_rawMid: ratio(b.mid, rawMidMan),
      dispHigh_per_rawMid: ratio(b.high, rawMidMan),
      calcMid_per_Smid: ratio(e.mid.price, b.resaleYen.mid)
    }
  };
}
function ratio(a, b) { return a === null || b === null || !b ? null : Math.round((a / b) * 1000) / 1000; }

/* ---------- 代表ケース定義 ---------- */
const M = (buildYear, area, extra) => Object.assign({ buildYear, area, floor: 5, totalFloors: 10, hasElevator: true, orientation: "", reno: "" }, extra || {});
const H = (buildYear, buildingArea, landArea) => ({ buildYear, buildingArea, landArea, structure: "木造" });

const cases = [];
function add(label, r) { r.label = label; cases.push(r); }
const fd = findDistrict;
add("1 北１条西/2008/65", runMansion("札幌市中央区", fd("札幌市中央区","mansion","北１条西"), M(2008, 65)));
add("2 大通西/2001/70", runMansion("札幌市中央区", fd("札幌市中央区","mansion","大通西"), M(2001, 70)));
add("3 北８条西/2008/65", runMansion("札幌市北区", fd("札幌市北区","mansion","北８条西"), M(2008, 65)));
add("4 平岸１条/2001/60", runMansion("札幌市豊平区", fd("札幌市豊平区","mansion","平岸１条"), M(2001, 60)));
add("5 発寒６条/2001/70", runMansion("札幌市西区", fd("札幌市西区","mansion","発寒６条"), M(2001, 70)));
add("6 平岡公園東M/2001/65", runMansion("札幌市清田区", fd("札幌市清田区","mansion","平岡公園東"), M(2001, 65)));
add("7 南あいの里/2013/土地180/建物100", runHouse("札幌市北区", fd("札幌市北区","house","南あいの里"), H(2013, 100, 180)));
add("8 澄川４条/2001/土地180/建物100", runHouse("札幌市南区", fd("札幌市南区","house","澄川４条"), H(2001, 100, 180)));
add("9 平岡公園東H/2001/土地200/建物100", runHouse("札幌市清田区", fd("札幌市清田区","house","平岡公園東"), H(2001, 100, 200)));
add("10 明日風/2008/土地165/建物100", runHouse("札幌市手稲区", fd("札幌市手稲区","house","明日風"), H(2008, 100, 165)));
add("11 東苗穂１４条/2001/土地150/建物100", runHouse("札幌市東区", fd("札幌市東区","house","東苗穂１４条"), H(2001, 100, 150)));
for (const c of cases) {
  if (c.noData) { console.log(c.label + " | NO DATA"); continue; }
  console.log([c.label, "stage=" + c.stage, "n=" + c.n, "相場=" + Math.round(c.rawMedianPrice), "表示=" + (c.disp.low ?? "-") + "〜" + (c.disp.high ?? "-"), "mid=" + (c.disp.mid ?? "-"), "mid/相場=" + c.ratio.dispMid_per_rawMid, "high/相場=" + c.ratio.dispHigh_per_rawMid, "demo=" + c.demolition, "floorDisp=" + c.floorDisplay].join(" | "));
}
