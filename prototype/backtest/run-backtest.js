#!/usr/bin/env node
/* R-2 バックテスト実行スクリプト
 * BT-1 代数再現 / BT-2 標準パラメータ（a: その他費用=実績, b: その他費用=標準プロファイル） / BT-3 表示検証
 * 使い方: node run-backtest.js [--calibrated]   （--calibrated で較正後プロファイル候補を使って BT-2b を再計算）
 */
"use strict";
const fs = require("fs");
const path = require("path");
const engine = require("../buyout-engine.js");
const { PARAMETER_SET } = require("../params.js");
const cases = require("./cases.json");
const calib = require("./calibration.json");

const CALIBRATED = process.argv.includes("--calibrated");
const clone = (o) => JSON.parse(JSON.stringify(o));

const typeOf = (c) => (c.type_raw === "MS" ? "mansion" : c.type_raw === "戸建" ? "house" : "land");
const engineType = (c) => (typeOf(c) === "mansion" ? "mansion" : "house"); // 土地は BT-1 で house 扱い（加算0・解体なし）

// 実績リフォーム費 R を面積階梯の形で流し込むためのパラメータ加工
function forceRenovation(params, R) {
  params.renovationTiers = [
    { area: 50, cost: R }, { area: 60, cost: R }, { area: 90, cost: R },
  ];
  params.houseRenovationSurcharge = 0;
  return params;
}

// ---------- BT-1: 代数再現（実績の全費用・実績利益・実績利率・実績日数をそのまま入れる） ----------
function bt1(c) {
  const p = forceRenovation(clone(PARAMETER_SET), c.renovationActual);
  p.interestRates = [{ rate: c.rate, from: null, to: null }];
  p.interestHoldingYears = c.days / 365;
  p.targetGrossProfit = Math.round(c.profit);
  if (c.resalePrice <= p.resaleFee.threshold) p.resaleFee.flat = c.resaleFeeActual;
  else p.resaleFee.rate = c.resaleFeeActual / c.resalePrice;
  const res = engine.calcBuyout({
    resalePrice: c.resalePrice, propertyType: engineType(c), areaSqm: 60,
    otherCosts: Math.round(c.otherRest),
  }, p);
  return { id: c.id, price: res.price, diff: res.price === null ? null : res.price - c.purchasePrice };
}

