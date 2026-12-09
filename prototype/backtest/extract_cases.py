#!/usr/bin/env python3
# 計算表 xlsx からバックテスト用ケースデータを抽出する（匿名化: 物件名・住所・担当者は出力しない）
import openpyxl, re, json, os, datetime

BASE = os.path.expanduser("~/workspace/user/files")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases.json")

BATCHES = {
    1: ["15__1_35.xlsx", "upload.xlsx", "109.xlsx", "305.xlsx", "2_12__5_13.xlsx"],
    2: ["upload-3b1e7690.xlsx", "301.xlsx", "upload-b1b3ef10.xlsx"],
    3: ["upload-64bfc6c4.xlsx", "upload-a2cdf036.xlsx", "upload-1bb9da5f.xlsx", "upload-1767c262.xlsx",
        "upload-ac2cd057.xlsx", "upload-66ceb668.xlsx", "upload-17379737.xlsx", "upload-d8de3bb0.xlsx",
        "upload-cc7e2adb.xlsx", "upload-5a1bf0a4.xlsx", "upload-c4d73cc0.xlsx", "upload-303e78b6.xlsx",
        "upload-503503ec.xlsx", "upload-ea45ae9d.xlsx"],
    4: ["upload-56ce89cf.xlsx", "503.xlsx", "APT.xlsx", "3_1302.xlsx", "upload-5cda3098.xlsx",
        "upload-384d2cf7.xlsx", "A_410.xlsx", "upload-fb85c97a.xlsx", "upload-f5985fd3.xlsx",
        "upload-193272b4.xlsx", "upload-6306a6f1.xlsx", "1_12__10_27.xlsx", "5_1__7_14.xlsx",
        "upload-14ffdcdc.xlsx", "8_10__3_21.xlsx", "upload-87cde3a9.xlsx", "B_301.xlsx",
        "upload-3b9deca0.xlsx", "5_2__11_27.xlsx", "10_5__1_25.xlsx", "upload-295cd6c0.xlsx", "B_402.xlsx"],
}

CONSTRUCTION_KEYS = ["リフォーム", "解体", "工事"]  # R（工事系）の切り分け

def num(v):
    return float(v) if isinstance(v, (int, float)) else None

def extract(fn):
    path = os.path.join(BASE, fn)
    wbv = openpyxl.load_workbook(path, data_only=True)
    wbf = openpyxl.load_workbook(path, data_only=False)
    ws = wsf = None
    for name in wbv.sheetnames:
        cand = wbv[name]
        for row in cand.iter_rows(min_col=3, max_col=3, max_row=40):
            for c in row:
                if c.value == "仕入売買代金":
                    ws, wsf = cand, wbf[name]
                    break
            if ws is not None:
                break
        if ws is not None:
            break
    if ws is None:
        raise RuntimeError(f"{fn}: 仕入売買代金 row not found")

    ptype = ws["F4"].value
    buy_date = ws["K5"].value
    sell_date = ws["K6"].value
    days_cell = num(ws["K4"].value)

    rows = []  # (label, amount, formula)
    for r in range(1, 46):
        label = ws.cell(row=r, column=3).value
        if not isinstance(label, str):
            continue
        amt = num(ws.cell(row=r, column=6).value)
        if amt is None:
            amt = num(ws.cell(row=r, column=7).value)
        formula = wsf.cell(row=r, column=6).value
        rows.append({"row": r, "label": label.strip(), "amount": amt,
                     "formula": formula if isinstance(formula, str) else None})

    def find(label_pred):
        return [x for x in rows if label_pred(x["label"])]

    P = find(lambda l: l == "仕入売買代金")[0]["amount"]
    total_row = find(lambda l: l == "合計")[0]
    total = total_row["amount"]
    profit = find(lambda l: l == "利益")[0]["amount"]

    # S 候補: 売却金額/見込み/予定/売出/予想 のうち S - Total = Profit を満たすもの
    s_cands = [x for x in rows if x["label"].startswith("売却") and
               any(k in x["label"] for k in ["金額", "見込み", "予定", "売出", "予想"]) and x["amount"]]
    S = None; s_label = None
    for c in s_cands:
        if abs((c["amount"] - total) - profit) < 1.0:
            S, s_label = c["amount"], c["label"]
            break
    if S is None and s_cands:
        # 見込みを優先
        for pref in ["見込み", "金額", "予定"]:
            for c in s_cands:
                if pref in c["label"]:
                    S, s_label = c["amount"], c["label"]
                    break
            if S is not None:
                break

    interest_row = find(lambda l: l == "金利")[0]
    interest_val = interest_row["amount"]
    rate = days = None
    f = interest_row["formula"] or ""
    m = re.search(r"\*\s*(0\.0\d+)\s*/\s*365", f)
    if m:
        rate = float(m.group(1))
    m = re.search(r"\(\s*(\d+)\s*\)", f)
    if m:
        days = int(m.group(1))
    elif "K4" in f:
        days = int(days_cell) if days_cell else None

    fee_rows = find(lambda l: l == "仲介手数料（売却時）")
    resale_fee = fee_rows[0]["amount"] if fee_rows else None

    cost_rows = [x for x in rows if x["row"] < total_row["row"] and x["amount"] is not None
                 and x["label"] not in ("項目",)]
    R = sum(x["amount"] for x in cost_rows if any(k in x["label"] for k in CONSTRUCTION_KEYS)
            and x["label"] != "仕入売買代金")
    items = {}
    for x in cost_rows:
        items[x["label"]] = items.get(x["label"], 0) + x["amount"]
    # O_rest = 合計 - P - R - F - 金利行（BT-1/BT-2a 用の残余その他費用）
    o_rest = total - P - R - (resale_fee or 0) - interest_val
    row_sum = sum(x["amount"] for x in cost_rows)

    def dstr(d):
        return d.strftime("%Y-%m-%d") if isinstance(d, (datetime.datetime, datetime.date)) else None

    return {
        "file": fn, "type_raw": ptype, "buyDate": dstr(buy_date), "sellDate": dstr(sell_date),
        "days": days, "rate": rate,
        "purchasePrice": P, "resalePrice": S, "sLabel": s_label, "profit": profit,
        "total": total, "interestActual": interest_val, "resaleFeeActual": resale_fee,
        "renovationActual": R, "otherRest": o_rest,
        "sumCheck": row_sum - total, "items": items,
    }

cases = []
cid = 0
for batch, files in BATCHES.items():
    for fn in files:
        cid += 1
        c = extract(fn)
        c["id"] = cid
        c["batch"] = batch
        cases.append(c)
        print(f"case {cid:2d} batch{batch} {fn:28s} type={c['type_raw']} P={c['purchasePrice']:>12,.0f} "
              f"S={c['resalePrice'] if c['resalePrice'] is None else format(c['resalePrice'], ',.0f'):>12} "
              f"G={c['profit']:>12,.0f} R={c['renovationActual']:>10,.0f} F={c['resaleFeeActual']} "
              f"int={c['interestActual']:,.0f} rate={c['rate']} days={c['days']} sumCheck={c['sumCheck']:,.2f}")

with open(OUT, "w", encoding="utf-8") as fh:
    json.dump(cases, fh, ensure_ascii=False, indent=1)
print("wrote", OUT)
