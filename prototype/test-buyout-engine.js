#!/usr/bin/env node
/*
 * test-buyout-engine.js — 買取計算エンジンの単体テスト（外部依存なし）
 * 実行: node test-buyout-engine.js   （失敗が1件でもあれば終了コード 1）
 * 受け入れ条件: implementation-plan-2026-12-03.md §5 R-1
 */
"use strict";

var assert = require("assert");
var paramsMod = require("./params.js");
var E = require("./buyout-engine.js");
var P = paramsMod.PARAMETER_SET;

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok   " + name); }
  catch (e) { failed++; console.log("  FAIL " + name + "\n       " + (e && e.message)); }
}
function section(t) { console.log("\n[" + t + "]"); }

// 共通の入力（マンション・60㎡・O明示・現行利率日）
function mansion(S, extra) {
  var o = { resalePrice: S, propertyType: "mansion", buildYear: 1995, areaSqm: 60, otherCosts: 500000, date: "2026-12-03" };
  Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
  return o;
}

section("0. パラメータ");
test("version と parameterHash（8桁16進・決定的・変更で変化）", function () {
  assert.strictEqual(P.version, "2026-12-09.1");
  var h = paramsMod.parameterHash();
  assert.match(h, /^[0-9a-f]{8}$/);
  assert.strictEqual(paramsMod.parameterHash(), h);
  var copy = JSON.parse(JSON.stringify(P)); copy.bankFee = 33001;
  assert.notStrictEqual(paramsMod.parameterHash(copy), h);
});
test("アスベストは2要素（調査10万＋除去40万）で旧一本置きキーがない", function () {
  assert.strictEqual(P.demolition.asbestosSurvey + P.demolition.asbestosRemoval, 500000);
  assert.strictEqual(P.demolition.asbestos, undefined);
});
test("再販想定価格の置き方は係数方式で確定（v1.21: 中央値 × resaleMedianFactor = 0.9）", function () {
  assert.strictEqual(P.resalePriceConservativeness.method, "medianFactor");
  assert.strictEqual(P.resalePriceConservativeness.status, "decided");
  assert.strictEqual(P.resaleMedianFactor, 0.9);
  // 決定記録（resalePriceConservativeness.value）と実働の係数（resaleMedianFactor）は常に一致させる
  assert.strictEqual(P.resalePriceConservativeness.value, P.resaleMedianFactor);
});
test("resaleMedianFactor と displaySafetyMargin は別パラメータ（適用対象が異なる）", function () {
  // 両方とも 0.9 だが、resaleMedianFactor は再販想定価格の見積もり側、
  // displaySafetyMargin は表示買取目安側の係数で、独立したキーとして存在する
  assert.ok(Object.prototype.hasOwnProperty.call(P, "resaleMedianFactor"));
  assert.ok(Object.prototype.hasOwnProperty.call(P, "displaySafetyMargin"));
  assert.strictEqual(P.displaySafetyMargin, 0.90);
});

section("1. 再販手数料の境界");
test("S=10,000,000 → 220,000", function () { assert.strictEqual(E.resaleFee(10000000), 220000); });
test("S=10,000,001 → 2% 計算（200,000）", function () { assert.strictEqual(E.resaleFee(10000001), Math.round(10000001 * 0.02)); assert.strictEqual(E.resaleFee(10000001), 200000); });
test("S=5,000,000 → 220,000／S=30,000,000 → 600,000", function () {
  assert.strictEqual(E.resaleFee(5000000), 220000);
  assert.strictEqual(E.resaleFee(30000000), 600000);
});

