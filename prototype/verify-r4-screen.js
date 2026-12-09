/* ============================================================
R-4 / S-6: 境界値の画面フロー確認（Node、外部依存なし）
実ブラウザは使わず、DOMスタブで app.js を読み込み showResult() の画面フローを検証する。
実行: node verify-r4-screen.js
============================================================ */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

/* ---------- DOM / window スタブ ---------- */
const resultEl = {
  innerHTML: "",
  classList: { remove: function () {}, add: function () {} },
  scrollIntoView: function () {}
};
const detailEl = {
  innerHTML: "",
  classList: { remove: function () {}, add: function () {} },
  scrollIntoView: function () {}
};
// 詳細フォームの入力欄スタブ（id ごとに value / checked を保持する）
const fieldEls = {};
function fieldEl(id) {
  if (!fieldEls[id]) {
    fieldEls[id] = {
      value: "", checked: false, innerHTML: "",
      classList: { remove: function () {}, add: function () {} },
      scrollIntoView: function () {}
    };
  }
  return fieldEls[id];
}
global.document = {
  getElementById: function (id) {
    if (id === "result") return resultEl;
    if (id === "detail") return detailEl;
    if (id.indexOf("d-") === 0) return fieldEl(id);
    return null;
  },
  addEventListener: function () {}
};
global.window = { dataLayer: [] };

/* ---------- 依存の読み込み（app.js はグローバル参照する） ---------- */
const params = require("./params.js");
globalThis.PARAMETER_SET = params.PARAMETER_SET;
globalThis.parameterHash = params.parameterHash;
globalThis.BuyoutEngine = require("./buyout-engine.js");
globalThis.DetailLead = require("./detail-form.js");
globalThis.MANSION_AGG = require("./mansion-data.js"); // v1.20: マンション実データ（集計DBの同梱ファイル）
globalThis.HOUSE_AGG = require("./house-data.js"); // v1.22: 戸建て実データ（集計DBの同梱ファイル）

const origLog = console.log;
console.log = function () {}; // trackEvent の [GA4 stub] ログを抑止
const appSrc = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
vm.runInThisContext(
  appSrc + ";globalThis.__r4 = { showResult: showResult, calcBuyout: calcBuyout, calcHouse: calcHouse, calcMansion: calcMansion, openDetailForm: openDetailForm, submitDetailForm: submitDetailForm, beginInsufficientRecord: beginInsufficientRecord, showNoDataGuide: showNoDataGuide, getDataProvider: function () { return DataProvider; }, getRecord: function () { return lastAssessmentRecord; }, getAssessmentId: function () { return currentAssessmentId; } };",
  { filename: "app.js" }
);
console.log = origLog;
const app = globalThis.__r4;

/* ---------- テスト補助 ---------- */
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  OK   " + name); }
  else { fail++; console.log("  NG   " + name + (detail ? "  -- " + detail : "")); }
}
function run(type, input, stats, market) {
  resultEl.innerHTML = "";
  const saved = console.log;
  console.log = function () {};
  try { app.showResult(type, input, stats, market); }
  finally { console.log = saved; }
  return resultEl.innerHTML;
}
function lastEvent() { return window.dataLayer[window.dataLayer.length - 1]; }

const STATS_OK = { unitMedian: 30, q1Ratio: 0.9, q3Ratio: 1.1, landUnit: 20, n: 12, level: 0 };
const STATS_FEW = { unitMedian: 15, q1Ratio: 0.85, q3Ratio: 1.17, landUnit: 7.5, n: 2, level: 2 };
const HOUSE = { buildYear: 2000, buildingArea: 60, landArea: 100, structure: "木造" };
const MANSION = { buildYear: 2005, area: 70, floor: 5, totalFloors: 10, hasElevator: true, orientation: "", reno: "" };
// 万円単位の相場。land 系は十分大きくしておく（解体分岐でも適用外・計算不能にならない値）
function houseMarket(mid) {
  return { low: mid * 0.95, mid: mid, high: mid * 1.05, land: 2000, landLow: 1900, landHigh: 2100 };
}
// v1.23: 再販想定価格 S（万円）を狙って作る戸建て相場。S = 相場 × 再販係数 ＋ リフォーム費 のうち、
// 現状相場を十分大きく置いて係数を 0.9 側（相場の掛け替えなし）に固定し、相場 = S − リフォーム費 とする
const HOUSE_R_MAN = 900; // HOUSE（延床60㎡）: 面積階梯 650万円 ＋ 戸建て加算 250万円（実値は [1] の前提チェックで検証する）
function houseMarketForResale(Sman) {
  const m = Sman - HOUSE_R_MAN;
  return { low: m * 0.95, mid: m, high: m * 1.05, land: 2000, landLow: 1900, landHigh: 2100, asIsMid: 2000, resaleScalable: m };
}

const DEMOLITION_NOTE = "建物を解体して土地として売却する前提で目安を計算しています";
const AS_IS_NOTE = "お部屋の状態によっては、現状のまま売却できる場合もあります。その場合は、担当者が状態を確認したうえで正式に査定します。";

/* ---------- 1. 手数料境界 ---------- */
console.log("[1] 再販仲介手数料の境界（1,000万円）");
{
  check("前提: 戸建て延床60㎡のリフォーム費（加算込み）は 900万円",
    globalThis.BuyoutEngine.renovationCost(HOUSE.buildingArea, true) === HOUSE_R_MAN * 10000);
  run("house", HOUSE, STATS_OK, houseMarketForResale(1000));
  const rec = app.getRecord();
  const bd = rec.buyout.engine.mid.breakdown;
  check("通常分岐で計算している", rec.buyout.demolitionBranch === false);
  check("S=10,000,000円ちょうど", bd.resalePrice === 10000000, "S=" + bd.resalePrice);
  check("S=1,000万円ちょうど → resaleFee=220,000", bd.resaleFee === 220000, "resaleFee=" + bd.resaleFee);

  run("house", HOUSE, STATS_OK, houseMarketForResale(1000.01)); // S=10,000,100円
  const bd2 = app.getRecord().buyout.engine.mid.breakdown;
  check("S=1,000万円を少し超える（" + bd2.resalePrice + "円）→ resaleFee=round(S×0.02)",
    bd2.resalePrice > 10000000 && bd2.resaleFee === Math.round(bd2.resalePrice * 0.02),
    "resaleFee=" + bd2.resaleFee);

  run("house", HOUSE, STATS_OK, houseMarketForResale(1001)); // S=10,010,000円
  const bd3 = app.getRecord().buyout.engine.mid.breakdown;
  check("S=1,001万円 → resaleFee=" + Math.round(10010000 * 0.02), bd3.resaleFee === Math.round(10010000 * 0.02), "resaleFee=" + bd3.resaleFee);
}

/* ---------- 2. 適用外ライン（500万円）の境界 ---------- */
console.log("[2] 適用外ライン（500万円）: 非解体分岐は表示の出し分けに使わない（v1.19）／解体分岐は従来どおり対象外");
{
  // 非解体分岐（v1.19）: ラインは前提切替線でも価格を出さない線でもない。
  // v1.23: 再販想定にリフォーム費が載り、控除側と相殺されるため、計算可否は「現状相場 × 係数 が
  // 手数料・銀行手数料・その他費用・粗利の合計（約338万円）を上回るか」で決まる。
  // 現状相場300万円（相場 mid=270万円）は計算不能で、下限表示の上限（現状相場200万円）超のため stage 2（個別査定誘導）
  const html = run("house", HOUSE, STATS_OK, houseMarket(270));
  check("通常分岐 現状相場300万円 → stage 2 の誘導画面（price-card を含まない）", html.indexOf("price-card") === -1);
  check("通常分岐 現状相場300万円 → 「個別査定で確認します」を表示", html.indexOf("個別査定で確認します") !== -1);
  check("通常分岐 現状相場300万円 → 「買取目安の対象外」を含まない", html.indexOf("買取目安の対象外") === -1);
  check("通常分岐 現状相場300万円 → stage=2", app.getRecord().stage === 2, JSON.stringify(app.getRecord().stage));
  check("通常分岐 現状相場300万円 → assessment_fallback_individual（reason=as_is, fallback_stage=2）",
    lastEvent().event === "assessment_fallback_individual" && lastEvent().reason === "as_is" && lastEvent().fallback_stage === 2, JSON.stringify(lastEvent()));
  check("通常分岐 現状相場300万円 → 再販想定にリフォーム費が載る（S = 300万円 × 1.0 ＋ 900万円）",
    app.getRecord().buyout.resaleYen.mid === 12000000 && app.getRecord().buyout.resaleFactor === 1, JSON.stringify(app.getRecord().buyout.resaleYen));

  // 再販想定が500万円を超える（適用外フラグなし）でも、計算不能なら stage 2
  const html2 = run("house", HOUSE, STATS_OK, houseMarket(280));
  const flags = app.getRecord().buyout.engine.mid.flags;
  check("通常分岐 現状相場311万円 → 適用外フラグなし", flags.belowEligibilityLine === false);
  check("通常分岐 現状相場311万円 → 「買取目安の対象外」を含まない", html2.indexOf("買取目安の対象外") === -1);
  check("通常分岐 現状相場311万円 → stage 2 の誘導画面（price-card を含まない）",
    app.getRecord().stage === 2 && html2.indexOf("price-card") === -1 && lastEvent().reason === "as_is", JSON.stringify(lastEvent()));

  // 解体分岐（費用合計 約483万円）なら 500万円境界の両側を画面で確認できる
  const demo = Object.assign({}, HOUSE, { buildYear: 1979 });
  function landMarket(land) { return { low: 2000, mid: 2100, high: 2200, land: land, landLow: land * 0.95, landHigh: land * 1.05 }; }
  const html3 = run("house", demo, STATS_OK, landMarket(500));
  check("解体分岐 土地=500万円 → 「買取目安の対象外」を表示", html3.indexOf("買取目安の対象外") !== -1);
  check("解体分岐 土地=500万円 → price-card を含まない", html3.indexOf("price-card") === -1);
  check("解体分岐 土地=500万円 → reason=below_eligibility_line", lastEvent().reason === "below_eligibility_line", JSON.stringify(lastEvent()));

  const html4 = run("house", demo, STATS_OK, landMarket(510));
  const f4 = app.getRecord().buyout.engine.mid.flags;
  check("解体分岐 土地=510万円 → 適用外・計算不能フラグなし", !f4.belowEligibilityLine && !f4.notCalculable, JSON.stringify(f4));
  check("解体分岐 土地=510万円 → 通常の結果画面（price-card を含む）", html4.indexOf("price-card") !== -1, JSON.stringify(lastEvent()));
  check("解体分岐 土地=510万円 → 「買取目安の対象外」を含まない", html4.indexOf("買取目安の対象外") === -1);
}

