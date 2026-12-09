/* ============================================================
らくうる AI査定プロトタイプ（マンションは実データ接続済み）
仕様書:../spec/lp-experiment-spec-v1.md（v1.20）§2・§3・§6.4 に準拠
v1.20の変更: マンション版の DataProvider を実データ（国交省・不動産情報ライブラリの
成約価格情報を自前集計した mansion-data.js）に接続し、フォールバックを確定形の
5段（下記）に差し替えた。戸建て版は次フェーズで接続するためダミーのまま。
v1.19の変更: (1) 簡易査定の緩和 — 必須は区・種別・面積・築年のみ。地区と階数セット
（所在階・総階数・EV有無）は任意に格下げし、未入力時は区全体の統計／階数補正なしで
計算してレンジを正直に広く出し、結果画面で「入れると絞れる」理由を見せて詳細査定へつなぐ。
(2) 現状売りの扱い変更 — 現状売り前提の再計算と目安表示（旧・低価格帯フォールバック第2段）を
廃止し、通常計算で価格が出ない場合は個別査定への誘導（stage 2）か下限表示（stage 3）で受ける。
結果画面のCTAの並びは 電話 → LINE → 詳細フォーム（フォームは最後）に統一する。
集計方法: 常時中央値に統一（2026-12-02 ユーザー決定、Claude Code案採用。仕様 §3.3）
結果画面の構成: 買取目安カードの単独表示（v1.18で変更。2026-12-03 ユーザー決定）。
v1.4〜v1.17では市場相場（仲介）カードと買取目安カードを並べ、手残りを比べて見せていたが、
相場カードが買取目安と並ぶと相場もらくうるの提示のように誤解されるリスクがあるため、
仲介（市場相場）側の表示は結果画面から廃止した（仕様 §2.3・§2.4 v1.18）。
市場相場の算出値そのものは買取逆算（§3.6）の内部入力であり、査定記録（lastAssessmentRecord）にも
内部保持するが、画面には出さない。手残りの訴求は対比ではなく
「買取では提示額がそのまま手残り」という単独訴求に置き換えた。
買取側は 表示買取目安 ＝ 手残りの目安（金額で表示する。目安から諸費用は差し引かない）。
買取目安は買取計算エンジン（buyout-engine.js、係数は params.js が正）で逆算する（R-3 / 仕様 §3.6 v1.14）。
表示買取目安 = 計算買取価格 × 表示用安全マージン係数（エンジンの displayPrice）。
エンジンの金額単位は円、本ファイルの表示・相場計算は万円。変換はアダプタ calcBuyout() で行う。
エンジンの breakdown（計算内訳）は社内数値のため利用者画面に出さない（lastAssessmentRecord に内部保持のみ）。
読み込み順: params.js → buyout-engine.js → detail-form.js → app.js（mansion.html / house.html）。
詳細査定フォーム（R-6）: 簡易査定は登録不要のまま緩く保ち、結果画面から詳細査定へ誘導する2段階ファネル。
詳細フォームの検証・リード組み立て・送信は detail-form.js（DetailLead）に分離し、
送信先は公開フェーズで DetailLead.config.endpoint に接続する（現在はスタブ）。
詳細フォームの開始・送信は GA4 の副次指標として記録するのみで、Google広告のコンバージョンには登録しない。
※費用負担の範囲は2026-12-03のユーザー回答で確定済み（仕様 §5.1）:
仲介手数料なし／残置物撤去無料（上限なし、車両などは別扱い）／解体費用無料／
引越代無料（道外は適用外）／印紙代無料／住宅ローンの抵当権抹消費用無料／
相続関係費用無料／測量費用無料。買取カードに要約と例外の注記を表示する。
権利書紛失による本人確認情報の作成費用（約6万円）は会社負担の対象外だが、
商談で変わるため計算には入れない（仕様 §5.1）。
事例件数によるトリム平均等への切替は行わない。実験期間中は変更しない。
フォールバック: 仕様 v1.20 §3.5 の確定形（5段。2026-12-04 ユーザー承認）。
第1段 地区×築年帯・直近2年 → 第2段 地区×築年帯・5年＋時点修正（5年データを
使うのはこの段だけ）→ 第3段 区×築年帯・直近2年（事例の薄い地区には使わない）→
第4段 地区プール・直近2年（地区内スプレッドが小さい地区のみ・築年の両端の帯は
除外・レンジ広め）→ 第5段 価格を出さず個別査定リンクへ（showNoDataGuide）。
旧 L0/L1/L2 表記との対応は仕様 §3.5 の対応表を参照。

画面・計算ロジックは DataProvider の戻り値だけを使う。
マンション版は実データ（data/build-agg.py が生成する集計DBの同梱ファイル
mansion-data.js）に接続済み（v1.20）。本番では §6.4 の通り、同梱ファイルを
「自前集計DBを引くサーバAPIへのfetch」に置き換える。
戸建て版も実データ（data/build-house-agg.py が生成する集計DBの同梱ファイル
house-data.js）に接続済み（v1.22）。本体レイヤー（S1/S2/S3/POOL＋W5/WP）と
土地レイヤー（LAND1/LAND2/LAND3＋LANDW5/LANDWP）の2系統を持ち、解体分岐
（昭和55年未満）では土地レイヤーのみで再販想定を作る。
============================================================ */

/* ---------- 係数（実験版は固定値。実験期間中は変更しない：仕様 §4） ---------- */
const COEFFICIENTS = {
version: "proto-dummy-001", // 相場側係数のバージョン（査定記録の coef_version は R-3 以降 PARAMETER_SET.version を使う）
// 買取側の係数（目標粗利・安全マージン・適用外ライン等）は params.js の PARAMETER_SET が正（R-3 で移管）
// 階数補正は params.js の PARAMETER_SET.floorCorrection が正（R-5 で旧・弱補正 floorRatePerFloor / floorCap / topFloorBonus を削除）
orientation: { "南": 0.01, "東": 0, "西": 0, "北": -0.01, "": 0},
renoRecentBonus: 0.05, // リノベ5年以内 +5%（仮置き）
houseStructure: { // 戸建て建物単価（万円/㎡）と耐用年数（§3.4 初期値案）
"木造": { unit: 15, life: 22},
"軽量鉄骨": { unit: 18, life: 34},
"RC": { unit: 22, life: 47}
}
};

/* ---------- 戸建て版の地区統計は実データ（house-data.js）に接続済み（v1.22） ----------
旧 MOCK_DISTRICT_STATS（ダミー）は v1.22 で撤去した。戸建て版の stats は
DataProvider.getHouseStats / getHouseCityStats が house-agg.json の集計セルから
組み立てる（本体レイヤー＋土地レイヤー。詳細は DataProvider のコメント参照）。
stats の形はマンション版と共通（unitMedian / q1Ratio / q3Ratio / n / level /
stage / basis）に、土地パート（landUnit / landQ1Ratio / landQ3Ratio / landN /
landLevel / landStage / landBasis）を加えたもの。解体分岐では demolition: true。 */

/* ---------- データ取得部（★実データ差し替えポイント：仕様 §6.4） ----------
マンション版は実データに接続済み（v1.20）。集計DB（data/build-agg.py が
国交省・不動産情報ライブラリAPIの成約価格情報から構築した mansion-agg.json）を、
静的プロトタイプ用に mansion-data.js として同梱し、グローバル MANSION_AGG から読む。
本番では、この同梱ファイルを「集計DBを引くサーバAPIへのfetch」に置き換える。
戻り値の形は変えないこと（unitMedian は再販想定単価＝集計中央値 × resaleMedianFactor（万円/㎡。v1.21 §3.6）、q1Ratio/q3Ratio は中央値比、
n は根拠事例数、level は信頼度判定用 0/1/2、stage/basis は発動した段の記録用）。
戸建て版も実データに接続済み（v1.22）: 集計DB（data/build-house-agg.py が構築した
house-agg.json）を house-data.js として同梱し、グローバル HOUSE_AGG から読む。
戸建ての単価は土地面積ベース（TradePrice ÷ 土地面積）。本体レイヤー（区分02
「宅地(土地と建物)」）と土地レイヤー（区分01「宅地(土地)」。市街化調整区域の
事例は集計側で価格統計から除外済み）の2系統を持ち、土地レイヤーの中央値にも
resaleMedianFactor を適用する（v1.22 の判断。仕様 §3.6）。 */

