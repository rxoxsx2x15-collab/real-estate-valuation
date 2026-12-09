/* model-realignment-v3-compare.js — v1.23 実装の変更前→後の比較（2026-12-09）
 * 使い方: 変更前の prototype 一式を別ディレクトリに取り出してから
 *   node data/model-realignment-v3-compare.js <変更前のprototypeディレクトリ> prototype
 * 例: mkdir /tmp/old && for f in params.js buyout-engine.js detail-form.js app.js mansion-data.js house-data.js; do git show <変更前コミット>:prototype/$f > /tmp/old/$f; done
 */
"use strict";
const fs=require("fs"),path=require("path"),vm=require("vm");
function load(dir){
  const stubEl=()=>({innerHTML:"",classList:{remove(){},add(){}},scrollIntoView(){}});
  const ctx={console:{log(){}},Math,Date,JSON,Object,Array,String,Number,isFinite,isNaN,parseFloat,parseInt,Promise,setTimeout,
    document:{getElementById:(id)=>(id==="result"||id==="detail"?stubEl():null),addEventListener(){}},window:{dataLayer:[]}};
  ctx.globalThis=ctx; vm.createContext(ctx);
  for(const f of ["params.js","buyout-engine.js","detail-form.js","mansion-data.js","house-data.js"]){
    vm.runInContext(fs.readFileSync(path.join(dir,f),"utf8"),ctx);
  }
  vm.runInContext(fs.readFileSync(path.join(dir,"app.js"),"utf8")+";globalThis.__a={calcBuyout,calcMansion,calcHouse,DP:DataProvider};",ctx);
  return ctx.__a;
}
const A={old:load(process.argv[2]),neu:load(process.argv[3])};
const M=(y,a,x)=>Object.assign({buildYear:y,area:a,floor:5,totalFloors:10,hasElevator:true,orientation:"",reno:""},x||{});
const H=(y,b,l)=>({buildYear:y,buildingArea:b,landArea:l,structure:"木造"});
const C=[
 ["代表 大通西(第1段) 70㎡","mansion","札幌市中央区","大通西",M(2001,70),null],
 ["代表 円山西町(第2段) 70㎡","mansion","札幌市中央区","円山西町",M(2001,70),null],
 ["代表 伏見(第3段) 70㎡","mansion","札幌市中央区","伏見",M(2001,70),null],
 ["代表 手稲本町１条(POOL) 70㎡","mansion","札幌市手稲区","手稲本町１条",M(2013,70),null],
 ["#1 北１条西 65㎡","mansion","札幌市中央区","北１条西",M(2008,65),3000],
 ["#2 大通西 70㎡","mansion","札幌市中央区","大通西",M(2001,70),2350],
 ["#3 北８条西 65㎡","mansion","札幌市北区","北８条西",M(2008,65),3800],
 ["#4 平岸１条 60㎡","mansion","札幌市豊平区","平岸１条",M(2001,60),800],
 ["#5 発寒６条 70㎡","mansion","札幌市西区","発寒６条",M(2001,70),1200],
 ["#6 平岡公園東 65㎡","mansion","札幌市清田区","平岡公園東",M(2001,65),800],
 ["#7 南あいの里 戸建","house","札幌市北区","南あいの里",H(2013,100,180),1200],
 ["#8 澄川４条 戸建","house","札幌市南区","澄川４条",H(2001,100,180),2180],
 ["#9 平岡公園東 戸建","house","札幌市清田区","平岡公園東",H(2001,100,200),2400],
 ["#10 明日風 戸建","house","札幌市手稲区","明日風",H(2008,100,165),1400],
 ["#11 東苗穂１４条 戸建","house","札幌市東区","東苗穂１４条",H(2001,100,150),800],
];
const f=(v)=>v==null?"—":Math.round(v).toLocaleString();
function one(app,type,city,needle,input){
  const list=app.DP.listDistricts(city,type); const d=list.find(x=>x===needle)||list.find(x=>x.indexOf(needle)>=0);
  const st=type==="mansion"?app.DP.getDistrictStats(city,d,input.buildYear):app.DP.getHouseStats(city,d,input.buildYear);
  const mk=type==="mansion"?app.calcMansion(input,st):app.calcHouse(input,st);
  const b=app.calcBuyout(type,input,mk);
  const show=b.stage===1&&b.mid!=null;
  return {txt: b.stage===3?"下限表示(10万〜)":show?`${f(b.low)}〜${f(b.high)}（mid ${f(b.mid)}）`:`価格なし(stage ${b.stage})`, mid: show?b.mid:null, f:b.resaleFactor, asIs:mk.asIsMid};
}
console.log("| ケース | 感覚 | 変更前 | 変更後 | 現状相場/係数 | 変更後mid−感覚 |\n|---|---|---|---|---|---|");
for(const [lab,t,c,n,inp,gut] of C){
  const o=one(A.old,t,c,n,inp), z=one(A.neu,t,c,n,inp);
  const diff=gut&&z.mid?((z.mid-gut)/gut*100).toFixed(1)+"%":"—";
  console.log(`| ${lab} | ${gut?f(gut):"—"} | ${o.txt} | ${z.txt} | ${f(z.asIs)} / ${z.f==null?"":(+z.f).toFixed(3)} | ${diff} |`);
}
// 低価格帯のスキャン（築40年前後・60㎡・階数なし）
const rows=[];
for(const city of A.neu.DP.listCities("mansion")) for(const d of A.neu.DP.listDistricts(city,"mansion")){
  const inp={buildYear:1986,area:60,floorInfoMissing:true,orientation:"",reno:""};
  const st=A.neu.DP.getDistrictStats(city,d,1986); if(!st||st.n<3) continue;
  const mk=A.neu.calcMansion(inp,st); rows.push([city,d,mk.asIsMid]);
}
const pick=(lo,hi)=>rows.filter(r=>r[2]>=lo&&r[2]<hi).slice(0,2);
console.log("\n低価格帯の実例（築1986年・60㎡・階数なし）");
console.log("| ケース | 現状相場 | 係数 | 変更前 | 変更後 |\n|---|---|---|---|---|");
for(const r of [...pick(150,200),...pick(250,330),...pick(400,600),...pick(650,800),...pick(850,950)]){
  const inp={buildYear:1986,area:60,floorInfoMissing:true,orientation:"",reno:""};
  const o=one(A.old,"mansion",r[0],r[1],inp), z=one(A.neu,"mansion",r[0],r[1],inp);
  console.log(`| ${r[0].replace("札幌市","")}・${r[1]} | ${f(r[2])} | ${(+z.f).toFixed(3)} | ${o.txt} | ${z.txt} |`);
}