/* ---------- 3. 解体分岐の切替 ---------- */
console.log("[3] 解体分岐の切替（1979年 / 1980年）");
{
  const html79 = run("house", Object.assign({}, HOUSE, { buildYear: 1979 }), STATS_OK, houseMarket(2500));
  const rec79 = app.getRecord();
  check("1979年 → demolitionBranch=true", rec79.buyout.demolitionBranch === true);
  check("1979年 → 再販想定は土地価格（2,000万円）", rec79.buyout.resaleYen.mid === 20000000, "mid=" + rec79.buyout.resaleYen.mid);
  check("1979年 → 通常の結果画面", html79.indexOf("price-card") !== -1);
  check("1979年 → 解体前提の注記を含む", html79.indexOf(DEMOLITION_NOTE) !== -1);
  const basis = html79.slice(html79.indexOf('<details class="basis">'), html79.indexOf("</details>"));
  check("1979年 → 注記は「算出の根拠」details 内", basis.indexOf(DEMOLITION_NOTE) !== -1);

  const html80 = run("house", Object.assign({}, HOUSE, { buildYear: 1980 }), STATS_OK, houseMarket(2500));
  check("1980年 → demolitionBranch=false", app.getRecord().buyout.demolitionBranch === false);
  check("1980年 → 通常の結果画面", html80.indexOf("price-card") !== -1);
  check("1980年 → 解体前提の注記を含まない", html80.indexOf(DEMOLITION_NOTE) === -1);

  const htmlM = run("mansion", Object.assign({}, MANSION, { buildYear: 1975 }), STATS_OK, app.calcMansion(Object.assign({}, MANSION, { buildYear: 1975 }), STATS_OK));
  check("マンション（1975年）→ 通常の結果画面", htmlM.indexOf("price-card") !== -1);
  check("マンション（1975年）→ 解体前提の注記を含まない", htmlM.indexOf(DEMOLITION_NOTE) === -1);
}

/* ---------- 4. 現状売りの案内文 ---------- */
console.log("[4] 現状売りの案内文");
{
  const mMarket = app.calcMansion(MANSION, STATS_OK);
  const htmlM = run("mansion", MANSION, STATS_OK, mMarket);
  check("マンション通常画面（mid=" + Math.round(mMarket.mid) + "万円）→ price-card を含む", htmlM.indexOf("price-card") !== -1);
  check("マンション通常画面 → 案内文を含む", htmlM.indexOf(AS_IS_NOTE) !== -1);

  const hMarket = app.calcHouse(HOUSE, STATS_OK);
  const htmlH = run("house", HOUSE, STATS_OK, hMarket);
  check("戸建て通常画面（mid=" + Math.round(hMarket.mid) + "万円）→ price-card を含む", htmlH.indexOf("price-card") !== -1);
  check("戸建て通常画面 → 案内文を含む", htmlH.indexOf(AS_IS_NOTE) !== -1);

  const htmlF = run("house", HOUSE, STATS_FEW, app.calcHouse(HOUSE, STATS_FEW));
  check("事例不足フォールバック → 案内文を含まない", htmlF.indexOf(AS_IS_NOTE) === -1);
  // 買取適用外フォールバックは解体分岐でのみ発生する（土地=500万円ちょうど）
  const demoMkt = { low: 1900, mid: 2000, high: 2100, land: 500, landLow: 475, landHigh: 525 };
  const htmlB = run("house", Object.assign({}, HOUSE, { buildYear: 1979 }), STATS_OK, demoMkt);
  check("買取適用外フォールバック（解体分岐）→ 案内文を含まない", htmlB.indexOf(AS_IS_NOTE) === -1);
  check("買取適用外フォールバック（解体分岐）→ 「買取目安の対象外」を表示", htmlB.indexOf("買取目安の対象外") !== -1);
  // stage 2 の誘導画面では、現状売りの「目安」は出さず、個別査定で確認する趣旨の案内になる（v1.19）
  const htmlS2 = run("house", HOUSE, STATS_OK, houseMarket(270));
  check("stage 2 の誘導画面 → 現状のまま売却の案内を含む", htmlS2.indexOf("現状のまま売却できる場合があります") !== -1);
  check("stage 2 の誘導画面 → 個別査定で確認する文言を含む", htmlS2.indexOf("個別に査定します") !== -1);
  check("stage 2 の誘導画面 → price-card を含まない（目安を出さない）", htmlS2.indexOf("price-card") === -1);
}

/* ---------- 5. 回帰: 事例不足 ---------- */
console.log("[5] 回帰: 事例不足（n<3）");
{
  const before = app.getRecord();
  const html = run("mansion", MANSION, STATS_FEW, app.calcMansion(MANSION, STATS_FEW));
  check("n=2 → reason=no_data", lastEvent().event === "assessment_fallback_individual" && lastEvent().reason === "no_data", JSON.stringify(lastEvent()));
  check("n=2 → 「自動査定の対象外」を表示", html.indexOf("この物件は自動査定の対象外です") !== -1);
  check("n=2 → price-card を含まない", html.indexOf("price-card") === -1);
  // v1.19: 詳細査定フォームで受けられるよう最小限の記録は作るが、買取計算は行わない
  check("n=2 → 買取計算を行わない（記録は最小限で buyout は null）",
    app.getRecord() !== before && app.getRecord().insufficient_data === true && app.getRecord().buyout === null);
  check("n=2 → 電話・LINE・詳細査定フォームへの誘導を含む",
    html.indexOf("電話で相談する") !== -1 && html.indexOf("LINEで詳細査定を頼む") !== -1 && html.indexOf("詳細査定を申し込む") !== -1);
}

/* ---------- 6. R-5: 階数補正（マニュアル準拠カーブ）とEV無し4〜5階の安全策 ---------- */
console.log("[6] R-5: 階数補正カーブ・最上階・上限・EV切替・安全策・買取側への伝播");
{
  // 基準: EV有り 3階（率 1.00）。同一入力・同一 stats での calcMansion mid の比を「率」とみなす
  // （EV無し 2階も率 1.00 なので同じ基準で比べられる）
  function m(floor, totalFloors, hasElevator) {
    return Object.assign({}, MANSION, { floor: floor, totalFloors: totalFloors, hasElevator: hasElevator });
  }
  const baseMid = app.calcMansion(m(3, 10, true), STATS_OK).mid;
  function rate(floor, totalFloors, hasElevator) { return app.calcMansion(m(floor, totalFloors, hasElevator), STATS_OK).mid / baseMid; }
  function near(a, b) { return Math.abs(a - b) < 1e-9; }
  function chkRate(name, actual, expected) { check(name + " → 率 " + expected, near(actual, expected), "率=" + actual); }

  // (a) EV有り
  chkRate("(a) EV有り 1階/3階", rate(1, 10, true), 0.95);
  chkRate("(a) EV有り 2階/3階", rate(2, 10, true), 0.975);
  chkRate("(a) EV有り 4階/3階", rate(4, 10, true), 1.005);
  chkRate("(a) EV未指定（hasElevator なし）4階は EV有り扱い",
    app.calcMansion(Object.assign({}, MANSION, { floor: 4, totalFloors: 10, hasElevator: undefined }), STATS_OK).mid / baseMid, 1.005);

  // (b) 最上階判定
  chkRate("(b) EV有り 5階/総10階（最上階でない）", rate(5, 10, true), 1.01);
  chkRate("(b) EV有り 5階/総5階（最上階）", rate(5, 5, true), 1.03);
  chkRate("(b) EV有り 1階/総1階（総階数1は最上階扱いしない）", rate(1, 1, true), 0.95);

  // (c) 上限
  chkRate("(c) EV有り 22階/総30階（上限未到達）", rate(22, 30, true), 1.095);
  chkRate("(c) EV有り 23階/総30階（ちょうど上限）", rate(23, 30, true), 1.10);
  chkRate("(c) EV有り 29階/総30階（上限で頭打ち）", rate(29, 30, true), 1.10);
  chkRate("(c) EV有り 30階/総30階（最上階は上限適用後に+2%）", rate(30, 30, true), 1.12);

  // (d) EV無し
  chkRate("(d) EV無し 1階", rate(1, 6, false), 0.985);
  chkRate("(d) EV無し 2階", rate(2, 6, false), 1.00);
  chkRate("(d) EV無し 3階", rate(3, 6, false), 0.99);
  chkRate("(d) EV無し 4階", rate(4, 6, false), 0.97);
  chkRate("(d) EV無し 5階", rate(5, 6, false), 0.95);
  chkRate("(d) EV無し 6階（5階の値を据え置き）", rate(6, 6, false), 0.95);
  chkRate("(d) EV無し 5階/総5階（最上階ボーナスなし）", rate(5, 5, false), 0.95);

  // (e) EV切替
  chkRate("(e) 5階/総10階 EV有り", rate(5, 10, true), 1.01);
  chkRate("(e) 5階/総10階 EV無し", rate(5, 10, false), 0.95);

  // (f) 安全策: EV無し4〜5階はレンジ幅を広く出し、注記を表示する
  const FLOOR_NOTE = "エレベーターのない建物の上層階は価格の振れ幅が大きいため、目安の幅を広めに表示しています。";
  function width(mk) { return (mk.high - mk.low) / mk.mid; }
  const w3 = app.calcMansion(m(3, 5, false), STATS_OK);
  const widenK = PARAMETER_SET.floorCorrection.withoutElevator.highFloorRangeWiden;
  [4, 5].forEach(function (f) {
    const mk = app.calcMansion(m(f, 5, false), STATS_OK);
    check("(f) EV無し" + f + "階 → floorRangeWidened=true", mk.floorRangeWidened === true);
    check("(f) EV無し" + f + "階 → レンジ幅 " + width(mk).toFixed(3) + " > EV無し3階 " + width(w3).toFixed(3), width(mk) > width(w3));
    check("(f) EV無し" + f + "階 → レンジ幅は通常の " + widenK + " 倍", near(width(mk), width(w3) * widenK), "幅=" + width(mk));
    const html = run("mansion", m(f, 5, false), STATS_OK, mk);
    check("(f) EV無し" + f + "階 → 通常の結果画面（price-card を含む）", html.indexOf("price-card") !== -1);
    check("(f) EV無し" + f + "階 → 注記を含む", html.indexOf(FLOOR_NOTE) !== -1);
  });
  [["EV無し3階", m(3, 5, false)], ["EV有り4階", m(4, 10, true)], ["EV無し6階", m(6, 6, false)]].forEach(function (c) {
    const mk = app.calcMansion(c[1], STATS_OK);
    check("(f) " + c[0] + " → floorRangeWidened=false", mk.floorRangeWidened === false);
    const html = run("mansion", c[1], STATS_OK, mk);
    check("(f) " + c[0] + " → 通常の結果画面で注記を含まない", html.indexOf("price-card") !== -1 && html.indexOf(FLOOR_NOTE) === -1);
  });
  const htmlFb = run("mansion", m(4, 5, false), STATS_FEW, app.calcMansion(m(4, 5, false), STATS_FEW));
  check("(f) EV無し4階でもフォールバック画面（n<3）には注記を出さない",
    htmlFb.indexOf("price-card") === -1 && htmlFb.indexOf(FLOOR_NOTE) === -1);

  // (g) 買取側への伝播: 階数補正は再販想定価格にのみ掛かり、その比が査定記録に現れる
  run("mansion", m(1, 10, true), STATS_OK, app.calcMansion(m(1, 10, true), STATS_OK));
  const s1 = app.getRecord().buyout.engine.mid.breakdown.resalePrice;
  run("mansion", m(3, 10, true), STATS_OK, app.calcMansion(m(3, 10, true), STATS_OK));
  const s3 = app.getRecord().buyout.engine.mid.breakdown.resalePrice;
  // v1.23: 再販想定 = 相場部分 ＋ リフォーム費。階数補正の比は相場部分（リフォーム費を除いた部分）に現れる
  const rAdd = app.getRecord().buyout.renovationAdded;
  check("(g) 査定記録の再販想定価格（リフォーム費を除く相場部分）1階/3階 ≒ 0.95（" + (s1 - rAdd) + " / " + (s3 - rAdd) + "）",
    rAdd > 0 && Math.abs((s1 - rAdd) / (s3 - rAdd) - 0.95) < 1e-6, "比=" + ((s1 - rAdd) / (s3 - rAdd)));
}