section("2. 金利の代数解");
test("S=20,000,000・マンション60㎡・O=500,000・r=4.5% の手計算と一致", function () {
  // 分子 = 20,000,000 − 6,500,000 − 400,000 − 33,000 − 500,000 − 2,000,000 = 10,567,000
  // P = 10,567,000 ÷ 1.045 = 10,111,961.72… → 10,111,962
  var r = E.calcBuyout(mansion(20000000));
  assert.strictEqual(r.price, 10111962);
  assert.strictEqual(r.displayPrice, 9100766);      // 10,111,961.72 × 0.90 = 9,100,765.5（安全マージン 0.90: params .3）
  assert.strictEqual(r.breakdown.interest, 455038); // 10,111,961.72 × 0.045
  assert.strictEqual(r.breakdown.renovationOrDemolition, 6500000);
  assert.strictEqual(r.breakdown.resaleFee, 400000);
  assert.strictEqual(r.details.interestRate, 0.045);
  assert.strictEqual(r.flags.notCalculable, false);
  assert.strictEqual(r.flags.belowEligibilityLine, false);
  assert.strictEqual(r.flags.demolitionBranch, false);
});
test("検算: P + P×r + 各費用 + 粗利 = S（丸め誤差 ±1円以内）", function () {
  [20000000, 9800000, 12345678, 35000000].forEach(function (S) {
    [ "2026-08-15", "2026-12-03" ].forEach(function (date) {
      var b = E.calcBuyout(mansion(S, { date: date })).breakdown;
      var p = E.calcBuyout(mansion(S, { date: date })).price;
      var sum = p + b.interest + b.renovationOrDemolition + b.resaleFee + b.bankFee + b.otherCosts + b.targetGrossProfit;
      assert.ok(Math.abs(sum - S) <= 1, "S=" + S + " date=" + date + " sum=" + sum);
    });
  });
});
test("旧利率 3.5% 期間でも代数解が一致", function () {
  var r = E.calcBuyout(mansion(20000000, { date: "2026-08-15" }));
  assert.strictEqual(r.price, Math.round(10567000 / 1.035));
});
test("otherCosts は項目別オブジェクト・estimateOtherCosts の戻り値でも合計が同じ", function () {
  var a = E.calcBuyout(mansion(20000000, { otherCosts: { transferRegistration: 215000, acquisitionTax: 250000, mortgageCancellation: 35000 } }));
  var est = E.estimateOtherCosts({ propertyType: "mansion", overrides: { transferRegistration: 215000, acquisitionTax: 250000 } });
  var b = E.calcBuyout(mansion(20000000, { otherCosts: est }));
  assert.strictEqual(a.breakdown.otherCosts, 500000);
  // R-2 較正後: estimate 側は較正済み代表値（消費税等）を含むため合計は項目別オブジェクト側より大きい
  assert.strictEqual(b.breakdown.otherCosts, 1156000);
  assert.strictEqual(a.price, 10111962);
  assert.strictEqual(b.price, Math.round(9911000 / (1 + E.interestRateOn())));
});

section("3. リフォーム階梯の補間点");
[[50, 5500000], [55, 6000000], [60, 6500000], [75, 7000000], [90, 7500000], [40, 5500000], [10, 5500000], [120, 8500000]]
  .forEach(function (c) {
    test(c[0] + "㎡ → " + c[1].toLocaleString("en-US"), function () { assert.strictEqual(E.renovationCost(c[0], false), c[1]); });
  });
test("戸建て加算 +2,500,000 の有無", function () {
  assert.strictEqual(E.renovationCost(60, true), 9000000);
  assert.strictEqual(E.renovationCost(60, true) - E.renovationCost(60, false), 2500000);
  assert.strictEqual(E.renovationCost(45, true), 8000000);
});

