#!/usr/bin/env python3
"""01（取引価格情報）併用の可否を判定する LOO 精度比較スクリプト

問い: 集計の土台を「02（成約価格情報）のみ」から「01+02合算
（ソース区分つき・厳密キー重複除外済み）」に変えると、地区×築年帯の
推定精度は悪化しないか。

設計:
- 土台データは build-agg.py の load_records_for("0102")（札幌10区・
  中古マンション等の有効レコード、ソース区分つき）
- 評価対象は 02 のレコードに固定する（両系統に共通する実成約であり、
  「02の取引を推定する精度が合算で悪化しないか」が採用判定の問い
  そのものになるため）
- プールは2系統: P02 = 02のみ / P0102 = 01+02合算（重複除外済み）
- 粒度は A（地区×築年帯）のみ。期間窓は L0（直近2年）と L1（直近5年）
- 推定は accuracy-age-pooling.py の evaluate_pool（LOO・中央値・
  プール残り n>=3 で推定可能）を流用する
- 判定ルール（レポートに明記）: 両窓とも
    MAE（絶対誤差の中央値）_0102 <= MAE_02 + 0.5pt
    かつ |バイアス_0102| <= |バイアス_02| + 1.0pt
    かつ 薄い4区（北・南・手稲・清田）の区別 MAE の悪化が 2pt 以内
  を満たせば合算を本採用とする。満たさなければ 02 のみを本採用とする

使い方:
  python3 accuracy-source-compare.py
出力:
  accuracy-source-compare-results.json に全集計を保存し、要約を標準出力する
"""
import importlib.util
import json
from collections import defaultdict
from pathlib import Path

BASE = Path(__file__).resolve().parent
RESULTS_PATH = BASE / "accuracy-source-compare-results.json"
THIN_WARDS = ["01102", "01106", "01109", "01110"]  # 北・南・手稲・清田


def _load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, BASE / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


build_agg = _load_module("build_agg", "build-agg.py")
acc = _load_module("accuracy_age_pooling", "accuracy-age-pooling.py")
evaluate_pool = acc.evaluate_pool
metrics = acc.metrics
KEY_A = acc.KEYS["A_district_band"]
WARDS = build_agg.WARDS


def cell_coverage(records):
    """(地区, 築年帯) セルで n>=3 の数と、推定可能な地区数を返す。"""
    cells = defaultdict(int)
    for r in records:
        cells[(r["city"], r["district"], r["band"])] += 1
    ok = [k for k, n in cells.items() if n >= 3]
    districts_ok = {(c, d) for c, d, _b in ok}
    return {"cells_n3": len(ok), "cells_total_nonempty": len(cells),
            "districts_with_cell_n3": len(districts_ok)}


def compare_window(records, win_lo, label):
    pool02 = [r for r in records if r["source"] == "02" and r["qidx"] >= win_lo]
    pool0102 = [r for r in records if r["qidx"] >= win_lo]
    eval_recs = pool02  # 評価対象は 02 レコードに固定
    e02 = evaluate_pool(eval_recs, pool02, KEY_A)
    e0102 = evaluate_pool(eval_recs, pool0102, KEY_A)

    def summ(errs):
        m = metrics(list(errs.values()))
        m["coverage_pct"] = round(100.0 * len(errs) / len(eval_recs), 1) if eval_recs else 0.0
        return m

    # 両プールとも推定できたレコードだけのペア比較（推定値そのものの質）
    common = [u for u in e02 if u in e0102]
    by_uid = {r["uid"]: r for r in eval_recs}
    paired = {
        "n": len(common),
        "mae_02": metrics([e02[u] for u in common]).get("mae_median_pct"),
        "mae_0102": metrics([e0102[u] for u in common]).get("mae_median_pct"),
        "bias_02": metrics([e02[u] for u in common]).get("bias_median_pct"),
        "bias_0102": metrics([e0102[u] for u in common]).get("bias_median_pct"),
    }
    # 合算で新たに推定可能になったレコードでの精度
    gained = [u for u in e0102 if u not in e02]
    gained_m = metrics([e0102[u] for u in gained])

    # 区別 MAE（悪化の局所化チェック）
    by_ward = {}
    for city, name in WARDS.items():
        w_eval = [r for r in eval_recs if r["city"] == city]
        w02 = [e02[r["uid"]] for r in w_eval if r["uid"] in e02]
        w0102 = [e0102[r["uid"]] for r in w_eval if r["uid"] in e0102]
        by_ward[name] = {
            "eval_records": len(w_eval),
            "mae_02": metrics(w02).get("mae_median_pct"),
            "mae_0102": metrics(w0102).get("mae_median_pct"),
            "coverage_02_pct": round(100.0 * len(w02) / len(w_eval), 1) if w_eval else 0.0,
            "coverage_0102_pct": round(100.0 * len(w0102) / len(w_eval), 1) if w_eval else 0.0,
        }

    return {
        "window": label,
        "eval_records_02": len(eval_recs),
        "pool_sizes": {"P02": len(pool02), "P0102": len(pool0102)},
        "P02": summ(e02),
        "P0102": summ(e0102),
        "paired_common": paired,
        "gained_records": {"n": len(gained), **gained_m},
        "by_ward": by_ward,
        "cell_coverage": {"P02": cell_coverage(pool02), "P0102": cell_coverage(pool0102)},
    }


