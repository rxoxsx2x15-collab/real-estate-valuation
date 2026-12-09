/* model-realignment-v2-sim.js — 内部計算モデルすり合わせ 第2イテレーション（2026-12-04）
 * 本番プロトタイプ（prototype/）は書き換えない。読み取り専用で検証する。
 *
 * 変種2（築帯別転嫁率）: 再販価格 = 現状相場×0.9（= 現行パスの market） + リフォーム費 R × 転嫁率ρ（築年帯別）
 *   ρ 中央値: 〜15年 0.35 / 16〜20年 0.475 / 21〜30年 0.575 / 31年以上 0.9
 *   ρ レンジ端: 〜15年 [0.3, 0.4] / 16〜20年 [0.4, 0.55] / 21〜30年 [0.5, 0.65] / 31年以上 [0.8, 1.0]
 *   戸建て: データ不足のため ρ = 0.9（マンション築古帯水準）を一律仮置き。参考として築帯別ρを当てた値も出す。
 * 変種3（相場連動プレミアム）: 再販価格 = 現状相場×0.9 × (1 + 築帯別プレミアム率π)
 *   π 実測（asis-vs-resale-gap §3.1）: 16〜20年 +11% / 21〜30年 +20% / 31〜40年 +61% / 41年以上 +74%
 *   π 〜15年: 実測が不安定（0〜5年 +6.5% / 6〜10年 −7.5% / 11〜15年 +8.0%）のため +5% で補完（仮置き）
 *   戸建て: プレミアム実測なし。マンションの築帯別πを仮置きする。
 * 築年 = 2026 − 建築年（第1イテレーションの帯判定と同一: 2001年築→25年→21〜30年帯）。
 *
 * バックテスト（実績60件）には築年データが無いため、築帯別パラメータを直接は適用できない。
 * 代わりに (a) 一律ρ/πの感度分析、(b) 案件ごとに実績買取価格を再現する含意転嫁率ρ*・含意プレミアムπ*の逆算分布で検証する。
 * implied現状価格の定義は第1イテレーションと同一（implied = 実績再販価格 S − 実績リフォーム費 R）。
 * 変種2: S_in = 0.9×implied + ρ×R（ρ=1 で変種1と一致）。変種3: S_in = 0.9×implied×(1+π)。
 * 現状売り（R=0）では変種2は変種1と同一。変種3は現状売りにプレミアムを載せない（π=0）扱いを本筋とする。
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const PDIR = path.join(__dirname, "..", "prototype");

/* ---------- ハーネス（第1イテレーションと同方式） ---------- */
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

/* ---------- 築年帯パラメータ ---------- */
const REF_YEAR = 2026;
function ageBand(age) {
  if (age <= 15) return "le15";
  if (age <= 20) return "16-20";
  if (age <= 30) return "21-30";
  if (age <= 40) return "31-40";
  return "41plus";
}
const RHO_CENTER = { le15: 0.35, "16-20": 0.475, "21-30": 0.575, "31-40": 0.9, "41plus": 0.9 };
const RHO_LOW = { le15: 0.3, "16-20": 0.4, "21-30": 0.5, "31-40": 0.8, "41plus": 0.8 };
const RHO_HIGH = { le15: 0.4, "16-20": 0.55, "21-30": 0.65, "31-40": 1.0, "41plus": 1.0 };
const PREMIUM = { le15: 0.05, "16-20": 0.11, "21-30": 0.20, "31-40": 0.61, "41plus": 0.74 };
const HOUSE_RHO_FLAT = 0.9; // 戸建て仮置き（マンション築古帯水準）
const HOUSE_RHO_FLAT_LOW = 0.8, HOUSE_RHO_FLAT_HIGH = 1.0;