/* 築年帯（集計側 data/build-agg.py の BANDS と一致させること） */
const AGE_BANDS = [
{ key: "0-5", lo: 0, hi: 5 },
{ key: "6-10", lo: 6, hi: 10 },
{ key: "11-15", lo: 11, hi: 15 },
{ key: "16-20", lo: 16, hi: 20 },
{ key: "21-30", lo: 21, hi: 30 },
{ key: "31+", lo: 31, hi: Infinity }
];
/* 第4段（地区プール）を適用しない築年の両端の帯
（accuracy-age-pooling-2026-12-04.md §6・§8: 〜10年は過小評価、
31年〜は過大評価の構造バイアスが大きいため対象から外す） */
const POOL_EXCLUDED_BANDS = { "0-5": true, "6-10": true, "31+": true };

function ageBandOf(buildYear) {
const age = currentAge(buildYear);
for (let i = 0; i < AGE_BANDS.length; i++) {
if (age >= AGE_BANDS[i].lo && age <= AGE_BANDS[i].hi) return AGE_BANDS[i].key;
}
return "31+";
}

function mansionAgg() {
return typeof MANSION_AGG !== "undefined" ? MANSION_AGG : null;
}

function houseAgg() {
return typeof HOUSE_AGG !== "undefined" ? HOUSE_AGG : null;
}

/* 集計セル（円/㎡の {n, median, q1, q3}）を画面・計算用の stats に変換する。
n<3 のセルは価格表示に使えないため null を返す（仕様 §3.3・§3.5）。
unitMedian は「再販想定単価」であり、生の中央値そのものではない: 仕様 v1.21 §3.6 で
確定した再販想定価格の置き方（地区成約単価の中央値 × resaleMedianFactor = 0.9）を、
全集計レイヤー（S1/S2/S3/POOL/W5/WP）の中央値に対してここで一律に適用する。
集計DB（mansion-agg.json）の生の中央値・四分位は変更しない。q1Ratio/q3Ratio は
生の中央値に対する比率のまま（レンジは係数ぶん比例して連動する）。
※ resaleMedianFactor は表示用安全マージン（displaySafetyMargin）とは別の係数。
  こちらは再販想定価格の見積もり側、あちらは表示買取目安側（params.js の注意書き参照）。 */
function cellToStats(cell, level, stage, basis) {
if (!cell || cell.n < 3 || !(cell.median > 0)) return null;
return {
unitMedian: cell.median / 10000 * PARAMETER_SET.resaleMedianFactor, // 円/㎡ → 万円/㎡ × 再販想定係数（中央値×0.9）
q1Ratio: cell.q1 / cell.median,
q3Ratio: cell.q3 / cell.median,
landUnit: 0, // マンション版では未使用
n: cell.n,
level: level,
stage: stage,
basis: basis
};
}

/* 土地セル（円/㎡の {n, median, q1, q3}）を stats の土地パートに変換する（戸建て版用）。
n<3 のセルは価格表示に使えないため null を返す（本体セルと同じ規則）。
土地の中央値にも resaleMedianFactor を適用する（v1.22 の判断）: 解体分岐の
再販想定も「再販想定価格」であり、v1.21 で確定した係数方式（買取逆算に投入する
再販想定価格は中央値 × 0.9）の一般形に含まれる。土地だけ係数なしにすると
通常分岐より楽観側に寄り、分岐間で不整合になる（仕様 v1.22 §3.6）。 */
function landCellToPart(cell, level, stage, basis) {
if (!cell || cell.n < 3 || !(cell.median > 0)) return null;
return {
landUnit: cell.median / 10000 * PARAMETER_SET.resaleMedianFactor, // 円/㎡ → 万円/㎡ × 再販想定係数（中央値×0.9）
landQ1Ratio: cell.q1 / cell.median,
landQ3Ratio: cell.q3 / cell.median,
landN: cell.n,
landLevel: level,
landStage: stage,
landBasis: basis
};
}

/* 戸建て本体チェーン（仕様 v1.22 §3.5）: S1 → S2 → S3（薄くない地区のみ）→
POOL（poolable かつ築年の両端の帯でない場合のみ）。マンション版
getDistrictStats と同じ連鎖・同じ段番号。districtMeta に無い地区は null。 */
function resolveHouseBody(ward, district, band) {
const meta = (ward.districtMeta || {})[district];
if (!meta) return null; // 集計データに無い地区 = カバレッジ外
let s = cellToStats((ward.S1[district] || {})[band], 0, 1, "district_band");
if (s) return s;
s = cellToStats((ward.S2[district] || {})[band], 1, 2, "district_band_5y");
if (s) return s;
if (!meta.thin) {
s = cellToStats(ward.S3[band], 2, 3, "ward_band");
if (s) return s;
}
if (meta.poolable && !POOL_EXCLUDED_BANDS[band]) {
s = cellToStats(ward.POOL[district], 2, 4, "district_pool");
if (s) return s;
}
return null;
}

/* 土地チェーン（仕様 v1.22 §3.5）: LAND1（地区・直近2年）→ LAND2（地区・5年＋
時点修正）→ LAND3（区・直近2年）。土地レイヤーは築年帯を持たないため、
段の深さは地区→区の範囲拡大で表す。地区が土地メタに無い場合も LAND3 で受ける
（LAND3 は全10区で n>=3 を満たすため、土地が引けないのは対象外の市のみ）。 */
function resolveHouseLand(landWard, district) {
if (!landWard) return null;
let p = landCellToPart((landWard.LAND1 || {})[district], 0, 1, "land_district");
if (p) return p;
p = landCellToPart((landWard.LAND2 || {})[district], 1, 2, "land_district_5y");
if (p) return p;
return landCellToPart(landWard.LAND3, 2, 3, "land_ward");
}

/* 本体 stats に土地パートを取り付ける */
function attachLand(stats, land) {
stats.landUnit = land.landUnit;
stats.landQ1Ratio = land.landQ1Ratio;
stats.landQ3Ratio = land.landQ3Ratio;
stats.landN = land.landN;
stats.landLevel = land.landLevel;
stats.landStage = land.landStage;
stats.landBasis = land.landBasis;
return stats;
}

/* 解体分岐用 stats: 再販想定は土地価格のみで作るため、本体レイヤーは使わず
土地パートだけで構成する。n / level / stage / basis は土地側の値を写す
（信頼度判定・根拠表示・査定記録は土地レイヤーの段で表す）。 */
function demolitionStatsFromLand(land) {
return attachLand({
unitMedian: 0, // 解体分岐では本体（土地＋建物）の単価は使わない
q1Ratio: land.landQ1Ratio,
q3Ratio: land.landQ3Ratio,
landUnit: 0, // attachLand で土地パートの値に上書きされる
n: land.landN,
level: land.landLevel,
stage: land.landStage,
basis: land.landBasis,
demolition: true
}, land);
}

