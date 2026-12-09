#!/usr/bin/env python3
"""査定ツール用 集計データ構築スクリプト（マンション特化）

国交省・不動産情報ライブラリAPI（XIT001）から札幌市10区の中古マンション等
レコードを取得し、フォールバック確定形（仕様 v1.20 §3.5）に対応する
集計レイヤーを構築して mansion-agg.json と prototype/mansion-data.js を
出力する。

フォールバック確定形（2026-12-04 ユーザー承認）と集計レイヤーの対応:
  第1段: 地区×築年帯・直近2年                    -> レイヤー "S1"
  第2段: 地区×築年帯・5年＋時点修正              -> レイヤー "S2"
         （5年データを使うのはこの段だけ）
  第3段: 区×築年帯・直近2年（薄い地区には使わない）-> レイヤー "S3"
  第4段: 地区プール・直近2年（スプレッド小の地区のみ、
         築年の両端の帯は除外、レンジ広め）        -> レイヤー "POOL"
         ＋地区ごとのメタ情報 "districtMeta"
         （n2y / thin / spreadPct / poolable）
  第5段: 価格を出さず個別査定リンクへ（集計レイヤーなし）
  地区未入力時の区全体統計は S3 → "W5"（区×築年帯・5年＋時点修正）
  → "WP"（区プール・直近2年）の順で引く。

時点修正（§3.7）: 四半期ごとの市全体㎡単価中央値を指数とし、3四半期
移動平均で平滑化する。各レコードの単価に「最新四半期の平滑化指数 ÷
自四半期の平滑化指数」を掛けて現在水準に割り戻す。第2段（S2）と
W5 の集計にのみ適用する。

データソース: 01（取引価格情報）と 02（成約価格情報）の併用可否は
accuracy-source-compare.py の LOO 比較で判定し、採用した系統を
ADOPTED_SOURCE に記録する。合算時はソース区分つきで読み込み、
厳密キー（地区・価格・面積・建築年・四半期）で 02 と重複する
01 レコードを除外する（02 を優先）。

- 取得は登録済みヘルパー reinfolib_call.py 経由（キーはサロゲート方式で
  自動付与されるため、本スクリプトはキー値を一切扱わない）
- 生データは data/raw/ に city-year 単位で保存し、既存ファイルがあれば
  再取得しない（--force で強制再取得）
- 集計方法は仕様 §3.3 の「常時中央値＋四分位範囲」に従う

使い方:
  python3 build-agg.py            # 未取得分を取得して集計
  python3 build-agg.py --force    # 全て再取得して集計
  python3 build-agg.py --no-fetch # 既存の生データだけで集計
"""
import json
import re
import subprocess
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
RAW_DIR = BASE / "raw"
OUT_PATH = BASE / "mansion-agg.json"
COVERAGE_PATH = BASE / "coverage-stats.json"
DATA_JS_PATH = BASE.parent / "prototype" / "mansion-data.js"
HELPER = Path.home() / "workspace/custom-connectors/custom.mlit-reinfolib/bin/reinfolib_call.py"

WARDS = {
    "01101": "中央区",
    "01102": "北区",
    "01103": "東区",
    "01104": "白石区",
    "01105": "豊平区",
    "01106": "南区",
    "01107": "西区",
    "01108": "厚別区",
    "01109": "手稲区",
    "01110": "清田区",
}
YEARS = [2021, 2022, 2023, 2024, 2025, 2026]
TARGET_TYPE = "中古マンション等"

# 採用データ系統（accuracy-source-compare.py の LOO 比較で判定した。
# "02" = 成約価格情報のみ / "0102" = 01+02合算（重複除外済み））
# 判定結果（2026-12-04）: 合算は MAE・カバレッジを改善したが、02レコードに
# 対する推定に +2.7〜+3.7% の過大評価バイアスが新たに生じ、清田区の
# L0 MAE も悪化したため「悪化しない」とは確認できず、02 のみを本採用とした。
# 詳細: research/source-01-adoption-2026-12-04.md
ADOPTED_SOURCE = "02"

# 築年帯（仕様の帯別方式 §3.4 に整合する帯。帯内は線形補正しない）
BANDS = [
    ("0-5", 0, 5),
    ("6-10", 6, 10),
    ("11-15", 11, 15),
    ("16-20", 16, 20),
    ("21-30", 21, 30),
    ("31+", 31, 10**9),
]
BAND_LABELS = {
    "0-5": "〜5年",
    "6-10": "6〜10年",
    "11-15": "11〜15年",
    "16-20": "16〜20年",
    "21-30": "21〜30年",
    "31+": "31年〜",
}