/* ---------- 変種計算（アダプタ相当） ---------- */
// buildResale(marketYen {low,mid,high}, R, ctx) -> resaleYen
function calcBuyoutGeneric(type, input, market, buildResale) {
  const demolitionBranch = type === "house" && ENG.isDemolitionBranch("house", input.buildYear);
  const otherCosts = ENG.estimateOtherCosts({ propertyType: type });
  const engineInput = type === "mansion"
    ? { propertyType: "mansion", buildYear: input.buildYear, areaSqm: input.area, otherCosts: otherCosts }
    : { propertyType: "house", buildYear: input.buildYear, areaSqm: input.buildingArea, otherCosts: otherCosts };
  let resaleYen, R = 0;
  if (demolitionBranch) {
    resaleYen = {
      low: Math.round(market.landLow * YEN), mid: Math.round(market.land * YEN), high: Math.round(market.landHigh * YEN)
    };
  } else {
    R = ENG.renovationCost(engineInput.areaSqm, type === "house");
    const mY = { low: Math.round(market.low * YEN), mid: Math.round(market.mid * YEN), high: Math.round(market.high * YEN) };
    resaleYen = buildResale(mY, R);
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
const v1Builder = (mY, R) => ({ low: mY.low + R, mid: mY.mid + R, high: mY.high + R });
const v2Builder = (rho) => (mY, R) => ({ low: Math.round(mY.low + R * rho), mid: Math.round(mY.mid + R * rho), high: Math.round(mY.high + R * rho) });
const v3Builder = (pi) => (mY) => ({ low: Math.round(mY.low * (1 + pi)), mid: Math.round(mY.mid * (1 + pi)), high: Math.round(mY.high * (1 + pi)) });

function dispOf(b) {
  const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
  return { low: r1(b.low), mid: r1(b.mid), high: r1(b.high), stage: b.stage, floorDisplay: b.floorDisplay };
}

/* ---------- 較正11ケース ---------- */
const M = (buildYear, area, extra) => Object.assign({ buildYear, area, floor: 5, totalFloors: 10, hasElevator: true, orientation: "", reno: "" }, extra || {});
const H = (buildYear, buildingArea, landArea) => ({ buildYear, buildingArea, landArea, structure: "木造" });
const fd = findDistrict;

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
  const age = REF_YEAR - input.buildYear;
  const band = ageBand(age);
  const isHouse = type === "house";
  const rhoC = isHouse ? HOUSE_RHO_FLAT : RHO_CENTER[band];
  const rhoLo = isHouse ? HOUSE_RHO_FLAT_LOW : RHO_LOW[band];
  const rhoHi = isHouse ? HOUSE_RHO_FLAT_HIGH : RHO_HIGH[band];
  const pi = PREMIUM[band]; // 戸建てはマンション築帯別πを仮置き
  const cur = dispOf(app.calcBuyout(type, input, market));
  const v1 = calcBuyoutGeneric(type, input, market, v1Builder);
  const v2 = calcBuyoutGeneric(type, input, market, v2Builder(rhoC));
  const v2lo = calcBuyoutGeneric(type, input, market, v2Builder(rhoLo));
  const v2hi = calcBuyoutGeneric(type, input, market, v2Builder(rhoHi));
  const v2band = isHouse ? calcBuyoutGeneric(type, input, market, v2Builder(RHO_CENTER[band])) : null; // 戸建て参考: 築帯別ρ
  const v3 = calcBuyoutGeneric(type, input, market, v3Builder(pi));
  const vs = (x) => (x.mid === null ? null : Math.round((x.mid - gut) / gut * 1000) / 10);
  const inR = (x) => x.low !== null && gut >= x.low && gut <= x.high;
  gutResults.push({
    no, label, type, age, band, rhoC, rhoLo, rhoHi, pi,
    presented, gut, engineMarketMid: Math.round(market.mid),
    cur, v1, v2, v2lo, v2hi, v2band, v3,
    errPct: { cur: vs(cur), v1: vs(v1), v2: vs(v2), v2lo: vs(v2lo), v2hi: vs(v2hi), v2band: v2band ? vs(v2band) : null, v3: vs(v3) },
    inRange: { cur: inR(cur), v1: inR(v1), v2: inR(v2), v3: inR(v3) }
  });
}

function medErr(rows, key) {
  const es = rows.map((r) => r.errPct[key]).filter((v) => v !== null).sort((a, b) => a - b);
  if (!es.length) return null;
  return es.length % 2 ? es[es.length >> 1] : Math.round((es[es.length / 2 - 1] + es[es.length / 2]) / 2 * 10) / 10;
}
const gutSummary = {};
for (const scope of ["all", "mansion", "house"]) {
  const rows = gutResults.filter((r) => !r.noData && (scope === "all" || r.type === scope));
  gutSummary[scope] = {};
  for (const key of ["cur", "v1", "v2", "v2lo", "v2hi", "v3"]) {
    gutSummary[scope][key] = { medianErrPct: medErr(rows, key), inRange: rows.filter((r) => r.inRange[key === "v2lo" || key === "v2hi" ? "v2" : key]).length, n: rows.length };
  }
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
    RorD: c.renovationActual || 0, O: c.otherRest, r: c.rate, profit: c.profit || null, Osource: "実績内訳"
  }));

// 第5弾16件（第1イテレーションと同一転記）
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
  return { id, batch: 5, type, P, S, RorD, O, r, profit: profman * YEN, Osource: "残差逆算（金利近似）" };
});
const allCases = cases44.concat(casesB5);

