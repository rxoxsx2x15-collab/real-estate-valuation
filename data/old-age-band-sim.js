/* old-age-band-sim.js — 築31年以上の帯の扱いの影響試算（2026-12-10）
 * 本番プロトタイプ（prototype/）は書き換えない。読み取り専用のシミュレーション。
 *
 * 背景: research/district-renovation-hiragishi-2026-12-09.md §3・§6。
 *   ツールの築年帯「31+」は築31〜60年以上を1つにまとめており、中身のばらつきが大きい。
 *   また築31年以上の成約中央値には、リフォーム済みとみられる高値の成約が混ざっている。
 * 試算する2案:
 *   案B（割り戻し）: 31+ の中央値を 1.10 / 1.15 / 1.20 で割る（札幌全体の集計 mansion-agg.json で試算）
 *   帯の分割: 31+ を「31〜40年」と「41年以上」に分ける（生データが揃っている豊平区で試算）
 * 評価:
 *   (1) 札幌全体: 案B で第1段の 31+ セルの表示目安（65㎡、v1.23 の式）がどう動くか
 *   (2) 豊平区: 帯を分けると地区ごとのセルがどう変わるか
 *   (3) 豊平区: 1件ずつ除いて同じセルの残りで当てる（LOO）。成約（02）に対する誤差
 *   (4) 豊平区: 取引（01）の「未改装」の単価に対して、各案のセル中央値がどれだけ高いか
 *       （現状のまま売る価格の物差し。01はアンケート由来の丸め値である点に注意）
 * 使い方: リポジトリルートで node data/old-age-band-sim.js
 */
"use strict";
const path = require("path");
const fs = require("fs");
const AGG = require(path.join(__dirname, "mansion-agg.json"));
const P = require(path.join(__dirname, "..", "prototype", "params.js")).PARAMETER_SET;
const E = require(path.join(__dirname, "..", "prototype", "buyout-engine.js"));

const AREA = 65;
const OC = E.estimateOtherCosts({ propertyType: "mansion" });
const R = E.renovationCost(AREA, false);
const WARD = "01105";
const DIVS = [1.10, 1.15, 1.20];

function display(unit) {
  const asIs = Math.round(unit * AREA);
  if (asIs <= P.lowPriceFallback.floorDisplayMaxAsIsYen) return "floor";
  const f = E.resaleFactorForAsIs(asIs);
  const S = Math.round(asIs * f) + R;
  const r = E.calcBuyout({ resalePrice: S, propertyType: "mansion", buildYear: 1985, areaSqm: AREA, otherCosts: OC, date: "2026-12-10" });
  return r.flags.notCalculable ? "none" : r.displayPrice / 10000;
}
const fmtD = (v) => (typeof v === "number" ? Math.round(v).toLocaleString("ja-JP") + "万円" : v === "floor" ? "下限表示" : "個別査定");
const yen = (v) => Math.round(v).toLocaleString("ja-JP") + "円";
function percentile(a, p) { const s = a.slice().sort((x, y) => x - y); const n = s.length; if (n === 1) return s[0]; const k = p * (n - 1), lo = Math.floor(k), hi = Math.min(lo + 1, n - 1); return s[lo] * (1 - (k - lo)) + s[hi] * (k - lo); }
const med = (a) => (a.length ? percentile(a, 0.5) : null);
const pct = (v) => (v >= 0 ? "+" : "") + (v * 100).toFixed(1) + "%";

const out = [];
const log = (s) => out.push(s);
log("# 築31年以上の帯の扱い（案B・帯の分割）の影響試算");
log("");
log("表示目安は65㎡・階数補正なし・v1.23 の式。「下限表示」は現状相場200万円以下、「個別査定」は計算できず個別査定へ誘導。");
log("");

// ---------- (1) 札幌全体: 案B ----------
const cells = [];
for (const code of Object.keys(AGG.wards)) {
  const W = AGG.wards[code];
  for (const d of Object.keys(W.S1)) {
    const c = W.S1[d]["31+"];
    if (c && c.n >= 3) cells.push({ ward: W.name, district: d, c });
  }
}
log("## (1) 札幌全体: 案B（31+ の中央値を割り戻す）");
log("");
log("対象: 第1段で 31+ の価格を出しているセル " + cells.length + " 件。");
log("");
const base = cells.map((x) => display(x.c.median));
const cnt = (arr) => ({ num: arr.filter((v) => typeof v === "number").length, floor: arr.filter((v) => v === "floor").length, none: arr.filter((v) => v === "none").length });
const b0 = cnt(base);
log("| 案 | 金額を表示 | 下限表示 | 個別査定 | 金額表示のままのセルの表示目安の変化（中央値） |");
log("|---|---|---|---|---|");
log("| 現行 | " + b0.num + " | " + b0.floor + " | " + b0.none + " | — |");
for (const dv of DIVS) {
  const arr = cells.map((x) => display(x.c.median / dv));
  const k = cnt(arr);
  const ch = [];
  arr.forEach((v, i) => { if (typeof v === "number" && typeof base[i] === "number") ch.push(v / base[i] - 1); });
  log("| ÷" + dv.toFixed(2) + " | " + k.num + " | " + k.floor + " | " + k.none + " | " + pct(med(ch)) + " |");
}
log("");
log("※表示目安の変化が割り戻し率より大きいのは、粗利・諸経費が固定額で差し引かれるため（現状相場が下がると買取目安は割合以上に下がる）。");
log("");

