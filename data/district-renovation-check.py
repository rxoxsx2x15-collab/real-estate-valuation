# -*- coding: utf-8 -*-
"""
district-renovation-check.py — 地区単位で「成約中央値が現状価格か、リフォーム済み価格か」を確かめる（2026-12-09）

目的:
  ツールは成約価格情報（区分02）の地区×築年帯の中央値を「現状相場」として扱う（仕様 v1.23 §3.6）。
  地区によってはリフォーム済みの取引が多く混ざり、中央値が現状の価格より高く出ている可能性がある
  （例: 平岸１条の感覚「買取800万円ならリフォーム済みの再販価格が1,840万円」。2026-12-09 ユーザー証言）。
  これを地区単位で確かめるため、指定地区の中古マンションについて、築年帯ごとに次を並べる。
    - 02 成約: 全体／改装済み／空欄 の件数と㎡単価中央値
    - 01 取引: 改装済み／未改装 の件数と㎡単価中央値（改装欄が埋まっているため、比較の物差しになる）
    - 区全体の同じ値（地区の偏りを見るため）
    - ツールの集計DB（mansion-agg.json）の S1 / S2 セル中央値（係数を掛ける前の生値）

使い方（リポジトリルートで実行）:
  python3 data/district-renovation-check.py --ward 01105 --district 平岸 --since 2024
    --district は部分一致（「平岸」なら平岸１条〜平岸８条をまとめて集計し、地区ごとの内訳も出す）
    --since 2024 で令和6年（2024年）第1四半期以降に絞る。この確認は令和6年以降で行う
      （2026-12-09 ユーザー指示。理由: コロナショックや現在の金利状況などで相場が著しく変動したため）
    --years 2 で直近2年（ツールの第1段と同じ期間の目安）。--since と --years を両方省略すると全期間

入力: data/raw/xit001_01_<区コード>_<年>.json（取引価格情報）、data/raw/xit001_02_<区コード>_<年>.json（成約価格情報）
  どちらかが無い場合は、その部分を「データなし」として飛ばす。
注意:
  - 築年帯は「取引時期 − 建築年」で判定する（research/asis-vs-resale-gap-2026-12-04.md と同じ）。
    ツールの帯判定（2026 − 建築年）とは1〜数年ずれ得る
  - 02 の改装欄は大半が空欄で、空欄には未改装と「記載なしの改装済み」が混在する
  - 01 は買主アンケート由来で価格は丸め値。成約価格そのものではない
"""
import argparse, glob, json, os, re, statistics

BANDS = ['0-5', '6-10', '11-15', '16-20', '21-30', '31-40', '41+']
ROOT = os.path.dirname(os.path.abspath(__file__))


def period_year(p):
    m = re.match(r'(\d{4})年第(\d)四半期', p or '')
    return int(m.group(1)) + (int(m.group(2)) - 1) / 4.0 if m else None


def build_year(s):
    m = re.match(r'(\d{4})年', s or '')
    return int(m.group(1)) if m else None


def band(age):
    if age is None:
        return None
    for lim, b in [(5, '0-5'), (10, '6-10'), (15, '11-15'), (20, '16-20'), (30, '21-30'), (40, '31-40')]:
        if age <= lim:
            return b
    return '41+'


def load(cat, ward):
    recs = []
    for f in sorted(glob.glob(os.path.join(ROOT, 'raw', 'xit001_%s_%s_*.json' % (cat, ward)))):
        for r in json.load(open(f, encoding='utf-8')).get('data', []):
            if r.get('Type') != '中古マンション等':
                continue
            try:
                price = float(r['TradePrice']); area = float(r['Area'])
            except (KeyError, ValueError, TypeError):
                continue
            if price <= 0 or area < 15:
                continue
            py = period_year(r.get('Period')); by = build_year(r.get('BuildingYear'))
            age = (py - by) if py is not None and by is not None else None
            recs.append(dict(district=r.get('DistrictName', ''), reno=(r.get('Renovation') or '').strip(),
                             unit=price / area, band=band(age), py=py))
    return recs


def med(xs):
    return round(statistics.median(xs)) if xs else None


def cell(recs, pred):
    xs = [r['unit'] for r in recs if pred(r)]
    return (len(xs), med(xs))


def fmt(c):
    n, m = c
    return '—' if not n else '%d件 %s円' % (n, format(m, ','))