const DataProvider = {
/* マンション版（実データ）: フォールバック確定形（仕様 v1.20 §3.5）の連鎖で
統計を解決する。どの段でも n>=3 を満たさなければ null（=第5段: 価格を出さず
個別査定リンクへ。呼び出し側が showNoDataGuide に進める）。
- 第1段: 地区×築年帯・直近2年（レイヤー S1）→ level 0
- 第2段: 地区×築年帯・5年＋時点修正（レイヤー S2）→ level 1
  （5年データを使うのはこの段だけ）
- 第3段: 区×築年帯・直近2年（レイヤー S3）→ level 2
  （事例の薄い地区＝直近2年の地区総件数<3 には使わない。薄い地区に区レベルを
  当てると +18〜+30% の過大評価バイアスが出るため。精度調査 §3）
- 第4段: 地区プール・直近2年（レイヤー POOL）→ level 2
  （地区内スプレッドが小さい地区のみ＝districtMeta.poolable。
  築年の両端の帯の物件には適用しない。レンジは level 2 の widen と
  プール自体の四分位の広さで広めに出る） */
getDistrictStats: function (city, district, buildYear) {
const agg = mansionAgg();
if (!agg) return null;
const code = agg.cityIndex[city];
if (!code) return null;
const ward = agg.wards[code];
if (!ward) return null;
const band = ageBandOf(buildYear);
const meta = (ward.districtMeta || {})[district];
if (!meta) return null; // 集計データに無い地区 = カバレッジ外
let s = cellToStats((ward.S1[district] || {})[band], 0, 1, "district_band");
if (s) return s;
s = cellToStats((ward.S2[district] || {})[band], 1, 2, "district_band_5y");
if (s) return s;
if (!meta.thin) {
s = cellToStats(ward.S3[band], 2, 3, "ward_band");
if (s) return s;
}
if (meta.poolable && !POOL_EXCLUDED_BANDS[band]) {
s = cellToStats(ward.POOL[district], 2, 4, "district_pool");
if (s) return s;
}
return null;
},
/* マンション版・区全体の統計（v1.19: 地区が未入力のときに使う。仕様 §2.2・§3.2）
集計DBの「区×築年帯」集計を直接引く: S3（直近2年）→ W5（5年＋時点修正）→
WP（区プール・直近2年）の順。集計範囲が最も広いため信頼度は C（level 2、
cityWide フラグで reliabilityOf が C を返す）。 */
getCityStats: function (city, buildYear) {
const agg = mansionAgg();
if (!agg) return null;
const code = agg.cityIndex[city];
if (!code) return null;
const ward = agg.wards[code];
if (!ward) return null;
let s = null;
if (typeof buildYear === "number" && isFinite(buildYear)) {
const band = ageBandOf(buildYear);
s = cellToStats(ward.S3[band], 2, 3, "ward_band") ||
cellToStats(ward.W5[band], 2, 2, "ward_band_5y");
}
if (!s) s = cellToStats(ward.WP, 2, 4, "ward_pool");
if (!s) return null;
s.cityWide = true;
return s;
},
/* 戸建て版（実データ。v1.22）: 本体チェーン（resolveHouseBody）と土地チェーン
（resolveHouseLand）の2系統を解決し、本体 stats に土地パートを取り付けて返す。
- 解体分岐（昭和55年未満。BuyoutEngine.isDemolitionBranch）では再販想定が
  土地価格のみのため、本体チェーンは引かず土地パートだけで stats を構成する
  （demolition: true）。土地が引けなければ null。
- 通常分岐は本体 stats が必須（チェーン不発なら null ＝ 第5段: 価格を出さず
  個別査定リンクへ）。土地が引けない場合も null（実質、対象外の市のみ）。 */
getHouseStats: function (city, district, buildYear) {
const agg = houseAgg();
if (!agg) return null;
const code = agg.cityIndex[city];
if (!code) return null;
const ward = agg.wards[code];
const landWard = agg.land[code];
if (!ward || !landWard) return null;
const land = resolveHouseLand(landWard, district);
if (typeof buildYear === "number" && isFinite(buildYear) &&
BuyoutEngine.isDemolitionBranch("house", buildYear)) {
if (!land) return null;
return demolitionStatsFromLand(land);
}
const body = resolveHouseBody(ward, district, ageBandOf(buildYear));
if (!body) return null;
if (!land) return null;
return attachLand(body, land);
},
/* 戸建て版・区全体の統計（v1.19 の地区未入力時に使う。v1.22 で実データ接続）:
本体はマンション版 getCityStats と同じ S3 → W5 → WP の連鎖（cityWide: true）。
土地は区レベル専用の連鎖 LAND3 → LANDW5 → LANDWP で引く。
解体分岐の築年では、本体は引かず土地パートだけで構成する（cityWide: true）。 */
getHouseCityStats: function (city, buildYear) {
const agg = houseAgg();
if (!agg) return null;
const code = agg.cityIndex[city];
if (!code) return null;
const ward = agg.wards[code];
const landWard = agg.land[code];
if (!ward || !landWard) return null;
const land = landCellToPart(landWard.LAND3, 2, 3, "land_ward") ||
landCellToPart(landWard.LANDW5, 2, 2, "land_ward_5y") ||
landCellToPart(landWard.LANDWP, 2, 4, "land_ward_pool");
if (!land) return null;
const hasYear = typeof buildYear === "number" && isFinite(buildYear);
if (hasYear && BuyoutEngine.isDemolitionBranch("house", buildYear)) {
const ds = demolitionStatsFromLand(land);
ds.cityWide = true;
return ds;
}
let s = null;
if (hasYear) {
const band = ageBandOf(buildYear);
s = cellToStats(ward.S3[band], 2, 3, "ward_band") ||
cellToStats(ward.W5[band], 2, 2, "ward_band_5y");
}
if (!s) s = cellToStats(ward.WP, 2, 4, "ward_pool");
if (!s) return null;
s.cityWide = true;
return attachLand(s, land);
},
listCities: function (type) {
if (type === "mansion") {
const agg = mansionAgg();
return agg ? Object.keys(agg.cityIndex) : [];
}
const hAgg = houseAgg();
return hAgg ? Object.keys(hAgg.cityIndex) : [];
},
listDistricts: function (city, type) {
if (type === "mansion") {
const agg = mansionAgg();
if (!agg) return [];
const code = agg.cityIndex[city];
if (!code || !agg.wards[code]) return [];
return Object.keys(agg.wards[code].districtMeta);
}
/* 戸建て版の地区リストは、本体 districtMeta と土地 landDistrictMeta の和集合。
土地メタにのみ存在する地区（本体の成約が無い地区）でも、解体分岐では
土地レイヤーで価格が出せるため選択肢に含める（通常分岐で本体チェーンが
不発なら第5段の連絡誘導に進む） */
const hAgg = houseAgg();
if (!hAgg) return [];
const hCode = hAgg.cityIndex[city];
if (!hCode) return [];
const seen = {};
const out = [];
const add = function (obj) {
Object.keys(obj || {}).forEach(function (d) {
if (!seen[d]) { seen[d] = true; out.push(d);}
});
};
add((hAgg.wards[hCode] || {}).districtMeta);
add((hAgg.land[hCode] || {}).landDistrictMeta);
return out;
}
};

/* ---------- GA4計測スタブ（仕様 §2.7） ----------
※ assessment_complete は Google広告のコンバージョンに登録しないこと */
function trackEvent(name, params) {
window.dataLayer = window.dataLayer || [];
window.dataLayer.push(Object.assign({ event: name}, params || {}));
console.log("[GA4 stub]", name, params || {});
}

/* ---------- 共通ユーティリティ ---------- */
function yen(v) { return Math.round(v).toLocaleString("ja-JP");} // 万円単位の表示
function currentAge(buildYear) { return 2026 - buildYear;}
/* 信頼度判定（仕様 v1.20 §3.5）: A = 第1段（地区×築年帯・直近2年）かつ n≥10 かつ
ばらつき（四分位範囲÷中央値）30%以下 / B = 第1〜2段かつ n≥3（Aに該当しないもの）/
C = 第3〜4段で算出した場合。n<3 は価格自体を出さない。
stats.level は段から写した値（第1段=0 / 第2段=1 / 第3・4段=2）。
区全体の統計（地区未入力時。v1.19）は、事例数が多くても集計範囲が最も広いため信頼度は C とする */
function reliabilityOf(stats) {
if (stats.cityWide) return "C";
const spread = stats.q3Ratio - stats.q1Ratio;
if (stats.level === 0 && stats.n >= 10 && spread <= 0.30) return "A";
if (stats.level === 2) return "C";
if (stats.n >= 3) return "B";
return "C";
}
/* 根拠の出所の表示文（結果画面の「根拠:」行に使う） */
function levelNote(stats) {
if (!stats) return "";
/* 解体分岐（戸建て）は土地レイヤーの段で根拠を表す */
if (stats.demolition) {
switch (stats.basis) {
case "land_district": return "地区の土地取引事例から算出";
case "land_district_5y": return "期間を広げた土地取引事例から算出";
default: return "区全体の土地取引事例から算出";
}
}
if (stats.cityWide) return "区全体の成約事例から算出";
switch (stats.basis) {
case "district_band": return "地区の成約事例から算出";
case "district_band_5y": return "期間を広げた成約事例から算出";
case "ward_band": return "区全体の成約事例から算出";
case "district_pool": return "地区の成約事例から算出（築年帯をまとめて集計）";
default:
if (stats.level === 0) return "地区の成約事例から算出";
if (stats.level === 1) return "期間を広げた成約事例から算出";
return "周辺地区を含む成約事例から算出";
}
}

/* ---------- 階数補正（価格査定マニュアル準拠カーブ。仕様 §3.4・§4 / R-5） ----------
率は params.js の PARAMETER_SET.floorCorrection から読む（本ファイルに数値を直書きしない）。
input.hasElevator === false のときだけ EV無しカーブ。未指定（undefined）は EV有りとして扱う。
- EV有り: 基準階以下は rates の値、基準階超は rates[基準階] + (所在階−基準階)×perFloorAbove（上限 capRate）。
  最上階（所在階＝総階数 かつ 総階数>1）は上限適用後に topFloorBonus を加算。
- EV無し: rates の値。aboveMaxFloorUses 超の階はその階の値を据え置く。最上階ボーナスは適用しない。 */
function floorRateOf(input) {
// 階数セットが未入力（任意項目のため。v1.19）の場合は補正なし（率 1.0）
if (input.floorInfoMissing || !input.floor || !input.totalFloors) return 1;
const fc = PARAMETER_SET.floorCorrection;
if (input.hasElevator === false) {
const c = fc.withoutElevator;
return c.rates[Math.min(input.floor, c.aboveMaxFloorUses)];
}
const c = fc.withElevator;
let rate = input.floor <= c.baseFloor
? c.rates[input.floor]
: Math.min(c.capRate, c.rates[c.baseFloor] + (input.floor - c.baseFloor) * c.perFloorAbove);
if (input.floor === input.totalFloors && input.totalFloors > 1) rate += c.topFloorBonus;
return rate;
}
// EV無し4〜5階の安全策（仕様 §3.4）: レンジ幅を広く出す対象か。6階以上は率の据え置きのみで対象外
// 階数セット未入力時（v1.19）は補正自体をしないため対象外
function isFloorRangeWidened(input) {
return !input.floorInfoMissing && input.hasElevator === false && input.floor >= 4 && input.floor <= 5;
}