/* ---------- 7. 低価格帯フォールバック（v1.19 再編: stage 2=個別査定誘導／stage 3=下限表示） ---------- */
console.log("[7] 低価格帯フォールバック: stage 2 の誘導画面／stage 3 の下限表示／対象外の線引き");
{
  const STAGE2_LABEL = "現状のまま売却する場合の買取目安"; // v1.16 の旧ラベル（v1.19 で廃止。出ていないことの確認用）
  const FLOOR_POLICY = "買取目安は、最低10万円から表示しています";
  const FLOOR_NOTE = "状況により目安と異なる場合や買取できない場合があります";

  // 通常案件は stage 1 のまま
  const htmlN = run("mansion", MANSION, STATS_OK, app.calcMansion(MANSION, STATS_OK));
  check("通常案件 → stage=1", app.getRecord().stage === 1);
  check("通常案件 → 旧・現状売り前提ラベルを含まない", htmlN.indexOf(STAGE2_LABEL) === -1);
  check("通常案件 → assessment_complete の fallback_stage=1", lastEvent().event === "assessment_complete" && lastEvent().fallback_stage === 1, JSON.stringify(lastEvent()));

  // stage 2: 通常計算が計算不能なら、目安を出さず個別査定へ誘導する（v1.23: 現状相場300万円＝相場 mid 270万円）
  const htmlS2 = run("mansion", MANSION, STATS_OK, { low: 243, mid: 270, high: 297 });
  check("マンション 現状相場300万円 → stage=2", app.getRecord().stage === 2);
  check("stage 2 → price-card を含まない（目安を出さない）", htmlS2.indexOf("price-card") === -1);
  check("stage 2 → 旧・現状売り前提ラベルを含まない", htmlS2.indexOf(STAGE2_LABEL) === -1);
  check("stage 2 → 「個別査定で確認します」を含む", htmlS2.indexOf("個別査定で確認します") !== -1);
  check("stage 2 → 現状のまま売却の案内を含む", htmlS2.indexOf("現状のまま売却できる場合があります") !== -1);
  check("stage 2 → 現状売り希望も個別査定で受ける文言を含む", htmlS2.indexOf("現状のままの売却をご希望の場合も含め") !== -1);
  check("stage 2 → 電話CTAと詳細査定CTAを含む", htmlS2.indexOf("電話で相談する") !== -1 && htmlS2.indexOf("詳細査定を申し込む") !== -1);
  check("stage 2 → assessment_fallback_individual（reason=as_is, fallback_stage=2）",
    lastEvent().event === "assessment_fallback_individual" && lastEvent().reason === "as_is" && lastEvent().fallback_stage === 2, JSON.stringify(lastEvent()));
  check("stage 2 → premise は renovated のまま（現状売り前提で計算していない）", app.getRecord().buyout.engine.mid.details.premise === "renovated");

  // stage 3（v1.23）: 現状相場（係数前）の中央値が200万円以下は下限表示で受ける
  const htmlS3 = run("mansion", MANSION, STATS_OK, { low: 162, mid: 180, high: 198 });
  check("マンション 現状相場200万円ちょうど → stage=3", app.getRecord().stage === 3, JSON.stringify(app.getRecord().buyout && app.getRecord().buyout.asIsMarketMidYen));
  check("第3段 → 市場相場カードは表示しない（v1.18）", htmlS3.indexOf("市場相場（仲介で売った場合の目安）") === -1);
  check("第3段 → 「10万円から」の金額表示を含む", htmlS3.indexOf("万円から") !== -1);
  check("第3段 → 下限ポリシーの宣言文を含む", htmlS3.indexOf(FLOOR_POLICY) !== -1);
  check("第3段 → 必須注記を含む", htmlS3.indexOf(FLOOR_NOTE) !== -1);
  // 「保証」を使わないのは下限表示カード自体の約束表現について。必須注記側の「保証するものではありません」は従来文言のため対象外とし、買取カード部分だけで判定する
  const floorCard = htmlS3.slice(htmlS3.indexOf("買取目安（らくうるが買う場合の目安）"), htmlS3.indexOf('<div class="notes">'));
  check("第3段 → 下限表示カード内に「保証」という語を含まない", floorCard.indexOf("保証") === -1, "保証表現は使わない（表示ポリシーの宣言に留める）");
  check("第3段 → 現状売り前提ラベルを含まない", htmlS3.indexOf(STAGE2_LABEL) === -1);
  check("第3段 → CTA を含む", htmlS3.indexOf("正式な買取価格を聞く") !== -1);
  check("第3段 → fallback_stage=3", lastEvent().event === "assessment_complete" && lastEvent().fallback_stage === 3, JSON.stringify(lastEvent()));
  run("mansion", MANSION, STATS_OK, { low: 162, mid: 180.09, high: 198 });
  check("マンション 現状相場200.1万円 → stage=2（下限表示の上限を超える）", app.getRecord().stage === 2);

  // 解体分岐の最深部: 第2段・第3段に進まず、従来どおり計算不能フォールバック（下限表示もしない）
  const demoDeep = Object.assign({}, HOUSE, { buildYear: 1979, buildingArea: 200 });
  const demoMkt = { low: 2000, mid: 2100, high: 2200, land: 510, landLow: 484.5, landHigh: 535.5 };
  const htmlD = run("house", demoDeep, STATS_OK, demoMkt);
  check("解体分岐・計算不能 → reason=not_calculable", lastEvent().event === "assessment_fallback_individual" && lastEvent().reason === "not_calculable", JSON.stringify(lastEvent()));
  check("解体分岐・計算不能 → price-card を含まない", htmlD.indexOf("price-card") === -1);
  check("解体分岐・計算不能 → 下限ポリシー文を含まない", htmlD.indexOf(FLOOR_POLICY) === -1);

  // 事例不足（n<3）: 下限表示も適用しない
  const htmlF2 = run("mansion", MANSION, STATS_FEW, { low: 180, mid: 200, high: 220 });
  check("n<3 → reason=no_data のまま", lastEvent().reason === "no_data", JSON.stringify(lastEvent()));
  check("n<3 → 下限ポリシー文を含まない", htmlF2.indexOf(FLOOR_POLICY) === -1);
  check("n<3 → price-card を含まない", htmlF2.indexOf("price-card") === -1);
}