// 実績買取価格 P を再現する S_in を逆算（含意パラメータ用）
function impliedSin(c) {
  const T = c.P * (1 + c.r * PS.interestHoldingYears) + c.RorD + BANK + c.O + G;
  let s = T + ENG.resaleFee(Math.max(T, 1));
  for (let i = 0; i < 6; i++) s = T + ENG.resaleFee(s);
  return s;
}

function btRow(c) {
  const implied = c.S - c.RorD;
  const SinStar = impliedSin(c);
  const rhoStar = c.RorD > 0 ? Math.round((SinStar - 0.9 * implied) / c.RorD * 1000) / 1000 : null;
  const piStar = c.RorD > 0 && implied > 0 ? Math.round((SinStar / (0.9 * implied) - 1) * 1000) / 1000 : null;
  const row = {
    id: c.id, batch: c.batch, type: c.type, Osource: c.Osource,
    Sman: Math.round(c.S / YEN), Rman: Math.round(c.RorD / YEN), PactMan: Math.round(c.P / YEN),
    impliedMan: Math.round(implied / YEN), asIs: c.RorD === 0,
    rhoStar, piStar,
    errPct: {}
  };
  const err = (pm) => (pm === null ? null : Math.round((pm - c.P) / c.P * 1000) / 10);
  row.errPct.cur = err(modelP(c.S, c.RorD, c.O, c.r));
  row.errPct.v1 = err(modelP(0.9 * implied + c.RorD, c.RorD, c.O, c.r));
  for (const rho of [0.35, 0.475, 0.575, 0.9]) {
    row.errPct["v2_r" + rho] = err(modelP(0.9 * implied + rho * c.RorD, c.RorD, c.O, c.r));
  }
  for (const pi of [0.11, 0.2, 0.35, 0.61]) {
    const Sin = c.RorD > 0 ? 0.9 * implied * (1 + pi) : 0.9 * implied; // 現状売りは π=0（本筋）
    row.errPct["v3_p" + pi] = err(modelP(Sin, c.RorD, c.O, c.r));
  }
  // 整合版: バックアウトにも同じ ρ / π を使う（asis = S − ρR / asis = S ÷ (1+π)）
  for (const rho of [0.35, 0.475, 0.575, 0.9]) {
    row.errPct["v2c_r" + rho] = err(modelP(0.9 * (c.S - rho * c.RorD) + rho * c.RorD, c.RorD, c.O, c.r));
  }
  row.errPct.v3c = err(modelP(0.9 * c.S, c.RorD, c.O, c.r)); // π は相殺され 0.9×S（= 第1イテレーションの変種B）
  row.pV2man = {}; // 代表値のモデル価格（万円）も残す
  for (const rho of [0.475, 0.575]) {
    const pm = modelP(0.9 * implied + rho * c.RorD, c.RorD, c.O, c.r);
    row.pV2man["r" + rho] = pm === null ? null : Math.round(pm / YEN);
  }
  return row;
}
const bt = allCases.map(btRow);

