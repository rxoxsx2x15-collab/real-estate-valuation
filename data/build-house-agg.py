#!/usr/bin/env python3
"""査定ツール用 集計データ構築スクリプト（戸建て特化）

国交省・不動産情報ライブラリAPI（XIT001）の実データから、戸建て版の
査定エンジンが参照する集計データを構築し、house-agg.json を出力する。
マンション版（build-agg.py）の戸建て版であり、集計方法・フォールバック
レイヤーの設計はマンション版と揃える。

対象データ（いずれも data/raw/ に取得済み。取得は build-agg.py の
fetch_raw が 01・02 両区分を区×年で保存したものを使う）:
  - 戸建て本体: 成約価格情報（02）の「宅地(土地と建物)」（札幌市10区）
    ※ 01（取引価格情報）の併用は v1.20 で不採用が確定しているため、
      戸建て本体の集計にも 01 の「宅地(土地と建物)」は使わない
  - 解体分岐の土地価格: 取引価格情報（01）の「宅地(土地)」（土地のみ取引）
    ※ 02 には「宅地(土地)」区分のレコードが存在しない（札幌10区で0件）
      ため、土地価格の土台は 01 に限られる（仕様 §3.1・v1.20 の想定どおり）

単価のベース（重要）:
  戸建ての単価は「TradePrice ÷ 土地面積（Area）」= 土地1㎡あたり価格とする。
  理由:
  1. XIT001 の「面積（Area）」フィールドは、宅地(土地と建物) では土地面積を
     指す。建物の延床面積は別フィールド TotalFloorArea に入る（02 の戸建て
     全件に値あり。実データでも両者は異なる分布で、中央区2025年分では
     Area 中央値 157.5㎡ / TotalFloorArea 中央値 135.0㎡、Area ≧
     TotalFloorArea が全体の約88%）
  2. 仕様 §3.2（戸建て版）の計算構造が「土地単価 × 土地面積 ＋ 建物価値」
     であり、その検証・微調整に使う取引事例の単価も土地面積ベースで
     整合する
  3. 建物面積ベース（TradePrice ÷ TotalFloorArea）は土地の広さを価格に
     反映できず、地区間比較にも土地面積への乗算にも使えない
  ただしこの単価は「土地＋建物込みの、土地㎡あたり価格」であって純粋な
  土地価格ではない。築年帯で層別することで建物価値の減価を単価側に
  織り込む（古い帯ほど純土地価格に近づく）。純粋な土地価格は下記の
  土地のみ集計（LAND*）が担い、解体分岐（仕様 §3.6: 昭和55年未満は
  解体前提で再販想定は土地価格）はそちらを使う。

フォールバックレイヤー（マンション版の確定形 §3.5 に対応）:
  戸建て本体:
    S1   = 第1段: 地区×築年帯・直近2年
    S2   = 第2段: 地区×築年帯・5年＋時点修正（5年データを使うのはこの段だけ）
    S3   = 第3段: 区×築年帯・直近2年（薄い地区には使わない）
    POOL = 第4段: 地区プール・直近2年（スプレッド小の地区のみ）
           ＋ districtMeta（n2y / thin / spreadPct / poolable / nDemolition）
    W5   = 地区未入力時の予備段: 区×築年帯・5年＋時点修正
    WP   = 地区未入力時の最終段: 区プール・直近2年
  土地（解体分岐用）:
    LAND1 = 地区・直近2年（本線）
    LAND2 = 地区・5年＋時点修正
    LAND3 = 区・直近2年
    LANDW5 = 区・5年＋時点修正
    LANDWP = 区プール・直近2年
    ＋ landDistrictMeta（n2y / n5y / nAdjustmentZone）
  時点修正の指数は系統ごとに自系統のレコードから作る（戸建て本体は
  戸建て単価の市全体四半期中央値、土地は土地単価の市全体四半期中央値。
  いずれも3四半期移動平均で平滑化し、最新四半期水準に割り戻す）。

市街化調整区域の扱い:
  土地のみ取引には CityPlanning に「市街化調整区域」を含むレコードが
  ある（札幌10区で377件）。調整区域は査定の対象外（仕様 §3.5）であり、
  その価格水準を通常の土地価格に混ぜないため、土地集計の価格統計からは
  除外し、件数のみ landDistrictMeta.nAdjustmentZone とカバレッジに残す。
  戸建て本体（02）には調整区域を示す値が現れない（マンション版の調査と
  同様）ため、地区単位の対象外リスト整備は別途必要（レポート参照）。

集計方法は仕様 §3.3 の「常時中央値＋四分位範囲」。n<3 のセルも件数把握の
ため収録し、価格表示可否（n>=3）はエンジン側で判定する。

使い方:
  python3 build-house-agg.py   # raw/ の既存データから集計して出力
"""
import json
import re
from pathlib import Path