/* ---------- マンション計算（常時中央値。仕様 §3.3 の決定通り、件数による集計方法の切替分岐は設けない） ---------- */
function calcMansion(input, stats) {
// 地区統計は築年帯別の実集計（v1.20）であり、築年の差は帯の選択で既に反映されている。
// 従来の ageFactor（ダミー統計が「築25年平均」前提だったための相対補正）を帯別集計に
// 掛けると二重補正になるため廃止した（仕様 §3.2・§3.4: 帯内は線形補正しない）
let price = stats.unitMedian * input.area;
// 階数補正（乗算率）。市場相場＝再販想定価格側にのみ適用し、買取価格へは直接掛けない（二重補正の回避。§3.2）
// 階数セット未入力時（v1.19）は floorRateOf が 1.0 を返すため補正なしになる
price *= floorRateOf(input);
// 任意項目の補正
price *= (1 + (COEFFICIENTS.orientation[input.orientation] || 0));
if (input.reno === "5年以内") price *= (1 + COEFFICIENTS.renoRecentBonus);
// レンジは四分位範囲から作る。フォールバック段階が深いほど広げる
const widen = 1 + stats.level * 0.08;
// EV無し4〜5階は通常の widen とは別に、レンジ幅へ highFloorRangeWiden を乗じる（§3.4 安全策）
const floorRangeWidened = isFloorRangeWidened(input);
const floorWiden = floorRangeWidened ? PARAMETER_SET.floorCorrection.withoutElevator.highFloorRangeWiden : 1;
const low = price * (1 - (1 - stats.q1Ratio) * widen * floorWiden);
const high = price * (1 + (stats.q3Ratio - 1) * widen * floorWiden);
// v1.23: 現状相場（係数を掛ける前）と、再販係数の掛け替え対象の部分を返す（calcBuyout アダプタで使う）。
// mid は集計単価に resaleMedianFactor が適用済みの値のため、現状相場 = mid ÷ resaleMedianFactor
return { mid: price, low: low, high: high, floorRangeWidened: floorRangeWidened,
asIsMid: price / PARAMETER_SET.resaleMedianFactor, resaleScalable: price};
}

/* ---------- 戸建て計算（土地＋建物の合算。v1.22 で実データ接続） ---------- */
function calcHouse(input, stats) {
const age = currentAge(input.buildYear);
const land = stats.landUnit * input.landArea;
const s = COEFFICIENTS.houseStructure[input.structure];
const residual = Math.max(0.10, 1 - age / s.life); // 残存年数率（下限10%）
const building = s.unit * input.buildingArea * residual;
const mid = land + building;
const widen = 1 + stats.level * 0.08;
// v1.23（戸建ての相場の置き方 案C）: 合算式の決着がつくまで、通常分岐の戸建てはレンジを広げて出す
// （四分位の上下乖離に houseRangeWiden を乗じる）。解体分岐（土地レンジ）には適用しない
const houseWidened = !BuyoutEngine.isDemolitionBranch("house", input.buildYear);
const houseWiden = houseWidened ? PARAMETER_SET.houseRangeWiden : 1;
const low = mid * (1 - (1 - stats.q1Ratio) * widen * houseWiden);
const high = mid * (1 + (stats.q3Ratio - 1) * widen * houseWiden);
// 土地成分のレンジ（解体分岐で再販想定価格を土地のみで作るため）は、土地レイヤー
// 自身の四分位比率と段階（landLevel）で作る（v1.22）。本体と土地で発動段が
// ずれる場合に、本体の比率・段階で土地レンジを作ると広さが実態と合わないため。
// 土地パートを持たない手作り stats（検証用など）では合算側の比率・段階に倒す
const lq1 = typeof stats.landQ1Ratio === "number" ? stats.landQ1Ratio : stats.q1Ratio;
const lq3 = typeof stats.landQ3Ratio === "number" ? stats.landQ3Ratio : stats.q3Ratio;
const lLevel = typeof stats.landLevel === "number" ? stats.landLevel : stats.level;
const landWiden = 1 + lLevel * 0.08;
const landLow = land * (1 - (1 - lq1) * landWiden);
const landHigh = land * (1 + (lq3 - 1) * landWiden);
// 検証材料（表示には使わない・査定記録側に保持）: 本体レイヤーの単価 × 土地面積。
// 戸建て本体の集計単価は土地面積ベースのため、この値は「地区の成約総額 ÷ 土地面積」
// から見た物件規模の目安になる。土地＋建物の合算（mid）と並べて記録し、合算式の
// 検証・微調整（仕様 §3.2 手順3）の材料にする。解体分岐（unitMedian = 0）では null
const bodyImplied = stats.unitMedian > 0 ? stats.unitMedian * input.landArea : null;
// v1.23: 現状相場（係数前）= 土地 ÷ resaleMedianFactor ＋ 建物（建物成分には係数が掛かっていない）。
// 再販係数の掛け替え対象は土地成分のみ（v1.22 までの係数の掛かり方を維持する）
return { mid: mid, low: low, high: high, land: land, building: building, landLow: landLow, landHigh: landHigh, bodyImplied: bodyImplied,
houseRangeWidened: houseWidened, asIsMid: land / PARAMETER_SET.resaleMedianFactor + building, resaleScalable: land};
}

