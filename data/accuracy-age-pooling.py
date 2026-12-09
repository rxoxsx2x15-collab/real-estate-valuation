#!/usr/bin/env python3
"""築年プールの精度調査スクリプト（leave-one-out 交差検証）

テーマ: 「地区×築年帯」で細分化できない場合に「地区のみ（築年プール）」へ
落としたとき、査定精度がどの程度落ちるか。

設計:
- build-agg.py の load_records() を再利用し、有効レコード（中古マンション等
  12,959件）を読み込む
- 各レコードについて、そのレコード自身を除いた残り（プール）の中央値
  （build-agg と同じ線形補間パーセンタイル）で推定㎡単価を求め、
  推定総額/実成約価格の誤差率を測る。推定総額 = 推定単価×面積、
  実価格 = 実単価×面積 のため、誤差率は単価ベースの誤差率と同一になる
- プールの残り件数が MIN_POOL(=3) 未満の場合は「推定不能」とし、
  カバレッジ（推定可能率）とセットで報告する。これはエンジンの
  価格表示可否ルール n>=3 を、LOO のプール側（自分を除いた残り）に
  適用したもの
- 期間窓は build-agg と同じ定義: 基準時点 = 最新データの四半期
  L1窓 = 直近5年（20四半期）、L0窓 = 直近2年（8四半期）
  評価対象レコードは各窓の中のレコード、プールも同じ窓から作る
  （プールには対象レコードより後の時期の成約も含まれる＝時点修正なしの
  横断的な精度測定であり、実運用の「過去→未来」推定とは異なる点に注意）
- 粒度:
    A = 区×地区×築年帯（現行の基本形）
    B = 区×地区（築年プール）← 本命
    C = 区×築年帯
    D = 区のみ（築年プール）
- フォールバック連鎖のシミュレーションも行う:
    A→B→C→D と A→C→B→D の2順序で、各レコードに最初に推定可能に
    なった粒度を適用し、連鎖全体の精度とレベル使用分布を測る

使い方:
  python3 accuracy-age-pooling.py
出力:
  accuracy-age-pooling-results.json に全集計を保存し、要約を標準出力する
"""
import importlib.util
import json
import math
from collections import defaultdict
from pathlib import Path

BASE = Path(__file__).resolve().parent
RESULTS_PATH = BASE / "accuracy-age-pooling-results.json"
COVERAGE_PATH = BASE / "coverage-stats.json"
MIN_POOL = 3

spec = importlib.util.spec_from_file_location("build_agg", BASE / "build-agg.py")
build_agg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build_agg)
percentile = build_agg.percentile
WARDS = build_agg.WARDS
BAND_ORDER = [b[0] for b in build_agg.BANDS]
BAND_LABELS = build_agg.BAND_LABELS


def loo_median(sorted_vals, k):
    """ソート済みリストから index k の要素を除いた中央値（線形補間）。"""
    m = len(sorted_vals) - 1
    if m <= 0:
        return None
    if m == 1:
        return float(sorted_vals[1] if k == 0 else sorted_vals[0])

    def get(j):
        return sorted_vals[j] if j < k else sorted_vals[j + 1]

    rank = 0.5 * (m - 1)
    lo = int(rank)
    hi = min(lo + 1, m - 1)
    frac = rank - lo
    return get(lo) * (1 - frac) + get(hi) * frac


def median(vals):
    if not vals:
        return None
    return percentile(sorted(vals), 0.5)


def metrics(errors):
    """符号付き誤差率(%)リストから指標 dict を作る。"""
    if not errors:
        return {"n": 0}
    abs_err = [abs(e) for e in errors]
    return {
        "n": len(errors),
        "bias_median_pct": round(median(errors), 2),
        "mae_median_pct": round(median(abs_err), 2),
        "within15_pct": round(100.0 * sum(1 for a in abs_err if a <= 15) / len(errors), 1),
        "within20_pct": round(100.0 * sum(1 for a in abs_err if a <= 20) / len(errors), 1),
    }


