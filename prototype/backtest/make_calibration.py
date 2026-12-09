#!/usr/bin/env python3
# 実績（第1〜3弾）の項目別費用から中央値・四分位を出し、較正後プロファイル候補を作る
import json, os, statistics

HERE = os.path.dirname(os.path.abspath(__file__))
cases = json.load(open(os.path.join(HERE, "cases.json"), encoding="utf-8"))

MAP = {
    "transferRegistration": lambda l: "登記" in l,
    "acquisitionTax": lambda l: l == "不動産取得税",
    "mortgageCancellation": lambda l: "抹消" in l,
    "consumptionTax": lambda l: l == "消費税",
    "stampDuty": lambda l: "印紙" in l,
    "propertyTax": lambda l: l == "固定資産税",
    "managementAndRepair": lambda l: "管理費修繕" in l,
    "leftoverRemoval": lambda l: "残置" in l,
    "moving": lambda l: "引越" in l,
    "survey": lambda l: "測量" in l,
    "purchaseBrokerage": lambda l: l == "仲介手数料（仕入時）",
}

def item_sum(c, pred):
    return sum(v for l, v in c["items"].items() if pred(l))

def stats(vals):
    vals = sorted(vals)
    n = len(vals)
    def q(p):
        i = (n - 1) * p
        lo, hi = int(i), min(int(i) + 1, n - 1)
        return vals[lo] + (vals[hi] - vals[lo]) * (i - lo)
    return {"n": n, "median": statistics.median(vals), "q1": q(0.25), "q3": q(0.75),
            "min": vals[0], "max": vals[-1], "nonzero": sum(1 for v in vals if v > 0)}

ms = [c for c in cases if c["batch"] <= 3 and c["type_raw"] == "MS"]
house = [c for c in cases if c["batch"] <= 3 and c["type_raw"] == "戸建"]
ms_house = ms + house

report = {"mansion": {}, "house": {}, "ms_house_otherRest": stats([c["otherRest"] for c in ms_house]),
          "mansion_otherRest": stats([c["otherRest"] for c in ms])}
for key, pred in MAP.items():
    report["mansion"][key] = stats([item_sum(c, pred) for c in ms])
    report["house"][key] = stats([item_sum(c, pred) for c in house])

def r1000(x):
    return int(round(x / 1000.0)) * 1000

# 較正後プロファイル候補: MS の中央値を代表値、q1/q3 を幅とする（戸建は n=2 のため MS と共通プールも併記）
items = {}
for key in MAP:
    s = report["mansion"][key]
    items[key] = {"representative": r1000(s["median"]), "min": r1000(s["q1"]), "max": r1000(s["q3"])}
items["mortgageCancellation"] = {"representative": 35000, "min": 35000, "max": 35000}  # 全件定額で確定済み
items["purchaseBrokerageEnabled"] = False  # 中央値0・発生は例外（直接買取が原則）のため OFF 維持

json.dump({"itemStats": report, "calibratedItems": items},
          open(os.path.join(HERE, "calibration.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
print(json.dumps({"mansion_otherRest": report["mansion_otherRest"],
                  "ms_house_otherRest": report["ms_house_otherRest"],
                  "calibratedItems": items}, ensure_ascii=False, indent=1))
