/*
 * params.js — 不動産買取査定ツールのパラメータ集約ファイル
 *
 * 正: spec/lp-experiment-spec-v1.md（v1.21）§3.4・§3.6・§4
 *     implementation-plan-2026-12-03.md §1.4（アスベスト・諸費用は仕様 v1.14 時点の値が正）
 *
 * - 金額は円・整数、率は小数。
 * - 実験期間中は固定値。値を変えたら必ず version を上げること（査定記録に version と parameterHash() を残す）。
 * - ブラウザ（script タグ）では グローバル PARAMETER_SET / parameterHash として公開、
 *   Node では module.exports で公開する。ビルド工程・外部依存なし。
 */
(function (root) {
  "use strict";

  var PARAMETER_SET = {
    version: "2026-12-09.1", // 2026-12-04.2 → 2026-12-09.1 の変更は下の「2026-12-09.1」の注記を参照
    // 2026-12-04.2: R-2 バックテストで otherCostProfile: R-2 バックテストで otherCostProfile の代表値を実績中央値に較正（research/backtest-r2-2026-12-03.md）（※旧 .2 の注記）
    // .3: 表示用安全マージンを 0.95 → 0.90 に変更（2026-12-03 ユーザー決定。根拠: BT-3 で表示目安÷実績買取価格の中央値 1.052、表示が実績を上回る案件 11/17件）
    // .4: R-5（階数補正の最終形）で floorCorrection.withoutElevator.highFloorRangeWiden: 1.5 を追加（EV無し4〜5階のレンジ幅広表示。§3.4）。カーブの値は変更なし
    // .5: 低価格帯フォールバック（3段構え）用の lowPriceFallback を追加（research/low-price-band-design-2026-12-03.md §3・§5。2026-12-03 ユーザー承認）。計算パラメータの値は変更なし
    // 2026-12-04.1: 仕様 v1.19。現状売り前提の再計算（旧・第2段）を廃止し、通常計算不能時の受け皿を
    //   「個別査定への誘導（stage 2）」と「下限表示（stage 3）」に再編した。lowPriceFallback に
    //   floorDisplayMaxResaleYen（下限表示の対象となる再販想定価格の上限）を追加。計算パラメータの値は変更なし
    // 2026-12-04.2: 仕様 v1.21。再販想定価格の置き方を確定し、resaleMedianFactor（地区成約単価の中央値 × 0.9）を
    //   追加した（2026-12-04 ユーザー決定）。resalePriceConservativeness は method: null（未確定）から
    //   decided に更新。あわせて「買取価格の算出内訳はユーザー向け画面に表示しない（内部計算のみ）」を
    //   仕様 §2.3 に明記した（パラメータ値の変更ではないため本ファイルへの追加はない）
    // 2026-12-09.1: 仕様 v1.23。内部計算モデルを「再販想定価格 = 現状相場 × 係数 + リフォーム費（転嫁率1.0）」に
    //   変更した（research/model-realignment-*-2026-12-04.md のすり合わせ結果。2026-12-09 ユーザー承認）。
    //   あわせて (1) 低価格帯の係数緩和 lowPriceResaleFactor を追加（現状売りの扱い 案C）、
    //   (2) 下限表示の基準を「再販想定300万円以下かつ計算不能」から「現状相場200万円以下」に変更
    //   （lowPriceFallback.floorDisplayMaxResaleYen を廃止し floorDisplayMaxAsIsYen を追加。
    //   実務「現状販売価格200万円以下はだいたい10万円で買う」に合わせる）、
    //   (3) 戸建て（通常分岐）のレンジ拡大係数 houseRangeWiden を追加（戸建ての相場の置き方 案C）

    // 目標粗利（固定額）。買取価格の算出に使う標準値であり、機械的な足切りには使わない（§3.6 例外あり）
    targetGrossProfit: 2000000,

    // 表示用安全マージン係数（表示買取目安 = 計算買取価格 × 本係数）
    // 【混同注意】再販想定価格側の係数 resaleMedianFactor とは別物。本係数は「表示する買取目安」を
    //   計算買取価格から低めに寄せる表示専用の係数（§3.6・§2.3）
    displaySafetyMargin: 0.90,

    // 再販想定価格の係数（再販想定単価 = 地区成約単価の中央値 × 本係数）
    // 仕様 v1.21 §3.6 で確定（2026-12-04 ユーザー決定）: 買取逆算に投入する再販想定価格は、集計の
    //   中央値をそのまま使わず本係数を掛けて保守側（「最低いくらで売れるか」）に置く。
    //   適用箇所は app.js の DataProvider（cellToStats）で、集計レイヤー（S1/S2/S3/POOL/W5/WP）の
    //   中央値に対して一律に適用する。集計DB（mansion-agg.json）の生の中央値・四分位は変更しない。
    //   戸建て版（v1.22）も同じ係数を使う: 本体レイヤーは cellToStats 経由で、土地レイヤー
    //   （LAND1/LAND2/LAND3/LANDW5/LANDWP）は landCellToPart で適用する。解体分岐の再販想定
    //   （土地価格）にも適用する判断と理由は仕様 v1.22 §3.6。値の変更ではないため version は据え置き
    // 【混同注意】表示用安全マージン displaySafetyMargin とは別物。こちらは「再販想定価格の見積もり」
    //   側の係数であり、表示買取目安側の係数ではない。数値が同じ 0.9 なのは、それぞれ独立に
    //   決まった結果であり、意味・適用対象は異なる（併用の効き方は精度検証で監視する。§3.6）
    resaleMedianFactor: 0.9,

    // 銀行手数料（借入手数料。固定額）
    bankFee: 33000,

    // 再販仲介手数料（いずれも税込）: 再販価格 ≤ threshold は一律 flat、超は再販価格 × rate
    resaleFee: { threshold: 10000000, flat: 220000, rate: 0.02 },

    // 買取適用外ライン: 再販想定価格が概ねこの金額以下は買取適用外の目安（目安の線。厳密な固定線ではない）
    // ※v1.19 以降、このラインは表示の出し分けには使わない。通常計算で価格が出ればライン以下でも表示し、
    //   計算不能な場合の受け皿は現状相場と下限表示の上限（v1.23: floorDisplayMaxAsIsYen）で決まる。
    //   ラインは査定記録のフラグ（belowEligibilityLine）として保持するのみ（精度検証での集計用）
    buyoutEligibilityLine: 5000000,

    // 低価格帯フォールバック（仕様 v1.19 で再編、v1.23 で下限表示の基準を変更）
    // 第3段（下限表示）: 現状相場（中央値。係数を掛ける前）が floorDisplayMaxAsIsYen 以下なら、通常計算の
    //   結果にかかわらず下限表示（最低10万円から）で受ける。根拠は実務「現状販売価格200万円以下は
    //   だいたい10万円で買う」（2026-12-09 ユーザー証言。実績: 売却120万円→買取20万円、209万円→15万円）。
    //   下限表示は表示ポリシーであり、保証ではない
    // 第1段: 上記以外で通常計算（リフォーム前提）の価格が出ればそのまま表示
    // stage 2: 価格が出なければ、価格を出さず個別査定へ誘導する（現状のまま売却の案内を含む）
    // 解体分岐・事例不足（n<3）には stage 2・第3段とも適用しない（解体は従来どおり個別相談、事例不足は価格を一切出さない）。
    // ※v1.19〜v1.22 の基準「計算不能かつ再販想定価格（中央値）300万円以下」（floorDisplayMaxResaleYen）は v1.23 で廃止した
    //   （再販想定にリフォーム費が載る新モデルでは、再販想定価格の水準が下限表示の目安にならないため）
    lowPriceFallback: {
      floorDisplayYen: 100000, // 第3段の下限表示額（円）
      floorDisplayMaxAsIsYen: 2000000 // 下限表示の対象となる現状相場（中央値・係数前）の上限（円）
    },

    // 再販想定価格の組み立て（仕様 v1.23 §3.6。2026-12-09 ユーザー承認）
    //   再販想定価格 = 現状相場 × 再販係数 + リフォーム費 × renovationPassThrough
    //   再販係数は原則 resaleMedianFactor（0.9）。低価格帯のみ lowPriceResaleFactor で緩める。
    //   解体分岐は本式の対象外（再販想定 = 土地価格 × resaleMedianFactor。リフォーム費は載せない）
    //   転嫁率は築年帯別にしない（1.0 一律）。築帯別転嫁率・相場連動プレミアムは第2イテレーションで不採用
    resaleModel: { method: "asIsTimesFactorPlusRenovation", renovationPassThrough: 1.0 },

    // 低価格帯の再販係数の緩和（現状売りの扱い 案C。2026-12-09 ユーザー決定）
    //   現状相場（中央値・係数前）≤ fullUpToAsIsYen → 係数 factor（1.0）
    //   fullUpToAsIsYen 〜 taperToAsIsYen → factor から resaleMedianFactor へ線形に戻す（境界で目安が跳ばないように）
    //   ≥ taperToAsIsYen → resaleMedianFactor（0.9）
    //   根拠: 実績60件で、現状価格800万円以下の現状売り10件の誤差中央値が 係数0.9: −28.6% → 1.0: −5.7%、
    //   同帯のリフォーム有り12件は +1.5% → +1.6% で悪化しない。800万〜1,000万円のリフォーム有りは 1.0 だと +27.8% と
    //   過大になるため、全額の緩和は800万円まで。件数が少ないため目安の値（公開後の実績で見直す）
    //   マンション・戸建てとも適用する
    lowPriceResaleFactor: { factor: 1.0, fullUpToAsIsYen: 8000000, taperToAsIsYen: 10000000 },

    // 戸建て（通常分岐）の相場レンジ拡大係数（戸建ての相場の置き方 案C。2026-12-09 ユーザー決定）
    //   合算式（土地＋建物）と土地ベース相場の乖離（−36%〜+33%）が未決着のため、当面は四分位の上下乖離に
    //   本係数を乗じて広いレンジで出し、信頼度は C 固定とする。合算式か bodyImplied かの決着は公開後の実績で行う。
    //   解体分岐（土地レイヤーのみ）には適用しない
    houseRangeWiden: 1.5,

    // リフォーム費用の面積階梯（マンション=専有面積／戸建て=延床面積）。間は線形補間（要検証の初期値案）
    renovationTiers: [
      { area: 50, cost: 5500000 },
      { area: 60, cost: 6500000 },
      { area: 90, cost: 7500000 }
    ],

    // 戸建て（通常分岐）のリフォーム加算（外構・屋根等）
    houseRenovationSurcharge: 2500000,

    // 解体分岐（戸建てのみ）: 建築年 < yearBefore（昭和55年未満＝旧耐震）で解体前提
    // D = 坪数 × unitPerTsubo ＋ asbestosSurvey ＋ asbestosRemoval
    // ※v1.14 でアスベスト「65万円一本置き」は廃止し、2要素構造（調査費 常時計上 ＋ 除去費 含有前提の代表値。合計代表値 50万円）に更新。
    //   レベル1（吹付け材）が見つかった場合は代表値の対象外（個別見積で確定）。
    demolition: {
      yearBefore: 1980,
      unitPerTsubo: 60000,    // 総額ベース（付帯工事込み）の中央値。実績 4.7万〜9.6万円/坪
      asbestosSurvey: 100000, // 事前調査費（法定義務。常時計上。目安レンジ 5万〜20万円）
      asbestosRemoval: 400000 // 除去費（レベル3中心・含有前提の代表値。目安レンジ 20万〜80万円）
    },

    // 金利率の履歴（年率。from/to は両端含む "YYYY-MM-DD"。null は無期限）
    // サイトの自動計算では計算時点の現行利率を使う（持ち込み時期は判別できないための割り切り。§4）
    interestRates: [
      { rate: 0.035, from: null, to: "2026-08-31" },
      { rate: 0.045, from: "2026-09-01", to: null }
    ],

    // 金利の保有期間（年。1年固定・日数365固定）
    interestHoldingYears: 1,

    // 階数補正（価格査定マニュアル準拠カーブ。v1.10 確定、§3.4）
    // 買取エンジンでは使わない。市場相場（再販想定価格）側でのみ適用する（二重補正の回避）。
    floorCorrection: {
      withElevator: {
        baseFloor: 3,
        rates: { 1: 0.95, 2: 0.975, 3: 1.00 },
        perFloorAbove: 0.005, // 4階以降 +0.5%/階（4階 = 1.005）
        capRate: 1.10,        // 上限 +10%
        topFloorBonus: 0.02   // 最上階（所在階 = 総階数）はさらに +2%
      },
      withoutElevator: {
        baseFloor: 2,
        rates: { 1: 0.985, 2: 1.00, 3: 0.99, 4: 0.97, 5: 0.95 },
        aboveMaxFloorUses: 5,  // 6階以上は5階の値を据え置き（要検証）
        // 4〜5階は安全策の対象（§3.4）。R-5 で「価格レンジの幅を広く出す」方式を採用（個別査定分岐には倒さない）。
        // 四分位の上下乖離（レンジ幅）に、フォールバック段階の widen とは別に本係数を乗じる。6階以上は対象外（率の据え置きのみ）
        highFloorRangeWiden: 1.5
      }
    },

    // 登記・税金等諸費用（その他費用 O）のプロファイル
    // 【R-2 較正済み・ただし確定値ではない】代表値・幅は第1〜3弾の実績（MS 17件）の項目別中央値・四分位に較正した
    //   （R-2 バックテスト、research/backtest-r2-2026-12-03.md）。較正前（仮置き）の合計代表値は 450,000円で、
    //   実績のその他費用（R・F・金利を除く残余）中央値 約140万円の 1/3 程度しかなく、較正で合計 約112.5万円まで寄せた。
    //   戸建ては実績 n=2 のため MS の較正値を共通で使う。status は公開判定までは provisional のまま据え置く。
    otherCostProfile: {
      status: "provisional",
      items: {
        transferRegistration: { label: "移転登記費用", representative: 228000, min: 145000, max: 342000, enabled: true },
        acquisitionTax:       { label: "不動産取得税", representative: 206000, min: 121000, max: 245000, enabled: true },
        mortgageCancellation: { label: "抵当権抹消", representative: 35000, min: 35000, max: 35000, enabled: true }, // 定額（実績全件一致）
        // 消費税: 土地のみは常に 0。建物付きは実績中央値を代表値に置く（R-2 較正で 0 → 404,000 に変更）
        consumptionTax:       { label: "消費税", representative: 404000, min: 155000, max: 560000, enabled: true, landOnlyZero: true },
        stampDuty:            { label: "印紙代（仕入・売却）", representative: 5000, min: 1000, max: 10000, enabled: true },
        propertyTax:          { label: "固定資産税", representative: 41000, min: 26000, max: 61000, enabled: true },
        managementAndRepair:  { label: "管理費・修繕積立金等", representative: 137000, min: 105000, max: 173000, enabled: true, appliesTo: ["mansion"] },
        leftoverRemoval:      { label: "残置物撤去", representative: 69000, min: 0, max: 230000, enabled: true },
        moving:               { label: "引越費用", representative: 0, min: 0, max: 110000, enabled: true }, // 実績中央値 0（発生は半数未満）
        survey:               { label: "測量費", representative: 0, min: 0, max: 0, enabled: true }, // MS 実績は大半 0 のため据え置き
        purchaseBrokerage:    { label: "仕入仲介手数料", representative: 0, min: 0, max: 0, enabled: false } // 原則直接買取のため初期 OFF
      },
      // 参考: 登記費用単体の価格比例方式の候補（計算表累計44件由来）。採否未確定のため未使用
      registrationFormulaCandidate: { fixed: 129000, rateOfPurchasePrice: 0.0146, adopted: false }
    },

    // 再販想定価格の保守的な置き方（買取逆算用）【v1.21で確定】
    // 仕様 §3.6: 「最低いくらで売れるか」の下限側に置く。具体的な置き方は「地区成約単価の中央値 ×
    //   resaleMedianFactor（0.9）」の係数方式で確定した（2026-12-04 ユーザー決定。Q1採用案ではなく
    //   係数方式を選択）。根拠: 精度検証（research/accuracy-revised-2026-12-04.md）で、自社の初期想定が
    //   実績に対して中央値 −11.8%（想定が実績を約1割上回る）だったこと。
    // 実働の係数値は上記の resaleMedianFactor が正であり、本ブロックは決定内容の記録。
    //   両者は常に一致させること（単体テストで一致を検証する）。
    // エンジン（buyout-engine.js）には係数を作り込まず、呼び出し側（app.js の DataProvider）が
    //   集計中央値に係数を適用した S を渡す。エンジンは渡された S をそのまま使う。
    resalePriceConservativeness: { method: "medianFactor", value: 0.9, status: "decided" }
  };

  // キー順に依存しない安定 JSON 文字列
  function stableStringify(v) {
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
    return "{" + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ":" + stableStringify(v[k]);
    }).join(",") + "}";
  }

  // パラメータ全体の簡易ハッシュ（FNV-1a 32bit、8桁16進）。査定記録に version と一緒に保存する。
  // 暗号学的な用途ではなく、係数の取り違え検出用。
  function parameterHash(params) {
    var s = stableStringify(params || PARAMETER_SET);
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ("00000000" + h.toString(16)).slice(-8);
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { PARAMETER_SET: PARAMETER_SET, parameterHash: parameterHash };
  }
  root.PARAMETER_SET = PARAMETER_SET;
  root.parameterHash = parameterHash;
})(typeof globalThis !== "undefined" ? globalThis : this);