# 第4段（地区プール）の可否判定: 地区内スプレッド（築年帯別中央値の
# 最大−最小 ÷ プール中央値）がこの値（%）を超える地区では使わない
# （accuracy-age-pooling-2026-12-04.md §6・§8 の実装値）
POOL_SPREAD_MAX_PCT = 100.0
# 薄い地区の定義: 直近2年の地区総件数（全築年帯合計）がこの値未満
# （accuracy-age-pooling-2026-12-04.md の定義）
THIN_DISTRICT_MAX_N2Y = 3


def fetch_raw(force=False):
    """区×年ごとに XIT001（01・02 両区分）を取得し raw/ に保存する。"""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for source in ("01", "02"):
        for city in WARDS:
            for year in YEARS:
                path = RAW_DIR / f"xit001_{source}_{city}_{year}.json"
                if path.exists() and not force:
                    continue
                params = json.dumps(
                    {"year": str(year), "city": city, "priceClassification": source}
                )
                proc = subprocess.run(
                    [sys.executable, str(HELPER), "price", "--params", params],
                    capture_output=True,
                    text=True,
                )
                if proc.returncode != 0:
                    # HTTP 404 = 該当データなし。空として保存し、処理は継続する
                    if "HTTP 404" in proc.stderr:
                        path.write_text(
                            json.dumps({"status": "NO_DATA", "data": []}),
                            encoding="utf-8",
                        )
                        print(f"no data: {source} {city} {year}", file=sys.stderr)
                        continue
                    print(f"fetch failed: {source} {city} {year}: {proc.stderr.strip()}",
                          file=sys.stderr)
                    raise SystemExit(1)
                path.write_text(proc.stdout, encoding="utf-8")
                print(f"fetched: {source} {city} {year}", file=sys.stderr)


def parse_int(value):
    if value is None:
        return None
    m = re.search(r"\d+", str(value).replace(",", ""))
    return int(m.group()) if m else None


def parse_float(value):
    if value is None:
        return None
    m = re.search(r"\d+(?:\.\d+)?", str(value).replace(",", ""))
    return float(m.group()) if m else None


def period_to_qidx(period):
    """'2025年第2四半期' -> 通し四半期インデックス (year*4 + quarter-1)"""
    if not period:
        return None
    m = re.search(r"(\d{4})年第([1-4])四半期", str(period))
    if not m:
        return None
    return int(m.group(1)) * 4 + (int(m.group(2)) - 1)


def qidx_to_label(qidx):
    return f"{qidx // 4}年第{qidx % 4 + 1}四半期"


def band_of(age):
    for key, lo, hi in BANDS:
        if lo <= age <= hi:
            return key
    return None


def percentile(sorted_vals, p):
    """線形補間によるパーセンタイル（numpy default 相当）"""
    n = len(sorted_vals)
    if n == 1:
        return float(sorted_vals[0])
    rank = p * (n - 1)
    lo = int(rank)
    hi = min(lo + 1, n - 1)
    frac = rank - lo
    return sorted_vals[lo] * (1 - frac) + sorted_vals[hi] * frac


def stats(unit_prices):
    vals = sorted(unit_prices)
    return {
        "n": len(vals),
        "median": round(percentile(vals, 0.5)),
        "q1": round(percentile(vals, 0.25)),
        "q3": round(percentile(vals, 0.75)),
    }


def _normalize(rec, city, source):
    """XIT001 の1レコードを集計用の形に正規化する。有効でなければ None。"""
    price = parse_int(rec.get("TradePrice"))
    area = parse_float(rec.get("Area"))
    built = parse_int(rec.get("BuildingYear"))
    qidx = period_to_qidx(rec.get("Period"))
    district = (rec.get("DistrictName") or "").strip()
    if (not price or not area or area <= 0 or built is None
            or qidx is None or not district):
        return None
    trade_year = qidx // 4
    age = trade_year - built
    if age < 0:
        age = 0  # 建築年が取引年より新しい表記ゆれは最若帯に寄せる
    return {
        "city": city,
        "district": district,
        "band": band_of(age),
        "qidx": qidx,
        "unit_price": price / area,
        "source": source,
        "price": price,
        "area": area,
        "built": built,
    }