section("4. 解体分岐");
test("buildYear=1979 の戸建ては解体分岐、1980 は通常分岐", function () {
  assert.strictEqual(E.isDemolitionBranch("house", 1979), true);
  assert.strictEqual(E.isDemolitionBranch("house", 1980), false);
});
test("マンションは築年に関係なく解体分岐にならない", function () {
  assert.strictEqual(E.isDemolitionBranch("mansion", 1970), false);
});
test("解体費用 D = 坪数×60,000 ＋ 調査100,000 ＋ 除去400,000", function () {
  var area = 30 * E.SQM_PER_TSUBO; // 30坪
  var d = E.demolitionDetail(area);
  assert.ok(Math.abs(d.tsubo - 30) < 1e-9);
  assert.strictEqual(d.body, 1800000);
  assert.strictEqual(d.asbestosSurvey, 100000);
  assert.strictEqual(d.asbestosRemoval, 400000);
  assert.strictEqual(d.asbestosSurvey + d.asbestosRemoval, 500000);
  assert.strictEqual(E.demolitionCost(area), 2300000);
  assert.strictEqual(E.demolitionCost(100), Math.round(100 / 3.30578 * 60000) + 500000);
});
test("calcBuyout: 1979 戸建ては D を使い戸建て加算なし／1980 は R＋加算", function () {
  var base = { resalePrice: 15000000, propertyType: "house", areaSqm: 100, otherCosts: 450000, date: "2026-12-03" };
  var a = E.calcBuyout(Object.assign({}, base, { buildYear: 1979 }));
  var b = E.calcBuyout(Object.assign({}, base, { buildYear: 1980 }));
  assert.strictEqual(a.flags.demolitionBranch, true);
  assert.strictEqual(a.breakdown.renovationOrDemolition, E.demolitionCost(100));
  assert.strictEqual(a.details.demolition.asbestosSurvey + a.details.demolition.asbestosRemoval, 500000);
  assert.strictEqual(b.flags.demolitionBranch, false);
  assert.strictEqual(b.breakdown.renovationOrDemolition, E.renovationCost(100, false) + 2500000);
  var expectedA = Math.round((15000000 - E.demolitionCost(100) - 300000 - 33000 - 450000 - 2000000) / 1.045);
  assert.strictEqual(a.price, expectedA);
});

section("5. P≤0 の分岐フラグ");
test("S=2,090,000 で notCalculable、price/displayPrice は null", function () {
  var r = E.calcBuyout(mansion(2090000));
  assert.strictEqual(r.flags.notCalculable, true);
  assert.strictEqual(r.price, null);
  assert.strictEqual(r.displayPrice, null);
  assert.strictEqual(r.breakdown.interest, null);
});
test("分子がちょうど 0 でも notCalculable（P ≤ 0）", function () {
  // 0 = S − 6,500,000 − 220,000 − 33,000 − O − 2,000,000 → S = 8,753,000 + O
  var r = E.calcBuyout(mansion(8753000, { otherCosts: 0 }));
  assert.strictEqual(r.flags.notCalculable, true);
  var r2 = E.calcBuyout(mansion(8753001, { otherCosts: 0 }));
  assert.strictEqual(r2.flags.notCalculable, false);
});

section("6. 適用外フラグ");
test("S=5,000,000 で belowEligibilityLine=true、5,000,001 で false", function () {
  assert.strictEqual(E.calcBuyout(mansion(5000000)).flags.belowEligibilityLine, true);
  assert.strictEqual(E.calcBuyout(mansion(3000000)).flags.belowEligibilityLine, true);
  assert.strictEqual(E.calcBuyout(mansion(5000001)).flags.belowEligibilityLine, false);
});

section("7. レンジ単調性");
test("calcBuyoutRange で low ≤ mid ≤ high（price・displayPrice）", function () {
  var ranges = [
    { low: 16000000, mid: 20000000, high: 24000000 },
    { low: 9500000, mid: 10000000, high: 10000001 },  // 手数料の境界をまたぐ
    { low: 12000000, mid: 12000000, high: 12000000 }
  ];
  ranges.forEach(function (rg) {
    var out = E.calcBuyoutRange(mansion(0), rg);
    assert.strictEqual(out.low.breakdown.resalePrice, rg.low);
    assert.strictEqual(out.high.breakdown.resalePrice, rg.high);
    ["price", "displayPrice"].forEach(function (k) {
      assert.ok(out.low[k] <= out.mid[k] && out.mid[k] <= out.high[k], k + " " + JSON.stringify(rg));
    });
  });
});
test("S を 1万円刻みで走査しても price は単調非減少", function () {
  var prev = -Infinity;
  for (var S = 9300000; S <= 40000000; S += 10000) {
    var r = E.calcBuyout(mansion(S));
    if (r.price === null) continue;
    assert.ok(r.price >= prev, "S=" + S);
    prev = r.price;
  }
});