/* ---------- 買取目安（アダプタ：buyout-engine.js へ委譲。仕様 §3.6 v1.23 / R-3 S-1・S-4） ----------
入力の相場（万円）から再販想定レンジ（円）を組み立ててエンジンへ渡し、
表示用に displayPrice（表示買取目安）を万円へ戻して返す。
- v1.23: 再販想定価格 = 現状相場 × 再販係数 ＋ リフォーム費（転嫁率 resaleModel.renovationPassThrough = 1.0）。
  再販係数は BuyoutEngine.resaleFactorForAsIs（原則 resaleMedianFactor 0.9、現状相場800万円以下は 1.0、
  800万〜1,000万円は線形）。係数は現状相場の中央値で1つ決め、low / mid / high に共通で使う（レンジの形を崩さない）。
  market の値は集計単価に 0.9 が適用済みのため、掛け替え対象（resaleScalable）を f ÷ 0.9 倍して係数を差し替える。
  エンジン側はリフォーム費を従来どおり控除するため、リフォーム費は再販価格に載せた分と相殺される（二重負担の解消）。
- 戸建ての解体分岐（旧耐震）では、再販想定レンジを土地価格のみで作る（建物分・リフォーム費は含めない。係数は 0.9 のまま）。
- その他費用は estimateOtherCosts を明示的に呼んで渡す（calcBuyout は未指定だとエラーになる設計）。
- 戻り値の engine（breakdown を含む）は記録・検証用。利用者画面には出さない。 */
const YEN_PER_MAN = 10000;
let lastAssessmentRecord = null; // 直近の査定のエンジン結果（記録・検証用の内部保持。画面には出さない）
let currentAssessmentId = null; // 直近の査定の記録ID。詳細査定のリードと紐づける（R-6）
let detailFormStarted = false; // 詳細フォームの開始イベントを査定ごとに1回だけ送るためのフラグ
function makeAssessmentId() {
const rand = Math.floor(Math.random() * 1679616).toString(36).toUpperCase();
return "A-" + Date.now().toString(36).toUpperCase() + "-" + ("0000" + rand).slice(-4);
}
function calcBuyout(type, input, market) {
const demolitionBranch = type === "house" && BuyoutEngine.isDemolitionBranch("house", input.buildYear);
const otherCosts = BuyoutEngine.estimateOtherCosts({ propertyType: type});
const engineInput = type === "mansion"
? { propertyType: "mansion", buildYear: input.buildYear, areaSqm: input.area, otherCosts: otherCosts}
: { propertyType: "house", buildYear: input.buildYear, areaSqm: input.buildingArea, otherCosts: otherCosts};
let resaleYen, resaleFactor = PARAMETER_SET.resaleMedianFactor, renovationAdded = 0, asIsMarketMidYen = null;
if (demolitionBranch) {
resaleYen = {
low: Math.round(market.landLow * YEN_PER_MAN),
mid: Math.round(market.land * YEN_PER_MAN),
high: Math.round(market.landHigh * YEN_PER_MAN)
};
} else {
// asIsMid / resaleScalable を持たない相場（検証用の手作りオブジェクト等）は、全体に係数が掛かっているものとみなす
const asIsMid = isFinite(market.asIsMid) ? market.asIsMid : market.mid / PARAMETER_SET.resaleMedianFactor;
const scalable = isFinite(market.resaleScalable) ? market.resaleScalable : market.mid;
asIsMarketMidYen = Math.round(asIsMid * YEN_PER_MAN);
resaleFactor = BuyoutEngine.resaleFactorForAsIs(asIsMarketMidYen);
const scaledMid = market.mid + scalable * (resaleFactor / PARAMETER_SET.resaleMedianFactor - 1);
const k = market.mid > 0 ? scaledMid / market.mid : 1;
renovationAdded = Math.round(BuyoutEngine.renovationCost(engineInput.areaSqm, type === "house") * PARAMETER_SET.resaleModel.renovationPassThrough);
resaleYen = {
low: Math.round(market.low * k * YEN_PER_MAN) + renovationAdded,
mid: Math.round(market.mid * k * YEN_PER_MAN) + renovationAdded,
high: Math.round(market.high * k * YEN_PER_MAN) + renovationAdded
};
engineInput.asIsMarketMid = asIsMarketMidYen; // 下限表示（stage 3）の判定用（v1.23）
}
// 低価格帯フォールバック（仕様 v1.19 で再編、v1.23 で下限表示の基準を変更）:
// stage 3=下限表示（現状相場の中央値が200万円以下）→ それ以外で stage 1=通常計算で価格表示
// → 計算不能なら stage 2=個別査定への誘導（現状売りの案内を含む）。
// 旧・第2段（現状売り前提で再計算して目安を表示）は v1.19 で廃止した。
// 段階判定はエンジン側（calcBuyoutRangeWithFallback）が行い、ここでは結果を受け取るだけ。
// 解体分岐では常に stage=1 が返る。
const staged = BuyoutEngine.calcBuyoutRangeWithFallback(engineInput, resaleYen);
const engine = staged.results;

// レンジ下限の切り上げ: low だけが計算不能（計算買取価格 ≤ 0）で mid は計算可能な場合、
// low の表示価格に mid の表示価格を使う。下限側だけ費用が上回って 0 円以下になるケースで
// 「0円〜」や負値を表示しないため（買取価格が0円以下になる提示は実際には行わない）。
// mid も計算不能な場合は showResult 側で価格を出さない分岐に回るので、ここでは扱わない。
let lowYen = engine.low.displayPrice;
const lowRaisedToMid = engine.low.flags.notCalculable && !engine.mid.flags.notCalculable;
if (lowRaisedToMid) lowYen = engine.mid.displayPrice;

const toMan = function (v) { return v === null ? null : v / YEN_PER_MAN;};
return {
low: toMan(lowYen),
mid: toMan(engine.mid.displayPrice),
high: toMan(engine.high.displayPrice),
demolitionBranch: demolitionBranch,
lowRaisedToMid: lowRaisedToMid,
stage: staged.stage, // 低価格帯フォールバックの段階（v1.19: 1=通常表示／2=個別査定誘導／3=下限表示。解体分岐は常に1）
floorDisplay: staged.floorDisplay,
floorDisplayYen: staged.floorDisplayYen,
resaleYen: resaleYen,
resaleFactor: resaleFactor, // 記録用（v1.23）: 実際に使った再販係数
renovationAdded: renovationAdded, // 記録用（v1.23）: 再販想定価格に載せたリフォーム費（円）
asIsMarketMidYen: asIsMarketMidYen, // 記録用（v1.23）: 現状相場の中央値（係数前・円）。解体分岐は null
engine: engine
};
}

/* ---------- 仲介側の手残り計算は v1.18 で削除 ----------
旧 brokerageFee（仲介手数料・法定上限）／calcMarketNet（仲介で売った場合の手残り）は、
結果画面から仲介（市場相場）側の表示を廃止した（v1.18。2026-12-03 ユーザー決定）ため削除した。
市場相場の算出（calcMansion / calcHouse）は買取逆算の内部入力として引き続き使う。 */

/* ---------- 結果表示 ---------- */
/* 価格を出さない分岐画面（市場相場・買取目安とも価格は一切表示しない。電話・LINEへ誘導） */
function showFallback(type, rel, reason, title, body, extraParams) {
const detailSecFb = document.getElementById("detail");
if (detailSecFb) { detailSecFb.innerHTML = ""; detailSecFb.classList.add("hidden");}
const resultEl = document.getElementById("result");
trackEvent("assessment_fallback_individual", Object.assign({ property_type: type, reason: reason}, extraParams || {}));
resultEl.innerHTML = `
<div class="card">
<h2>${title}</h2>
<p>${body}</p>
</div>
${ctaHtml(type, rel)}`;
resultEl.classList.remove("hidden");
resultEl.scrollIntoView({ behavior: "smooth"});
}

/* 計測対象外・事例不足のときの査定記録（仕様 v1.19 §3.5 の一般ルール）
価格も買取計算も出さないが、詳細査定フォームで受けられるよう、入力だけを引き継いだ
最小限の記録を作る（buyout は null のままにし、買取計算を行わないことを明示する）。 */
function beginInsufficientRecord(type, input) {
currentAssessmentId = makeAssessmentId();
detailFormStarted = false;
const detailSec = document.getElementById("detail");
if (detailSec) { detailSec.innerHTML = ""; detailSec.classList.add("hidden");}
lastAssessmentRecord = { property_type: type, input: input, market: null, buyout: null, stage: null, insufficient_data: true, assessment_id: currentAssessmentId};
}

/* 計測対象外・事例不足の連絡誘導画面（仕様 v1.19 §3.5）
価格は一切表示せず、電話・LINE・詳細査定フォームへ誘導する。CTAの並びは 電話 → LINE → フォーム。 */
function showNoDataGuide(type) {
const resultEl = document.getElementById("result");
trackEvent("assessment_fallback_individual", { property_type: type, reason: "no_data", assessment_id: currentAssessmentId});
resultEl.innerHTML = `
<div class="card">
<h2>この物件は自動査定の対象外です</h2>
<p>比較事例が少ないため、自動査定では目安をお出しできませんでした。間違った情報をお伝えしないための判断です。お電話・LINE・詳細査定フォームでご連絡いただければ、担当者が個別に確認してお伝えします。</p>
</div>
${ctaHtml(type, "")}
${detailCtaHtml()}`;
resultEl.classList.remove("hidden");
resultEl.scrollIntoView({ behavior: "smooth"});
}

