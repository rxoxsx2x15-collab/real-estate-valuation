/* model-realignment-sim.js — 内部計算モデルすり合わせ 第1イテレーション（2026-12-04）
 * 本番プロトタイプ（prototype/）は書き換えない。読み取り専用で検証する。
 *
 * 変種モデルの定義:
 *   再販価格 S' = 現行パスで得る相場（calcMansion/calcHouse の low/mid/high。
 *                 集計中央値には cellToStats / landCellToPart で resaleMedianFactor 0.9 が
 *                 適用済み = 「現状相場 × 0.9」に相当） + リフォーム費 R（現行テーブル全額）
 *   買取価格は既存の逆算式（BuyoutEngine.calcBuyoutRangeWithFallback）で計算し、
 *   表示マージン 0.90（displayPrice）も現行どおり。
 *   ※戸建ての相場は土地成分にのみ係数が掛かる現行仕様のまま（建物成分は係数対象外）。
 *   ※解体分岐は変種の対象外（該当ケースは現行の土地のみ再販想定をそのまま使う）。
 *
 * バックテスト（実績60件）の設計:
 *   面積データが無いため、リフォーム費は実績値を両モデル共通で使う。
 *   変えるのは「再販価格 S の組み立て方」だけ（構造比較）。
 *   - 現行:   S_in = 実績再販価格 S
 *   - 変種:   S_in = 0.9 × (S − R実績) + R実績   （implied現状価格 = S − R実績）
 *   - 変種B:  S_in = (S − R実績) + R実績 = S から 0.9 を外した参照（係数の効きを見る）
 *     ※変種Bの S_in は現行と同一になるため、代わりに控除側を変えず
 *       「0.9 を掛けない変種」= S_in = implied + R実績 として現行と区別する。
 *       実はこれは現行と完全一致するので、変種Bは「変種から R 加算を外し 0.9 のみ」
 *       = S_in = 0.9 × implied + R実績 − R実績 + R実績 … の混乱を避けるため、
 *       変種B := S_in = 0.9 × S（現状価格でなく再販価格全体に 0.9）とする。
 *   その他費用 O は実績値（otherRest。第5弾は残差として逆算し金利は近似）、
 *   金利は案件利率 × 保有1年（本番式どおり）、粗利目標は本番値 200万円、手数料は本番ルール。
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const PDIR = path.join(__dirname, "..", "prototype");

/* ---------- ハーネス（cal-gut-compare.js と同方式） ---------- */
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
const ENG = globalThis.BuyoutEngine;
const YEN = 10000;

function findDistrict(city, type, needle) {
  const list = DP.listDistricts(city, type);
  return list.find((d) => d === needle) || list.find((d) => d.indexOf(needle) >= 0) || null;
}

/* ---------- 変種モデル（アダプタ相当） ---------- */
// market: calcMansion/calcHouse の戻り値（万円）。現行 app.js calcBuyout と同じ段判定・下限処理を行う。
function calcBuyoutVariant(type, input, market) {
  const demolitionBranch = type === "house" && ENG.isDemolitionBranch("house", input.buildYear);
  const otherCosts = ENG.estimateOtherCosts({ propertyType: type });
  const engineInput = type === "mansion"
    ? { propertyType: "mansion", buildYear: input.buildYear, areaSqm: input.area, otherCosts: otherCosts }
    : { propertyType: "house", buildYear: input.buildYear, areaSqm: input.buildingArea, otherCosts: otherCosts };
  let resaleYen, R = 0;
  if (demolitionBranch) {
    // 解体分岐は変種対象外: 現行どおり土地のみ
    resaleYen = {
      low: Math.round(market.landLow * YEN), mid: Math.round(market.land * YEN), high: Math.round(market.landHigh * YEN)
    };
  } else {
    R = ENG.renovationCost(engineInput.areaSqm, type === "house");
    resaleYen = {
      low: Math.round(market.low * YEN) + R,
      mid: Math.round(market.mid * YEN) + R,
      high: Math.round(market.high * YEN) + R
    };
  }
  const staged = ENG.calcBuyoutRangeWithFallback(engineInput, resaleYen);
  const engine = staged.results;
  let lowYen = engine.low.displayPrice;
  if (engine.low.flags.notCalculable && !engine.mid.flags.notCalculable) lowYen = engine.mid.displayPrice;
  const toMan = (v) => (v === null ? null : Math.round(v / YEN * 10) / 10);
  return {
    low: toMan(lowYen), mid: toMan(engine.mid.displayPrice), high: toMan(engine.high.displayPrice),
    stage: staged.stage, floorDisplay: staged.floorDisplay, demolitionBranch: demolitionBranch,
    Rman: Math.round(R / YEN * 10) / 10,
    resaleMidMan: Math.round(resaleYen.mid / YEN)
  };
}