BASE = Path(__file__).resolve().parent
RAW_DIR = BASE / "raw"
OUT_PATH = BASE / "house-agg.json"
COVERAGE_PATH = BASE / "coverage-stats-house.json"
DATA_JS_PATH = BASE.parent / "prototype" / "house-data.js"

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
HOUSE_TYPE = "宅地(土地と建物)"
LAND_TYPE = "宅地(土地)"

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
# 解体分岐の閾値（仕様 §3.6・§4: 昭和55年未満 = 建築年1979年以前）
DEMOLITION_BUILT_MAX = 1979

POOL_SPREAD_MAX_PCT = 100.0   # マンション版と同値（精度調査の実装値）
THIN_DISTRICT_MAX_N2Y = 3     # 薄い地区の定義（直近2年の地区総件数 < 3）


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


def quarterly_index(records):
    """四半期ごとの市全体㎡単価中央値と、その3四半期移動平均（平滑化）。"""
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


def load_house_records():
    """02（成約価格情報）の「宅地(土地と建物)」有効レコード（札幌10区）。
    単価は TradePrice ÷ 土地面積（Area）。"""
    records = []
    tally = {"total_contract": 0, "house": 0, "skipped_invalid": 0,
             "no_structure": 0, "structures": {}}
    for path in sorted(RAW_DIR.glob("xit001_02_*.json")):
        city = path.stem.split("_")[2]
        if city not in WARDS:
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        for rec in payload.get("data", []):
            tally["total_contract"] += 1
            if rec.get("Type") != HOUSE_TYPE:
                continue
            tally["house"] += 1
            structure = (rec.get("Structure") or "").strip()
            if structure:
                tally["structures"][structure] = tally["structures"].get(structure, 0) + 1
            else:
                tally["no_structure"] += 1
            price = parse_int(rec.get("TradePrice"))
            land_area = parse_float(rec.get("Area"))
            built = parse_int(rec.get("BuildingYear"))
            qidx = period_to_qidx(rec.get("Period"))
            district = (rec.get("DistrictName") or "").strip()
            if (not price or not land_area or land_area <= 0 or built is None
                    or qidx is None or not district):
                tally["skipped_invalid"] += 1
                continue
            age = (qidx // 4) - built
            if age < 0:
                age = 0
            records.append({
                "city": city,
                "district": district,
                "band": band_of(age),
                "qidx": qidx,
                "unit_price": price / land_area,
                "built": built,
                "demolition": built <= DEMOLITION_BUILT_MAX,
            })
    return records, tally


def load_land_records():
    """01（取引価格情報）の「宅地(土地)」レコード（札幌10区）。
    市街化調整区域のレコードは価格統計から分け、件数のみ数える。"""
    records = []
    adjustment = []  # (city, district) の件数把握用
    tally = {"total_land": 0, "skipped_invalid": 0, "adjustment_zone": 0}
    for path in sorted(RAW_DIR.glob("xit001_01_*.json")):
        city = path.stem.split("_")[2]
        if city not in WARDS:
            continue
        payload = json.loads(path.read_text(encoding="utf-8"))
        for rec in payload.get("data", []):
            if rec.get("Type") != LAND_TYPE:
                continue
            tally["total_land"] += 1
            district = (rec.get("DistrictName") or "").strip()
            if "市街化調整区域" in (rec.get("CityPlanning") or ""):
                tally["adjustment_zone"] += 1
                adjustment.append((city, district))
                continue
            price = parse_int(rec.get("TradePrice"))
            land_area = parse_float(rec.get("Area"))
            qidx = period_to_qidx(rec.get("Period"))
            if (not price or not land_area or land_area <= 0
                    or qidx is None or not district):
                tally["skipped_invalid"] += 1
                continue
            records.append({
                "city": city,
                "district": district,
                "qidx": qidx,
                "unit_price": price / land_area,
            })
    return records, adjustment, tally


def district_meta_for(records_by_district_5y, counts_2y, counts_5y, extra=None):
    """地区メタ（薄い地区判定・第4段プールの可否）を戸建て本体用に作る。
    スプレッドの測定条件はマンション版（精度調査の実装値）と同一。"""
    meta = {}
    for d in sorted(set(counts_2y) | set(counts_5y) | set(records_by_district_5y)):
        recs5 = records_by_district_5y.get(d, [])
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
        entry = {
            "n2y": counts_2y.get(d, 0),
            "n5y": counts_5y.get(d, 0),
            "thin": counts_2y.get(d, 0) < THIN_DISTRICT_MAX_N2Y,
            "spreadPct": spread_pct,
            "poolable": poolable,
        }
        if extra:
            entry.update(extra.get(d, {}))
        meta[d] = entry
    return meta


def aggregate_houses(records):
    ref_qidx = max(r["qidx"] for r in records)
    win2 = ref_qidx - 7
    win5 = ref_qidx - 19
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
        g_s1, g_s2, g_pool = {}, {}, {}
        g_s3, g_w5 = {}, {}
        ward_pool_vals = []
        counts_2y, counts_5y = {}, {}
        recs5_by_district = {}
        demolition_counts = {}
        for r in city_records:
            if r["demolition"]:
                demolition_counts[r["district"]] = demolition_counts.get(r["district"], 0) + 1
            if r["qidx"] >= win2:
                g_s1.setdefault((r["district"], r["band"]), []).append(r["unit_price"])
                g_s3.setdefault(r["band"], []).append(r["unit_price"])
                g_pool.setdefault(r["district"], []).append(r["unit_price"])
                ward_pool_vals.append(r["unit_price"])
                counts_2y[r["district"]] = counts_2y.get(r["district"], 0) + 1
            if r["qidx"] >= win5:
                g_s2.setdefault((r["district"], r["band"]), []).append(r["unit_price_adj"])
                g_w5.setdefault(r["band"], []).append(r["unit_price_adj"])
                counts_5y[r["district"]] = counts_5y.get(r["district"], 0) + 1
                recs5_by_district.setdefault(r["district"], []).append(r)
        meta_extra = {d: {"nDemolition": demolition_counts.get(d, 0)}
                      for d in districts_all}
        district_meta = district_meta_for(recs5_by_district, counts_2y, counts_5y, meta_extra)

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
        coverage[city] = {
            "name": name,
            "records_all": len(city_records),
            "records_2y": sum(counts_2y.values()),
            "records_5y": sum(counts_5y.values()),
            "districts_total": len(districts_all),
            "districts_s1_ok": len({d for (d, _b), v in g_s1.items() if len(v) >= 3}),
            "cells_total": len(districts_all) * len(BANDS),
            "cells_s1_ok": sum(1 for v in g_s1.values() if len(v) >= 3),
            "cells_s2_ok": sum(1 for v in g_s2.values() if len(v) >= 3),
            "s3_bands_ok": sum(1 for v in g_s3.values() if len(v) >= 3),
            "thin_districts": sum(1 for m in district_meta.values() if m["thin"]),
            "pool_districts_ok": sum(
                1 for d, m in district_meta.items()
                if m["poolable"] and g_pool.get(d) and len(g_pool[d]) >= 3),
            "demolition_records": sum(demolition_counts.values()),
            "district_counts_2y": counts_2y,
            "district_counts_5y": counts_5y,
        }
    time_index = [
        {
            "quarter": qidx_to_label(q),
            "n": sum(1 for r in records if r["qidx"] == q),
            "median_unit_price_yen": round(idx_raw[q]),
            "smoothed_yen": round(idx_sm[q]),
            "index_latest_100": round(idx_sm[q] / ref_idx * 100, 1),
        } for q in quarters
    ]
    return wards_out, coverage, time_index, ref_qidx, win2, win5


def aggregate_land(records, adjustment):
    ref_qidx = max(r["qidx"] for r in records)
    win2 = ref_qidx - 7
    win5 = ref_qidx - 19
    idx_raw, idx_sm, quarters = quarterly_index(records)
    ref_idx = idx_sm[ref_qidx]
    for r in records:
        r["unit_price_adj"] = r["unit_price"] * ref_idx / idx_sm[r["qidx"]]

    adj_by_district = {}
    for city, district in adjustment:
        adj_by_district.setdefault(city, {})
        adj_by_district[city][district] = adj_by_district[city].get(district, 0) + 1

    wards_out = {}
    coverage = {}
    for city, name in WARDS.items():
        city_records = [r for r in records if r["city"] == city]
        districts_all = sorted({r["district"] for r in city_records}
                                | set(adj_by_district.get(city, {})))
        g1, g2, g3, gw5 = {}, {}, {}, {}
        ward_pool_vals = []
        counts_2y, counts_5y = {}, {}
        for r in city_records:
            if r["qidx"] >= win2:
                g1.setdefault(r["district"], []).append(r["unit_price"])
                g3.setdefault("all", []).append(r["unit_price"])
                ward_pool_vals.append(r["unit_price"])
                counts_2y[r["district"]] = counts_2y.get(r["district"], 0) + 1
            if r["qidx"] >= win5:
                g2.setdefault(r["district"], []).append(r["unit_price_adj"])
                gw5.setdefault("all", []).append(r["unit_price_adj"])
                counts_5y[r["district"]] = counts_5y.get(r["district"], 0) + 1
        land_meta = {}
        for d in districts_all:
            land_meta[d] = {
                "n2y": counts_2y.get(d, 0),
                "n5y": counts_5y.get(d, 0),
                "nAdjustmentZone": adj_by_district.get(city, {}).get(d, 0),
            }
        wards_out[city] = {
            "name": name,
            "LAND1": {d: stats(v) for d, v in sorted(g1.items())},
            "LAND2": {d: stats(v) for d, v in sorted(g2.items())},
            "LAND3": stats(g3["all"]) if g3.get("all") else None,
            "LANDW5": stats(gw5["all"]) if gw5.get("all") else None,
            "LANDWP": stats(ward_pool_vals) if ward_pool_vals else None,
            "landDistrictMeta": land_meta,
        }
        coverage[city] = {
            "name": name,
            "land_records_all": len(city_records),
            "land_records_2y": sum(counts_2y.values()),
            "land_records_5y": sum(counts_5y.values()),
            "land_districts_total": len(districts_all),
            "land_districts_land1_ok": sum(1 for v in g1.values() if len(v) >= 3),
            "land_districts_land2_ok": sum(1 for v in g2.values() if len(v) >= 3),
            "land_ward_median_2y": (stats(ward_pool_vals)["median"]
                                    if ward_pool_vals else None),
            "adjustment_zone_records": sum(adj_by_district.get(city, {}).values()),
            "districts_with_adjustment": len(adj_by_district.get(city, {})),
            "district_counts_2y": counts_2y,
        }
    time_index = [
        {
            "quarter": qidx_to_label(q),
            "n": sum(1 for r in records if r["qidx"] == q),
            "median_unit_price_yen": round(idx_raw[q]),
            "smoothed_yen": round(idx_sm[q]),
            "index_latest_100": round(idx_sm[q] / ref_idx * 100, 1),
        } for q in quarters
    ]
    return wards_out, coverage, time_index, ref_qidx, win2, win5


def main():
    house_records, house_tally = load_house_records()
    land_records, adjustment, land_tally = load_land_records()
    if not house_records or not land_records:
        raise SystemExit("no valid records")

    house_wards, house_cov, house_idx, href, hwin2, hwin5 = aggregate_houses(house_records)
    land_wards, land_cov, land_idx, lref, lwin2, lwin5 = aggregate_land(land_records, adjustment)

    meta = {
        "generated_by": "data/build-house-agg.py",
        "source": "国土交通省 不動産情報ライブラリ API (XIT001)",
        "source_note": "出典: 国土交通省「不動産情報ライブラリ」",
        "house_source_detail": "成約価格情報（02）の「宅地(土地と建物)」のみ。"
        "01 の戸建て併用は v1.20 の不採用判断に従い使わない",
        "land_source_detail": "取引価格情報（01）の「宅地(土地)」（土地のみ取引）。"
        "02 には同区分のレコードが存在しない（札幌10区で0件）ため土地価格は 01 が唯一の土台。"
        "市街化調整区域のレコードは価格統計から除外し件数のみ保持",
        "unit_price_basis": "戸建て本体・土地とも TradePrice ÷ 土地面積（Area）= 円/㎡（土地）。"
        "XIT001 の Area は宅地では土地面積を指し、延床面積は TotalFloorArea に別途入る。"
        "戸建て本体の単価は「土地＋建物込みの土地㎡あたり価格」であり純粋な土地価格ではない"
        "（純土地価格は land セクションが担う）",
        "target_types": {"house": HOUSE_TYPE, "land": LAND_TYPE},
        "reference_period": qidx_to_label(href),
        "windows": {
            "recent2y": f"{qidx_to_label(hwin2)}〜{qidx_to_label(href)}",
            "recent5y": f"{qidx_to_label(hwin5)}〜{qidx_to_label(href)}",
        },
        "stages": {
            "S1": "第1段: 地区×築年帯・直近2年（生の単価）",
            "S2": "第2段: 地区×築年帯・直近5年＋時点修正（5年データを使うのはこの段だけ）",
            "S3": "第3段: 区×築年帯・直近2年（薄い地区＝直近2年の地区総件数<3 には使わない）",
            "POOL": "第4段: 地区プール・直近2年（districtMeta.poolable の地区のみ、築年の両端の帯は除外）",
            "W5": "地区未入力時の区全体統計の予備段: 区×築年帯・直近5年＋時点修正",
            "WP": "地区未入力時の区全体統計の最終段: 区プール・直近2年",
            "LAND1": "解体分岐の土地価格・本線: 地区・直近2年",
            "LAND2": "解体分岐の土地価格: 地区・5年＋時点修正",
            "LAND3": "解体分岐の土地価格: 区・直近2年",
            "LANDW5": "解体分岐の土地価格: 区・5年＋時点修正",
            "LANDWP": "解体分岐の土地価格: 区プール・直近2年",
        },
        "demolition_rule": f"解体分岐は建築年 {DEMOLITION_BUILT_MAX} 年以前（昭和55年未満）の戸建て。"
        "再販想定は建物価格ではなく土地価格で置くため、エンジンは house ではなく land の"
        "レイヤーを使う（仕様 §3.6）",
        "bands": BAND_LABELS,
        "unit": "円/㎡（土地面積ベース。TradePrice ÷ Area の自前計算。単価フィールドが空のため）",
        "method": "常時中央値、レンジは四分位範囲（Q1〜Q3）。n<3 のセルも件数把握のため収録しており、"
        "価格表示可否はエンジン側で n>=3 を判定する",
        "pool_rule": f"第4段は地区内スプレッド（直近5年・帯別中央値の最大−最小 ÷ プール中央値）が "
        f"{POOL_SPREAD_MAX_PCT:.0f}% 以下の地区のみ。スプレッドが測れない地区は不可",
        "house_time_index": house_idx,
        "land_time_index": land_idx,
        "valid_records": {
            "house": len(house_records),
            "land": len(land_records),
            "land_adjustment_zone_excluded": land_tally["adjustment_zone"],
        },
        "tallies": {"house": house_tally, "land": land_tally},
    }
    city_index = {f"札幌市{name}": code for code, name in WARDS.items()}
    agg = {"meta": meta, "cityIndex": city_index, "wards": house_wards, "land": land_wards}
    OUT_PATH.write_text(json.dumps(agg, ensure_ascii=False, indent=1), encoding="utf-8")
    # プロトタイプ用に同じ内容を JS として書き出す（build-agg.py の mansion-data.js と同じ方式。
    # 静的プロトタイプのため集計DBをファイル同梱する。本番では §6.4 のサーバAPI fetch に置き換える）
    js = (
        "/* house-data.js — build-house-agg.py が house-agg.json から生成する集計データ（自動生成・手編集禁止）\n"
        " * 正: data/house-agg.json / data/build-house-agg.py（仕様 v1.22 §3.5・§6.4） */\n"
        "(function (root) {\n  \"use strict\";\n  var HOUSE_AGG = "
        + json.dumps(agg, ensure_ascii=False)
        + ";\n  if (typeof module !== \"undefined\" && module.exports) module.exports = HOUSE_AGG;\n"
        + "  root.HOUSE_AGG = HOUSE_AGG;\n})(typeof globalThis !== \"undefined\" ? globalThis : this);\n"
    )
    DATA_JS_PATH.write_text(js, encoding="utf-8")
    COVERAGE_PATH.write_text(
        json.dumps({"house": house_cov, "land": land_cov}, ensure_ascii=False, indent=1),
        encoding="utf-8")
    print(json.dumps({
        "valid_records": {"house": len(house_records), "land": len(land_records),
                          "land_adjustment_excluded": land_tally["adjustment_zone"]},
        "reference_period": meta["reference_period"],
        "house": {c: {"records": v["records_all"], "districts": v["districts_total"],
                      "cells_s1_ok": v["cells_s1_ok"], "cells_s2_ok": v["cells_s2_ok"],
                      "thin": v["thin_districts"], "pool_ok": v["pool_districts_ok"],
                      "demolition": v["demolition_records"]}
                  for c, v in house_cov.items()},
        "land": {c: {"records": v["land_records_all"], "districts": v["land_districts_total"],
                     "land1_ok": v["land_districts_land1_ok"],
                     "land2_ok": v["land_districts_land2_ok"],
                     "ward_median_2y": v["land_ward_median_2y"],
                     "adjustment": v["adjustment_zone_records"]}
                 for c, v in land_cov.items()},
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
