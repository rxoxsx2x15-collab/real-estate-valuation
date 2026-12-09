/*
 * buyout-engine.js — 買取計算エンジン（純粋関数のみ。DOM・データ取得に依存しない）
 *
 * 正: implementation-plan-2026-12-03.md §1.1〜§1.3、spec v1.23 §3.6・§4
 *
 * - 金額の内部単位は円。端数は最終価格（price / displayPrice）と内訳の各金額で四捨五入して円整数にする。
 * - 各関数は省略可能な最後の引数 params でパラメータセットを差し替えられる（バックテスト較正用）。
 *   省略時は params.js の PARAMETER_SET を使う。
 * - ブラウザではグローバル BuyoutEngine として公開（app.js の既存 calcBuyout と衝突させないため名前空間に入れる）。
 *   読み込み順は params.js → buyout-engine.js。
 */
(function (root) {
  "use strict";

  var isNode = typeof module !== "undefined" && module.exports;
  var DEFAULT_PARAMS = isNode ? require("./params.js").PARAMETER_SET : root.PARAMETER_SET;
  var paramsApi = isNode ? require("./params.js") : root;

  var SQM_PER_TSUBO = 3.30578;

  function P_(params) {
    var p = params || DEFAULT_PARAMS;
    if (!p) throw new Error("PARAMETER_SET が読み込まれていません（params.js を先に読み込むこと）");
    return p;
  }

  function assertFiniteNumber(v, name) {
    if (typeof v !== "number" || !isFinite(v)) throw new TypeError(name + " は有限の数値である必要があります: " + v);
  }

  // リフォーム費用 R（面積階梯の線形補間。戸建て通常分岐は加算あり）
  function renovationCost(areaSqm, isHouse, params) {
    var p = P_(params);
    assertFiniteNumber(areaSqm, "areaSqm");
    var t = p.renovationTiers;
    var first = t[0], last = t[t.length - 1];
    var cost;
    if (areaSqm <= first.area) {
      cost = first.cost; // 最小階梯未満は据え置き
    } else if (areaSqm >= last.area) {
      // 最大階梯超は最後の区間の傾きを延長
      var prev = t[t.length - 2];
      var slope = (last.cost - prev.cost) / (last.area - prev.area);
      cost = last.cost + slope * (areaSqm - last.area);
    } else {
      for (var i = 0; i < t.length - 1; i++) {
        var a = t[i], b = t[i + 1];
        if (areaSqm >= a.area && areaSqm <= b.area) {
          cost = a.cost + (b.cost - a.cost) * (areaSqm - a.area) / (b.area - a.area);
          break;
        }
      }
    }
    if (isHouse) cost += p.houseRenovationSurcharge;
    return Math.round(cost);
  }

  // 解体費用 D の内訳（坪換算＋アスベスト2要素）
  function demolitionDetail(buildingAreaSqm, params) {
    var d = P_(params).demolition;
    assertFiniteNumber(buildingAreaSqm, "buildingAreaSqm");
    var tsubo = buildingAreaSqm / SQM_PER_TSUBO;
    var body = Math.round(tsubo * d.unitPerTsubo);
    return {
      tsubo: tsubo,
      body: body,
      asbestosSurvey: d.asbestosSurvey,
      asbestosRemoval: d.asbestosRemoval,
      total: body + d.asbestosSurvey + d.asbestosRemoval
    };
  }

  // 解体費用 D = 坪数 × 坪単価 ＋ 調査費 ＋ 除去費
  function demolitionCost(buildingAreaSqm, params) {
    return demolitionDetail(buildingAreaSqm, params).total;
  }

  // 解体分岐: 戸建て かつ 建築年 < 判定年
  function isDemolitionBranch(propertyType, buildYear, params) {
    var p = P_(params);
    return propertyType === "house" && typeof buildYear === "number" && isFinite(buildYear) &&
      buildYear < p.demolition.yearBefore;
  }

  // 再販仲介手数料 F(S)（税込）
  function resaleFee(resalePrice, params) {
    var f = P_(params).resaleFee;
    assertFiniteNumber(resalePrice, "resalePrice");
    return resalePrice <= f.threshold ? f.flat : Math.round(resalePrice * f.rate);
  }

  /*
   * 低価格帯を考慮した再販係数（仕様 v1.23 §3.6。現状売りの扱い 案C）
   * asIsYen: 現状相場の中央値（円。resaleMedianFactor を掛ける前の値）
   *   ≤ fullUpToAsIsYen → lowPriceResaleFactor.factor（1.0）
   *   ≥ taperToAsIsYen  → resaleMedianFactor（0.9）
   *   その間は線形補間
   */
  function resaleFactorForAsIs(asIsYen, params) {
    var p = P_(params);
    assertFiniteNumber(asIsYen, "asIsYen");
    var base = p.resaleMedianFactor, lp = p.lowPriceResaleFactor;
    if (!lp) return base;
    if (asIsYen <= lp.fullUpToAsIsYen) return lp.factor;
    if (asIsYen >= lp.taperToAsIsYen) return base;
    var t = (asIsYen - lp.fullUpToAsIsYen) / (lp.taperToAsIsYen - lp.fullUpToAsIsYen);
    return lp.factor + (base - lp.factor) * t;
  }

  function todayStr() {
    var d = new Date();
    var mm = ("0" + (d.getMonth() + 1)).slice(-2), dd = ("0" + d.getDate()).slice(-2);
    return d.getFullYear() + "-" + mm + "-" + dd;
  }

  // 利率履歴から日付（"YYYY-MM-DD"）に該当する利率を返す。省略時は今日（現行利率）
  function interestRateOn(dateStr, params) {
    var p = P_(params);
    var d = dateStr || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new TypeError("date は YYYY-MM-DD 形式で指定してください: " + d);
    for (var i = 0; i < p.interestRates.length; i++) {
      var r = p.interestRates[i];
      if ((r.from === null || d >= r.from) && (r.to === null || d <= r.to)) return r.rate;
    }
    throw new Error("日付 " + d + " に該当する金利率が履歴にありません");
  }

  // その他費用 O の推定（項目別内訳＋合計）。プロファイルは仮置き（R-2 で較正）
  // input: { propertyType: "mansion"|"house"|"land", hasBuilding?: bool, overrides?: { 項目キー: 円 } }
  function estimateOtherCosts(input, params) {
    var prof = P_(params).otherCostProfile;
    input = input || {};
    var type = input.propertyType;
    var hasBuilding = typeof input.hasBuilding === "boolean" ? input.hasBuilding : type !== "land";
    var overrides = input.overrides || {};

    Object.keys(overrides).forEach(function (k) {
      if (!prof.items[k]) throw new Error("未知のその他費用項目です: " + k);
      assertFiniteNumber(overrides[k], "overrides." + k);
    });

    var items = {}, total = 0, min = 0, max = 0;
    Object.keys(prof.items).forEach(function (k) {
      var it = prof.items[k];
      var applicable = !it.appliesTo || it.appliesTo.indexOf(type) !== -1;
      var forcedZero = !applicable || (it.landOnlyZero && !hasBuilding);
      var v, lo, hi;
      if (forcedZero) {
        v = lo = hi = 0;
      } else if (Object.prototype.hasOwnProperty.call(overrides, k)) {
        v = lo = hi = Math.round(overrides[k]); // 実績値の流し込み（enabled に関係なく上書き値を使う）
      } else if (!it.enabled) {
        v = lo = hi = 0;
      } else {
        v = it.representative; lo = it.min; hi = it.max;
      }
      items[k] = v;
      total += v; min += lo; max += hi;
    });
    return { items: items, total: total, range: { min: min, max: max }, provisional: prof.status === "provisional" };
  }

  // otherCosts 入力（数値／estimateOtherCosts の戻り値／項目別オブジェクト）を合計に正規化
  function sumOtherCosts(oc) {
    if (typeof oc === "number") { assertFiniteNumber(oc, "otherCosts"); return { total: Math.round(oc), items: null }; }
    if (oc && typeof oc === "object") {
      if (oc.items && typeof oc.total === "number") return { total: oc.total, items: oc.items };
      var total = 0;
      Object.keys(oc).forEach(function (k) { assertFiniteNumber(oc[k], "otherCosts." + k); total += oc[k]; });
      return { total: Math.round(total), items: oc };
    }
    throw new TypeError("otherCosts は数値（合計）または項目別オブジェクトで指定してください");
  }

  /*
   * 逆算エンジン本体
   * input: { resalePrice: S, propertyType: "mansion"|"house", buildYear, areaSqm, otherCosts, date? }
   *   - 解体分岐では S は土地価格（呼び出し側の責任）。エンジンは S をそのまま使う。
   *   - 計算は常にリフォーム前提（通常計算）で行う。現状売り前提の再計算は v1.19 で廃止した
   *     （現状売りは目安を出さず個別査定へ回す。仕様 §3.6 v1.19）。input.asIs は互換のため受け取るが無視する。
   *   - S の組み立ては呼び出し側（app.js の calcBuyout アダプタ）が行う。v1.23 以降は
   *     S = 現状相場 × 再販係数（resaleFactorForAsIs。原則 0.9、低価格帯は緩和）＋ リフォーム費。
   *     エンジンは渡された S をそのまま使い、下の式でリフォーム費を控除する（再販価格に載せた分と相殺される）。
   *     なお breakdown（内訳）は内部保持専用で、ユーザー向け画面には表示しない（仕様 §2.3 v1.21）。
   *
   * P = ( S − RorD − F(S) − 銀行手数料 − O − 目標粗利 ) ÷ ( 1 + r × 保有年数 )   ※代数解（反復計算なし）
   *
   * 注意: breakdown（計算の内訳）は検証・記録用であり、利用者画面に出す前提ではない。
   */
  function calcBuyout(input, params) {
    var p = P_(params);
    if (!input) throw new TypeError("input が必要です");
    var S = input.resalePrice;
    assertFiniteNumber(S, "resalePrice");
    var type = input.propertyType;
    if (type !== "mansion" && type !== "house") throw new Error("propertyType は mansion または house: " + type);
    if (input.otherCosts === undefined || input.otherCosts === null) throw new TypeError("otherCosts が必要です");

    var demolition = isDemolitionBranch(type, input.buildYear, p);
    var demoDetail = null, RorD;
    if (demolition) {
      demoDetail = demolitionDetail(input.areaSqm, p);
      RorD = demoDetail.total; // 戸建て加算は適用しない
    } else {
      RorD = renovationCost(input.areaSqm, type === "house", p);
    }

    var F = resaleFee(S, p);
    var O = sumOtherCosts(input.otherCosts);
    var r = interestRateOn(input.date, p);
    var rEff = r * p.interestHoldingYears;
    var G = p.targetGrossProfit;

    var exactP = (S - RorD - F - p.bankFee - O.total - G) / (1 + rEff);
    var notCalculable = !(exactP > 0);

    var price = notCalculable ? null : Math.round(exactP);
    var displayPrice = notCalculable ? null : Math.round(exactP * p.displaySafetyMargin);
    var interest = notCalculable ? null : Math.round(exactP * rEff);

    return {
      price: price,
      displayPrice: displayPrice,
      breakdown: {
        resalePrice: S,
        renovationOrDemolition: RorD,
        resaleFee: F,
        interest: interest,
        bankFee: p.bankFee,
        otherCosts: O.total,
        targetGrossProfit: G
      },
      flags: {
        belowEligibilityLine: S <= p.buyoutEligibilityLine,
        notCalculable: notCalculable,
        demolitionBranch: demolition
      },
      // 記録用の補足（査定記録に係数バージョンと一緒に残す）
      details: {
        interestRate: r,
        premise: demolition ? "demolition" : "renovated", // 精度管理用（設計書 §3.4）
        otherCostItems: O.items,
        demolition: demoDetail,
        parameterVersion: p.version,
        parameterHash: typeof paramsApi.parameterHash === "function" ? paramsApi.parameterHash(p) : null
      }
    };
  }

  // レンジ（low / mid / high の各再販想定価格）で独立に逆算
  function calcBuyoutRange(input, range, params) {
    var out = {};
    ["low", "mid", "high"].forEach(function (k) {
      var inp = {};
      Object.keys(input).forEach(function (key) { inp[key] = input[key]; });
      inp.resalePrice = range[k];
      out[k] = calcBuyout(inp, params);
    });
    return out;
  }

  /*
   * 低価格帯フォールバック（仕様 v1.19 で再編、v1.23 で下限表示の基準を変更）
   * input.asIsMarketMid: 現状相場の中央値（円。係数を掛ける前）。下限表示の判定に使う。
   *   stage 3: 現状相場（中央値）が lowPriceFallback.floorDisplayMaxAsIsYen（200万円）以下
   *            → 通常計算の結果にかかわらず下限表示（floorDisplay: true）で受ける
   *            （実務「現状販売価格200万円以下はだいたい10万円で買う」。2026-12-09 ユーザー証言）
   *   stage 1: 上記以外で、通常計算（リフォーム前提）で価格が出る → そのまま表示する
   *   stage 2: 上記以外で、通常計算で価格が出ない → 価格を出さず個別査定へ誘導する
   * 解体分岐は stage 2・stage 3 とも対象外で、常に stage 1 の結果を返す（画面側で適用外・計算不能を判定）。
   * asIsMarketMid が渡されない場合は stage 3 の判定を行わない（stage 1 / 2 のみ）。
   * ※v1.19〜v1.22 の基準（計算不能かつ再販想定価格の中央値が300万円以下）は v1.23 で廃止した。
   * 戻り値: { stage: 1|2|3, results: calcBuyoutRange の戻り値, floorDisplay: bool, floorDisplayYen: number|null }
   *   stage 2・3 のとき results は通常計算の結果で、金額表示には使わない。
   */
  function calcBuyoutRangeWithFallback(input, range, params) {
    var p = P_(params);
    var stage1 = calcBuyoutRange(input, range, params);
    var mid1 = stage1.mid;
    if (mid1.flags.demolitionBranch) {
      return { stage: 1, results: stage1, floorDisplay: false, floorDisplayYen: null };
    }
    var asIs = input.asIsMarketMid;
    if (typeof asIs === "number" && isFinite(asIs) && asIs <= p.lowPriceFallback.floorDisplayMaxAsIsYen) {
      return { stage: 3, results: stage1, floorDisplay: true, floorDisplayYen: p.lowPriceFallback.floorDisplayYen };
    }
    if (!mid1.flags.notCalculable) {
      return { stage: 1, results: stage1, floorDisplay: false, floorDisplayYen: null };
    }
    return { stage: 2, results: stage1, floorDisplay: false, floorDisplayYen: null };
  }

  var api = {
    SQM_PER_TSUBO: SQM_PER_TSUBO,
    renovationCost: renovationCost,
    demolitionCost: demolitionCost,
    demolitionDetail: demolitionDetail,
    isDemolitionBranch: isDemolitionBranch,
    resaleFee: resaleFee,
    resaleFactorForAsIs: resaleFactorForAsIs,
    interestRateOn: interestRateOn,
    estimateOtherCosts: estimateOtherCosts,
    calcBuyout: calcBuyout,
    calcBuyoutRange: calcBuyoutRange,
    calcBuyoutRangeWithFallback: calcBuyoutRangeWithFallback
  };

  if (isNode) module.exports = api;
  root.BuyoutEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