// ---------- BT-2: 標準パラメータ（リフォームは実績流用） ----------
function bt2(c, mode, profileOverride) {
  const p = forceRenovation(clone(PARAMETER_SET), c.renovationActual);
  if (profileOverride) p.otherCostProfile = profileOverride;
  let otherCosts;
  if (mode === "a") {
    otherCosts = Math.round(c.otherRest);
  } else {
    otherCosts = engine.estimateOtherCosts({ propertyType: typeOf(c) }, p);
  }
  const res = engine.calcBuyout({
    resalePrice: c.resalePrice, propertyType: engineType(c), areaSqm: 60,
    otherCosts, date: c.buyDate || undefined,
  }, p);
  const dev = res.price === null ? null : (res.price - c.purchasePrice) / c.resalePrice;
  return {
    id: c.id, price: res.price, displayPrice: res.displayPrice,
    cover: res.price !== null && res.price >= c.purchasePrice,
    dev, notCalculable: res.flags.notCalculable, belowLine: res.flags.belowEligibilityLine,
    rateUsed: res.details.interestRate,
  };
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function summarize(rows) {
  const calc = rows.filter((r) => r.price !== null && r.price !== undefined);
  const devs = calc.map((r) => r.dev).filter((v) => v !== null && v !== undefined);
  return {
    n: rows.length, calculable: calc.length,
    coverCount: rows.filter((r) => r.cover).length,
    coverRate: rows.length ? rows.filter((r) => r.cover).length / rows.length : null,
    devMedian: devs.length ? median(devs) : null,
    devMin: devs.length ? Math.min(...devs) : null,
    devMax: devs.length ? Math.max(...devs) : null,
  };
}

// ---------- 実行 ----------
const main = cases.filter((c) => c.batch <= 3);           // 主対象: 第1〜3弾 22件
const ref = cases.filter((c) => c.batch === 4);           // 参考: 第4弾 22件
const gateSet = main.filter((c) => typeOf(c) !== "land" && c.id !== 8); // BT-2 標準対象（土地・案件8除外）
const refSet = ref.filter((c) => typeOf(c) !== "land");

const out = {};
out.bt1 = cases.map(bt1);
out.bt1_main = out.bt1.filter((r) => r.id <= 22);
out.bt1_all_pass = out.bt1.every((r) => r.diff !== null && Math.abs(r.diff) <= 10000);
out.bt1_main_pass = out.bt1_main.every((r) => r.diff !== null && Math.abs(r.diff) <= 10000);
out.bt1_max_abs_diff = Math.max(...out.bt1.map((r) => Math.abs(r.diff || 0)));

out.bt2a = cases.map((c) => bt2(c, "a"));
out.bt2a_gate = summarize(out.bt2a.filter((r) => gateSet.some((g) => g.id === r.id)));
out.bt2a_main_all = summarize(out.bt2a.filter((r) => r.id <= 22));
out.bt2a_ref = summarize(out.bt2a.filter((r) => refSet.some((g) => g.id === r.id)));

let profile = null;
if (CALIBRATED) {
  profile = clone(PARAMETER_SET.otherCostProfile);
  for (const [k, v] of Object.entries(calib.calibratedItems)) {
    if (profile.items[k]) Object.assign(profile.items[k], v);
  }
  profile.status = "calibrated";
}
out.bt2b = cases.map((c) => bt2(c, "b", profile));
out.bt2b_gate = summarize(out.bt2b.filter((r) => gateSet.some((g) => g.id === r.id)));
out.bt2b_ref = summarize(out.bt2b.filter((r) => refSet.some((g) => g.id === r.id)));
out.bt2b_profile = CALIBRATED ? "calibrated" : "provisional";

// BT-3: 表示検証（BT-2a の表示目安 ÷ 実績買取価格）
out.bt3 = out.bt2a.filter((r) => r.displayPrice !== null && gateSet.some((g) => g.id === r.id))
  .map((r) => {
    const c = cases.find((x) => x.id === r.id);
    return { id: r.id, ratio: r.displayPrice / c.purchasePrice, displayPrice: r.displayPrice, actual: c.purchasePrice };
  });
out.bt3_ratios = out.bt3.map((r) => r.ratio);
out.bt3_median = median(out.bt3_ratios);
out.bt3_above = out.bt3.filter((r) => r.ratio > 1).length;

// 案件4 参考: 現状売り（R=0）ではなく面積階梯の最小値 550万円を置いた場合
{
  const c4 = cases.find((c) => c.id === 4);
  const p = clone(PARAMETER_SET); // 階梯そのまま（面積<=50 で 550万円）
  const res = engine.calcBuyout({
    resalePrice: c4.resalePrice, propertyType: "mansion", areaSqm: 50,
    otherCosts: Math.round(c4.otherRest), date: c4.buyDate || undefined,
  }, p);
  out.case4_with_tier_renovation = { price: res.price, notCalculable: res.flags.notCalculable };
}
// 案件8: 分岐確認
{
  const r8 = out.bt2a.find((r) => r.id === 8);
  out.case8_bt2a = r8;
}

fs.writeFileSync(path.join(__dirname, CALIBRATED ? "results-calibrated.json" : "results.json"),
  JSON.stringify(out, null, 1));
console.log(JSON.stringify({
  bt1_all_pass: out.bt1_all_pass, bt1_main_pass: out.bt1_main_pass, bt1_max_abs_diff: out.bt1_max_abs_diff,
  bt1_failures: out.bt1.filter((r) => r.diff === null || Math.abs(r.diff) > 10000),
  bt2a_gate: out.bt2a_gate, bt2a_main_all: out.bt2a_main_all, bt2a_ref: out.bt2a_ref,
  bt2b_profile: out.bt2b_profile, bt2b_gate: out.bt2b_gate, bt2b_ref: out.bt2b_ref,
  bt3_n: out.bt3.length, bt3_median: out.bt3_median, bt3_above: out.bt3_above,
  bt3_min: Math.min(...out.bt3_ratios), bt3_max: Math.max(...out.bt3_ratios),
  case4_with_tier_renovation: out.case4_with_tier_renovation, case8_bt2a: out.case8_bt2a,
}, null, 1));