function showResult(type, input, stats, market) {
// v1.23（戸建ての相場の置き方 案C）: 通常分岐の戸建ては合算式が未決着のため信頼度を C に固定する
const rel = market && market.houseRangeWidened ? "C" : reliabilityOf(stats);
const resultEl = document.getElementById("result");
// 価格を出さない分岐（仕様 §3.5）。優先順: 1.計測対象外・事例不足 → 2.解体分岐の適用外・計算不能 →
// 3.stage 2 の個別査定誘導（現状売りの案内を含む）→ 4.stage 3 の下限表示
// （非解体分岐で通常計算が価格を出せない場合は、低価格帯フォールバックの stage 2 / 3 で受ける。仕様 v1.19 §3.6）
// 1. フォールバック L2 まで広げても事例不足（n<3）、または集計データの対象外
if (stats.n < 3) {
beginInsufficientRecord(type, input);
showNoDataGuide(type);
return;
}
const buyout = calcBuyout(type, input, market);
const midResult = buyout.engine.mid;
currentAssessmentId = makeAssessmentId();
detailFormStarted = false;
const detailSecOnNew = document.getElementById("detail");
if (detailSecOnNew) { detailSecOnNew.innerHTML = ""; detailSecOnNew.classList.add("hidden");}
lastAssessmentRecord = { property_type: type, input: input, market: market, buyout: buyout, stage: buyout.stage, assessment_id: currentAssessmentId, dataStage: stats.stage || null, dataBasis: stats.basis || null, basisCount: stats.n}; // 記録・検証用（画面には出さない）。market（市場相場の算出値）は v1.18 以降も内部記録として保持する（精度検証で「市場相場の誤差」を測るため。§2.7）。画面表示からは外している。dataStage/dataBasis はデータ側フォールバック（仕様 v1.20 §3.5）の発動段の記録
const paramInfo = { parameter_version: midResult.details.parameterVersion, parameter_hash: midResult.details.parameterHash};
// 2. 解体分岐は低価格帯フォールバック（stage 2・3）の対象外。
//    従来どおり、適用外ライン以下／計算不能なら価格を出さず個別相談に回す
if (buyout.demolitionBranch) {
if (midResult.flags.belowEligibilityLine) {
showFallback(type, rel, "below_eligibility_line", "この物件は買取目安の対象外です",
"この物件は、価格帯の条件により自動査定でお出しする買取目安の対象外となります。物件の状況によってはご提案できる方法がありますので、お電話またはLINEで直接ご連絡ください。担当者が個別にご相談をお受けします。",
paramInfo);
return;
}
if (midResult.flags.notCalculable) {
showFallback(type, rel, "not_calculable", "この物件は自動査定の対象外です",
"物件の条件から、自動査定では目安を正しく計算できませんでした。間違った情報をお伝えしないための判断です。お電話またはLINEで直接ご連絡いただければ、担当者が個別に確認してお伝えします。",
paramInfo);
return;
}
}
// 3. stage 2: 通常計算で価格が出ない場合は、現状売りの目安も出さず、個別査定への誘導画面で受ける（仕様 v1.19 §3.6）
if (buyout.stage === 2) {
showAsIsGuide(type, rel, paramInfo);
return;
}
// 4. stage 3: 現状相場の中央値が200万円以下は、下限表示で受ける（仕様 v1.23 §3.6）
if (buyout.stage === 3) {
showFloorResult(type, input, stats, market, buyout, rel, paramInfo);
return;
}
// stage 1（通常計算）は通常レンダリング
trackEvent("assessment_complete", Object.assign({ property_type: type, reliability: rel, basis_count: stats.n, coef_version: PARAMETER_SET.version, fallback_stage: buyout.stage, assessment_id: currentAssessmentId, data_stage: stats.stage || null, data_basis: stats.basis || null}, paramInfo));
resultEl.innerHTML = `
${stats.cityWide? `<div class="notice">地区が未選択のため、区全体の成約事例で計算しています。目安の幅は広めになっています。</div>`: (rel === "C" && !market.houseRangeWidened? `<div class="notice">事例が少ないため、目安の幅が広くなっています。正確な価格は担当者が無料で確認します。</div>`: "")}
${market.houseRangeWidened? `<div class="notice house-range-note">一戸建ては土地と建物の状態によって価格の差が大きいため、目安の幅を広めに表示しています。正確な価格は担当者が無料で確認します。</div>`: ""}
${market.floorRangeWidened? `<div class="notice floor-range-note">エレベーターのない建物の上層階は価格の振れ幅が大きいため、目安の幅を広めに表示しています。正確な価格は担当者が無料で確認します。</div>`: ""}
<div class="price-card buyout">
<div class="kind">買取目安（らくうるが買う場合の目安）</div>
<div class="price">${yen(buyout.low)}万〜${yen(buyout.high)}<small>円</small></div>
<div class="meta">根拠: ${levelNote(stats)}（${stats.n}件）／信頼度 ${rel}<span class="badge">目安</span></div>
<div class="breakdown">
<div class="bd-title">手残り（手元に残る金額）の目安</div>
<div class="bd-row total"><span>手残りの目安 ＝ 表示買取目安のまま</span><span>${yen(buyout.low)}万〜${yen(buyout.high)}万円</span></div>
<p class="bd-note">らくうるの買取では、担当者が正式に提示した金額がそのまま手残りです。提示額から諸費用は差し引かれません。</p>
<p class="bd-note">当社が負担する費用（提示額から引かれません）: 仲介手数料なし／残置物の撤去無料／解体費用無料／引越代無料／印紙代無料／住宅ローンの抵当権抹消費用無料／相続関係費用無料／測量費用無料。※車両などの処分は別途ご相談ください。道外への引越し代は対象外です。</p>
<p class="bd-note as-is-note">お部屋の状態によっては、現状のまま売却できる場合もあります。その場合は、担当者が状態を確認したうえで正式に査定します。</p>
</div>
</div>
<div class="card">
<h2>買取では、提示額がそのまま手残りです</h2>
<div class="diff">らくうるの買取では、担当者が正式に提示した金額がそのまま手元に残ります。提示額から手数料や諸費用が差し引かれることはありません。買主を探す期間もかからず、売却前の片付けや残置物の処分といった手間も、当社が引き受けます。</div>
<ul class="appeal">
<li>買主を探す期間がかかりません。代金は契約当日〜翌日のお支払いが可能です（最大50%までの前渡しも可能です）</li>
<li>お客様の声では、相談から10〜14日で契約に至った事例があります</li>
<li>売却前の片付けは不要です。荷物はそのままで構いません（不用品処分も当社が対応します）</li>
<li>残置物の撤去費用はかかりません（車両などは別途ご相談ください）。建物の解体が必要な場合も、解体費用はかかりません</li>
<li>お引越し代もかかりません（道内への引越しが対象です）</li>
<li>相続登記が終わっていなくても、そのままご相談いただけます</li>
<li>ローンが残っていてもご相談いただけます</li>
<li>築年数が古い物件・長年放置した空き家も積極的に買い取っています</li>
<li>査定後に営業電話をたくさんかけることはありません</li>
</ul>
<details class="basis">
<summary>この金額がどう決まるか（算出の根拠）</summary>
<p>地区の成約事例（中央値）をもとに、面積・築年数・階数などの補正を加えて買取の目安を計算しています。お部屋の状態・管理状況など個別の要素は反映していません。</p>
${buyout.demolitionBranch? `<p class="demolition-note">なお、この物件は築年数の条件から、建物を解体して土地として売却する前提で目安を計算しています。</p>`: ""}
</details>
</div>
${precisionHookHtml(input, stats)}
${notesHtml()}
${ctaHtml(type, rel)}
${detailCtaHtml()}`;
resultEl.classList.remove("hidden");
resultEl.scrollIntoView({ behavior: "smooth"});
}

/* 精度フック（v1.19: 簡易査定の緩和に伴う結果画面の案内。仕様 §2.3）
任意項目（地区・階数セット）が未入力で目安の幅が広くなっている場合に、その理由を正直に見せ、
「入れるとここまで絞れる」ことを伝えて詳細査定へつなげる。未入力の項目が無ければ何も出さない。
文面は説明に留め、ボタンは置かない（CTAの並び順＝電話→LINE→フォームの統一を崩さないため）。 */
function precisionHookHtml(input, stats) {
const items = [];
if (input.districtMissing) {
items.push("この目安は、区全体の成約事例から計算したため、幅が広めになっています。地区（町名）まで分かると、その地区の事例で計算でき、目安の幅が狭まります");
}
if (input.floorInfoMissing) {
items.push("お部屋の階数・建物の総階数・エレベーターの有無まで分かると、階数による補正を加えて計算できます");
}
if (!items.length) return "";
return `
<div class="card precision-hook">
<h2>目安の幅について</h2>
${items.map(function (t) { return `<p class="lead">${t}。</p>`;}).join("")}
<p class="lead">詳しい条件での査定は、詳細査定で担当者が物件を確認して行います。</p>
</div>`;
}

/* stage 2 の誘導画面（v1.19: 現状売りは目安を出さず個別査定へ回す。仕様 §3.6）
通常計算（リフォーム前提）で価格が出なかった場合に、価格も現状売り前提の目安も出さず、
「現状のまま売却をご希望の場合は個別査定で確認します」という趣旨の案内と、
詳細査定フォーム／電話／LINEへの誘導を出す。CTAの並びは 電話 → LINE → フォーム。 */
function showAsIsGuide(type, rel, paramInfo) {
const resultEl = document.getElementById("result");
trackEvent("assessment_fallback_individual", Object.assign({ property_type: type, reason: "as_is", fallback_stage: 2, assessment_id: currentAssessmentId}, paramInfo || {}));
resultEl.innerHTML = `
<div class="card">
<h2>この物件は、個別査定で確認します</h2>
<p>自動計算では、買取目安をお出しできる条件に届きませんでした。お部屋の状態によっては、リフォームを行わず現状のまま売却できる場合があります。現状のままの売却をご希望の場合も含め、担当者が現地と書類を確認したうえで、個別に査定します。</p>
<p>間違った情報をお伝えしないための判断です。まずはお気軽にご相談ください。相談・査定は無料です。</p>
</div>
${ctaHtml(type, rel)}
${detailCtaHtml()}`;
resultEl.classList.remove("hidden");
resultEl.scrollIntoView({ behavior: "smooth"});
}