/* ---------- 8. R-6: 詳細査定フォーム（2段階ファネルの第2段） ---------- */
async function section8() {
  console.log("[8] R-6: 詳細査定フォーム（入口CTA・引き継ぎ・必須チェック・同意必須・サンクス遷移）");
  function setField(id, value) { fieldEl(id).value = value; }
  function setChecked(id, c) { fieldEl(id).checked = c; }
  function noSubmitEvent() { return window.dataLayer.every(function (ev) { return ev.event !== "detail_form_submit"; }); }
  const evt = { preventDefault: function () {} };

  // 簡易査定（マンション。区・地区・間取りつき）を実行し、結果画面の入口CTAを確認
  const input = Object.assign({}, MANSION, { city: "札幌市中央区", district: "南一条西", layout: "3LDK" });
  const html = run("mansion", input, STATS_OK, app.calcMansion(input, STATS_OK));
  check("結果画面 → 詳細査定の入口CTAを含む", html.indexOf("詳細査定を申し込む") !== -1);
  check("入口CTA → 「担当者が物件を特定し」趣旨の文言（自動計算の精度向上とは謳わない）",
    html.indexOf("担当者が物件を特定し") !== -1);
  check("assessment_complete に assessment_id が付く",
    typeof lastEvent().assessment_id === "string" && lastEvent().assessment_id.length > 0, JSON.stringify(lastEvent()));
  const assessmentId = app.getAssessmentId();
  check("査定記録に assessment_id が保持される", app.getRecord().assessment_id === assessmentId);

  // フォームを開く: 開始イベントと引き継ぎ
  window.dataLayer.length = 0;
  detailEl.innerHTML = "";
  app.openDetailForm();
  check("openDetailForm → detail_form_start が記録される（assessment_id つき）",
    lastEvent().event === "detail_form_start" && lastEvent().assessment_id === assessmentId, JSON.stringify(lastEvent()));
  check("フォーム → 市区町村が簡易査定から引き継がれる", detailEl.innerHTML.indexOf("札幌市中央区") !== -1);
  check("フォーム → 町名が簡易査定から引き継がれる", detailEl.innerHTML.indexOf("南一条西") !== -1);
  check("フォーム → 引き継ぎ表示に専有面積がある", detailEl.innerHTML.indexOf("専有面積") !== -1);
  check("フォーム → 引き継ぎ表示に階数がある", detailEl.innerHTML.indexOf("階数") !== -1);
  check("フォーム → 間取りの任意項目がある", detailEl.innerHTML.indexOf("d-layout") !== -1);
  check("フォーム → マンションでは建物名・部屋番号の欄がある",
    detailEl.innerHTML.indexOf("d-building") !== -1 && detailEl.innerHTML.indexOf("d-room") !== -1);
  check("フォーム → 同意チェックと文言（査定結果の連絡＋売却に関するご案内）がある",
    detailEl.innerHTML.indexOf("d-consent") !== -1 && detailEl.innerHTML.indexOf("売却に関するご案内") !== -1);

  // 必須未入力で送信 → バリデーションで止まり、サンクスへ進まない
  setField("d-city", "札幌市中央区"); setField("d-town", "南一条西"); setField("d-banchi", "");
  setField("d-name", ""); setField("d-tel", ""); setField("d-email", ""); setChecked("d-consent", false);
  const formHtmlBefore = detailEl.innerHTML;
  const r1 = app.submitDetailForm(evt);
  check("必須未入力 → 送信が止まる", r1 === false && noSubmitEvent());
  check("必須未入力 → 番地と名前のエラーが出る",
    fieldEl("d-errors").innerHTML.indexOf("番地を入力してください") !== -1 &&
    fieldEl("d-errors").innerHTML.indexOf("お名前を入力してください") !== -1, fieldEl("d-errors").innerHTML);
  check("必須未入力 → サンクス画面に進まない", detailEl.innerHTML === formHtmlBefore);

  // 同意なし（他は入力済み）→ 止まる
  setField("d-banchi", "1丁目2番3号"); setField("d-name", "山田 太郎"); setField("d-tel", "090-1234-5678");
  const r2 = app.submitDetailForm(evt);
  check("同意なし → 送信が止まる", r2 === false && noSubmitEvent());
  check("同意なし → 同意エラーが出る",
    fieldEl("d-errors").innerHTML.indexOf("同意にチェックを入れてください") !== -1, fieldEl("d-errors").innerHTML);

  // 電話番号の形式不正 → 止まる
  setChecked("d-consent", true); setField("d-tel", "12345");
  const r3 = app.submitDetailForm(evt);
  check("電話番号の形式不正 → 送信が止まる", r3 === false && noSubmitEvent());
  check("電話番号の形式不正 → エラーが出る",
    fieldEl("d-errors").innerHTML.indexOf("電話番号の形式をご確認ください") !== -1, fieldEl("d-errors").innerHTML);

  // メールアドレスの形式不正（任意項目だが入れたら検証する）→ 止まる
  setField("d-tel", "090-1234-5678"); setField("d-email", "not-an-email");
  const r4 = app.submitDetailForm(evt);
  check("メールの形式不正 → 送信が止まる", r4 === false && noSubmitEvent());

  // 正常送信 → detail_form_submit（lead_id と assessment_id の紐づけ）→ サンクス遷移
  setField("d-email", "yamada@example.jp");
  app.submitDetailForm(evt);
  const submitEv = lastEvent();
  check("正常入力 → detail_form_submit が記録される", submitEv.event === "detail_form_submit", JSON.stringify(submitEv));
  check("detail_form_submit → lead_id（L-始まり）と assessment_id の紐づけがある",
    typeof submitEv.lead_id === "string" && submitEv.lead_id.indexOf("L-") === 0 && submitEv.assessment_id === assessmentId,
    JSON.stringify(submitEv));
  await new Promise(function (res) { setImmediate(res); });
  await new Promise(function (res) { setImmediate(res); });
  check("送信後 → サンクス画面に遷移する", detailEl.innerHTML.indexOf("お申し込みありがとうございます") !== -1);
  check("サンクス → 「営業日以内にご連絡します」の約束を含む",
    detailEl.innerHTML.indexOf("営業日以内に") !== -1 && detailEl.innerHTML.indexOf("ご連絡します") !== -1);
  check("サンクス → 受付番号（lead_id）が表示される", detailEl.innerHTML.indexOf(submitEv.lead_id) !== -1);

  // DetailLead 単体: バリデーションとリード組み立て
  const DL = globalThis.DetailLead;
  check("DetailLead.validate → 正常値は ok",
    DL.validate({ city: "札幌市中央区", town: "南一条西", banchi: "1番", name: "山田", tel: "09012345678", email: "", consent: true }).ok === true);
  check("DetailLead.validate → 同意なしは ng",
    DL.validate({ city: "札幌市中央区", town: "南一条西", banchi: "1番", name: "山田", tel: "09012345678", email: "", consent: false }).ok === false);
  const lead = DL.buildLead(
    { city: "札幌市中央区", town: "南一条西", banchi: "1番", building: "", room: "", layout: "3LDK", remarks: "", name: "山田", tel: "09012345678", email: "", contactTime: "", consent: true },
    { assessmentId: assessmentId, propertyType: "mansion", parameterVersion: "test", carried: { area: 70 } },
    new Date("2026-12-03T00:00:00Z"));
  check("DetailLead.buildLead → assessment_id と同意記録を持つ",
    lead.assessment_id === assessmentId && lead.consent.agreed === true && lead.property.carried.area === 70);
  const stubRes = await DL.submit(lead);
  check("DetailLead.submit → endpoint 未設定ではスタブで ok を返す", stubRes.ok === true && stubRes.mode === "stub");

  // 戸建て: 建物名・部屋番号の欄は出ず、土地面積が引き継がれる
  const hInput = Object.assign({}, HOUSE, { city: "札幌市北区", district: "麻生町", layout: "" });
  run("house", hInput, STATS_OK, app.calcHouse(hInput, STATS_OK));
  detailEl.innerHTML = "";
  app.openDetailForm();
  check("戸建て → 建物名・部屋番号の欄が出ない", detailEl.innerHTML.indexOf("d-building") === -1);
  check("戸建て → 引き継ぎ表示に土地面積がある", detailEl.innerHTML.indexOf("土地面積") !== -1);
}

/* ---------- 9. v1.18: 仲介（市場相場）側の表示廃止 ---------- */
console.log("[9] v1.18: 結果画面は買取目安カード単独構成（仲介側表示なし・相場値は内部記録に保持）");
{
  const html = run("mansion", MANSION, STATS_OK, app.calcMansion(MANSION, STATS_OK));
  check("通常画面 → 市場相場カードを含まない", html.indexOf("市場相場（仲介で売った場合の目安）") === -1);
  check("通常画面 → 仲介の手残り内訳（仲介手数料の目安）を含まない", html.indexOf("仲介手数料の目安") === -1);
  check("通常画面 → 対比文（手残りの差・価格の差）を含まない", html.indexOf("手残りの差は") === -1 && html.indexOf("価格の差は") === -1);
  check("通常画面 → 旧見出し「手残りで比べると」を含まない", html.indexOf("手残りで比べると") === -1);
  check("通常画面 → 買取目安カードが主役として表示される", html.indexOf("買取目安（らくうるが買う場合の目安）") !== -1);
  check("通常画面 → 単独訴求の見出しを含む", html.indexOf("買取では、提示額がそのまま手残りです") !== -1);
  check("通常画面 → 買取カードの手残り表示（＝表示買取目安のまま）を維持", html.indexOf("手残りの目安 ＝ 表示買取目安のまま") !== -1);
  check("通常画面 → 会社負担の費用一覧を維持", html.indexOf("当社が負担する費用（提示額から引かれません）") !== -1);
  check("通常画面 → 注記から市場相場の保証文を外した", html.indexOf("市場相場は仲介で売却した場合の成約見込みの目安") === -1);
  check("通常画面 → 算出の根拠に市場相場の表示前提の文言を含まない", html.indexOf("市場相場の目安を算出し") === -1);
  const rec = app.getRecord();
  check("査定記録 → 市場相場の算出値は内部記録として保持される", rec && rec.market && rec.market.mid > 0, JSON.stringify(rec && rec.market));
  check("査定記録 → 買取エンジンの再販想定価格（内部入力）も保持される", rec.buyout.engine.mid.breakdown.resalePrice > 0);

  // stage 2（個別査定誘導）では価格カード自体を出さない（v1.19）
  const htmlS2 = run("mansion", MANSION, STATS_OK, { low: 243, mid: 270, high: 297 });
  check("stage 2 → 市場相場カードを含まない", htmlS2.indexOf("市場相場（仲介で売った場合の目安）") === -1);
  check("stage 2 → 買取目安カードも含まない（価格を出さない）", htmlS2.indexOf("買取目安（らくうるが買う場合の目安）") === -1);

  // 戸建て通常画面でも市場相場カードは出ない
  const htmlH = run("house", HOUSE, STATS_OK, app.calcHouse(HOUSE, STATS_OK));
  check("戸建て通常画面 → 市場相場カードを含まない", htmlH.indexOf("市場相場（仲介で売った場合の目安）") === -1);
  check("戸建て通常画面 → 買取目安カードが表示される", htmlH.indexOf("買取目安（らくうるが買う場合の目安）") !== -1);
}