function dispOf(b) { // 現行 calcBuyout の戻り値 → 表示レンジ（万円・小数1桁）
  const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
  return { low: r1(b.low), mid: r1(b.mid), high: r1(b.high), stage: b.stage, floorDisplay: b.floorDisplay };
}

/* ---------- 較正11ケース ---------- */
const M = (buildYear, area, extra) => Object.assign({ buildYear, area, floor: 5, totalFloors: 10, hasElevator: true, orientation: "", reno: "" }, extra || {});
const H = (buildYear, buildingArea, landArea) => ({ buildYear, buildingArea, landArea, structure: "木造" });
const fd = findDistrict;

// [番号, ラベル, 種別, 市, 地区needle, input, 提示相場（万円）, ユーザー感覚（万円）]
const GUT = [
  [1, "中央区・北１条西 65㎡", "mansion", "札幌市中央区", "北１条西", M(2008, 65), 3900, 3000],
  [2, "中央区・大通西 70㎡", "mansion", "札幌市中央区", "大通西", M(2001, 70), 3030, 2350],
  [3, "北区・北８条西 65㎡", "mansion", "札幌市北区", "北８条西", M(2008, 65), 5140, 3800],
  [4, "豊平区・平岸１条 60㎡", "mansion", "札幌市豊平区", "平岸１条", M(2001, 60), 1840, 800],
  [5, "西区・発寒６条 70㎡", "mansion", "札幌市西区", "発寒６条", M(2001, 70), 2060, 1200],
  [6, "清田区・平岡公園東 65㎡", "mansion", "札幌市清田区", "平岡公園東", M(2001, 65), 1300, 800],
  [7, "北区・南あいの里 土地180㎡/建物100㎡", "house", "札幌市北区", "南あいの里", H(2013, 100, 180), 2180, 1200],
  [8, "南区・澄川４条 土地180㎡/建物100㎡", "house", "札幌市南区", "澄川４条", H(2001, 100, 180), 3360, 2180],
  [9, "清田区・平岡公園東 土地200㎡/建物100㎡", "house", "札幌市清田区", "平岡公園東", H(2001, 100, 200), 2840, 2400],
  [10, "手稲区・明日風 土地165㎡/建物100㎡", "house", "札幌市手稲区", "明日風", H(2008, 100, 165), 1830, 1400],
  [11, "東区・東苗穂１４条 土地150㎡/建物100㎡", "house", "札幌市東区", "東苗穂１４条", H(2001, 100, 150), 1260, 800]
];

const gutResults = [];
for (const [no, label, type, city, needle, input, presented, gut] of GUT) {
  const district = fd(city, type, needle);
  const stats = type === "mansion"
    ? (district ? DP.getDistrictStats(city, district, input.buildYear) : DP.getCityStats(city, input.buildYear))
    : (district ? DP.getHouseStats(city, district, input.buildYear) : DP.getHouseCityStats(city, input.buildYear));
  if (!stats) { gutResults.push({ no, label, noData: true }); continue; }
  const market = type === "mansion" ? app.calcMansion(input, stats) : app.calcHouse(input, stats);
  const cur = dispOf(app.calcBuyout(type, input, market));
  const variant = calcBuyoutVariant(type, input, market);
  gutResults.push({
    no, label, type, stage: stats.stage, n: stats.n,
    presented, gut,
    engineMarketMid: Math.round(market.mid), // 万円（係数適用後 = 現行の再販想定 mid）
    cur, variant,
    gutInCurRange: cur.low !== null && gut >= cur.low && gut <= cur.high,
    gutInVarRange: variant.low !== null && gut >= variant.low && gut <= variant.high,
    varMidVsGutPct: variant.mid === null ? null : Math.round((variant.mid - gut) / gut * 1000) / 10,
    curMidVsGutPct: cur.mid === null ? null : Math.round((cur.mid - gut) / gut * 1000) / 10
  });
}