def evaluate(records, key_fn):
    """records の各レコードに LOO 推定を行い、レコード index -> 誤差率(%) を返す。
    推定不能なレコードは dict に含まれない。"""
    groups = defaultdict(list)
    for idx, r in enumerate(records):
        groups[key_fn(r)].append(idx)
    errors = {}
    for idxs in groups.values():
        # (単価, レコードindex) を単価でソートし、ソート後の位置から
        # 自分自身を除いて LOO 中央値を取る
        pairs = sorted((records[i]["unit_price"], i) for i in idxs)
        vals = [v for v, _i in pairs]
        for k, (v, i) in enumerate(pairs):
            if len(vals) - 1 < MIN_POOL:
                continue
            est = loo_median(vals, k)
            errors[i] = (est - v) / v * 100.0
    return errors


KEYS = {
    "A_district_band": lambda r: (r["city"], r["district"], r["band"]),
    "B_district_pool": lambda r: (r["city"], r["district"]),
    "C_ward_band": lambda r: (r["city"], r["band"]),
    "D_ward_pool": lambda r: (r["city"],),
}


def summarize(records, errors_by_grain, thin_set):
    total = len(records)
    out = {"evaluated_records": total, "grains": {}}
    for gname, errors in errors_by_grain.items():
        entry = metrics(list(errors.values()))
        entry["coverage_pct"] = round(100.0 * len(errors) / total, 1) if total else 0.0
        # 区別
        by_ward = {}
        for city, name in WARDS.items():
            werr = [e for i, e in errors.items() if records[i]["city"] == city]
            wtot = sum(1 for r in records if r["city"] == city)
            m = metrics(werr)
            m["coverage_pct"] = round(100.0 * len(werr) / wtot, 1) if wtot else 0.0
            m["evaluated_records"] = wtot
            by_ward[name] = m
        entry["by_ward"] = by_ward
        # 薄い地区群（L0窓の地区総件数 <3 の地区に属するレコード）
        terr = [e for i, e in errors.items()
                if (records[i]["city"], records[i]["district"]) in thin_set]
        ttot = sum(1 for r in records
                   if (r["city"], r["district"]) in thin_set)
        tm = metrics(terr)
        tm["coverage_pct"] = round(100.0 * len(terr) / ttot, 1) if ttot else 0.0
        tm["evaluated_records"] = ttot
        entry["thin_districts"] = tm
        out["grains"][gname] = entry
    return out


def chain_simulation(records, errors_by_grain, order):
    """粒度の順序リストに従い、最初に推定可能な粒度の誤差を採用する。"""
    chosen_err = []
    level_count = defaultdict(int)
    for i in range(len(records)):
        for gname in order:
            if i in errors_by_grain[gname]:
                chosen_err.append(errors_by_grain[gname][i])
                level_count[gname] += 1
                break
    m = metrics(chosen_err)
    m["coverage_pct"] = round(100.0 * len(chosen_err) / len(records), 1)
    m["level_distribution"] = {
        g: round(100.0 * level_count[g] / len(records), 1) for g in order
    }
    return m


def ranks(vals):
    order = sorted(range(len(vals)), key=lambda i: vals[i])
    r = [0.0] * len(vals)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and vals[order[j + 1]] == vals[order[i]]:
            j += 1
        avg = (i + j) / 2.0 + 1
        for t in range(i, j + 1):
            r[order[t]] = avg
        i = j + 1
    return r


def spearman(xs, ys):
    if len(xs) < 3:
        return None
    rx, ry = ranks(xs), ranks(ys)
    n = len(xs)
    mx = sum(rx) / n
    my = sum(ry) / n
    num = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    den = math.sqrt(sum((a - mx) ** 2 for a in rx) * sum((b - my) ** 2 for b in ry))
    return round(num / den, 3) if den else None


def age_spread_analysis(records_l1, errors_b):
    """地区内の築年帯間単価差と、B（地区プール）の誤差の関係を見る。"""
    by_district = defaultdict(list)
    for idx, r in enumerate(records_l1):
        by_district[(r["city"], r["district"])].append(idx)

    spreads, errs, rows = [], [], []
    for (city, district), idxs in by_district.items():
        if len(idxs) < 10:
            continue
        band_vals = defaultdict(list)
        for i in idxs:
            band_vals[records_l1[i]["band"]].append(records_l1[i]["unit_price"])
        band_medians = {b: median(v) for b, v in band_vals.items() if len(v) >= 2}
        if len(band_medians) < 3:
            continue
        pooled = median([records_l1[i]["unit_price"] for i in idxs])
        spread = (max(band_medians.values()) - min(band_medians.values())) / pooled * 100.0
        b_errs = [abs(errors_b[i]) for i in idxs if i in errors_b]
        if len(b_errs) < 5:
            continue
        med_abs = median(b_errs)
        spreads.append(spread)
        errs.append(med_abs)
        rows.append({
            "ward": WARDS[city],
            "district": district,
            "n": len(idxs),
            "band_spread_pct": round(spread, 1),
            "b_median_abs_err_pct": round(med_abs, 1),
        })
    rows.sort(key=lambda r: -r["band_spread_pct"])
    return {
        "districts_analyzed": len(rows),
        "spearman_spread_vs_b_error": spearman(spreads, errs),
        "top_spread_districts": rows[:10],
        "bottom_spread_districts": rows[-5:],
    }