/* 低価格帯フォールバック stage 3: 下限表示の結果画面（仕様 v1.19 §3.6）
発動条件は v1.23 で「現状相場の中央値（係数前）が200万円以下」に変更した（実務「現状販売価格200万円以下はだいたい10万円で買う」）。
買取側は金額の代わりに表示ポリシーの下限（最低10万円から）を宣言する。
「保証」という語は使わない（表示ポリシーの宣言に留める）。必須注記は必ず併記する。
市場相場は v1.18 で結果画面に表示しない（内部計算・記録のみ）。 */
function showFloorResult(type, input, stats, market, buyout, rel, paramInfo) {
const resultEl = document.getElementById("result");
trackEvent("assessment_complete", Object.assign({ property_type: type, reliability: rel, basis_count: stats.n, coef_version: PARAMETER_SET.version, fallback_stage: 3, assessment_id: currentAssessmentId, data_stage: stats.stage || null, data_basis: stats.basis || null}, paramInfo || {}));
const floorMan = PARAMETER_SET.lowPriceFallback.floorDisplayYen / YEN_PER_MAN;
resultEl.innerHTML = `
${rel === "C" && !market.houseRangeWidened? `<div class="notice">事例が少ないため、目安の幅が広くなっています。正確な価格は担当者が無料で確認します。</div>`: ""}
${market.floorRangeWidened? `<div class="notice floor-range-note">エレベーターのない建物の上層階は価格の振れ幅が大きいため、目安の幅を広めに表示しています。正確な価格は担当者が無料で確認します。</div>`: ""}
<div class="price-card buyout">
<div class="kind">買取目安（らくうるが買う場合の目安）</div>
<div class="price">${yen(floorMan)}<small>万円から</small></div>
<p class="floor-policy">買取目安は、最低10万円から表示しています。</p>
<p class="bd-note floor-note">この物件は、自動計算では金額をお出しできる条件に届きませんでした。状況により目安と異なる場合や買取できない場合があります。正式な買取価格は、担当者が現地と書類を確認したうえで提示します。</p>
</div>
${notesHtml()}
${ctaHtml(type, rel)}
${detailCtaHtml()}`;
resultEl.classList.remove("hidden");
resultEl.scrollIntoView({ behavior: "smooth"});
}

/* 必須注記（§2.5・折りたたみ不可で常時表示）＋国交省クレジット表示位置 */
function notesHtml() {
return `
<div class="notes">
<p>この買取目安は、国土交通省の公開データ（不動産情報ライブラリ）をもとに自動算出した参考値です。お部屋の状態・管理状況など個別の要素は反映していません。</p>
<p>実際の買取価格は、担当者が現地と書類を確認したうえで正式に提示します。目安と正式な提示額が異なる場合があります。担当者が正式に提示した買取価格は、契約までに値下げすることはありません。</p>
<p class="credit">このサービスは、国土交通省の不動産情報ライブラリのAPI機能を使用していますが、提供情報の最新性、正確性、完全性等が保証されたものではありません</p>
</div>`;
}

function ctaHtml(type, rel) {
return `
<div class="card">
<h2>正式な買取価格を聞く</h2>
<p class="lead">担当者が現地と書類を確認し、正式な買取価格を提示します。相談・査定は無料です。</p>
<a class="btn btn-tel" href="tel:0120785228" onclick="trackEvent('result_tel_click',{property_type:'${type}',reliability:'${rel}'})">電話で相談する（0120-785-228）</a>
<a class="btn btn-line" href="https://lin.ee/uckEzbt" target="_blank" rel="noopener" onclick="trackEvent('result_line_click',{property_type:'${type}',reliability:'${rel}',cta_type:'detail'})">LINEで詳細査定を頼む</a>
<a class="btn btn-ghost" href="https://lin.ee/uckEzbt" target="_blank" rel="noopener" onclick="trackEvent('result_line_click',{property_type:'${type}',reliability:'${rel}',cta_type:'report'})">根拠レポートをLINEで受け取る</a>
</div>`;
}