def summarize(label, r01, r02):
    print('\n### %s\n' % label)
    print('| 築年帯 | 02全体 | 02改装済み | 02空欄 | 01改装済み | 01未改装 | 02全体÷01未改装 | 02全体÷01改装済み |')
    print('|---|---|---|---|---|---|---|---|')
    for b in BANDS:
        a = cell(r02, lambda r: r['band'] == b)
        ar = cell(r02, lambda r: r['band'] == b and r['reno'] == '改装済み')
        ab = cell(r02, lambda r: r['band'] == b and r['reno'] != '改装済み')
        o_r = cell(r01, lambda r: r['band'] == b and r['reno'] == '改装済み')
        o_u = cell(r01, lambda r: r['band'] == b and r['reno'] == '未改装')
        if not (a[0] or o_r[0] or o_u[0]):
            continue
        ratio_u = '%+.1f%%' % ((a[1] / o_u[1] - 1) * 100) if a[0] and o_u[0] else '—'
        ratio_r = '%+.1f%%' % ((a[1] / o_r[1] - 1) * 100) if a[0] and o_r[0] else '—'
        print('| %s | %s | %s | %s | %s | %s | %s | %s |' % (b, fmt(a), fmt(ar), fmt(ab), fmt(o_r), fmt(o_u), ratio_u, ratio_r))


def tool_cells(ward, needle):
    path = os.path.join(ROOT, 'mansion-agg.json')
    if not os.path.exists(path):
        return
    agg = json.load(open(path, encoding='utf-8'))
    w = agg.get('wards', {}).get(ward)
    if not w:
        return
    print('\n### 参考: ツールの集計DB（mansion-agg.json、係数を掛ける前の生の中央値）\n')
    print('| 地区 | 築年帯 | S1（直近2年） | S2（5年＋時点修正） |')
    print('|---|---|---|---|')
    for lvl in ['S1']:
        for d in sorted(k for k in w.get(lvl, {}) if needle in k):
            for b in BANDS:
                c1 = w['S1'].get(d, {}).get(b); c2 = w.get('S2', {}).get(d, {}).get(b)
                if not c1 and not c2:
                    continue
                f = lambda c: '—' if not c else '%d件 %s円' % (c['n'], format(round(c['median']), ','))
                print('| %s | %s | %s | %s |' % (d, b, f(c1), f(c2)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ward', required=True, help='区コード（例: 01105 = 豊平区）')
    ap.add_argument('--district', required=True, help='地区名（部分一致）')
    ap.add_argument('--years', type=float, default=None, help='直近N年に絞る（省略時は全期間）')
    ap.add_argument('--since', type=int, default=None, help='この年の第1四半期以降に絞る（例: 2024 = 令和6年以降）')
    a = ap.parse_args()
    r01 = load('01', a.ward); r02 = load('02', a.ward)
    if a.years:
        latest = max([r['py'] for r in r01 + r02 if r['py'] is not None] or [0])
        keep = lambda r: r['py'] is not None and r['py'] > latest - a.years
        r01 = [r for r in r01 if keep(r)]; r02 = [r for r in r02 if keep(r)]
    if a.since:
        r01 = [r for r in r01 if r['py'] is not None and r['py'] >= a.since]
        r02 = [r for r in r02 if r['py'] is not None and r['py'] >= a.since]
    span = []
    if a.since: span.append('%d年第1四半期以降' % a.since)
    if a.years: span.append('直近%g年' % a.years)
    print('# 地区単位の改装混在チェック: 区コード %s／地区「%s」／期間 %s' % (a.ward, a.district, '・'.join(span) or '全期間'))
    print('\n入力件数（中古マンション等）: 01 取引 %d件、02 成約 %d件%s' % (
        len(r01), len(r02), '' if r02 else '（※02 の生データが data/raw に無いため、成約側は集計できない）'))
    d01 = [r for r in r01 if a.district in r['district']]; d02 = [r for r in r02 if a.district in r['district']]
    summarize('地区「%s」（該当地区の合算）' % a.district, d01, d02)
    names = sorted(set(r['district'] for r in d01 + d02))
    if len(names) > 1:
        for n in names:
            summarize('地区内訳: %s' % n, [r for r in d01 if r['district'] == n], [r for r in d02 if r['district'] == n])
    summarize('区全体（比較用）', r01, r02)
    tool_cells(a.ward, a.district)


if __name__ == '__main__':
    main()