def load_records():
    """raw/ の 02（成約価格情報）全ファイルを読み、中古マンション等の
    有効レコードを正規化する（従来互換: 近隣市のファイルも含む。
    accuracy-age-pooling.py が利用）。"""
    records = []
    tally = {"total_contract": 0, "mansion": 0, "skipped_invalid": 0}
    for path in sorted(RAW_DIR.glob("xit001_02_*.json")):
        payload = json.loads(path.read_text(encoding="utf-8"))
        for rec in payload.get("data", []):
            tally["total_contract"] += 1
            if rec.get("Type") != TARGET_TYPE:
                continue
            tally["mansion"] += 1
            # MunicipalityCode は "1101" のように先行ゼロなしで返るため、
            # 取得単位であるファイル名の区コードを正とする
            city = path.stem.split("_")[2]
            norm = _normalize(rec, city, "02")
            if norm is None:
                tally["skipped_invalid"] += 1
                continue
            records.append(norm)
    return records, tally


def load_source_records(source):
    """指定区分（"01" または "02"）の札幌10区の中古マンション等
    有効レコードを返す（ソース区分つき）。"""
    records = []
    tally = {"total": 0, "mansion": 0, "skipped_invalid": 0}
    for path in sorted(RAW_DIR.glob(f"xit001_{source}_*.json")):
        city = path.stem.split("_")[2]
        if city not in WARDS:
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        for rec in payload.get("data", []):
            tally["total"] += 1
            if rec.get("Type") != TARGET_TYPE:
                continue
            tally["mansion"] += 1
            norm = _normalize(rec, city, source)
            if norm is None:
                tally["skipped_invalid"] += 1
                continue
            records.append(norm)
    return records, tally


def dedup_key(r):
    """01 と 02 の重複判定に使う厳密キー（地区・価格・面積・建築年・四半期）。
    thin-area-data-sources-2026-12-04.md §1.4 の方式。"""
    return (r["city"], r["district"], r["price"], r["area"], r["built"], r["qidx"])


def load_records_for(mode):
    """mode = "02" | "01" | "0102" の札幌10区レコードを返す。
    "0102" は 02 を優先し、厳密キーで 02 と重複する 01 を除外する。
    戻り値: (records, info)"""
    if mode in ("01", "02"):
        records, tally = load_source_records(mode)
        return records, {"mode": mode, "tally": {mode: tally}, "duplicates_removed": 0}
    rec02, t02 = load_source_records("02")
    rec01, t01 = load_source_records("01")
    keys02 = {dedup_key(r) for r in rec02}
    kept01 = [r for r in rec01 if dedup_key(r) not in keys02]
    return rec02 + kept01, {
        "mode": "0102",
        "tally": {"02": t02, "01": t01},
        "duplicates_removed": len(rec01) - len(kept01),
        "records_01_kept": len(kept01),
    }


def quarterly_index(records):
    """四半期ごとの市全体㎡単価中央値と、その3四半期移動平均（平滑化）。
    戻り値: (raw_median dict, smoothed dict, quarters list)"""
    by_q = {}
    for r in records:
        by_q.setdefault(r["qidx"], []).append(r["unit_price"])
    quarters = sorted(by_q)
    raw = {q: percentile(sorted(by_q[q]), 0.5) for q in quarters}
    smoothed = {}
    for i, q in enumerate(quarters):
        neigh = [raw[quarters[j]] for j in range(max(0, i - 1), min(len(quarters), i + 2))]
        smoothed[q] = sum(neigh) / len(neigh)
    return raw, smoothed, quarters