function errStats(rows, key) {
  const es = rows.map((x) => x.errPct[key]).filter((v) => v !== null).sort((a, b) => a - b);
  const nulls = rows.length - es.length;
  if (!es.length) return { n: 0, nulls };
  const med = es.length % 2 ? es[es.length >> 1] : (es[es.length / 2 - 1] + es[es.length / 2]) / 2;
  const q = (p) => es[Math.min(es.length - 1, Math.floor(p * es.length))];
  const within20 = es.filter((e) => Math.abs(e) <= 20).length;
  return {
    n: es.length, nulls, medianPct: Math.round(med * 10) / 10,
    q1Pct: q(0.25), q3Pct: q(0.75), minPct: es[0], maxPct: es[es.length - 1],
    within20Pct: Math.round(within20 / es.length * 1000) / 10
  };
}
function distStats(rows, key) {
  const vs = rows.map((x) => x[key]).filter((v) => v !== null).sort((a, b) => a - b);
  if (!vs.length) return { n: 0 };
  const med = vs.length % 2 ? vs[vs.length >> 1] : (vs[vs.length / 2 - 1] + vs[vs.length / 2]) / 2;
  const q = (p) => vs[Math.min(vs.length - 1, Math.floor(p * vs.length))];
  return {
    n: vs.length, median: Math.round(med * 1000) / 1000,
    q1: q(0.25), q3: q(0.75), min: vs[0], max: vs[vs.length - 1],
    iqr: Math.round((q(0.75) - q(0.25)) * 1000) / 1000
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
const KEYS = ["cur", "v1", "v2_r0.35", "v2_r0.475", "v2_r0.575", "v2_r0.9", "v3_p0.11", "v3_p0.2", "v3_p0.35", "v3_p0.61", "v2c_r0.35", "v2c_r0.475", "v2c_r0.575", "v2c_r0.9", "v3c"];
const btStats = {};
for (const [name, rows] of Object.entries(groups)) {
  btStats[name] = {};
  for (const k of KEYS) btStats[name][k] = errStats(rows, k);
}
const impliedStats = {};
for (const [name, rows] of Object.entries(groups)) {
  impliedStats[name] = { rhoStar: distStats(rows, "rhoStar"), piStar: distStats(rows, "piStar") };
}
// ρ* の帯域分布（R>0 のみ）
const rpos = bt.filter((x) => !x.asIs && x.rhoStar !== null);
const rhoBandShare = {
  n: rpos.length,
  lt0_3: rpos.filter((x) => x.rhoStar < 0.3).length,
  b0_3_0_5: rpos.filter((x) => x.rhoStar >= 0.3 && x.rhoStar < 0.5).length,
  b0_5_0_65: rpos.filter((x) => x.rhoStar >= 0.5 && x.rhoStar < 0.65).length,
  b0_65_0_8: rpos.filter((x) => x.rhoStar >= 0.65 && x.rhoStar < 0.8).length,
  b0_8_1_0: rpos.filter((x) => x.rhoStar >= 0.8 && x.rhoStar <= 1.0).length,
  gt1_0: rpos.filter((x) => x.rhoStar > 1.0).length
};

// 実績利益の分布（ρ* の解釈用: ρ* は粗利目標200万円との乖離を吸収する）
function profitStats(rows) {
  const vs = rows.map((c) => c.profit).filter((v) => v !== null && v !== undefined).map((v) => Math.round(v / YEN)).sort((a, b) => a - b);
  if (!vs.length) return { n: 0 };
  const med = vs.length % 2 ? vs[vs.length >> 1] : (vs[vs.length / 2 - 1] + vs[vs.length / 2]) / 2;
  const q = (p) => vs[Math.min(vs.length - 1, Math.floor(p * vs.length))];
  return { n: vs.length, medianMan: med, q1Man: q(0.25), q3Man: q(0.75), minMan: vs[0], maxMan: vs[vs.length - 1], lt200: vs.filter((v) => v < 200).length };
}
const profitByGroup = {
  all: profitStats(allCases),
  reno_Rpos: profitStats(allCases.filter((c) => c.RorD > 0)),
  asIs_R0: profitStats(allCases.filter((c) => c.RorD === 0))
};

const out = { gutResults, gutSummary, btStats, impliedStats, rhoBandShare, profitByGroup, bt };
fs.writeFileSync(path.join(__dirname, "model-realignment-v2-results.json"), JSON.stringify(out, null, 1));

/* ---------- コンソール出力 ---------- */
origLog("=== GUT 11 ===");
for (const c of gutResults) {
  if (c.noData) { origLog(`#${c.no} ${c.label} | NO DATA`); continue; }
  const f = (x) => (x.mid === null ? "価格なし" : `${x.low}〜${x.high} (mid ${x.mid})`);
  origLog(`#${c.no} ${c.label} | 築${c.age}年(${c.band}) ρ=${c.rhoC} π=${c.pi} 感覚=${c.gut}`);
  origLog(`   現行=${f(c.cur)} [${c.errPct.cur}%] | 変種1=${f(c.v1)} [${c.errPct.v1}%]`);
  origLog(`   変種2=${f(c.v2)} [${c.errPct.v2}%] (端: 低ρ=${f(c.v2lo)} [${c.errPct.v2lo}%] / 高ρ=${f(c.v2hi)} [${c.errPct.v2hi}%])${c.v2band ? ` | 戸建て参考・築帯別ρ=${f(c.v2band)} [${c.errPct.v2band}%]` : ""}`);
  origLog(`   変種3=${f(c.v3)} [${c.errPct.v3}%] | レンジ内: 現行=${c.inRange.cur} 変種1=${c.inRange.v1} 変種2=${c.inRange.v2} 変種3=${c.inRange.v3}`);
}
origLog("=== GUT SUMMARY (mid誤差中央値%) ===");
origLog(JSON.stringify(gutSummary, null, 1));
origLog("=== BT STATS ===");
origLog(JSON.stringify(btStats, null, 1));
origLog("=== IMPLIED PARAMS ===");
origLog(JSON.stringify(impliedStats, null, 1));
origLog("=== RHO* BAND SHARE ===");
origLog(JSON.stringify(rhoBandShare, null, 1));
origLog("=== PROFIT BY GROUP (万円) ===");
origLog(JSON.stringify(profitByGroup, null, 1));