// ---------- 豊平区の生データ ----------
function parseInt0(v) { const m = String(v == null ? "" : v).replace(/,/g, "").match(/\d+/); return m ? parseInt(m[0], 10) : null; }
function parseF(v) { const m = String(v == null ? "" : v).replace(/,/g, "").match(/\d+(?:\.\d+)?/); return m ? parseFloat(m[0]) : null; }
function qidx(p) { const m = String(p || "").match(/(\d{4})年第([1-4])四半期/); return m ? parseInt(m[1], 10) * 4 + parseInt(m[2], 10) - 1 : null; }
function load(src) {
  const recs = [];
  for (const y of [2024, 2025, 2026]) {
    const f = path.join(__dirname, "raw", "xit001_" + src + "_" + WARD + "_" + y + ".json");
    if (!fs.existsSync(f)) continue;
    for (const r of JSON.parse(fs.readFileSync(f, "utf8")).data || []) {
      if (r.Type !== "中古マンション等") continue;
      const price = parseInt0(r.TradePrice), area = parseF(r.Area), built = parseInt0(r.BuildingYear), q = qidx(r.Period);
      const d = (r.DistrictName || "").trim();
      if (!price || !area || built == null || q == null || !d) continue;
      let age = Math.floor(q / 4) - built; if (age < 0) age = 0;
      recs.push({ d, age, q, unit: price / area, reno: (r.Renovation || "").trim() });
    }
  }
  return recs;
}
const REF = 2026 * 4 + 1, WIN2 = REF - 7; // 第1段の期間: 2024年第3四半期〜2026年第2四半期
const r02 = load("02").filter((r) => r.q >= WIN2 && r.age >= 31);
const r01 = load("01").filter((r) => r.q >= WIN2 && r.age >= 31);
const sub = (a) => (a < 41 ? "31-40" : "41+");

// 集計が mansion-agg.json と一致するか（再現確認）
const byD = {};
for (const r of r02) (byD[r.d] = byD[r.d] || []).push(r);
let match = 0, total = 0;
for (const d of Object.keys(byD)) {
  const a = AGG.wards[WARD].S1[d] && AGG.wards[WARD].S1[d]["31+"];
  if (!a) continue; total++;
  if (a.n === byD[d].length && Math.abs(a.median - Math.round(med(byD[d].map((r) => r.unit)))) <= 1) match++;
}

log("## (2) 豊平区: 31+ を「31〜40年」と「41年以上」に分けた場合");
log("");
log("第1段と同じ期間（2024年第3四半期〜2026年第2四半期）の成約（02）" + r02.length + " 件（築31年以上）。生データからの再集計は mansion-agg.json の 31+ セルと " + match + "/" + total + " 地区で一致。");
log("");
const all31 = r02.filter((r) => r.age <= 40).map((r) => r.unit), all41 = r02.filter((r) => r.age > 40).map((r) => r.unit);
log("区全体: 31+ " + r02.length + "件 " + yen(med(r02.map((r) => r.unit))) + " → 31〜40年 " + all31.length + "件 " + yen(med(all31)) + "／41年以上 " + all41.length + "件 " + yen(med(all41)) + "（41年以上は31〜40年の " + Math.round(med(all41) / med(all31) * 100) + "%）");
log("");
log("| 地区 | 現行 31+（件数・㎡単価） | 表示目安 | 31〜40年（件数・㎡単価） | 表示目安 | 41年以上（件数・㎡単価） | 表示目安 |");
log("|---|---|---|---|---|---|---|");
const cellStr = (a) => (a.length ? a.length + "件 " + yen(med(a)) : "—");
const dispStr = (a) => (a.length >= 3 ? fmtD(display(med(a))) : a.length ? "（件数不足）" : "—");
Object.keys(byD).filter((d) => byD[d].length >= 3).sort((x, y) => byD[y].length - byD[x].length).forEach((d) => {
  const A = byD[d].map((r) => r.unit), A1 = byD[d].filter((r) => r.age <= 40).map((r) => r.unit), A2 = byD[d].filter((r) => r.age > 40).map((r) => r.unit);
  log("| " + d + " | " + cellStr(A) + " | " + dispStr(A) + " | " + cellStr(A1) + " | " + dispStr(A1) + " | " + cellStr(A2) + " | " + dispStr(A2) + " |");
});
log("");
log("※分割後に件数が3件未満になる帯は、ツールでは第2段（5年＋時点修正）以降に回る。第2段は5年分の生データが必要なため、ここでは試算していない。");
log("");