/* ---------- 10. v1.19: 簡易査定の緩和（任意項目の未入力時の計算・精度フック・CTA並び順・フォームの必須/任意） ---------- */
console.log("[10] v1.19: 地区・階数セット未入力時の計算／精度フック／CTA並び順／フォームの必須・任意");
{
  const DP = app.getDataProvider();
  const AGG10 = globalThis.MANSION_AGG;
  // 区全体の統計（地区未入力時に使う）: v1.20 で実データの「区×築年帯」集計を直接引く形に変更
  const cityStats = DP.getCityStats("札幌市中央区", MANSION.buildYear);
  const s3cell = AGG10.wards["01101"].S3["21-30"]; // MANSION.buildYear=2005 → 築21年 → 帯 21-30
  check("getCityStats → 中央区の区全体統計が返る（cityWide）", !!cityStats && cityStats.cityWide === true);
  check("getCityStats → S3（区×築年帯・直近2年）のセルと一致する（単価は再販想定単価＝中央値 × resaleMedianFactor。v1.21）",
    cityStats.n === s3cell.n && Math.abs(cityStats.unitMedian - s3cell.median / 10000 * PARAMETER_SET.resaleMedianFactor) < 1e-9, "n=" + cityStats.n);
  check("getCityStats → basis は ward_band", cityStats.basis === "ward_band", cityStats.basis);
  // 戸建ての区全体統計も v1.22 で実データ化（本体は S3、土地は LAND3 を直接引く）
  const HAGG10 = globalThis.HOUSE_AGG;
  const houseCity = DP.getHouseCityStats("札幌市中央区", 2005); // 築21年 → 帯 21-30
  const hs3cell = HAGG10.wards["01101"].S3["21-30"];
  check("getHouseCityStats → 中央区の区全体統計が返る（cityWide）", !!houseCity && houseCity.cityWide === true);
  check("getHouseCityStats → 本体は S3（区×築年帯・直近2年）のセルと一致する（単価は中央値 × resaleMedianFactor）",
    !!houseCity && houseCity.n === hs3cell.n && Math.abs(houseCity.unitMedian - hs3cell.median / 10000 * PARAMETER_SET.resaleMedianFactor) < 1e-9, "n=" + (houseCity && houseCity.n));
  check("getHouseCityStats → 土地は LAND3（区・直近2年）由来で、単価は中央値 × resaleMedianFactor",
    !!houseCity && houseCity.landN === HAGG10.land["01101"].LAND3.n &&
    Math.abs(houseCity.landUnit - HAGG10.land["01101"].LAND3.median / 10000 * PARAMETER_SET.resaleMedianFactor) < 1e-9);

  // 地区未入力: 区全体の統計で価格が出て、信頼度は C、フック（地区）が出る
  const noDistrict = Object.assign({}, MANSION, { district: "", districtMissing: true });
  const htmlND = run("mansion", noDistrict, cityStats, app.calcMansion(noDistrict, cityStats));
  check("地区未入力 → price-card を含む（区全体で計算できる）", htmlND.indexOf("price-card") !== -1);
  check("地区未入力 → 区全体で計算した旨の注記を含む", htmlND.indexOf("区全体の成約事例で計算しています") !== -1);
  check("地区未入力 → 精度フック（地区）を含む", htmlND.indexOf("地区（町名）まで分かると、その地区の事例で計算でき、目安の幅が狭まります") !== -1);
  check("地区未入力 → 信頼度は C で表示される", htmlND.indexOf("信頼度 C") !== -1);

  // 地区・階数とも入力済みの通常案件ではフックは出ない
  const htmlD = run("mansion", MANSION, STATS_OK, app.calcMansion(MANSION, STATS_OK));
  check("地区入力済み → 精度フック（地区）を含まない", htmlD.indexOf("地区（町名）まで分かると") === -1);
  check("地区・階数とも入力済み → 「目安の幅について」を含まない", htmlD.indexOf("目安の幅について") === -1);

  // 階数セット未入力: 補正なし（率1.0）で計算され、フック（階数）が出る
  const noFloor = Object.assign({}, MANSION, { floor: undefined, totalFloors: undefined, hasElevator: undefined, floorInfoMissing: true });
  const mkNoFloor = app.calcMansion(noFloor, STATS_OK);
  const mkBase = app.calcMansion(Object.assign({}, MANSION, { floor: 3, totalFloors: 10, hasElevator: true }), STATS_OK); // EV有り3階 = 率1.00
  check("階数未入力 → 補正なし（EV有り3階と同額）", Math.abs(mkNoFloor.mid - mkBase.mid) < 1e-9, mkNoFloor.mid + " vs " + mkBase.mid);
  check("階数未入力 → floorRangeWidened=false", mkNoFloor.floorRangeWidened === false);
  const htmlNF = run("mansion", noFloor, STATS_OK, mkNoFloor);
  check("階数未入力 → price-card を含む", htmlNF.indexOf("price-card") !== -1);
  check("階数未入力 → 精度フック（階数）を含む", htmlNF.indexOf("階数による補正を加えて計算できます") !== -1);
  // 階数セットが一部だけの入力でも補正は適用しない
  const partial = Object.assign({}, MANSION, { floor: 1, totalFloors: undefined, hasElevator: undefined, floorInfoMissing: true });
  check("階数セットが一部だけ → 補正なし（同額）", Math.abs(app.calcMansion(partial, STATS_OK).mid - mkBase.mid) < 1e-9);

  // CTAの並び順: 電話 → LINE → 詳細フォーム（フォームは最後）
  const iTel = htmlD.indexOf("btn-tel"), iLine = htmlD.indexOf("btn-line"), iForm = htmlD.indexOf("詳細査定を申し込む");
  check("CTA並び順 → 電話 < LINE < 詳細フォーム", iTel !== -1 && iLine !== -1 && iForm !== -1 && iTel < iLine && iLine < iForm, [iTel, iLine, iForm].join(","));
  const htmlG = run("mansion", MANSION, STATS_OK, { low: 760, mid: 800, high: 840 });
  const gTel = htmlG.indexOf("btn-tel"), gLine = htmlG.indexOf("btn-line"), gForm = htmlG.indexOf("詳細査定を申し込む");
  check("stage 2 の誘導画面 → CTA並び順も 電話 < LINE < 詳細フォーム", gTel !== -1 && gLine !== -1 && gForm !== -1 && gTel < gLine && gLine < gForm, [gTel, gLine, gForm].join(","));

  // フォーム側の必須/任意（HTMLの required 属性）
  const mansionHtml = fs.readFileSync(path.join(__dirname, "mansion.html"), "utf8");
  const houseHtml = fs.readFileSync(path.join(__dirname, "house.html"), "utf8");
  function tagOf(html, id) { const m = html.match(new RegExp("<(?:select|input)[^>]*id=\"" + id + "\"[^>]*>")); return m ? m[0] : ""; }
  check("mansion.html → 区・築年・面積は必須", /required/.test(tagOf(mansionHtml, "city")) && /required/.test(tagOf(mansionHtml, "buildYear")) && /required/.test(tagOf(mansionHtml, "area")));
  check("mansion.html → 地区・階数・総階数・EVは任意（required なし）", ["district", "floor", "totalFloors", "elevator"].every(function (id) { return !!tagOf(mansionHtml, id) && !/required/.test(tagOf(mansionHtml, id)); }));
  check("house.html → 地区は任意、区・築年・建物面積・土地面積・構造は必須",
    !!tagOf(houseHtml, "district") && !/required/.test(tagOf(houseHtml, "district")) &&
    ["city", "buildYear", "buildingArea", "landArea", "structure"].every(function (id) { return /required/.test(tagOf(houseHtml, id)); }));

  // 計測対象外エリア（集計カバレッジ外）: 入口で弾かず、連絡誘導画面へ進める（§3.5 の一般ルール）
  resultEl.innerHTML = "";
  app.beginInsufficientRecord("mansion", Object.assign({}, MANSION, { city: "対象外の市", district: "" }));
  app.showNoDataGuide("mansion");
  const htmlOC = resultEl.innerHTML;
  check("対象外エリア → 価格を出さず「自動査定の対象外」を表示", htmlOC.indexOf("price-card") === -1 && htmlOC.indexOf("この物件は自動査定の対象外です") !== -1);
  check("対象外エリア → 電話・LINE・詳細査定フォームへ誘導する",
    htmlOC.indexOf("電話で相談する") !== -1 && htmlOC.indexOf("LINEで詳細査定を頼む") !== -1 && htmlOC.indexOf("詳細査定を申し込む") !== -1);
  const oTel = htmlOC.indexOf("btn-tel"), oLine = htmlOC.indexOf("btn-line"), oForm = htmlOC.indexOf("詳細査定を申し込む");
  check("対象外エリア → CTA並び順も 電話 < LINE < 詳細フォーム", oTel !== -1 && oTel < oLine && oLine < oForm, [oTel, oLine, oForm].join(","));
  check("対象外エリア → reason=no_data で記録される", lastEvent().event === "assessment_fallback_individual" && lastEvent().reason === "no_data", JSON.stringify(lastEvent()));
  // 対象外エリアの対策は「個別査定（詳細査定フォーム）へのリンク」: リンクが実際にフォームを開くこと
  app.openDetailForm();
  check("対象外エリア → 個別査定リンクから詳細査定フォームが実際に開く",
    detailEl.innerHTML.indexOf('id="detailForm"') !== -1 && lastEvent().event === "detail_form_start", lastEvent().event);
}

/* ---------- 11. v1.20: 実データ接続とフォールバック確定形（5段） ---------- */
console.log("[11] v1.20: マンション実データ接続／フォールバック5段の発動／薄い地区ルール／区全体統計の予備段");
{
  const DP = app.getDataProvider();
  const AGG = globalThis.MANSION_AGG;
  check("mansion-data.js → 集計データが読み込まれている（10区・参照期つき）",
    !!AGG && Object.keys(AGG.wards).length === 10 && !!AGG.meta.reference_period);
  check("listCities(mansion) → 実データの10区が返る", DP.listCities("mansion").length === 10);
  check("listDistricts(mansion) → 中央区の地区数が集計データと一致する",
    DP.listDistricts("札幌市中央区", "mansion").length === Object.keys(AGG.wards["01101"].districtMeta).length);

  // 期待段の算出（仕様 v1.20 §3.5 の規則を、集計データから独立に再計算する）
  const BAND_YEAR = { "0-5": 2023, "6-10": 2018, "11-15": 2013, "16-20": 2008, "21-30": 2001, "31+": 1986 };
  const EXCL = { "0-5": 1, "6-10": 1, "31+": 1 };
  function expectedStage(ward, district, band) {
    const s1 = (ward.S1[district] || {})[band];
    if (s1 && s1.n >= 3) return 1;
    const s2 = (ward.S2[district] || {})[band];
    if (s2 && s2.n >= 3) return 2;
    const meta = ward.districtMeta[district];
    if (!meta) return null;
    const s3 = ward.S3[band];
    if (!meta.thin && s3 && s3.n >= 3) return 3;
    const pool = ward.POOL[district];
    if (meta.poolable && !EXCL[band] && pool && pool.n >= 3) return 4;
    return null;
  }
  // 全地区×全帯で DataProvider の解決結果が期待段と一致すること（連鎖の総点検）
  let scanned = 0, mismatched = 0;
  const stageCount = { 1: 0, 2: 0, 3: 0, 4: 0, none: 0 };
  Object.keys(AGG.cityIndex).forEach(function (city) {
    const ward = AGG.wards[AGG.cityIndex[city]];
    Object.keys(ward.districtMeta).forEach(function (district) {
      Object.keys(BAND_YEAR).forEach(function (band) {
        const exp = expectedStage(ward, district, band);
        const got = DP.getDistrictStats(city, district, BAND_YEAR[band]);
        scanned++;
        if (exp === null) { stageCount.none++; if (got !== null) mismatched++; }
        else { stageCount[exp]++; if (!got || got.stage !== exp) mismatched++; }
      });
    });
  });
  check("全地区×全帯（" + scanned + "通り）で発動段が仕様の規則と一致する", mismatched === 0, "mismatch=" + mismatched);
  check("第1〜4段すべてに実発動ケースがある", stageCount[1] > 0 && stageCount[2] > 0 && stageCount[3] > 0 && stageCount[4] > 0, JSON.stringify(stageCount));

  // 代表ケース（厚い地区）: 中央区・大通西（築年帯 21-30）は第1段で価格が出る
  const sOdoori = DP.getDistrictStats("札幌市中央区", "大通西", 2001);
  check("代表ケース 第1段 → 中央区・大通西（2001年築）は stage=1 / basis=district_band",
    !!sOdoori && sOdoori.stage === 1 && sOdoori.basis === "district_band", JSON.stringify(sOdoori && sOdoori.stage));
  check("代表ケース 第1段 → 単価（再販想定単価＝中央値 × resaleMedianFactor。v1.21）・件数が集計セルと一致する",
    !!sOdoori && sOdoori.n === AGG.wards["01101"].S1["大通西"]["21-30"].n &&
    Math.abs(sOdoori.unitMedian - AGG.wards["01101"].S1["大通西"]["21-30"].median / 10000 * PARAMETER_SET.resaleMedianFactor) < 1e-9);
  const inputO = Object.assign({}, MANSION, { buildYear: 2001, area: 70 });
  const htmlO = run("mansion", inputO, sOdoori, app.calcMansion(inputO, sOdoori));
  check("代表ケース 第1段 → 結果画面に買取目安の価格が出る", htmlO.indexOf("price-card") !== -1);
  check("代表ケース 第1段 → 査定記録に dataStage=1 が残る", app.getRecord().dataStage === 1, JSON.stringify(app.getRecord().dataStage));

  // 代表ケース（第2段）: 中央区・円山西町（21-30）は第1段のセルが薄く、第2段（5年＋時点修正）で出る
  const sEnzan = DP.getDistrictStats("札幌市中央区", "円山西町", 2001);
  check("代表ケース 第2段 → 中央区・円山西町（2001年築）は stage=2 / basis=district_band_5y",
    !!sEnzan && sEnzan.stage === 2 && sEnzan.basis === "district_band_5y", JSON.stringify(sEnzan && sEnzan.stage));

  // 代表ケース（第3段）: 中央区・伏見（0-5）は地区セルが無く、区レベル（直近2年）で出る
  const sFushimi = DP.getDistrictStats("札幌市中央区", "伏見", 2023);
  check("代表ケース 第3段 → 中央区・伏見（2023年築）は stage=3 / basis=ward_band",
    !!sFushimi && sFushimi.stage === 3 && sFushimi.basis === "ward_band", JSON.stringify(sFushimi && sFushimi.stage));

  // 代表ケース（第4段）: 手稲区・手稲本町１条（11-15）は地区プール（直近2年）で出る
  const sTeine = DP.getDistrictStats("札幌市手稲区", "手稲本町１条", 2013);
  check("代表ケース 第4段 → 手稲区・手稲本町１条（2013年築）は stage=4 / basis=district_pool",
    !!sTeine && sTeine.stage === 4 && sTeine.basis === "district_pool", JSON.stringify(sTeine && sTeine.stage));

  // 代表ケース（第5段・薄い地区）: 中央区・北１３条西は薄い地区（直近2年の地区総件数<3）のため
  // 区レベル（第3段）で埋めず、価格を出さない（null → 個別査定リンクへ）
  check("薄い地区 → 中央区・北１３条西の districtMeta.thin が true",
    AGG.wards["01101"].districtMeta["北１３条西"].thin === true);
  check("代表ケース 第5段 → 薄い地区は区レベルで埋めず null（価格なし・個別査定へ）",
    DP.getDistrictStats("札幌市中央区", "北１３条西", 2023) === null);

  // 区全体統計の予備段: 清田区は帯によって S3 → W5（5年＋時点修正）→ WP（区プール）と落ちる
  const csA = DP.getCityStats("札幌市清田区", 2008); // 帯 16-20: S3 に n>=3 がある
  check("区全体統計 → 清田区（2008年築）は S3（basis=ward_band）で返る",
    !!csA && csA.basis === "ward_band" && csA.cityWide === true, csA && csA.basis);
  const csB = DP.getCityStats("札幌市清田区", 2013); // 帯 11-15: S3 は n=1 のため W5 へ
  check("区全体統計 → 清田区（2013年築）は W5（basis=ward_band_5y）に落ちる",
    !!csB && csB.basis === "ward_band_5y", csB && csB.basis);
  const csC = DP.getCityStats("札幌市清田区", 2023); // 帯 0-5: S3・W5 ともセルなし → WP
  check("区全体統計 → 清田区（2023年築）は WP（basis=ward_pool）に落ちる",
    !!csC && csC.basis === "ward_pool", csC && csC.basis);

  // 戸建ては v1.22 で実データに接続した（本体＋土地チェーンの総点検は [13]）
  check("戸建て → モックは撤去され実データ接続済み（HOUSE_AGG が読み込まれている）",
    !!globalThis.HOUSE_AGG && Object.keys(globalThis.HOUSE_AGG.wards).length === 10);
}