def bias_by_band(records_l1, errors_b):
    """B 推定の符号付き誤差を、レコード自身の築年帯別に見る
    （プールの若齢/老齢バイアスの確認）。"""
    out = {}
    for band in BAND_ORDER:
        errs = [e for i, e in errors_b.items() if records_l1[i]["band"] == band]
        out[BAND_LABELS[band]] = metrics(errs)
    return out


def quarterly_index(records):
    """四半期ごとの市全体㎡単価中央値と指数（最古四半期=100）を返す。"""
    by_q = defaultdict(list)
    for r in records:
        by_q[r["qidx"]].append(r["unit_price"])
    quarters = sorted(by_q)
    base = median(by_q[quarters[0]])
    latest = median(by_q[quarters[-1]])
    table = []
    for q in quarters:
        med = median(by_q[q])
        table.append({
            "quarter": build_agg.qidx_to_label(q),
            "qidx": q,
            "n": len(by_q[q]),
            "median_unit_price_yen": round(med),
            "index_first_q_100": round(med / base * 100, 1),
            "index_latest_q_100": round(med / latest * 100, 1),
        })
    return {row["qidx"]: row["median_unit_price_yen"] for row in table}, table


def evaluate_pool(eval_recs, pool_recs, key_fn):
    """eval_recs の各レコードを、pool_recs の同グループ（自分を除く）の
    中央値で推定する。誤差率(%) の dict（uid -> error）を返す。"""
    groups = {}
    pos_of_uid = {}
    tmp = defaultdict(list)
    for r in pool_recs:
        tmp[key_fn(r)].append(r)
    for key, rs in tmp.items():
        rs_sorted = sorted(rs, key=lambda r: r["unit_price"])
        groups[key] = [r["unit_price"] for r in rs_sorted]
        for pos, r in enumerate(rs_sorted):
            pos_of_uid[r["uid"]] = (key, pos)
    errors = {}
    for r in eval_recs:
        key = key_fn(r)
        vals = groups.get(key, [])
        if r["uid"] in pos_of_uid and pos_of_uid[r["uid"]][0] == key:
            k = pos_of_uid[r["uid"]][1]
            if len(vals) - 1 < MIN_POOL:
                continue
            est = loo_median(vals, k)
        else:
            if len(vals) < MIN_POOL:
                continue
            est = percentile(sorted(vals), 0.5)
        errors[r["uid"]] = (est - r["unit_price"]) / r["unit_price"] * 100.0
    return errors


def time_axis_analysis(records, win_l0, win_l1):
    """時間軸の検証。

    評価対象は直近2年（L0窓）のレコードに固定し、プールだけを切り替える:
      P2     = 直近2年プール（現行 L0 と同一）
      P5raw  = 直近5年プール・時点修正なし
      P5adj  = 直近5年プール・時点修正あり
               （各レコードの単価を市全体の四半期指数で割り、
                 対象レコードの四半期水準に換算してから中央値を取る。
                 換算は単調な正の定数倍なので、w = 単価/指数 の空間で
                 LOO 中央値を取り誤差率を計算しても円ベースと同一になる）
    """
    idx_median, idx_table = quarterly_index(records)
    eval_recs = [r for r in records if r["qidx"] >= win_l0]
    pool_l1 = [r for r in records if r["qidx"] >= win_l1]

    # 時点修正空間への変換コピー
    adj = {}
    for r in records:
        c = dict(r)
        c["unit_price"] = r["unit_price"] / idx_median[r["qidx"]]
        adj[r["uid"]] = c
    eval_adj = [adj[r["uid"]] for r in eval_recs]
    pool_l1_adj = [adj[r["uid"]] for r in pool_l1]

    out = {"quarterly_index": idx_table, "eval_records": len(eval_recs), "grains": {}}
    for gname in ["A_district_band", "B_district_pool"]:
        fn = KEYS[gname]
        e_p2 = evaluate_pool(eval_recs, eval_recs, fn)
        e_p5 = evaluate_pool(eval_recs, pool_l1, fn)
        e_p5a = evaluate_pool(eval_adj, pool_l1_adj, fn)
        entry = {}
        for label, errs in [("P2_2yr", e_p2), ("P5raw_5yr_no_adjust", e_p5),
                            ("P5adj_5yr_time_adjusted", e_p5a)]:
            m = metrics(list(errs.values()))
            m["coverage_pct"] = round(100.0 * len(errs) / len(eval_recs), 1)
            entry[label] = m
        out["grains"][gname] = entry
    return out