// ---------- (3) LOO ----------
function looPred(r, pool, keyFn) {
  const others = pool.filter((x) => x !== r && x.d === r.d && keyFn(x) === keyFn(r)).map((x) => x.unit);
  return others.length >= 3 ? med(others) : null;
}
const res = [];
for (const r of r02) {
  const pCur = looPred(r, r02, () => "31+");
  const pSplit = looPred(r, r02, (x) => sub(x.age));
  res.push({ r, pCur, pSplit });
}
const both = res.filter((x) => x.pCur != null && x.pSplit != null);
log("## (3) 豊平区: 1件ずつ除いて同じ地区・帯の残り（3件以上）で当てた場合の誤差（成約02に対して）");
log("");
log("| 方式 | 当てられた件数 | 誤差の絶対値の中央値 | 誤差（符号つき）の中央値 |");
log("|---|---|---|---|");
for (const [lab, key, set] of [["現行 31+", "pCur", res.filter((x) => x.pCur != null)], ["分割（31〜40／41〜）", "pSplit", res.filter((x) => x.pSplit != null)], ["現行 31+（両方で当てられた " + both.length + " 件）", "pCur", both], ["分割（同じ " + both.length + " 件）", "pSplit", both]]) {
  const e = set.map((x) => x[key] / x.r.unit - 1);
  log("| " + lab + " | " + set.length + " | " + pct(med(e.map(Math.abs))) + " | " + pct(med(e)) + " |");
}
for (const sb of ["31-40", "41+"]) {
  const s = both.filter((x) => sub(x.r.age) === sb);
  const e0 = s.map((x) => x.pCur / x.r.unit - 1), e1 = s.map((x) => x.pSplit / x.r.unit - 1);
  log("| 　うち " + (sb === "31-40" ? "築31〜40年" : "築41年以上") + "（" + s.length + "件）: 現行 → 分割 | | " + pct(med(e0.map(Math.abs))) + " → " + pct(med(e1.map(Math.abs))) + " | " + pct(med(e0)) + " → " + pct(med(e1)) + " |");
}
log("");
log("※誤差 = 予測 ÷ 実際 − 1。現行 31+ は、築31〜40年を低く、築41年以上を高く当てる傾向が出る。");
log("");

// ---------- (4) 01 未改装に対する水準 ----------
log("## (4) 豊平区: 取引（01）の「未改装」に対して、セル中央値がどれだけ高いか");
log("");
const un = r01.filter((r) => r.reno === "未改装");
const cellMed02 = (d, keyFn, k) => { const a = r02.filter((x) => x.d === d && keyFn(x) === k).map((x) => x.unit); return a.length >= 3 ? med(a) : null; };
log("同じ期間の01・築31年以上・未改装 " + un.length + " 件（改装済み " + r01.filter((r) => r.reno === "改装済み").length + " 件）。各件の地区のセル中央値（02、3件以上）÷ その件の単価 − 1 の中央値。");
log("");
log("| 方式 | 比べられた件数 | セル中央値 ÷ 未改装の単価 −1（中央値） | うち築31〜40年 | うち築41年以上 |");
log("|---|---|---|---|---|");
const rows4 = [];
for (const [lab, keyFn, dv] of [["現行 31+", () => "31+", 1], ["分割", (x) => sub(x.age), 1], ["案B ÷1.15", () => "31+", 1.15], ["分割 ＋ 案B ÷1.15", (x) => sub(x.age), 1.15]]) {
  const e = [], e1 = [], e2 = [];
  for (const r of un) {
    const m = cellMed02(r.d, keyFn, keyFn(r));
    if (m == null) continue;
    const v = m / dv / r.unit - 1;
    e.push(v); (r.age <= 40 ? e1 : e2).push(v);
  }
  rows4.push(lab);
  log("| " + lab + " | " + e.length + " | " + pct(med(e)) + " | " + (e1.length ? pct(med(e1)) + "（" + e1.length + "件）" : "—") + " | " + (e2.length ? pct(med(e2)) + "（" + e2.length + "件）" : "—") + " |");
}
log("");
log("※01はアンケート由来で金額が丸められている。01と02は同じ取引を含むことがある。件数が少ないため目安として読む。");

const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(__dirname, "old-age-band-sim-results.md"), text + "\n");