def aggregate(records, source_info):
    if not records:
        raise SystemExit("no valid records")
    ref_qidx = max(r["qidx"] for r in records)
    win2 = ref_qidx - 7   # 直近2年 = 8四半期
    win5 = ref_qidx - 19  # 直近5年 = 20四半期

    # 時点修正: 平滑化指数で最新四半期水準に割り戻した単価を併記する
    idx_raw, idx_sm, quarters = quarterly_index(records)
    ref_idx = idx_sm[ref_qidx]
    for r in records:
        r["unit_price_adj"] = r["unit_price"] * ref_idx / idx_sm[r["qidx"]]

    def nest(groups):
        out = {}
        for (district, band), vals in sorted(groups.items()):
            out.setdefault(district, {})[band] = stats(vals)
        return out

    wards_out = {}
    coverage = {}
    for city, name in WARDS.items():
        city_records = [r for r in records if r["city"] == city]
        districts_all = sorted({r["district"] for r in city_records})

        g_s1, g_s2, g_s3, g_w5, g_pool = {}, {}, {}, {}, {}
        ward_pool_vals = []
        district_counts_2y = {}
        district_counts_5y = {}
        for r in city_records:
            if r["qidx"] >= win2:
                g_s1.setdefault((r["district"], r["band"]), []).append(r["unit_price"])
                g_s3.setdefault(r["band"], []).append(r["unit_price"])
                g_pool.setdefault(r["district"], []).append(r["unit_price"])
                ward_pool_vals.append(r["unit_price"])
                district_counts_2y[r["district"]] = district_counts_2y.get(r["district"], 0) + 1
            if r["qidx"] >= win5:
                g_s2.setdefault((r["district"], r["band"]), []).append(r["unit_price_adj"])
                g_w5.setdefault(r["band"], []).append(r["unit_price_adj"])
                district_counts_5y[r["district"]] = district_counts_5y.get(r["district"], 0) + 1

        # 地区メタ: 薄い地区の判定と、第4段（地区プール）の可否
        # スプレッドは直近5年の地区内データで測る
        # （accuracy-age-pooling の age_spread_analysis と同じ条件:
        #   地区 n>=10、帯別中央値は帯 n>=2、対象帯が3帯以上）
        district_meta = {}
        for d in districts_all:
            recs5 = [r for r in city_records
                     if r["district"] == d and r["qidx"] >= win5]
            n2y = district_counts_2y.get(d, 0)
            spread_pct = None
            poolable = False
            if len(recs5) >= 10:
                band_vals = {}
                for r in recs5:
                    band_vals.setdefault(r["band"], []).append(r["unit_price"])
                band_medians = [percentile(sorted(v), 0.5)
                                for v in band_vals.values() if len(v) >= 2]
                if len(band_medians) >= 3:
                    pooled = percentile(sorted(r["unit_price"] for r in recs5), 0.5)
                    spread_pct = round((max(band_medians) - min(band_medians)) / pooled * 100, 1)
                    poolable = spread_pct <= POOL_SPREAD_MAX_PCT
            district_meta[d] = {
                "n2y": n2y,
                "n5y": district_counts_5y.get(d, 0),
                "thin": n2y < THIN_DISTRICT_MAX_N2Y,
                "spreadPct": spread_pct,
                "poolable": poolable,
            }

        wards_out[city] = {
            "name": name,
            "S1": nest(g_s1),
            "S2": nest(g_s2),
            "S3": {band: stats(vals) for band, vals in sorted(g_s3.items())},
            "W5": {band: stats(vals) for band, vals in sorted(g_w5.items())},
            "WP": stats(ward_pool_vals) if ward_pool_vals else None,
            "POOL": {d: stats(vals) for d, vals in sorted(g_pool.items())},
            "districtMeta": district_meta,
        }

        cells_total = len(districts_all) * len(BANDS)
        coverage[city] = {
            "name": name,
            "records_all": len(city_records),
            "records_l0_window": sum(district_counts_2y.values()),
            "records_l1_window": sum(district_counts_5y.values()),
            "districts_total": len(districts_all),
            "districts_l0_ok": len({d for (d, _b), v in g_s1.items() if len(v) >= 3}),
            "cells_total": cells_total,
            "cells_l0_ok": sum(1 for v in g_s1.values() if len(v) >= 3),
            "cells_l1_ok": sum(1 for v in g_s2.values() if len(v) >= 3),
            "cells_s2_ok": sum(1 for v in g_s2.values() if len(v) >= 3),
            "district_counts_l0": district_counts_2y,
            "district_counts_l1": district_counts_5y,
            "l2_bands_ok": sum(1 for v in g_s3.values() if len(v) >= 3),
            "pool_districts_ok": sum(
                1 for d, m in district_meta.items()
                if m["poolable"] and g_pool.get(d) and len(g_pool[d]) >= 3),
            "thin_districts": sum(1 for m in district_meta.values() if m["thin"]),
        }

    meta = {
        "generated_by": "data/build-agg.py",
        "source": "国土交通省 不動産情報ライブラリ API (XIT001)",
        "source_note": "出典: 国土交通省「不動産情報ライブラリ」",
        "source_mode": source_info["mode"],
        "source_detail": (
            "成約価格情報（02）のみ" if source_info["mode"] == "02" else
            "取引価格情報（01）＋成約価格情報（02）の合算。厳密キー"
            "（地区・価格・面積・建築年・四半期）で重複する 01 を除外し 02 を優先"),
        "duplicates_removed": source_info.get("duplicates_removed", 0),
        "target_type": TARGET_TYPE,
        "reference_period": qidx_to_label(ref_qidx),
        "windows": {
            "recent2y": f"{qidx_to_label(win2)}〜{qidx_to_label(ref_qidx)}",
            "recent5y": f"{qidx_to_label(win5)}〜{qidx_to_label(ref_qidx)}",
        },
        "stages": {
            "S1": "第1段: 地区×築年帯・直近2年（生の単価）",
            "S2": "第2段: 地区×築年帯・直近5年＋時点修正（5年データを使うのはこの段だけ）",
            "S3": "第3段: 区×築年帯・直近2年（薄い地区＝直近2年の地区総件数<3 には使わない）",
            "POOL": "第4段: 地区プール・直近2年（districtMeta.poolable の地区のみ、築年の両端の帯は除外）",
            "W5": "地区未入力時の区全体統計の予備段: 区×築年帯・直近5年＋時点修正",
            "WP": "地区未入力時の区全体統計の最終段: 区プール・直近2年",
        },
        "time_index": [
            {
                "quarter": qidx_to_label(q),
                "n": sum(1 for r in records if r["qidx"] == q),
                "median_unit_price_yen": round(idx_raw[q]),
                "smoothed_yen": round(idx_sm[q]),
                "index_latest_100": round(idx_sm[q] / ref_idx * 100, 1),
            } for q in quarters
        ],
        "bands": BAND_LABELS,
        "unit": "円/㎡（TradePrice ÷ Area の自前計算。成約・取引とも単価フィールドが空のため）",
        "method": "常時中央値、レンジは四分位範囲（Q1〜Q3）。n<3 のセルも件数把握のため収録しており、価格表示可否はエンジン側で n>=3 を判定する",
        "pool_rule": f"第4段は地区内スプレッド（直近5年・帯別中央値の最大−最小 ÷ プール中央値）が {POOL_SPREAD_MAX_PCT:.0f}% 以下の地区のみ。スプレッドが測れない地区は不可",
    }
    city_index = {f"札幌市{name}": code for code, name in WARDS.items()}
    return {"meta": meta, "cityIndex": city_index, "wards": wards_out}, coverage