/* ---------- 詳細査定フォーム（R-6: 2段階ファネルの第2段） ----------
簡易査定（登録不要・即時表示）は緩いままにし、温度感の上がった利用者だけが
住所・連絡先を入力して詳細査定に進む。詳細住所を入れても自動計算の精度が
上がるわけではないので、見せ方は「担当者が物件を特定し、現地と書類を
確認して査定し直す」ことに統一する（自動計算の精度向上とは謳わない）。
検証・リード組み立て・送信は detail-form.js（DetailLead）に分離。 */
function escHtml(s) {
return String(s === null || s === undefined ? "" : s)
.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* 結果画面の入口CTA */
function detailCtaHtml() {
return `
<div class="card detail-cta">
<h2>もっと詳しい査定（無料）</h2>
<p class="lead">上の目安は、地区の成約事例から自動で計算したものです。物件の住所までお知らせいただくと、担当者が物件を特定し、現地と書類を確認したうえで査定し直します。査定結果は、ご入力いただいた連絡先へ担当者からご連絡します。</p>
<button type="button" class="btn btn-primary" onclick="openDetailForm()">詳細査定を申し込む</button>
</div>`;
}

function openDetailForm() {
const sec = document.getElementById("detail");
if (!sec || !lastAssessmentRecord) return;
if (!detailFormStarted) {
trackEvent("detail_form_start", { property_type: lastAssessmentRecord.property_type, assessment_id: currentAssessmentId});
detailFormStarted = true;
}
sec.innerHTML = detailFormHtml();
sec.classList.remove("hidden");
sec.scrollIntoView({ behavior: "smooth"});
}

/* フォームの描画。簡易査定の入力は「物件の情報」として引き継いで表示し、
住所の市区町村・町名は簡易査定の区・地区で初期入力する。 */
function detailFormHtml() {
const rec = lastAssessmentRecord;
const type = rec.property_type;
const inp = rec.input || {};
const rows = [];
rows.push(["物件の種類", type === "mansion" ? "マンション" : "戸建て"]);
if (inp.city || inp.district) rows.push(["エリア", [inp.city, inp.district].filter(Boolean).join(" ")]);
if (inp.buildYear) rows.push(["築年", inp.buildYear + "年"]);
if (type === "mansion") {
if (inp.area) rows.push(["専有面積", inp.area + "㎡"]);
if (inp.floor && inp.totalFloors) rows.push(["階数", inp.floor + "階／" + inp.totalFloors + "階建て"]);
if (inp.hasElevator !== undefined) rows.push(["エレベーター", inp.hasElevator ? "あり" : "なし"]);
} else {
if (inp.buildingArea) rows.push(["建物面積（延床）", inp.buildingArea + "㎡"]);
if (inp.landArea) rows.push(["土地面積", inp.landArea + "㎡"]);
if (inp.structure) rows.push(["構造", inp.structure]);
}
const summary = rows.map(function (r) { return `<div class="bd-row"><span>${r[0]}</span><span>${escHtml(r[1])}</span></div>`;}).join("");
const layoutOptions = ["", "1R・1K", "1LDK", "2LDK", "3LDK", "4LDK", "5LDK以上", "その他"];
const layoutSel = layoutOptions.map(function (o) {
return `<option value="${o}"${o !== "" && o === inp.layout ? " selected" : ""}>${o === "" ? "未選択" : o}</option>`;
}).join("");
return `
<form id="detailForm" class="card" onsubmit="return submitDetailForm(event)" novalidate>
<h2>詳細査定のお申し込み（無料）</h2>
<p class="lead">担当者が物件を特定し、現地と書類を確認したうえで査定し直します。自動計算の目安とは別に、担当者が確認した査定結果をご連絡します。</p>
<div id="d-errors" class="form-errors hidden"></div>
<fieldset>
<legend>物件の住所</legend>
<label class="f">市区町村<span class="req">必須</span>
<input type="text" id="d-city" value="${escHtml(inp.city || "")}" placeholder="例: 札幌市中央区">
</label>
<label class="f">町名<span class="req">必須</span>
<input type="text" id="d-town" value="${escHtml(inp.district || "")}" placeholder="例: 南一条西">
</label>
<label class="f">番地<span class="req">必須</span>
<input type="text" id="d-banchi" placeholder="例: 1丁目2番3号">
</label>
${type === "mansion" ? `
<label class="f">建物名<span class="opt">任意</span>
<input type="text" id="d-building" placeholder="例: ○○マンション">
</label>
<label class="f">部屋番号<span class="opt">任意</span>
<input type="text" id="d-room" placeholder="例: 501号室">
</label>` : ""}
</fieldset>
<fieldset>
<legend>物件の情報（簡易査定から引き継ぎ）</legend>
<div class="breakdown">${summary}</div>
<label class="f">間取り<span class="opt">任意</span>
<select id="d-layout">${layoutSel}</select>
</label>
<label class="f">その他・ご相談内容<span class="opt">任意</span>
<textarea id="d-remarks" rows="3" placeholder="例: 相続した実家です。残置物があります。"></textarea>
</label>
</fieldset>
<fieldset>
<legend>ご連絡先</legend>
<label class="f">お名前<span class="req">必須</span>
<input type="text" id="d-name" autocomplete="name" placeholder="例: 山田 太郎">
</label>
<label class="f">電話番号<span class="req">必須</span>
<input type="tel" id="d-tel" autocomplete="tel" placeholder="例: 090-1234-5678">
</label>
<label class="f">メールアドレス<span class="opt">任意</span>
<input type="email" id="d-email" autocomplete="email" placeholder="例: example@mail.jp">
</label>
<label class="f">連絡希望時間帯<span class="opt">任意</span>
<select id="d-contactTime">
<option value="">いつでもよい</option>
<option>午前中</option><option>12時〜15時</option><option>15時〜18時</option><option>18時以降</option>
</select>
</label>
</fieldset>
<label class="consent">
<input type="checkbox" id="d-consent">
<span>査定結果のご連絡と、売却に関するご案内のため、入力した連絡先へ当社（らくうる）から電話・メール等で連絡することに同意します。個人情報の取り扱いについてはプライバシーポリシーをご確認ください（リンクは公開時に設定します）。</span>
</label>
<button type="submit" class="btn btn-primary">詳細査定を申し込む</button>
<p class="bd-note">送信いただいた情報は、査定とご連絡のためにのみ使用します。</p>
</form>`;
}

/* フォーム送信: 検証（DetailLead.validate）→ リード組み立て → 計測 → 送信（DetailLead.submit）→ サンクス画面 */
function submitDetailForm(e) {
if (e && e.preventDefault) e.preventDefault();
const rec = lastAssessmentRecord;
if (!rec) return false;
function v(id) { const el = document.getElementById(id); return el ? el.value : "";}
function checked(id) { const el = document.getElementById(id); return !!(el && el.checked);}
const values = {
city: v("d-city"), town: v("d-town"), banchi: v("d-banchi"),
building: v("d-building"), room: v("d-room"),
layout: v("d-layout"), remarks: v("d-remarks"),
name: v("d-name"), tel: v("d-tel"), email: v("d-email"), contactTime: v("d-contactTime"),
consent: checked("d-consent")
};
const check = DetailLead.validate(values);
const errEl = document.getElementById("d-errors");
if (!check.ok) {
if (errEl) {
errEl.innerHTML = "<ul>" + check.errors.map(function (er) { return "<li>" + escHtml(er.message) + "</li>";}).join("") + "</ul>";
errEl.classList.remove("hidden");
errEl.scrollIntoView({ behavior: "smooth"});
}
return false;
}
if (errEl) { errEl.innerHTML = ""; errEl.classList.add("hidden");}
const lead = DetailLead.buildLead(values, {
assessmentId: currentAssessmentId,
propertyType: rec.property_type,
parameterVersion: PARAMETER_SET.version,
carried: rec.input || {}
});
trackEvent("detail_form_submit", { lead_id: lead.lead_id, assessment_id: lead.assessment_id, property_type: lead.property_type});
DetailLead.submit(lead).then(function () { showDetailThanks(lead);});
return false;
}

/* サンクス画面。「◯営業日以内」の日数は DetailLead.config.responseBusinessDays（仮置き。公開前に確定） */
function showDetailThanks(lead) {
const sec = document.getElementById("detail");
if (!sec) return;
sec.innerHTML = `
<div class="card thanks">
<h2>お申し込みありがとうございます</h2>
<p>詳細査定のお申し込みを受け付けました（受付番号: ${escHtml(lead.lead_id)}）。担当者が物件を確認して査定し直し、${DetailLead.config.responseBusinessDays}営業日以内に、ご入力いただいた連絡先へご連絡します。</p>
<p class="bd-note">お急ぎの場合は、お電話（0120-785-228）でもご相談いただけます。</p>
</div>`;
sec.classList.remove("hidden");
sec.scrollIntoView({ behavior: "smooth"});
}

/* ---------- フォーム初期化（地区の2段選択：区→地区） ---------- */
function initDistrictSelects() {
const citySel = document.getElementById("city");
const distSel = document.getElementById("district");
if (!citySel ||!distSel) return;
const pageType = document.body.dataset.type;
DataProvider.listCities(pageType).forEach(function (c) {
const o = document.createElement("option"); o.value = c; o.textContent = c; citySel.appendChild(o);
});
citySel.addEventListener("change", function () {
// 地区は任意項目（v1.19）。未選択のまま査定すると区全体の統計で計算する
distSel.innerHTML = '<option value="">選択しない（区全体で計算）</option>';
DataProvider.listDistricts(citySel.value, pageType).forEach(function (d) {
const o = document.createElement("option"); o.value = d; o.textContent = d; distSel.appendChild(o);
});
});
}
function initBuildYears() {
const sel = document.getElementById("buildYear");
if (!sel) return;
for (let y = 2025; y >= 1965; y--) {
const o = document.createElement("option"); o.value = y; o.textContent = y + "年（築" + (2026 - y) + "年）"; sel.appendChild(o);
}
}
function initFloors() {
const f = document.getElementById("floor"), t = document.getElementById("totalFloors");
if (!f ||!t) return;
for (let i = 1; i <= 30; i++) {
const o1 = document.createElement("option"); o1.value = i; o1.textContent = i + "階"; f.appendChild(o1);
const o2 = document.createElement("option"); o2.value = i; o2.textContent = i + "階建て"; t.appendChild(o2);
}
}
document.addEventListener("DOMContentLoaded", function () {
initDistrictSelects(); initBuildYears(); initFloors();
const type = document.body.dataset.type;
if (type) trackEvent("assessment_page_view", { property_type: type});
const form = document.getElementById("assessForm");
if (form) {
form.addEventListener("focusin", function () { trackEvent("assessment_start", { property_type: type});}, { once: true});
form.addEventListener("submit", function (e) {
e.preventDefault();
const city = document.getElementById("city").value;
const district = document.getElementById("district").value;
if (!city) { alert("区を選んでください"); return;}
// 地区は任意（v1.19）。未入力の場合は区全体の統計で計算する
// マンション版・戸建て版とも実データのフォールバック連鎖（築年帯で引くため
// 築年も渡す。仕様 v1.20 §3.5／v1.22 §3.5。戸建ては解体分岐の判定にも築年を使う）
const buildYearVal = Number(document.getElementById("buildYear").value);
let stats;
if (type === "mansion") {
stats = district ? DataProvider.getDistrictStats(city, district, buildYearVal) : DataProvider.getCityStats(city, buildYearVal);
} else {
stats = district ? DataProvider.getHouseStats(city, district, buildYearVal) : DataProvider.getHouseCityStats(city, buildYearVal);
}
// 集計データの対象外（カバレッジ外）の場合は、入力の入口で弾かず、
// 価格を出さない連絡誘導画面へ進める（仕様 v1.19 §3.5 の一般ルール）
const outOfCoverage = !stats;
if (type === "mansion") {
// 階数セット（所在階・総階数・EV有無）は任意（v1.19）。3項目が揃った場合のみ階数補正を適用する
const floorRaw = document.getElementById("floor").value;
const totalRaw = document.getElementById("totalFloors").value;
const elevRaw = document.getElementById("elevator").value;
const floorInfoMissing = !(floorRaw && totalRaw && elevRaw);
const input = {
city: city, district: district, // 詳細査定への引き継ぎ用（計算には使わない）
districtMissing: !district, // v1.19: 結果画面の精度フック表示用
layout: document.getElementById("layout").value, // 詳細査定への引き継ぎ用
buildYear: Number(document.getElementById("buildYear").value),
area: Number(document.getElementById("area").value),
floor: floorRaw ? Number(floorRaw) : undefined,
totalFloors: totalRaw ? Number(totalRaw) : undefined,
hasElevator: elevRaw === "" ? undefined : elevRaw === "あり",
floorInfoMissing: floorInfoMissing,
orientation: document.getElementById("orientation").value,
reno: document.getElementById("reno").value
};
if (!floorInfoMissing && input.floor > input.totalFloors) { alert("お部屋の階が、建物の総階数より上になっています。入力をご確認ください"); return;}
trackEvent("assessment_submit", { property_type: type, district: district});
if (outOfCoverage) { beginInsufficientRecord("mansion", input); showNoDataGuide("mansion"); return;}
showResult("mansion", input, stats, calcMansion(input, stats));
} else {
trackEvent("assessment_submit", { property_type: type, district: district});
const input = {
city: city, district: district, // 詳細査定への引き継ぎ用（計算には使わない）
districtMissing: !district, // v1.19: 結果画面の精度フック表示用
layout: document.getElementById("layout").value, // 詳細査定への引き継ぎ用
buildYear: Number(document.getElementById("buildYear").value),
buildingArea: Number(document.getElementById("buildingArea").value),
landArea: Number(document.getElementById("landArea").value),
structure: document.getElementById("structure").value
};
if (outOfCoverage) { beginInsufficientRecord("house", input); showNoDataGuide("house"); return;}
showResult("house", input, stats, calcHouse(input, stats));
}
});
}
});