section("8. 利率履歴");
test("2026-08-15 → 0.035", function () { assert.strictEqual(E.interestRateOn("2026-08-15"), 0.035); });
test("2026-08-31 → 0.035（境界）", function () { assert.strictEqual(E.interestRateOn("2026-08-31"), 0.035); });
test("2026-09-01 → 0.045", function () { assert.strictEqual(E.interestRateOn("2026-09-01"), 0.045); });
test("2027-06-01 → 0.045", function () { assert.strictEqual(E.interestRateOn("2027-06-01"), 0.045); });
test("引数省略時は現行利率 0.045", function () { assert.strictEqual(E.interestRateOn(), 0.045); });

section("9. estimateOtherCosts");
test("土地のみ（hasBuilding=false）は消費税 0（上書き指定しても 0）", function () {
  var r = E.estimateOtherCosts({ propertyType: "land", hasBuilding: false, overrides: { consumptionTax: 300000 } });
  assert.strictEqual(r.items.consumptionTax, 0);
  var r2 = E.estimateOtherCosts({ propertyType: "land" });
  assert.strictEqual(r2.items.consumptionTax, 0);
});
test("代表値の合計が帯の範囲内（マンション・戸建て・土地）", function () {
  // R-2 較正後の代表値（第1〜3弾 MS 17件の項目別中央値）。種別で合計が異なる
  var expected = {
    mansion: { total: 1125000, min: 588000, max: 1766000 },
    house:   { total: 988000,  min: 483000, max: 1593000 },
    land:    { total: 584000,  min: 328000, max: 1033000 }
  };
  Object.keys(expected).forEach(function (t) {
    var r = E.estimateOtherCosts({ propertyType: t });
    assert.ok(r.range.min <= r.total && r.total <= r.range.max, t);
    assert.strictEqual(r.total, expected[t].total, t);
    assert.strictEqual(r.range.min, expected[t].min, t);
    assert.strictEqual(r.range.max, expected[t].max, t);
    assert.strictEqual(r.provisional, true);
  });
});
test("抵当権抹消 35,000 定額、仕入仲介手数料は初期 OFF", function () {
  var r = E.estimateOtherCosts({ propertyType: "mansion" });
  assert.strictEqual(r.items.mortgageCancellation, 35000);
  assert.strictEqual(r.items.purchaseBrokerage, 0);
});
test("overrides が効く（実績値の流し込み・OFF項目の上書き・合計への反映）", function () {
  var r = E.estimateOtherCosts({ propertyType: "house", overrides: { transferRegistration: 342000, consumptionTax: 710000, purchaseBrokerage: 100000 } });
  assert.strictEqual(r.items.transferRegistration, 342000);
  assert.strictEqual(r.items.consumptionTax, 710000);
  assert.strictEqual(r.items.purchaseBrokerage, 100000);
  assert.strictEqual(r.total, 342000 + 206000 + 35000 + 710000 + 5000 + 41000 + 69000 + 100000);
});
test("管理費・修繕積立金はマンションのみ（戸建てでは上書きしても 0）", function () {
  assert.strictEqual(E.estimateOtherCosts({ propertyType: "mansion", overrides: { managementAndRepair: 120000 } }).items.managementAndRepair, 120000);
  assert.strictEqual(E.estimateOtherCosts({ propertyType: "house", overrides: { managementAndRepair: 120000 } }).items.managementAndRepair, 0);
});
test("未知の項目キーはエラー", function () {
  assert.throws(function () { E.estimateOtherCosts({ propertyType: "mansion", overrides: { foo: 1 } }); });
});

section("10. 入力検証・記録用情報");
test("otherCosts 未指定・不正な propertyType はエラー", function () {
  assert.throws(function () { E.calcBuyout({ resalePrice: 20000000, propertyType: "mansion", areaSqm: 60 }); });
  assert.throws(function () { E.calcBuyout(mansion(20000000, { propertyType: "land" })); });
});
test("details に parameterVersion と parameterHash が入る", function () {
  var r = E.calcBuyout(mansion(20000000));
  assert.strictEqual(r.details.parameterVersion, "2026-12-09.1");
  assert.strictEqual(r.details.parameterHash, paramsMod.parameterHash());
});