/* ---------- 実績60件バックテスト ---------- */
const G = PS.targetGrossProfit, BANK = PS.bankFee;
function modelP(Sin, RorD, O, r) {
  const F = ENG.resaleFee(Sin);
  const exact = (Sin - RorD - F - BANK - O - G) / (1 + r * PS.interestHoldingYears);
  return exact > 0 ? Math.round(exact) : null;
}

const cases44 = require(path.join(PDIR, "backtest", "cases.json"))
  .filter((c) => c.purchasePrice > 0 && c.resalePrice > 0)
  .map((c) => ({
    id: c.id, batch: c.batch, type: c.type_raw, P: c.purchasePrice, S: c.resalePrice,
    RorD: c.renovationActual || 0, O: c.otherRest, r: c.rate, Osource: "実績内訳"
  }));

// 第5弾16件: excel-analysis-batch5-2026-12-04.md §1.3 の表から転記（万円）。
// [id, 種別, 買取, 売却, 利益, 利率, 売却手数料, リフォーム等, 解体, 保有日数]
// otherRest は表に無いため残差で逆算: O = S − P − 利益 − R − D − 手数料 − 金利近似
// 金利近似 = P × 利率 × 日数/365。案件49は利率「不整合」のため 3.5% で近似（フラグ付き）。
const b5raw = [
  [45, "MS", 280, 650, 77.5, 0.035, 22, 134.0, 0, 269],
  [46, "MS", 600, 1750, 464.2, 0.030, 35, 528.0, 0, 112],
  [47, "土地", 1660, 2530, 376.6, 0.035, 50.6, 0, 300.0, 277],
  [48, "MS", 100, 750, 293.7, 0.035, 22, 230.8, 0, 129],
  [49, "MS", 100, 780, 293.8, 0.035, 22, 200.0, 0, 122],
  [50, "土地", 2500, 3600, 501.4, 0.035, 125.4, 0, 185.0, 355],
  [51, "MS", 300, 1250, 295.6, 0.030, 25, 480.0, 0, 338],
  [52, "戸建", 800, 2400, 382.5, 0.030, 84.4, 933.3, 0, 279],
  [53, "戸建", 800, 1780, 429.5, 0.035, 35.6, 366.2, 0, 137],
  [54, "戸建", 1000, 2280, 420.4, 0.030, 80.2, 700.0, 0, 150],
  [55, "MS", 55, 400, 189.1, 0.030, 22, 47.7, 0, 222],
  [56, "MS", 100, 1200, 557.1, 0.030, 43.2, 376.0, 0, 69],
  [57, "戸建", 350, 1280, 496.6, 0.030, 25.6, 290.1, 0, 242],
  [58, "戸建", 1200, 2980, 466.7, 0.030, 100.0, 1026.7, 0, 185],
  [59, "MS", 50, 480, 179.0, 0.035, 22, 133.0, 0, 135],
  [60, "戸建", 1400, 2130, 310.3, 0.030, 74.5, 206.5, 0, 138]
];
const casesB5 = b5raw.map(([id, type, pman, sman, profman, r, feeman, renman, demman, days]) => {
  const P = pman * YEN, S = sman * YEN, RorD = (renman + demman) * YEN;
  const intApprox = Math.round(P * r * days / 365);
  const O = S - P - profman * YEN - RorD - feeman * YEN - intApprox;
  return { id, batch: 5, type, P, S, RorD, O, r, Osource: "残差逆算（金利近似）" };
});