def main():
    force = "--force" in sys.argv
    if "--no-fetch" not in sys.argv:
        fetch_raw(force=force)
    records, source_info = load_records_for(ADOPTED_SOURCE)
    agg, coverage = aggregate(records, source_info)
    agg["meta"]["source_info"] = source_info
    agg["meta"]["valid_records"] = len(records)
    OUT_PATH.write_text(json.dumps(agg, ensure_ascii=False, indent=1), encoding="utf-8")
    COVERAGE_PATH.write_text(
        json.dumps(coverage, ensure_ascii=False, indent=1), encoding="utf-8")
    # プロトタイプ用に同じ内容を JS として書き出す（静的プロトタイプのため
    # 集計DBをファイル同梱する。本番では §6.4 のサーバAPI fetch に置き換える）
    js = (
        "/* mansion-data.js — build-agg.py が mansion-agg.json から生成する集計データ（自動生成・手編集禁止）\n"
        " * 正: data/mansion-agg.json / data/build-agg.py（仕様 v1.20 §3.5・§6.4） */\n"
        "(function (root) {\n  \"use strict\";\n  var MANSION_AGG = "
        + json.dumps(agg, ensure_ascii=False)
        + ";\n  if (typeof module !== \"undefined\" && module.exports) module.exports = MANSION_AGG;\n"
        + "  root.MANSION_AGG = MANSION_AGG;\n})(typeof globalThis !== \"undefined\" ? globalThis : this);\n"
    )
    DATA_JS_PATH.write_text(js, encoding="utf-8")
    print(json.dumps({
        "source_mode": source_info["mode"],
        "duplicates_removed": source_info.get("duplicates_removed", 0),
        "valid_records": len(records),
        "reference_period": agg["meta"]["reference_period"],
        "wards": {
            c: {
                "records": v["records_all"],
                "districts": v["districts_total"],
                "cells_s1_ok": v["cells_l0_ok"],
                "cells_s2_ok": v["cells_s2_ok"],
                "thin_districts": v["thin_districts"],
                "pool_districts_ok": v["pool_districts_ok"],
            } for c, v in coverage.items()
        },
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