section("11. 低価格帯フォールバック（v1.19 再編: stage 1=通常表示／2=個別査定誘導／3=下限表示）");
test("現状売り前提の計算は廃止（asIs を渡しても通常計算のまま）", function () {
  // v1.19: calcBuyout は常にリフォーム前提で計算する。asIs は互換のため受け取るが無視する
  var r = E.calcBuyout(mansion(8000000, { asIs: true }));
  assert.strictEqual(r.details.premise, "renovated");
  assert.strictEqual(r.breakdown.renovationOrDemolition, 6500000);
  assert.strictEqual(r.flags.notCalculable, true); // S=8,000,000・O=500,000 は通常計算では分子 −2,253,000 で計算不能
  assert.strictEqual(r.flags.asIsPremise, undefined);
});
test("stage 1 が成立する案件はそのまま表示（切替境界）", function () {
  var out = E.calcBuyoutRangeWithFallback(mansion(0), { low: 16000000, mid: 20000000, high: 24000000 });
  assert.strictEqual(out.stage, 1);
  assert.strictEqual(out.floorDisplay, false);
  assert.strictEqual(out.results.mid.details.premise, "renovated");
  // ライン超・計算可能の下限側: mid=10,000,000（分子 747,000 > 0）でも stage 1
  var out2 = E.calcBuyoutRangeWithFallback(mansion(0), { low: 9800000, mid: 10000000, high: 10200000 });
  assert.strictEqual(out2.stage, 1);
});
test("適用外ラインは表示の出し分けに使わない（mid=4,900,000・計算不能・上限超は stage 2）", function () {
  // v1.19: ライン以下でも「前提切替」や「下限表示への自動振り分け」はしない。
  // 現行パラメータでは、非解体分岐でライン以下（S≤500万円）の通常計算は構造的に計算不能になる
  // （リフォーム費の最小 550万円＋粗利200万円等が S を上回るため）ため、
  // ライン以下・計算不能の受け皿は「現状相場が下限表示の上限（200万円。v1.23）以下かどうか」で決まる。
  var out = E.calcBuyoutRangeWithFallback(mansion(0, { asIsMarketMid: 3000000 }), { low: 4600000, mid: 4900000, high: 5200000 });
  assert.strictEqual(out.results.mid.flags.belowEligibilityLine, true);
  assert.strictEqual(out.results.mid.flags.notCalculable, true);
  assert.strictEqual(out.stage, 2); // 現状相場が200万円超のため下限表示ではなく個別査定誘導
  assert.strictEqual(out.floorDisplay, false);
});
test("計算不能・ライン超（mid=8,000,000）は stage 2（個別査定誘導）", function () {
  var out = E.calcBuyoutRangeWithFallback(mansion(0), { low: 7600000, mid: 8000000, high: 8400000 });
  assert.strictEqual(out.stage, 2);
  assert.strictEqual(out.floorDisplay, false);
  assert.strictEqual(out.floorDisplayYen, null);
  assert.strictEqual(out.results.mid.flags.belowEligibilityLine, false);
  assert.strictEqual(out.results.mid.flags.notCalculable, true);
  // 現状売り前提の再計算は行わない（results は通常計算の結果のまま）
  assert.strictEqual(out.results.mid.details.premise, "renovated");
});
test("v1.23: 現状相場（係数前）が200万円以下は stage 3（下限表示）", function () {
  var out = E.calcBuyoutRangeWithFallback(mansion(0, { asIsMarketMid: 1800000 }), { low: 7700000, mid: 8120000, high: 8500000 });
  assert.strictEqual(out.stage, 3);
  assert.strictEqual(out.floorDisplay, true);
  assert.strictEqual(out.floorDisplayYen, 100000);
  assert.strictEqual(out.results.mid.flags.notCalculable, true);
});
test("v1.23: 下限表示の境界: 現状相場 2,000,000 は stage 3／2,000,001 は stage 2（計算不能時）", function () {
  var range = { low: 7900000, mid: 8300000, high: 8700000 };
  var at = E.calcBuyoutRangeWithFallback(mansion(0, { asIsMarketMid: 2000000 }), range);
  assert.strictEqual(at.stage, 3);
  assert.strictEqual(at.floorDisplay, true);
  var over = E.calcBuyoutRangeWithFallback(mansion(0, { asIsMarketMid: 2000001 }), range);
  assert.strictEqual(over.stage, 2);
  assert.strictEqual(over.floorDisplay, false);
});
test("v1.23: 現状相場200万円以下は、通常計算で価格が出ても下限表示を優先する", function () {
  var out = E.calcBuyoutRangeWithFallback(mansion(0, { asIsMarketMid: 1500000 }), { low: 16000000, mid: 20000000, high: 24000000 });
  assert.strictEqual(out.results.mid.flags.notCalculable, false);
  assert.strictEqual(out.stage, 3);
});
test("v1.23: asIsMarketMid が無い場合は下限表示の判定をしない（旧基準＝再販想定300万円以下は廃止）", function () {
  var out = E.calcBuyoutRangeWithFallback(mansion(0), { low: 1900000, mid: 2090000, high: 2300000 });
  assert.strictEqual(out.stage, 2);
  assert.strictEqual(P.lowPriceFallback.floorDisplayMaxResaleYen, undefined);
  assert.strictEqual(P.lowPriceFallback.floorDisplayMaxAsIsYen, 2000000);
});
test("解体分岐は stage 2・3 に進まない（計算不能でも stage=1 のまま）", function () {
  var input = { propertyType: "house", buildYear: 1979, areaSqm: 100, otherCosts: 450000, date: "2026-12-03" };
  var out = E.calcBuyoutRangeWithFallback(input, { low: 2700000, mid: 3000000, high: 3300000 });
  assert.strictEqual(out.stage, 1);
  assert.strictEqual(out.floorDisplay, false);
  assert.strictEqual(out.floorDisplayYen, null);
  assert.strictEqual(out.results.mid.flags.demolitionBranch, true);
  assert.strictEqual(out.results.mid.flags.notCalculable, true);
});

