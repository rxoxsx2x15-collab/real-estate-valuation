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

const dOodori = findDistrict("札幌市中央区", "mansion", "大通西");
const dEnzan = findDistrict("札幌市中央区", "mansion", "円山西町");
const dFushimi = findDistrict("札幌市中央区", "mansion", "伏見");
const dTeine = findDistrict("札幌市手稲区", "mansion", "手稲本町");
const dKita13 = findDistrict("札幌市中央区", "mansion", "北１３条西") || findDistrict("札幌市中央区", "mansion", "北13条西");
// 低価格帯: 清田区で S1 セルが引ける地区を実データから探す
let dKiyota = null;
{
  const agg = globalThis.MANSION_AGG;
  const code = agg.cityIndex["札幌市清田区"];
  const ward = agg.wards[code];
  for (const d of Object.keys(ward.districtMeta)) {
    const cell = (ward.S1[d] || {})["21-30"];
    if (cell && cell.n >= 3) { dKiyota = d; break; }
  }
}
const hAinosato = findDistrict("札幌市北区", "house", "あいの里４条") || findDistrict("札幌市北区", "house", "あいの里");
const hFushimi = findDistrict("札幌市中央区", "house", "伏見");
const hKita10 = findDistrict("札幌市中央区", "house", "北１０条西") || findDistrict("札幌市中央区", "house", "北10条西");

const cases = [];
function add(label, r) { r.label = label; cases.push(r); }

add("M1 厚い地区・第1段（大通西/2001/70㎡）", runMansion("札幌市中央区", dOodori, M(2001, 70)));
add("M2 厚い地区・小面積（大通西/2001/50㎡）", runMansion("札幌市中央区", dOodori, M(2001, 50)));
add("M3 厚い地区・大面積（大通西/2001/90㎡）", runMansion("札幌市中央区", dOodori, M(2001, 90)));
add("M4 厚い地区・築浅（大通西/2018/70㎡）", runMansion("札幌市中央区", dOodori, M(2018, 70)));
add("M5 第2段（円山西町/2001/70㎡）", runMansion("札幌市中央区", dEnzan, M(2001, 70)));
add("M6 第3段（伏見/2023/70㎡）", runMansion("札幌市中央区", dFushimi, M(2023, 70)));
add("M7 第4段POOL（手稲本町/2013/70㎡）", runMansion("札幌市手稲区", dTeine, M(2013, 70)));
add("M8 低価格帯（清田区S1地区/2000/60㎡）", runMansion("札幌市清田区", dKiyota, M(2000, 60)));
add("M9 地区未入力・区全体（中央区/2000/70㎡）", runMansion("札幌市中央区", null, M(2000, 70)));
add("M10 薄い地区（北13条西/2023/70㎡）", runMansion("札幌市中央区", dKita13, M(2023, 70)));
add("H1 戸建・第1段（あいの里/2008）", runHouse("札幌市北区", hAinosato, H(2008, 90, 180)));
add("H2 戸建・第3段（伏見/2023）", runHouse("札幌市中央区", hFushimi, H(2023, 100, 150)));
add("H3 戸建・解体分岐（伏見/1975）", runHouse("札幌市中央区", hFushimi, H(1975, 90, 165)));
add("H4 戸建・薄い地区（北10条西/2013）", runHouse("札幌市中央区", hKita10, H(2013, 90, 150)));

origLog(JSON.stringify({ districtsUsed: { dOodori, dEnzan, dFushimi, dTeine, dKita13, dKiyota, hAinosato, hFushimi, hKita10 }, cases }, null, 1));

/* ---------- 感度試算 ---------- */
function rerun(factor, margin) {
  const savedF = PS.resaleMedianFactor, savedM = PS.displaySafetyMargin;
  if (factor !== null) PS.resaleMedianFactor = factor;
  if (margin !== null) PS.displaySafetyMargin = margin;
  const out = [];
  const push = (label, r) => out.push({ label, stage: r.noData ? null : r.fallbackStage, dispMid: r.noData ? null : r.disp.mid, dispHigh: r.noData ? null : r.disp.high, ratioHighRaw: r.noData ? null : r.ratio.dispHigh_per_rawMid });
  push("M1", runMansion("札幌市中央区", dOodori, M(2001, 70)));
  push("M5", runMansion("札幌市中央区", dEnzan, M(2001, 70)));
  push("M6", runMansion("札幌市中央区", dFushimi, M(2023, 70)));
  push("M7", runMansion("札幌市手稲区", dTeine, M(2013, 70)));
  push("M8", runMansion("札幌市清田区", dKiyota, M(2000, 60)));
  push("H1", runHouse("札幌市北区", hAinosato, H(2008, 90, 180)));
  PS.resaleMedianFactor = savedF; PS.displaySafetyMargin = savedM;
  return out;
}
const sens = {
  factor085: rerun(0.85, null),
  factor080: rerun(0.80, null),
  margin085: rerun(null, 0.85),
  margin080: rerun(null, 0.80)
};
origLog("=== SENS ===");
origLog(JSON.stringify(sens, null, 1));