/* ---------- 12. v1.21: 再販想定価格の置き方（中央値 × 0.9）／算出内訳は画面に出さない ---------- */
console.log("[12] v1.21: 再販想定係数（resaleMedianFactor）の全レイヤー適用／買取価格の算出内訳は画面表示しない（内部計算のみ）");
{
  const DP = app.getDataProvider();
  const AGG = globalThis.MANSION_AGG;
  const F = PARAMETER_SET.resaleMedianFactor;
  check("resaleMedianFactor は 0.9（params.js）", F === 0.9, "F=" + F);
  check("resaleMedianFactor は displaySafetyMargin とは別のパラメータキー",
    Object.prototype.hasOwnProperty.call(PARAMETER_SET, "resaleMedianFactor") &&
    Object.prototype.hasOwnProperty.call(PARAMETER_SET, "displaySafetyMargin"));

  // 全レイヤー一律: S1（第1段）・S2（第2段）・S3（区全体統計）・POOL（第4段）で unitMedian = 中央値 × F
  const cellS1 = AGG.wards["01101"].S1["大通西"]["21-30"];
  const stS1 = DP.getDistrictStats("札幌市中央区", "大通西", 2001);
  check("第1段（S1）→ unitMedian は中央値 × " + F,
    !!stS1 && Math.abs(stS1.unitMedian - cellS1.median / 10000 * F) < 1e-9, stS1 && stS1.unitMedian);
  check("第1段（S1）→ 四分位比率は生の中央値に対する比率のまま（レンジは係数ぶん比例）",
    !!stS1 && Math.abs(stS1.q1Ratio - cellS1.q1 / cellS1.median) < 1e-12 && Math.abs(stS1.q3Ratio - cellS1.q3 / cellS1.median) < 1e-12);
  const cellS2 = AGG.wards["01101"].S2["円山西町"]["21-30"];
  const stS2 = DP.getDistrictStats("札幌市中央区", "円山西町", 2001);
  check("第2段（S2・5年＋時点修正）→ unitMedian は中央値 × " + F,
    !!stS2 && Math.abs(stS2.unitMedian - cellS2.median / 10000 * F) < 1e-9, stS2 && stS2.unitMedian);
  const teineCode = AGG.cityIndex["札幌市手稲区"];
  const cellPool = AGG.wards[teineCode].POOL["手稲本町１条"];
  const stPool = DP.getDistrictStats("札幌市手稲区", "手稲本町１条", 2013);
  check("第4段（POOL・地区プール）→ unitMedian は中央値 × " + F,
    !!stPool && !!cellPool && Math.abs(stPool.unitMedian - cellPool.median / 10000 * F) < 1e-9, stPool && stPool.unitMedian);
  check("集計DBの生データは不変（セル中央値は係数を掛けていない生値のまま）",
    AGG.wards["01101"].S1["大通西"]["21-30"].median === cellS1.median && cellS1.median > 0);

  // 再販想定価格（エンジンへの入力）が 中央値ベース相場 × F ＋ リフォーム費 になっていること（記録で確認。v1.23）
  const inputF = Object.assign({}, MANSION, { buildYear: 2001, area: 70 });
  run("mansion", inputF, stS1, app.calcMansion(inputF, stS1));
  const bdF = app.getRecord().buyout.engine.mid.breakdown;
  const rawStats = { unitMedian: cellS1.median / 10000, q1Ratio: cellS1.q1 / cellS1.median, q3Ratio: cellS1.q3 / cellS1.median, landUnit: 0, n: cellS1.n, level: 0 };
  const midRaw = app.calcMansion(inputF, rawStats).mid;
  const rF = globalThis.BuyoutEngine.renovationCost(inputF.area, false);
  check("再販想定価格（査定記録）≒ 中央値ベースの相場 × " + F + " ＋ リフォーム費（現状相場1,000万円超のため係数は " + F + "）",
    app.getRecord().buyout.resaleFactor === F && Math.abs(bdF.resalePrice - (Math.round(midRaw * F * 10000) + rF)) <= 2,
    "resalePrice=" + bdF.resalePrice + " / 中央値ベース=" + Math.round(midRaw * 10000));

  /* 算出内訳の非表示（仕様 v1.21 §2.3）:
  買取価格の算出内訳（再販想定価格・リフォーム費・再販手数料・金利・銀行手数料・
  その他費用・目標粗利などの積み上げ明細）は、どの画面にも表示しない。
  画面に出してよいのは買取目安の金額そのものと、手残り訴求（会社負担の費用一覧）だけ。
  内訳データ自体は査定記録（内部）に保持されることは別途確認する。 */
  const BD_LABELS = ["再販想定価格", "再販手数料", "リフォーム費", "目標粗利", "粗利", "銀行手数料", "その他費用", "金利"];
  function noBreakdown(name, html) {
    const found = BD_LABELS.filter(function (s) { return html.indexOf(s) !== -1; });
    check(name + " → 算出内訳の項目名を含まない", found.length === 0, "found=" + found.join(","));
  }

  // (a) 通常画面（stage 1・マンション）: 金額と手残り訴求は出る／内訳は出ない／内訳の金額も出ない
  const htmlA = run("mansion", inputF, stS1, app.calcMansion(inputF, stS1));
  check("通常画面 → 買取目安カードを含む（金額表示は維持）", htmlA.indexOf("買取目安（らくうるが買う場合の目安）") !== -1);
  check("通常画面 → 手残り訴求を含む", htmlA.indexOf("提示額がそのまま手残りです") !== -1);
  check("通常画面 → 会社負担の費用一覧（訴求）を含む", htmlA.indexOf("当社が負担する費用（提示額から引かれません）") !== -1);
  noBreakdown("通常画面（マンション）", htmlA);
  const bdA = app.getRecord().buyout.engine.mid.breakdown;
  const resaleManStr = Math.round(bdA.resalePrice / 10000).toLocaleString("ja-JP");
  check("通常画面 → 再販想定価格の金額（" + resaleManStr + "万円）を含まない",
    htmlA.indexOf(resaleManStr) === -1, "resalePrice=" + bdA.resalePrice);
  check("通常画面 → 内訳データ自体は査定記録（内部）に保持される",
    bdA.resalePrice > 0 && bdA.renovationOrDemolition > 0 && bdA.targetGrossProfit === PARAMETER_SET.targetGrossProfit);

  // (b) 通常画面（戸建て）
  noBreakdown("通常画面（戸建て）", run("house", HOUSE, STATS_OK, app.calcHouse(HOUSE, STATS_OK)));

  // (c) 下限表示画面（stage 3）
  const htmlFloor = run("mansion", MANSION, STATS_OK, { low: 162, mid: 180, high: 198 });
  check("下限表示画面 → 「最低10万円から表示しています」を含む", htmlFloor.indexOf("買取目安は、最低10万円から表示しています") !== -1);
  noBreakdown("下限表示画面（stage 3）", htmlFloor);

  // (d) 個別査定の誘導画面（stage 2）
  noBreakdown("誘導画面（stage 2）", run("mansion", MANSION, STATS_OK, { low: 243, mid: 270, high: 297 }));

  // (e) 事例不足・対象外の連絡誘導画面
  noBreakdown("連絡誘導画面（事例不足）", run("mansion", MANSION, STATS_FEW, app.calcMansion(MANSION, STATS_FEW)));

  // (f) 解体分岐のフォールバック画面（適用外）
  const demoMktF = { low: 1900, mid: 2000, high: 2100, land: 500, landLow: 475, landHigh: 525 };
  noBreakdown("フォールバック画面（解体分岐・適用外）",
    run("house", Object.assign({}, HOUSE, { buildYear: 1979 }), STATS_OK, demoMktF));

  // (g) 詳細査定フォーム（引き継ぎ表示は入力内容の要約のみで、算出内訳は出ない）
  run("mansion", inputF, stS1, app.calcMansion(inputF, stS1));
  detailEl.innerHTML = "";
  app.openDetailForm();
  noBreakdown("詳細査定フォーム", detailEl.innerHTML);
}