def main():
    records, info = build_agg.load_records_for("0102")
    for uid, r in enumerate(records):
        r["uid"] = uid
    ref_qidx = max(r["qidx"] for r in records)
    win_l0 = ref_qidx - 7
    win_l1 = ref_qidx - 19

    res_l0 = compare_window(records, win_l0, "L0_2yr")
    res_l1 = compare_window(records, win_l1, "L1_5yr")

    # 判定ルール
    checks = []
    for res in (res_l0, res_l1):
        mae02 = res["P02"]["mae_median_pct"]
        mae0102 = res["P0102"]["mae_median_pct"]
        b02 = abs(res["P02"]["bias_median_pct"])
        b0102 = abs(res["P0102"]["bias_median_pct"])
        checks.append({
            "window": res["window"],
            "mae_ok": mae0102 <= mae02 + 0.5,
            "bias_ok": b0102 <= b02 + 1.0,
            "mae_02": mae02, "mae_0102": mae0102,
            "bias_02": res["P02"]["bias_median_pct"],
            "bias_0102": res["P0102"]["bias_median_pct"],
        })
    thin_ward_checks = []
    for res in (res_l0, res_l1):
        for city in THIN_WARDS:
            name = WARDS[city]
            w = res["by_ward"][name]
            if w["mae_02"] is not None and w["mae_0102"] is not None:
                thin_ward_checks.append({
                    "window": res["window"], "ward": name,
                    "mae_02": w["mae_02"], "mae_0102": w["mae_0102"],
                    "ok": w["mae_0102"] <= w["mae_02"] + 2.0,
                })
    adopt = (all(c["mae_ok"] and c["bias_ok"] for c in checks)
             and all(t["ok"] for t in thin_ward_checks))

    results = {
        "meta": {
            "generated_by": "data/accuracy-source-compare.py",
            "question": "01+02合算は 02のみより悪化しないか（粒度A・LOO・評価対象は02レコード）",
            "decision_rule": "両窓で MAE_0102 <= MAE_02 + 0.5pt かつ |bias_0102| <= |bias_02| + 1.0pt、"
                             "かつ薄い4区の区別MAE悪化が 2pt 以内なら合算を本採用",
            "source_info": {k: v for k, v in info.items() if k != "tally"},
            "tally": info["tally"],
            "records_total_combined": len(records),
            "records_02": sum(1 for r in records if r["source"] == "02"),
            "records_01_kept": sum(1 for r in records if r["source"] == "01"),
        },
        "L0_2yr": res_l0,
        "L1_5yr": res_l1,
        "checks": checks,
        "thin_ward_checks": thin_ward_checks,
        "decision": "ADOPT_0102" if adopt else "KEEP_02_ONLY",
    }
    RESULTS_PATH.write_text(json.dumps(results, ensure_ascii=False, indent=1),
                            encoding="utf-8")

    for res in (res_l0, res_l1):
        print(f"\n=== {res['window']}（評価対象 02レコード {res['eval_records_02']} 件） ===")
        print(f"プール件数: P02={res['pool_sizes']['P02']} / P0102={res['pool_sizes']['P0102']}")
        for k in ("P02", "P0102"):
            m = res[k]
            print(f"{k}: 推定n={m['n']} cov={m['coverage_pct']}% bias={m['bias_median_pct']}% "
                  f"MAE={m['mae_median_pct']}% ±15={m['within15_pct']}% ±20={m['within20_pct']}%")
        p = res["paired_common"]
        print(f"ペア比較（両方推定可 {p['n']} 件）: MAE 02={p['mae_02']}% -> 0102={p['mae_0102']}% / "
              f"bias 02={p['bias_02']}% -> 0102={p['bias_0102']}%")
        g = res["gained_records"]
        print(f"合算で新規に推定可能: {g['n']} 件（そのMAE={g.get('mae_median_pct')}%, bias={g.get('bias_median_pct')}%）")
        print(f"セルカバレッジ: P02={res['cell_coverage']['P02']} / P0102={res['cell_coverage']['P0102']}")
        for name, w in res["by_ward"].items():
            print(f"  {name}: MAE 02={w['mae_02']}% -> 0102={w['mae_0102']}% / "
                  f"cov {w['coverage_02_pct']}% -> {w['coverage_0102_pct']}%")
    print("\n=== 判定 ===")
    for c in checks:
        print(f"{c['window']}: MAE {c['mae_02']} -> {c['mae_0102']} (ok={c['mae_ok']}), "
              f"bias {c['bias_02']} -> {c['bias_0102']} (ok={c['bias_ok']})")
    for t in thin_ward_checks:
        print(f"薄い区 {t['window']} {t['ward']}: MAE {t['mae_02']} -> {t['mae_0102']} (ok={t['ok']})")
    print("DECISION:", results["decision"])


if __name__ == "__main__":
    main()