/* ---------- 上限キャップ案の試算（現行ケースに対する後処理） ---------- */
const caps = cases.filter((c) => !c.noData && c.disp.high !== null).map((c) => ({
  label: c.label,
  now: { low: c.disp.low, mid: c.disp.mid, high: c.disp.high },
  capA_highEqMid: c.disp.mid, // 上限＝mid の表示買取価格
  capB_highSpread20: null // 下で再計算（再販上限を mid×1.2 に頭打ちして逆算）
}));
{
  // Cap B: resaleYen.high を mid×1.2 で頭打ちにしたエンジン結果を取り直す
  const engine = globalThis.BuyoutEngine;
  cases.forEach((c, i) => {
    if (c.noData || c.disp.high === null) return;
    const type = c.type;
    const other = engine.estimateOtherCosts({ propertyType: type });
    const inp = type === "mansion"
      ? { propertyType: "mansion", buildYear: c.buildYear, areaSqm: c.area, otherCosts: other }
      : { propertyType: "house", buildYear: c.buildYear, areaSqm: c.buildingArea, otherCosts: other };
    const Smid = c.resale.mid * 10000;
    const capped = engine.calcBuyout(Object.assign({}, inp, { resalePrice: Math.min(c.resale.high * 10000, Smid * 1.2) }));
    const row = caps.find((x) => x.label === c.label);
    if (row) row.capB_highSpread20 = capped.displayPrice === null ? null : Math.round(capped.displayPrice / 100) / 100;
  });
}
origLog("=== CAPS ===");
origLog(JSON.stringify(caps, null, 1));

/* ---------- 自社実績60件の買取÷再販比率 ---------- */
const actual44 = require(path.join(PDIR, "backtest", "cases.json"))
  .filter((c) => c.purchasePrice > 0 && c.resalePrice > 0)
  .map((c) => ({ id: c.id, batch: c.batch, type: c.type_raw, P: c.purchasePrice, S: c.resalePrice }));
const batch5 = [ // excel-analysis-batch5-2026-12-04.md §1.3 の表から転記（万円→円）
  [45, "MS", 280, 650], [46, "MS", 600, 1750], [47, "土地", 1660, 2530], [48, "MS", 100, 750],
  [49, "MS", 100, 780], [50, "土地", 2500, 3600], [51, "MS", 300, 1250], [52, "戸建", 800, 2400],
  [53, "戸建", 800, 1780], [54, "戸建", 1000, 2280], [55, "MS", 55, 400], [56, "MS", 100, 1200],
  [57, "戸建", 350, 1280], [58, "戸建", 1200, 2980], [59, "MS", 50, 480], [60, "戸建", 1400, 2130]
].map(([id, type, pman, sman]) => ({ id, batch: 5, type, P: pman * 10000, S: sman * 10000 }));
const actual = actual44.concat(batch5).map((c) => Object.assign({}, c, { r: c.P / c.S }));
function statsOf(arr) {
  const rs = arr.map((c) => c.r).sort((a, b) => a - b);
  const med = rs.length % 2 ? rs[rs.length >> 1] : (rs[rs.length / 2 - 1] + rs[rs.length / 2]) / 2;
  const q = (p) => rs[Math.min(rs.length - 1, Math.floor(p * rs.length))];
  return { n: rs.length, median: round3(med), q1: round3(q(0.25)), q3: round3(q(0.75)), min: round3(rs[0]), max: round3(rs[rs.length - 1]) };
}
function round3(v) { return Math.round(v * 1000) / 1000; }
const actualStats = {
  all: statsOf(actual),
  mansion: statsOf(actual.filter((c) => c.type === "MS")),
  house: statsOf(actual.filter((c) => c.type === "戸建")),
  land: statsOf(actual.filter((c) => c.type === "土地")),
  batch123: statsOf(actual.filter((c) => c.batch <= 3)),
  batch45: statsOf(actual.filter((c) => c.batch >= 4)),
  bands: [
    ["S<500万", actual.filter((c) => c.S < 5e6)],
    ["500万≦S<1000万", actual.filter((c) => c.S >= 5e6 && c.S < 1e7)],
    ["1000万≦S<2000万", actual.filter((c) => c.S >= 1e7 && c.S < 2e7)],
    ["S≧2000万", actual.filter((c) => c.S >= 2e7)]
  ].map(([label, arr]) => Object.assign({ band: label }, statsOf(arr)))
};
origLog("=== ACTUAL 60 ===");
origLog(JSON.stringify(actualStats, null, 1));
fs.writeFileSync(path.join(__dirname, "buyout-level-audit-results.json"), JSON.stringify({ cases, sens, caps, actualStats }, null, 1));