/* ---------- 13. v1.22: 戸建て実データ接続（本体＋土地チェーン／解体分岐） ---------- */
console.log("[13] v1.22: 戸建て実データ接続／フォールバック連鎖（本体・土地）／解体分岐（土地レイヤー）／事例不足");
{
  const DP = app.getDataProvider();
  const HAGG = globalThis.HOUSE_AGG;
  const F = PARAMETER_SET.resaleMedianFactor;
  check("house-data.js → 集計データが読み込まれている（10区・本体＋土地レイヤー）",
    !!HAGG && Object.keys(HAGG.wards).length === 10 && Object.keys(HAGG.land).length === 10);
  check("listCities(house) → 実データの10区が返る", DP.listCities("house").length === 10);
  // 地区ドロップダウンは本体 districtMeta と土地 landDistrictMeta の和集合
  let unionMismatch = 0;
  Object.keys(HAGG.cityIndex).forEach(function (city) {
    const code = HAGG.cityIndex[city];
    const union = {};
    Object.keys(HAGG.wards[code].districtMeta).forEach(function (d) { union[d] = 1; });
    Object.keys(HAGG.land[code].landDistrictMeta).forEach(function (d) { union[d] = 1; });
    if (DP.listDistricts(city, "house").length !== Object.keys(union).length) unionMismatch++;
  });
  check("listDistricts(house) → 全区で本体＋土地メタの和集合と一致する", unionMismatch === 0, "mismatch=" + unionMismatch);

  // 期待段の算出（仕様 v1.22 §3.5 の規則を、集計データから独立に再計算する）
  const BAND_YEAR = { "0-5": 2023, "6-10": 2018, "11-15": 2013, "16-20": 2008, "21-30": 2001, "31+": 1986 };
  const EXCL = { "0-5": 1, "6-10": 1, "31+": 1 };
  function okCell(c) { return !!c && c.n >= 3 && c.median > 0; }
  function expBodyStage(ward, district, band) {
    const meta = ward.districtMeta[district];
    if (!meta) return null;
    if (okCell((ward.S1[district] || {})[band])) return 1;
    if (okCell((ward.S2[district] || {})[band])) return 2;
    if (!meta.thin && okCell(ward.S3[band])) return 3;
    if (meta.poolable && !EXCL[band] && okCell(ward.POOL[district])) return 4;
    return null;
  }
  function expLandStage(landWard, district) {
    if (okCell((landWard.LAND1 || {})[district])) return 1;
    if (okCell((landWard.LAND2 || {})[district])) return 2;
    if (okCell(landWard.LAND3)) return 3;
    return null;
  }
  // 本体チェーン総点検: 全地区（本体メタ）×全帯で発動段・土地段が期待と一致すること
  let scanned = 0, mismatched = 0;
  const stageCount = { 1: 0, 2: 0, 3: 0, 4: 0, none: 0 };
  Object.keys(HAGG.cityIndex).forEach(function (city) {
    const code = HAGG.cityIndex[city];
    const ward = HAGG.wards[code], landWard = HAGG.land[code];
    Object.keys(ward.districtMeta).forEach(function (district) {
      Object.keys(BAND_YEAR).forEach(function (band) {
        const expB = expBodyStage(ward, district, band);
        const expL = expLandStage(landWard, district);
        const got = DP.getHouseStats(city, district, BAND_YEAR[band]);
        scanned++;
        if (expB === null || expL === null) {
          stageCount.none++;
          if (got !== null) mismatched++;
        } else {
          stageCount[expB]++;
          if (!got || got.stage !== expB || got.landStage !== expL || got.demolition) mismatched++;
        }
      });
    });
  });
  check("戸建て本体チェーン総点検（" + scanned + "通り）で発動段・土地段が規則と一致する", mismatched === 0, "mismatch=" + mismatched);
  check("戸建て本体チェーン → 第1〜3段に実発動ケースがある",
    stageCount[1] > 0 && stageCount[2] > 0 && stageCount[3] > 0, JSON.stringify(stageCount));
  // 第4段（POOL）は現行の戸建て集計では到達しない: 全区・全帯で S3（区×築年帯）が
  // n>=3 を満たすため、第3段が常に先に発動する（データの性質であり、連鎖の不具合ではない）
  check("戸建て本体チェーン → 第4段は現行データでは到達しない（S3 が全帯で有効なため）",
    stageCount[4] === 0, JSON.stringify(stageCount));
  // 第4段の分岐そのものは、集計データの複製側で S1/S2/S3 を潰して確認する
  let poolCase = null;
  const cityNames13 = Object.keys(HAGG.cityIndex);
  for (let ci = 0; ci < cityNames13.length && !poolCase; ci++) {
    const code13 = HAGG.cityIndex[cityNames13[ci]];
    const ward13 = HAGG.wards[code13];
    const dists13 = Object.keys(ward13.districtMeta);
    for (let di = 0; di < dists13.length && !poolCase; di++) {
      if (ward13.districtMeta[dists13[di]].poolable && okCell(ward13.POOL[dists13[di]])) {
        poolCase = { city: cityNames13[ci], code: code13, district: dists13[di] };
      }
    }
  }
  check("第4段の確認材料 → poolable かつ POOL セルが有効な地区が存在する", !!poolCase, JSON.stringify(poolCase));
  if (poolCase) {
    const clone13 = JSON.parse(JSON.stringify(HAGG));
    const cw13 = clone13.wards[poolCase.code];
    delete cw13.S1[poolCase.district];
    delete cw13.S2[poolCase.district];
    cw13.S3["16-20"] = { n: 0, median: 0, q1: 0, q3: 0 }; // 第3段も潰す
    globalThis.HOUSE_AGG = clone13;
    const sPoolH = DP.getHouseStats(poolCase.city, poolCase.district, 2008); // 帯 16-20（両端の帯でない）
    globalThis.HOUSE_AGG = HAGG;
    check("第4段（POOL）→ S1/S2/S3 が不発なら地区プールに落ちる（stage=4 / basis=district_pool）",
      !!sPoolH && sPoolH.stage === 4 && sPoolH.basis === "district_pool", JSON.stringify(sPoolH && sPoolH.stage));
  }

  // 解体チェーン総点検: 1975年築では全地区（本体＋土地メタの和集合）で土地段が期待どおり
  let dScanned = 0, dMismatch = 0, dPriced = 0;
  Object.keys(HAGG.cityIndex).forEach(function (city) {
    const code = HAGG.cityIndex[city];
    const landWard = HAGG.land[code];
    const districts = {};
    Object.keys(HAGG.wards[code].districtMeta).forEach(function (d) { districts[d] = 1; });
    Object.keys(landWard.landDistrictMeta).forEach(function (d) { districts[d] = 1; });
    Object.keys(districts).forEach(function (district) {
      const expL = expLandStage(landWard, district);
      const got = DP.getHouseStats(city, district, 1975);
      dScanned++;
      if (expL === null) { if (got !== null) dMismatch++; }
      else {
        dPriced++;
        if (!got || !got.demolition || got.landStage !== expL || got.stage !== expL) dMismatch++;
      }
    });
  });
  check("解体チェーン総点検（" + dScanned + "地区）で土地段・解体フラグが規則と一致する", dMismatch === 0, "mismatch=" + dMismatch);
  check("解体分岐 → 価格表示まで届く地区がある（土地のみで stats が組める）", dPriced > 0, "priced=" + dPriced);
  // 区全体統計でも解体分岐は土地レイヤーのみで組める
  const demoCity = DP.getHouseCityStats("札幌市中央区", 1975);
  check("区全体統計（1975年築）→ 解体分岐として土地レイヤー（LAND3）で返る",
    !!demoCity && demoCity.demolition === true && demoCity.cityWide === true && demoCity.landBasis === "land_ward",
    JSON.stringify(demoCity && demoCity.landBasis));

  // 代表ケース1（厚い地区・第1段）: 北区・あいの里４条（2008年築、帯16-20）
  const sAino = DP.getHouseStats("札幌市北区", "あいの里４条", 2008);
  const cellAino = HAGG.wards["01102"].S1["あいの里４条"]["16-20"];
  check("代表ケース 第1段 → 北区・あいの里４条（2008年築）は stage=1 / basis=district_band",
    !!sAino && sAino.stage === 1 && sAino.basis === "district_band", JSON.stringify(sAino && sAino.stage));
  check("代表ケース 第1段 → 単価・件数が S1 セルと一致する（単価は中央値 × resaleMedianFactor）",
    !!sAino && sAino.n === cellAino.n && Math.abs(sAino.unitMedian - cellAino.median / 10000 * F) < 1e-9);
  check("代表ケース 第1段 → 土地は LAND1 が薄く LAND2（5年＋時点修正）に落ちる（landStage=2）",
    !!sAino && sAino.landStage === 2 && sAino.landBasis === "land_district_5y" && sAino.landN >= 3,
    JSON.stringify(sAino && sAino.landStage));
  const inputAino = { buildYear: 2008, buildingArea: 60, landArea: 250, structure: "木造", district: "あいの里４条", districtMissing: false };
  const mktAino = app.calcHouse(inputAino, sAino);
  check("代表ケース 第1段 → 検証材料 bodyImplied（本体単価 × 土地面積）が相場に記録される",
    Math.abs(mktAino.bodyImplied - sAino.unitMedian * 250) < 1e-9, "bodyImplied=" + mktAino.bodyImplied);
  const htmlAino = run("house", inputAino, sAino, mktAino);
  check("代表ケース 第1段 → 結果画面に買取目安の価格が出る", htmlAino.indexOf("price-card") !== -1);
  check("代表ケース 第1段 → 査定記録に dataStage=1 が残る", app.getRecord().dataStage === 1, JSON.stringify(app.getRecord().dataStage));

  // 代表ケース2（区レベル・第3段）: 中央区・伏見（2023年築、帯0-5 は地区セルなし）
  const sFushimiH = DP.getHouseStats("札幌市中央区", "伏見", 2023);
  check("代表ケース 第3段 → 中央区・伏見（2023年築）は stage=3 / basis=ward_band",
    !!sFushimiH && sFushimiH.stage === 3 && sFushimiH.basis === "ward_band", JSON.stringify(sFushimiH && sFushimiH.stage));
  check("代表ケース 第3段 → 土地は LAND1（地区・直近2年）で引ける（landStage=1・n=4）",
    !!sFushimiH && sFushimiH.landStage === 1 && sFushimiH.landN === 4, JSON.stringify(sFushimiH && sFushimiH.landN));
  const inputFH = { buildYear: 2023, buildingArea: 100, landArea: 165, structure: "木造", district: "伏見", districtMissing: false };
  const htmlFH = run("house", inputFH, sFushimiH, app.calcHouse(inputFH, sFushimiH));
  check("代表ケース 第3段 → 結果画面に買取目安の価格が出る", htmlFH.indexOf("price-card") !== -1);

  // 代表ケース3（解体分岐）: 中央区・伏見（1975年築＝昭和55年未満）
  const sDemo = DP.getHouseStats("札幌市中央区", "伏見", 1975);
  check("代表ケース 解体 → 伏見（1975年築）は土地レイヤーのみで構成される（demolition・landStage=1）",
    !!sDemo && sDemo.demolition === true && sDemo.landStage === 1 && sDemo.landBasis === "land_district",
    JSON.stringify(sDemo && sDemo.landBasis));
  check("代表ケース 解体 → 土地単価は LAND1 中央値 × resaleMedianFactor（土地レイヤーにも係数を適用。v1.22）",
    !!sDemo && Math.abs(sDemo.landUnit - HAGG.land["01101"].LAND1["伏見"].median / 10000 * F) < 1e-9,
    sDemo && sDemo.landUnit);
  const inputDemo = { buildYear: 1975, buildingArea: 100, landArea: 165, structure: "木造", district: "伏見", districtMissing: false };
  const mktDemo = app.calcHouse(inputDemo, sDemo);
  check("代表ケース 解体 → 再販想定の土地価格は landUnit × 土地面積（bodyImplied は記録しない）",
    Math.abs(mktDemo.land - sDemo.landUnit * 165) < 1e-9 && mktDemo.bodyImplied === null);
  const htmlDemo = run("house", inputDemo, sDemo, mktDemo);
  check("代表ケース 解体 → 結果画面に買取目安の価格が出る", htmlDemo.indexOf("price-card") !== -1);
  check("代表ケース 解体 → 解体注記が出る", htmlDemo.indexOf(DEMOLITION_NOTE) !== -1);
  check("代表ケース 解体 → 査定記録で demolitionBranch=true・再販想定は土地価格のみ",
    app.getRecord().buyout.demolitionBranch === true &&
    app.getRecord().buyout.resaleYen.mid === Math.round(mktDemo.land * 10000),
    JSON.stringify(app.getRecord().buyout.resaleYen));

  // 代表ケース4（事例不足 → 価格なし・個別査定リンク）: 中央区・北１０条西（薄い地区）
  check("代表ケース 事例不足 → 中央区・北１０条西は薄い地区（thin）",
    HAGG.wards["01101"].districtMeta["北１０条西"].thin === true);
  check("代表ケース 事例不足 → 北１０条西（2013年築）は全段不発で null（価格なし）",
    DP.getHouseStats("札幌市中央区", "北１０条西", 2013) === null);
  resultEl.innerHTML = "";
  app.beginInsufficientRecord("house", { city: "札幌市中央区", district: "北１０条西", buildYear: 2013, buildingArea: 100, landArea: 165, structure: "木造" });
  app.showNoDataGuide("house");
  const htmlNDH = resultEl.innerHTML;
  check("代表ケース 事例不足 → 価格を出さず「自動査定の対象外」を表示する",
    htmlNDH.indexOf("price-card") === -1 && htmlNDH.indexOf("この物件は自動査定の対象外です") !== -1);
  check("代表ケース 事例不足 → 個別査定（詳細査定フォーム）へのリンクを含む",
    htmlNDH.indexOf("詳細査定を申し込む") !== -1 && htmlNDH.indexOf("電話で相談する") !== -1);
}