def main():
    records, tally = build_agg.load_records()
    # raw/ には近隣市（江別等）のファイルも混在するため、対象は札幌10区のみに絞る
    records = [r for r in records if r["city"] in WARDS]
    for uid, r in enumerate(records):
        r["uid"] = uid
    ref_qidx = max(r["qidx"] for r in records)
    win_l0 = ref_qidx - 7
    win_l1 = ref_qidx - 19

    coverage = json.loads(COVERAGE_PATH.read_text(encoding="utf-8"))
    thin_set = set()
    for city, cdata in coverage.items():
        counts_l0 = cdata["district_counts_l0"]
        # L0窓で地区総件数が 3 未満（0件=辞書に無い地区を含む）の地区
        all_districts = {r["district"] for r in records if r["city"] == city}
        for d in all_districts:
            if counts_l0.get(d, 0) < 3:
                thin_set.add((city, d))

    results = {
        "meta": {
            "generated_by": "data/accuracy-age-pooling.py",
            "method": "leave-one-out（プール = 同じ粒度・同じ期間窓の他レコード全部）。"
                      f"プール残り件数 >= {MIN_POOL} のときのみ推定可能とした",
            "estimator": "プール内㎡単価の中央値（build-agg と同じ線形補間）",
            "error_def": "誤差率(%) = (推定単価 - 実単価) / 実単価 × 100"
                         "（推定総額 vs 実成約価格の誤差率と同一）",
            "note": "プールには対象レコードより後の時期の成約も含む横断的測定。"
                    "時点修正は未適用",
            "total_valid_records": len(records),
            "tally": tally,
            "thin_districts_count": len(thin_set),
        }
    }

    # --- L1窓（直近5年）: A〜D 全粒度 ---
    rec_l1 = [r for r in records if r["qidx"] >= win_l1]
    errors_l1 = {g: evaluate(rec_l1, fn) for g, fn in KEYS.items()}
    s_l1 = summarize(rec_l1, errors_l1, thin_set)
    s_l1["chains"] = {
        "A_B_C_D": chain_simulation(rec_l1, errors_l1,
                                    ["A_district_band", "B_district_pool",
                                     "C_ward_band", "D_ward_pool"]),
        "A_C_B_D": chain_simulation(rec_l1, errors_l1,
                                    ["A_district_band", "C_ward_band",
                                     "B_district_pool", "D_ward_pool"]),
        "B_C_D": chain_simulation(rec_l1, errors_l1,
                                  ["B_district_pool", "C_ward_band", "D_ward_pool"]),
        "C_B_D": chain_simulation(rec_l1, errors_l1,
                                  ["C_ward_band", "B_district_pool", "D_ward_pool"]),
    }
    # A で推定不能なレコードだけに絞った B vs C 比較
    # （フォールバック第2段の選択はこの部分集合で決まるため）
    fall = [i for i in range(len(rec_l1)) if i not in errors_l1["A_district_band"]]
    fall_thin = [i for i in fall
                 if (rec_l1[i]["city"], rec_l1[i]["district"]) in thin_set]
    s_l1["a_fallthrough"] = {
        "records": len(fall),
        "B": metrics([errors_l1["B_district_pool"][i] for i in fall
                      if i in errors_l1["B_district_pool"]]),
        "C": metrics([errors_l1["C_ward_band"][i] for i in fall
                      if i in errors_l1["C_ward_band"]]),
        "thin_records": len(fall_thin),
        "B_thin": metrics([errors_l1["B_district_pool"][i] for i in fall_thin
                           if i in errors_l1["B_district_pool"]]),
        "C_thin": metrics([errors_l1["C_ward_band"][i] for i in fall_thin
                           if i in errors_l1["C_ward_band"]]),
    }
    s_l1["bias_by_band_B"] = bias_by_band(rec_l1, errors_l1["B_district_pool"])
    s_l1["age_spread"] = age_spread_analysis(rec_l1, errors_l1["B_district_pool"])
    results["L1_window"] = s_l1

    # --- L0窓（直近2年）: B を中心に全粒度も参考計測 ---
    rec_l0 = [r for r in records if r["qidx"] >= win_l0]
    errors_l0 = {g: evaluate(rec_l0, fn) for g, fn in KEYS.items()}
    s_l0 = summarize(rec_l0, errors_l0, thin_set)
    s_l0["chains"] = {
        "A_B_C_D": chain_simulation(rec_l0, errors_l0,
                                    ["A_district_band", "B_district_pool",
                                     "C_ward_band", "D_ward_pool"]),
        "A_C_B_D": chain_simulation(rec_l0, errors_l0,
                                    ["A_district_band", "C_ward_band",
                                     "B_district_pool", "D_ward_pool"]),
    }
    results["L0_window"] = s_l0

    # --- 時間軸の検証（評価対象=直近2年のレコード、プールを切替） ---
    results["time_axis"] = time_axis_analysis(records, win_l0, win_l1)

    RESULTS_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=1),
                            encoding="utf-8")

    def show(title, s):
        print(f"\n=== {title}（評価対象 {s['evaluated_records']} 件） ===")
        print(f"{'粒度':<18}{'推定n':>7}{'カバー%':>8}{'バイアス%':>10}"
              f"{'絶対誤差中央値%':>15}{'±15%内%':>9}{'±20%内%':>9}")
        for g, e in s["grains"].items():
            print(f"{g:<18}{e['n']:>7}{e['coverage_pct']:>8}{e['bias_median_pct']:>10}"
                  f"{e['mae_median_pct']:>15}{e['within15_pct']:>9}{e['within20_pct']:>9}")
        for cname, c in s["chains"].items():
            print(f"chain {cname}: n={c['n']} cov={c['coverage_pct']}% "
                  f"bias={c['bias_median_pct']}% MAE={c['mae_median_pct']}% "
                  f"±15={c['within15_pct']}% ±20={c['within20_pct']}% "
                  f"levels={c['level_distribution']}")
        print("-- 薄い地区群 --")
        for g, e in s["grains"].items():
            t = e["thin_districts"]
            print(f"{g:<18}対象{t['evaluated_records']:>6} 推定n={t['n']} "
                  f"cov={t['coverage_pct']}% bias={t.get('bias_median_pct')}% "
                  f"MAE={t.get('mae_median_pct')}% ±20={t.get('within20_pct')}%")

    show("L1窓（直近5年）", s_l1)
    show("L0窓（直近2年）", s_l0)
    print("\n-- B の築年帯別バイアス（L1窓）--")
    for band, m in s_l1["bias_by_band_B"].items():
        print(f"{band}: n={m['n']} bias={m['bias_median_pct']}% MAE={m['mae_median_pct']}%")
    print("\n-- 築年帯間スプレッド vs B誤差 --")
    print(json.dumps(s_l1["age_spread"], ensure_ascii=False, indent=1))

    ta = results["time_axis"]
    print(f"\n=== 時間軸検証（評価対象=直近2年 {ta['eval_records']} 件） ===")
    print("-- 四半期指数（市全体・㎡単価中央値）--")
    for row in ta["quarterly_index"]:
        print(f"{row['quarter']}: n={row['n']} 中央値={row['median_unit_price_yen']}円 "
              f"指数(最古=100)={row['index_first_q_100']} 指数(最新=100)={row['index_latest_q_100']}")
    for gname, entry in ta["grains"].items():
        print(f"-- {gname} --")
        for label, m in entry.items():
            print(f"{label}: n={m['n']} cov={m['coverage_pct']}% bias={m['bias_median_pct']}% "
                  f"MAE={m['mae_median_pct']}% ±15={m['within15_pct']}% ±20={m['within20_pct']}%")


if __name__ == "__main__":
    main()
