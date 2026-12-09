# -*- coding: utf-8 -*-
"""
札幌市: 改装済み vs 未改装 の価格差分析
データ: 国土交通省 不動産情報ライブラリ XIT001 取引価格情報(01)
  data/raw/xit001_01_011*.json (札幌10区, 2021年〜2026年第2四半期)
手法は Erwin(大阪市) の公開集計に準拠:
  - 「取引の事情等」に記載のある取引(Remarks非空)を除外
  - マンションは面積15㎡未満を除外
  - 単価 = 取引総額 ÷ 面積, 中央値で比較
注意: 取引価格情報は買主アンケート回答ベース。価格・面積は丸め値。
  「改装済み」は回答者申告で、改装範囲(全面/部分)は区別されない。
"""
import json, glob, re, statistics, collections

FILES = sorted(glob.glob('/home/hatch/workspace/real-estate-valuation/data/raw/xit001_01_011*.json'))

def period_year(p):
    m = re.match(r'(\d{4})年第(\d)四半期', p or '')
    return int(m.group(1)) + (int(m.group(2)) - 1) / 4.0 if m else None

def build_year(s):
    m = re.match(r'(\d{4})年', s or '')
    return int(m.group(1)) if m else None

def band(age):
    if age is None: return None
    if age <= 5: return '0-5'
    if age <= 10: return '6-10'
    if age <= 15: return '11-15'
    if age <= 20: return '16-20'
    if age <= 30: return '21-30'
    if age <= 40: return '31-40'
    return '41+'
BANDS = ['0-5','6-10','11-15','16-20','21-30','31-40','41+']

def load():
    recs = []
    for f in FILES:
        d = json.load(open(f))
        for r in (d['data'] if isinstance(d, dict) else d):
            if r.get('PriceCategory') != '不動産取引価格情報': continue
            reno = r.get('Renovation', '')
            if reno not in ('改装済み', '未改装'): continue
            if (r.get('Remarks') or '').strip(): continue  # 取引の事情等あり
            try:
                price = float(r['TradePrice']); area = float(r['Area'])
            except (ValueError, KeyError, TypeError):
                continue
            if price <= 0 or area <= 0: continue
            py = period_year(r.get('Period')); by = build_year(r.get('BuildingYear'))
            age = (py - by) if (py is not None and by is not None) else None
            recs.append(dict(type=r['Type'], reno=reno, price=price, area=area,
                             unit=price / area, age=age, band=band(age),
                             ward=r['Municipality'],
                             tfarea=float(r['TotalFloorArea']) if (r.get('TotalFloorArea') or '').replace('.','',1).isdigit() else None))
    return recs

def med(xs): return statistics.median(xs) if xs else None

def summarize(recs, label, area_min=0, area_max=10**9):
    print(f"\n===== {label} =====")
    sub = [r for r in recs if area_min <= r['area'] <= area_max]
    n_r = sum(1 for r in sub if r['reno'] == '改装済み'); n_u = len(sub) - n_r
    print(f"対象 {len(sub)}件 (改装済み {n_r} / 未改装 {n_u})")
    out = {}
    for b in BANDS + ['ALL']:
        rr = [r['unit'] for r in sub if r['reno'] == '改装済み' and (b == 'ALL' or r['band'] == b)]
        uu = [r['unit'] for r in sub if r['reno'] == '未改装' and (b == 'ALL' or r['band'] == b)]
        if rr and uu:
            mr, mu = med(rr), med(uu)
            out[b] = dict(nr=len(rr), nu=len(uu), med_r=mr, med_u=mu, prem=mr / mu - 1)
            print(f"築{b:>6}年: 改装 n={len(rr):4d} 中央値 {mr:9,.0f}円/㎡ | 未改装 n={len(uu):4d} 中央値 {mu:9,.0f}円/㎡ | プレミアム {mr/mu-1:+.1%}")
        else:
            print(f"築{b:>6}年: 改装 n={len(rr):4d} / 未改装 n={len(uu):4d} (片方不足)")
    return out

recs = load()
man = [r for r in recs if r['type'] == '中古マンション等']
hou = [r for r in recs if r['type'] == '宅地（土地と建物）']
print(f"全レコード(事情等除外後) {len(recs)}件 / マンション {len(man)} / 戸建て(土地と建物) {len(hou)}")

res_m = summarize(man, 'マンション(15㎡以上)', area_min=15)
# 面積帯を揃えた比較 (50〜80㎡)
res_m2 = summarize(man, 'マンション(50〜80㎡に限定)', area_min=50, area_max=80)
res_h = summarize(hou, '戸建て: 単価=総額÷土地面積')

# 戸建て: 総額ベース (土地100〜250㎡, 延床80〜140㎡に揃える)
print("\n===== 戸建て: 総額ベース (土地100〜250㎡・延床80〜140㎡) =====")
sub = [r for r in hou if 100 <= r['area'] <= 250 and r['tfarea'] and 80 <= r['tfarea'] <= 140]
for b in BANDS + ['ALL']:
    rr = [r['price'] for r in sub if r['reno'] == '改装済み' and (b == 'ALL' or r['band'] == b)]
    uu = [r['price'] for r in sub if r['reno'] == '未改装' and (b == 'ALL' or r['band'] == b)]
    if rr and uu:
        print(f"築{b:>6}年: 改装 n={len(rr):3d} 中央値 {med(rr)/1e4:7,.0f}万円 | 未改装 n={len(uu):3d} 中央値 {med(uu)/1e4:7,.0f}万円 | 差 {((med(rr)-med(uu))/1e4):+6,.0f}万円 ({med(rr)/med(uu)-1:+.1%})")
    else:
        print(f"築{b:>6}年: 改装 n={len(rr):3d} / 未改装 n={len(uu):3d} (片方不足)")

# マンション: プレミアムの円換算 (65㎡想定) と標準リフォーム費との対比
print("\n===== マンション プレミアム円換算 (65㎡) vs 会社リフォーム費テーブル =====")
reform = {50: 550, 60: 650, 90: 750}  # 万円 (会社テーブル: 50㎡550万/60㎡650万/90㎡750万, 間は線形)
def reform_cost(a):
    if a <= 60: return 550 + (a - 50) * 10
    return 650 + (a - 60) * (100 / 30)
for b, v in res_m.items():
    prem_yen = (v['med_r'] - v['med_u']) * 65 / 1e4
    print(f"築{b:>6}年: プレミアム {prem_yen:6,.0f}万円/65㎡ | リフォーム費(65㎡) {reform_cost(65):,.0f}万円 | 転嫁率(対フルリフォーム費) {prem_yen/reform_cost(65):.0%}")

json.dump({'mansion': res_m, 'mansion_50_80': res_m2, 'house_unit': res_h},
          open('/home/hatch/workspace/real-estate-valuation/data/renovation-premium-sapporo-results.json', 'w'),
          ensure_ascii=False, indent=1, default=str)
print("\nJSON saved: data/renovation-premium-sapporo-results.json")
