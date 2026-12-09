/* thin-cell-blend-sim.js — 件数の少ない第1段セルの扱い（案A）の影響試算（2026-12-09）
 * 本番プロトタイプ（prototype/）は書き換えない。読み取り専用のシミュレーション。
 *
 * 背景: research/district-renovation-hiragishi-2026-12-09.md。平岸１条・築21〜30年の第1段（直近2年）は
 *   8件で、リフォーム済みとみられる高値の成約が数件入り中央値が約9%押し上げられていた。
 * 案A: 第1段の件数が少ないセルでは、第2段（同じ地区×築年帯の5年＋時点修正）と組み合わせる／置き換える。
 *   A-1 置き換え: S1 の n < 基準 なら S2 の中央値を使う（S2 の n が S1 より多い場合のみ）
 *   A-2 加重平均: w = min(1, n1 / 基準)、中央値 = w × S1 + (1 − w) × S2（S2 の n が S1 より多い場合のみ）
 *   基準は 5件 と 10件 の2通り。
 * 評価: (1) S1 と S2 の乖離が件数の少ないセルほど大きいか（ノイズの大きさ）
 *       (2) 各案で現状相場（中央値）がどれだけ動くか
 *       (3) 65㎡・階数補正なしのマンションで、表示買取目安（v1.23 の式）がどれだけ動くか
 * 使い方: リポジトリルートで node data/thin-cell-blend-sim.js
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

// v1.23 の式で表示買取目安（mid、万円）を出す。下限表示は "floor"、計算不能は "none"
function display(medianYenPerSqm) {
  const asIs = Math.round(medianYenPerSqm * AREA);
  if (asIs <= P.lowPriceFallback.floorDisplayMaxAsIsYen) return "floor";
  const f = E.resaleFactorForAsIs(asIs);
  const S = Math.round(asIs * f) + R;
  const r = E.calcBuyout({ resalePrice: S, propertyType: "mansion", buildYear: 2001, areaSqm: AREA, otherCosts: OC, date: "2026-12-09" });
  return r.flags.notCalculable ? "none" : r.displayPrice / 10000;
}

function med(xs) { const a = xs.slice().sort((p, q) => p - q); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : null; }
function pct(v) { return (v >= 0 ? "+" : "") + (v * 100).toFixed(1) + "%"; }

// 対象セル: S1 が n>=3（第1段で価格を出しているセル）
const cells = [];
for (const code of Object.keys(AGG.wards)) {
  const W = AGG.wards[code];
  for (const d of Object.keys(W.S1)) for (const b of Object.keys(W.S1[d])) {
    const s1 = W.S1[d][b];
    if (!s1 || s1.n < 3 || !(s1.median > 0)) continue;
    const s2 = (W.S2[d] || {})[b] || null;
    cells.push({ ward: W.name, district: d, band: b, s1, s2 });
  }
}

const out = [];
const log = (s) => out.push(s);
log("# 件数の少ない第1段セルの扱い（案A）の影響試算");
log("");
log("対象: 第1段（地区×築年帯・直近2年）で価格を出しているセル " + cells.length + " 件（マンション、札幌10区）");
log("");

// (1) S1 と S2 の乖離（件数別）
log("## (1) 第1段と第2段の中央値の差（件数別）");
log("");
log("| 第1段の件数 | セル数 | 差の絶対値の中央値 | 差（符号つき）の中央値 | 差が±10%超のセル |");
log("|---|---|---|---|---|");
for (const [lo, hi, lab] of [[3, 4, "3〜4件"], [5, 9, "5〜9件"], [10, 19, "10〜19件"], [20, 1e9, "20件以上"]]) {
  const xs = cells.filter((c) => c.s1.n >= lo && c.s1.n <= hi && c.s2 && c.s2.n > c.s1.n).map((c) => c.s1.median / c.s2.median - 1);
  if (!xs.length) continue;
  log("| " + lab + " | " + xs.length + " | " + pct(med(xs.map(Math.abs))) + " | " + pct(med(xs)) + " | " + xs.filter((x) => Math.abs(x) > 0.10).length + "（" + Math.round(xs.filter((x) => Math.abs(x) > 0.10).length / xs.length * 100) + "%） |");
}
log("");
log("※第2段は5年分を時点修正で最新四半期の水準に割り戻した値。第1段の期間（直近2年）を含む。");
log("");

// (2)(3) 各案の影響
function option(c, kind, th) {
  if (!c.s2 || c.s2.n <= c.s1.n || c.s1.n >= th) return c.s1.median;
  if (kind === "replace") return c.s2.median;
  const w = Math.min(1, c.s1.n / th);
  return w * c.s1.median + (1 - w) * c.s2.median;
}
log("## (2)(3) 各案の影響（変わるセルのみ集計。表示目安は65㎡・階数補正なし・v1.23の式）");
log("");
log("| 案 | 変わるセル | 現状相場の変化（中央値） | 変化の絶対値の中央値 | 変化が±10%超 | 表示目安が出る→出ない | 出ない→出る |");
log("|---|---|---|---|---|---|---|");
const detail = {};
for (const [kind, th, lab] of [["replace", 5, "A-1 置き換え（5件未満）"], ["blend", 5, "A-2 加重平均（基準5件）"], ["replace", 10, "A-1 置き換え（10件未満）"], ["blend", 10, "A-2 加重平均（基準10件）"]]) {
  const ch = [];
  let lost = 0, gained = 0;
  for (const c of cells) {
    const m = option(c, kind, th);
    if (m === c.s1.median) continue;
    const r = m / c.s1.median - 1;
    const d0 = display(c.s1.median), d1 = display(m);
    if (typeof d0 === "number" && typeof d1 !== "number") lost++;
    if (typeof d0 !== "number" && typeof d1 === "number") gained++;
    ch.push({ c, r, d0, d1 });
  }
  detail[lab] = ch;
  log("| " + lab + " | " + ch.length + " | " + pct(med(ch.map((x) => x.r))) + " | " + pct(med(ch.map((x) => Math.abs(x.r)))) + " | " + ch.filter((x) => Math.abs(x.r) > 0.10).length + " | " + lost + " | " + gained + " |");
}
log("");

// 代表: 平岸１条・21-30 と、変化の大きいセル
const fmtD = (v) => (typeof v === "number" ? Math.round(v).toLocaleString("ja-JP") + "万円" : v === "floor" ? "下限表示" : "価格なし");
log("## 平岸１条・築21〜30年（第1段 8件）");
log("");
const hc = cells.find((c) => c.district === "平岸１条" && c.band === "21-30");
log("| 案 | ㎡単価 | 65㎡の現状相場 | 表示買取目安（mid） |");
log("|---|---|---|---|");
log("| 現行（第1段のまま） | " + Math.round(hc.s1.median).toLocaleString("ja-JP") + "円 | " + Math.round(hc.s1.median * AREA / 10000).toLocaleString("ja-JP") + "万円 | " + fmtD(display(hc.s1.median)) + " |");
for (const [kind, th, lab] of [["blend", 10, "A-2 加重平均（基準10件）"], ["replace", 10, "A-1 置き換え（10件未満）"]]) {
  const m = option(hc, kind, th);
  log("| " + lab + " | " + Math.round(m).toLocaleString("ja-JP") + "円 | " + Math.round(m * AREA / 10000).toLocaleString("ja-JP") + "万円 | " + fmtD(display(m)) + " |");
}
log("");
log("## A-1 置き換え（10件未満）で変化の大きいセル（上位15）");
log("");
log("| 区 | 地区 | 築年帯 | 第1段（件数・㎡単価） | 第2段（件数・㎡単価） | 変化 | 表示目安 現行→案 |");
log("|---|---|---|---|---|---|---|");
detail["A-1 置き換え（10件未満）"].slice().sort((p, q) => Math.abs(q.r) - Math.abs(p.r)).slice(0, 15).forEach((x) => {
  log("| " + x.c.ward + " | " + x.c.district + " | " + x.c.band + " | " + x.c.s1.n + "件 " + x.c.s1.median.toLocaleString("ja-JP") + "円 | " + x.c.s2.n + "件 " + x.c.s2.median.toLocaleString("ja-JP") + "円 | " + pct(x.r) + " | " + fmtD(x.d0) + " → " + fmtD(x.d1) + " |");
});

const text = out.join("\n");
console.log(text);
fs.writeFileSync(path.join(__dirname, "thin-cell-blend-sim-results.md"), text + "\n");