const allCases = cases44.concat(casesB5);
function btRow(c) {
  const implied = c.S - c.RorD; // implied現状価格
  const Sv = 0.9 * implied + c.RorD; // 変種
  const SvB = 0.9 * c.S; // 変種B（参照）: 再販価格全体に 0.9
  const pCur = modelP(c.S, c.RorD, c.O, c.r);
  const pVar = modelP(Sv, c.RorD, c.O, c.r);
  const pVarB = modelP(SvB, c.RorD, c.O, c.r);
  const err = (pm) => (pm === null ? null : Math.round((pm - c.P) / c.P * 1000) / 10); // %
  return {
    id: c.id, batch: c.batch, type: c.type, Osource: c.Osource,
    Sman: Math.round(c.S / YEN), Rman: Math.round(c.RorD / YEN), PactMan: Math.round(c.P / YEN),
    impliedMan: Math.round(implied / YEN), asIs: c.RorD === 0,
    pCurMan: pCur === null ? null : Math.round(pCur / YEN), pVarMan: pVar === null ? null : Math.round(pVar / YEN), pVarBMan: pVarB === null ? null : Math.round(pVarB / YEN),
    errCurPct: err(pCur), errVarPct: err(pVar), errVarBPct: err(pVarB)
  };
}
const bt = allCases.map(btRow);

function errStats(rows, key) {
  const es = rows.map((x) => x[key]).filter((v) => v !== null).sort((a, b) => a - b);
  const nulls = rows.length - es.length;
  if (!es.length) return { n: 0, nulls };
  const med = es.length % 2 ? es[es.length >> 1] : (es[es.length / 2 - 1] + es[es.length / 2]) / 2;
  const mean = es.reduce((a, b) => a + b, 0) / es.length;
  const q = (p) => es[Math.min(es.length - 1, Math.floor(p * es.length))];
  const within20 = es.filter((e) => Math.abs(e) <= 20).length;
  const within30 = es.filter((e) => Math.abs(e) <= 30).length;
  return {
    n: es.length, nulls, medianPct: Math.round(med * 10) / 10, meanPct: Math.round(mean * 10) / 10,
    q1Pct: q(0.25), q3Pct: q(0.75), minPct: es[0], maxPct: es[es.length - 1],
    within20Pct: Math.round(within20 / es.length * 1000) / 10, within30Pct: Math.round(within30 / es.length * 1000) / 10
  };
}
const groups = {
  all60: bt,
  batch14_44: bt.filter((x) => x.batch <= 4),
  batch5_16: bt.filter((x) => x.batch === 5),
  mansion: bt.filter((x) => x.type === "MS"),
  house: bt.filter((x) => x.type === "戸建"),
  land_ref: bt.filter((x) => x.type === "土地"),
  asIs_R0: bt.filter((x) => x.asIs),
  reno_Rpos: bt.filter((x) => !x.asIs)
};
const btStats = {};
for (const [name, rows] of Object.entries(groups)) {
  btStats[name] = { cur: errStats(rows, "errCurPct"), var: errStats(rows, "errVarPct"), varB: errStats(rows, "errVarBPct") };
}

const out = { gutResults, btStats, bt };
fs.writeFileSync(path.join(__dirname, "model-realignment-results.json"), JSON.stringify(out, null, 1));

/* ---------- コンソール出力 ---------- */
origLog("=== GUT 11 ===");
for (const c of gutResults) {
  if (c.noData) { origLog(`#${c.no} ${c.label} | NO DATA`); continue; }
  const f = (v) => (v === null ? "―" : v);
  origLog(`#${c.no} ${c.label} | 提示相場=${c.presented} エンジン相場mid=${c.engineMarketMid} 感覚=${c.gut}` +
    ` | 現行=${f(c.cur.low)}〜${f(c.cur.high)} (mid ${f(c.cur.mid)}, stage${c.cur.stage}) 感覚との差mid=${c.curMidVsGutPct}% レンジ内=${c.gutInCurRange}` +
    ` | 変種=${f(c.variant.low)}〜${f(c.variant.high)} (mid ${f(c.variant.mid)}, stage${c.variant.stage}) R=${c.variant.Rman}万 感覚との差mid=${c.varMidVsGutPct}% レンジ内=${c.gutInVarRange}`);
}
origLog("=== BT STATS ===");
origLog(JSON.stringify(btStats, null, 1));
