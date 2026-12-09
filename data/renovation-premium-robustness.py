# -*- coding: utf-8 -*-
""" robustness: 仙台市01 / 札幌02成約クロスチェック / 札幌01区別
    仙台rawは /tmp/sendai01/ (API再取得可能) """
import json, glob, re, statistics
def period_year(p):
    m = re.match(r'(\d{4})年第(\d)四半期', p or '')
    return int(m.group(1)) + (int(m.group(2))-1)/4.0 if m else None
def build_year(s):
    m = re.match(r'(\d{4})年', s or '')
    return int(m.group(1)) if m else None
def band(age):
    if age is None: return None
    for lim,b in [(5,'0-5'),(10,'6-10'),(15,'11-15'),(20,'16-20'),(30,'21-30'),(40,'31-40')]:
        if age<=lim: return b
    return '41+'
BANDS=['0-5','6-10','11-15','16-20','21-30','31-40','41+']
def med(xs): return statistics.median(xs) if xs else None
def table(recs):
    out={}
    for b in BANDS+['ALL']:
        rr=[r['unit'] for r in recs if r['reno']=='改装済み' and (b=='ALL' or r['band']==b)]
        uu=[r['unit'] for r in recs if r['reno']!='改装済み' and (b=='ALL' or r['band']==b)]
        if rr and uu: out[b]=dict(nr=len(rr),nu=len(uu),med_r=med(rr),med_u=med(uu),prem=med(rr)/med(uu)-1)
    return out
def load(files, types=('中古マンション等',), reno_required=True, remarks_excl=True):
    recs=[]
    for f in files:
        d=json.load(open(f))
        for r in d.get('data',[]):
            if r['Type'] not in types: continue
            if reno_required and r.get('Renovation') not in ('改装済み','未改装'): continue
            if remarks_excl and (r.get('Remarks') or '').strip(): continue
            try: price=float(r['TradePrice']); area=float(r['Area'])
            except: continue
            if price<=0 or area<15: continue
            py=period_year(r.get('Period')); by=build_year(r.get('BuildingYear'))
            age=(py-by) if py is not None and by is not None else None
            recs.append(dict(reno=r.get('Renovation',''),unit=price/area,band=band(age),ward=r.get('Municipality','')))
    return recs
res={}
res['sendai_01']=table(load(sorted(glob.glob('/tmp/sendai01/*.json'))))
res['sapporo_02_crosscheck']=table(load(sorted(glob.glob('data/raw/xit001_02_011*.json')), reno_required=False, remarks_excl=False))
sap01=load(sorted(glob.glob('data/raw/xit001_01_011*.json')))
for wards,label in [(['札幌市中央区'],'chuo'),(['札幌市豊平区'],'toyohira')]:
    res['sapporo_01_'+label]=table([r for r in sap01 if r['ward'] in wards])
res['sapporo_01_nonchuo']=table([r for r in sap01 if r['ward']!='札幌市中央区'])
json.dump(res, open('data/renovation-premium-robustness-results.json','w'), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1))