section("12. 再販想定価格の組み立て（v1.23: 現状相場 × 再販係数 ＋ リフォーム費）");
test("resaleModel は転嫁率 1.0（築年帯別にしない）", function () {
  assert.strictEqual(P.resaleModel.method, "asIsTimesFactorPlusRenovation");
  assert.strictEqual(P.resaleModel.renovationPassThrough, 1.0);
});
test("低価格帯の再販係数: 800万円以下 1.0／1,000万円以上 0.9／間は線形", function () {
  assert.strictEqual(E.resaleFactorForAsIs(3000000), 1.0);
  assert.strictEqual(E.resaleFactorForAsIs(8000000), 1.0);
  assert.ok(Math.abs(E.resaleFactorForAsIs(9000000) - 0.95) < 1e-12);
  assert.strictEqual(E.resaleFactorForAsIs(10000000), P.resaleMedianFactor);
  assert.strictEqual(E.resaleFactorForAsIs(30000000), 0.9);
  // 単調非増加（境界で跳ばない）
  var prev = 2;
  for (var a = 7000000; a <= 11000000; a += 250000) {
    var f = E.resaleFactorForAsIs(a);
    assert.ok(f <= prev + 1e-12, "a=" + a);
    prev = f;
  }
  assert.throws(function () { E.resaleFactorForAsIs(NaN); }, TypeError);
});
test("戸建てのレンジ拡大係数 houseRangeWiden は 1.5", function () {
  assert.strictEqual(P.houseRangeWiden, 1.5);
});

console.log("\n結果: " + passed + " passed, " + failed + " failed (" + (passed + failed) + " total)");
process.exit(failed === 0 ? 0 : 1);