/* ---------- 14. v1.23: 再販想定 = 現状相場 × 再販係数 ＋ リフォーム費／低価格帯の係数緩和／下限表示の基準／戸建てのレンジ拡大／調整区域の注記 ---------- */
console.log("[14] v1.23: 内部計算モデル（現状相場×係数＋リフォーム費）／低価格帯の係数／下限表示（現状相場200万円以下）／戸建て案C／調整区域");
{
  const ENG = globalThis.BuyoutEngine;
  const F = PARAMETER_SET.resaleMedianFactor;
  const M70 = Object.assign({}, MANSION, { area: 70, floorInfoMissing: true }); // 階数補正なし（現状相場 = 単価 × 面積 ÷ 0.9 を厳密に作るため）
  const R70 = ENG.renovationCost(70, false);
  function mansionWithAsIs(asIsMan) { // 現状相場（係数前・万円）から、集計単価（係数適用済み）の stats を作る
    return { unitMedian: asIsMan * F / 70, q1Ratio: 0.9, q3Ratio: 1.1, landUnit: 0, n: 12, level: 0 };
  }
  // (a) 通常価格帯（現状相場1,000万円超）: 係数 0.9、S = 現状相場 × 0.9 ＋ R
  const stHi = mansionWithAsIs(2000);
  const mkHi = app.calcMansion(M70, stHi);
  check("(a) calcMansion → 現状相場（係数前）asIsMid を返す", Math.abs(mkHi.asIsMid * F - mkHi.mid) < 1e-9 && mkHi.resaleScalable === mkHi.mid);
  run("mansion", M70, stHi, mkHi);
  let b = app.getRecord().buyout;
  check("(a) 現状相場2,000万円 → 再販係数 0.9", b.resaleFactor === F, "f=" + b.resaleFactor);
  check("(a) 再販想定 mid = 現状相場 × 0.9 ＋ リフォーム費", Math.abs(b.resaleYen.mid - (Math.round(mkHi.mid * 10000) + R70)) <= 1, JSON.stringify(b.resaleYen));
  check("(a) 査定記録にリフォーム費の載せ分・現状相場が残る", b.renovationAdded === R70 && Math.abs(b.asIsMarketMidYen - Math.round(mkHi.asIsMid * 10000)) <= 1);
  check("(a) エンジンの控除側のリフォーム費と載せ分が一致する（相殺＝二重負担の解消）", b.engine.mid.breakdown.renovationOrDemolition === b.renovationAdded);
  // (b) 低価格帯（現状相場800万円以下）: 係数 1.0
  const stLo = mansionWithAsIs(500);
  const mkLo = app.calcMansion(M70, stLo);
  run("mansion", M70, stLo, mkLo);
  b = app.getRecord().buyout;
  check("(b) 現状相場500万円 → 再販係数 1.0", b.resaleFactor === 1, "f=" + b.resaleFactor);
  check("(b) 再販想定 mid = 現状相場 × 1.0 ＋ リフォーム費", Math.abs(b.resaleYen.mid - (Math.round(mkLo.asIsMid * 10000) + R70)) <= 1, JSON.stringify(b.resaleYen));
  check("(b) low / high も同じ係数で掛け替える（レンジの形を保つ）",
    Math.abs((b.resaleYen.low - R70) / (b.resaleYen.mid - R70) - mkLo.low / mkLo.mid) < 1e-6 &&
    Math.abs((b.resaleYen.high - R70) / (b.resaleYen.mid - R70) - mkLo.high / mkLo.mid) < 1e-6);
  // (c) 移行帯（800万〜1,000万円）は線形
  run("mansion", M70, mansionWithAsIs(900), app.calcMansion(M70, mansionWithAsIs(900)));
  b = app.getRecord().buyout;
  check("(c) 現状相場900万円 → 再販係数 0.95（線形）", Math.abs(b.resaleFactor - 0.95) < 1e-9, "f=" + b.resaleFactor);
  // (d) 下限表示（stage 3）は現状相場200万円以下で発動し、計算可否に依存しない
  run("mansion", M70, mansionWithAsIs(200), app.calcMansion(M70, mansionWithAsIs(200)));
  check("(d) 現状相場200万円 → stage 3（下限表示）", app.getRecord().stage === 3);
  run("mansion", M70, mansionWithAsIs(250), app.calcMansion(M70, mansionWithAsIs(250)));
  check("(d) 現状相場250万円（計算不能）→ stage 2（個別査定誘導）", app.getRecord().stage === 2);
  run("mansion", M70, mansionWithAsIs(400), app.calcMansion(M70, mansionWithAsIs(400)));
  check("(d) 現状相場400万円 → stage 1（新モデルではリフォーム費が相殺され、低価格でも目安が出る）",
    app.getRecord().stage === 1 && app.getRecord().buyout.mid > 0, JSON.stringify(app.getRecord().buyout.mid));
  check("(d) 旧基準のパラメータ（再販想定300万円以下）は廃止されている", PARAMETER_SET.lowPriceFallback.floorDisplayMaxResaleYen === undefined);

  // (e) 戸建て（通常分岐）: レンジ拡大・信頼度 C・専用注記
  const mkH = app.calcHouse(HOUSE, STATS_OK);
  check("(e) 戸建て通常分岐 → houseRangeWidened=true", mkH.houseRangeWidened === true);
  const W = PARAMETER_SET.houseRangeWiden;
  check("(e) 戸建て通常分岐 → 四分位の上下乖離に houseRangeWiden（" + W + "）を乗じる",
    Math.abs(mkH.low - mkH.mid * (1 - (1 - STATS_OK.q1Ratio) * W)) < 1e-9 && Math.abs(mkH.high - mkH.mid * (1 + (STATS_OK.q3Ratio - 1) * W)) < 1e-9);
  check("(e) 戸建て → 現状相場 = 土地 ÷ 0.9 ＋ 建物、掛け替え対象は土地のみ",
    Math.abs(mkH.asIsMid - (mkH.land / F + mkH.building)) < 1e-9 && mkH.resaleScalable === mkH.land);
  const htmlH = run("house", HOUSE, STATS_OK, mkH);
  check("(e) 戸建て通常分岐 → 信頼度 C（計測イベント）", lastEvent().reliability === "C", JSON.stringify(lastEvent()));
  check("(e) 戸建て通常分岐 → 幅を広めに出す注記を含む", htmlH.indexOf("house-range-note") !== -1);
  check("(e) 戸建て通常分岐 → 「事例が少ない」注記は出さない（理由が違うため）", htmlH.indexOf("事例が少ないため") === -1);
  const mkM = app.calcMansion(MANSION, STATS_OK);
  check("(e) マンションには戸建てのレンジ拡大を掛けない", !mkM.houseRangeWidened && run("mansion", MANSION, STATS_OK, mkM).indexOf("house-range-note") === -1);
  // (f) 解体分岐は新モデル・係数緩和・レンジ拡大の対象外（土地 × 0.9 のみ）
  const demo = Object.assign({}, HOUSE, { buildYear: 1979 });
  const mkD = app.calcHouse(demo, STATS_OK);
  check("(f) 解体分岐 → houseRangeWidened=false", mkD.houseRangeWidened === false);
  run("house", demo, STATS_OK, mkD);
  b = app.getRecord().buyout;
  check("(f) 解体分岐 → 再販想定は土地価格のみ（リフォーム費を載せない・係数は 0.9 のまま）",
    b.demolitionBranch && b.renovationAdded === 0 && b.resaleFactor === F && b.resaleYen.mid === Math.round(mkD.land * 10000), JSON.stringify(b.resaleYen));

  // (g) 市街化調整区域: 査定前の入力画面で対象外と断る注記（自動判定はしない）
  const houseHtml = fs.readFileSync(path.join(__dirname, "house.html"), "utf8");
  const formPart = houseHtml.slice(houseHtml.indexOf('<form id="assessForm"'), houseHtml.indexOf("</form>"));
  check("(g) 戸建て入力フォーム内に市街化調整区域の注記がある（送信ボタンより前）",
    formPart.indexOf("市街化調整区域にある物件は、自動査定（目安の表示）の対象外です") !== -1 &&
    formPart.indexOf("市街化調整区域") < formPart.indexOf('type="submit"'));
}

/* ---------- まとめ ---------- */
section8().then(function () {
  console.log("\n結果: " + pass + " 件合格 / " + fail + " 件不合格");
  process.exit(fail === 0 ? 0 : 1);
}).catch(function (e) {
  console.log("  NG   セクション[8]で例外: " + (e && e.stack || e));
  console.log("\n結果: " + pass + " 件合格 / " + (fail + 1) + " 件不合格");
  process.exit(1);
});
