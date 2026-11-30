import assert from 'node:assert/strict';
export const median=x=>{const s=[...x].sort((a,b)=>a-b);return (s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2;};
export const percentile=(x,p)=>[...x].sort((a,b)=>a-b)[Math.max(0,Math.ceil(x.length*p)-1)];
export function timing(processes){
 const all=processes.flat();assert(all.length&&all.every(x=>Number.isFinite(x)&&x>0));
 return {medianMs:median(all),p95Ms:percentile(all,.95),p99Ms:percentile(all,.99),processMedians:processes.map(median),samples:processes};
}
// Resample independent process medians, not correlated individual calls.
// With only three process clusters this is exploratory, not precise inference.
export function compare(v,a,tie=.05){
 const ratio=v.medianMs/a.medianMs;
 let seed=0x54bc1a2f;const rnd=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;};
 const bs=Array.from({length:2000},()=>median(v.processMedians.map(()=>v.processMedians[rnd(v.processMedians.length)]))/median(a.processMedians.map(()=>a.processMedians[rnd(a.processMedians.length)])));
 const ci=[percentile(bs,.025),percentile(bs,.975)];
 return {ratio,ci95ProcessBootstrap:ci,outcome:ratio>1+tie?'faster':ratio<1/(1+tie)?'slower':'equivalent',robustFaster:ci[0]>1+tie,robustSlower:ci[1]<1/(1+tie)};
}
export function summarize(rows){
 const out={};
 for(const group of ['all',...new Set(rows.map(r=>r.group))]){
  const xs=group==='all'?rows:rows.filter(r=>r.group===group),n=xs.length;
  const count=f=>xs.filter(f).length;
  const timed=xs.filter(r=>r.comparison),ratios=timed.map(r=>r.comparison.ratio);
  const accepted=count(r=>r.attempts?.some(a=>a.compiled));
  const valid=count(r=>r.correct===true),wins=count(r=>r.comparison?.outcome==='faster');
  const status={};for(const r of xs)status[r.status]=(status[r.status]||0)+1;
  out[group]={total:n,acceptedAny:accepted,selectedCorrect:valid,baselineReady:count(r=>r.baselineReady),timed:timed.length,faster:wins,equivalent:count(r=>r.comparison?.outcome==='equivalent'),slower:count(r=>r.comparison?.outcome==='slower'),robustFaster:count(r=>r.comparison?.robustFaster),compatibility:valid/n,jointWinRate:wins/n,conditionalWinRate:timed.length?wins/timed.length:null,medianSpeedup:ratios.length?median(ratios):null,geomeanSpeedup:ratios.length?Math.exp(ratios.reduce((s,x)=>s+Math.log(x),0)/ratios.length):null,p5Speedup:ratios.length?percentile(ratios,.05):null,p95Speedup:ratios.length?percentile(ratios,.95):null,status};
 }
 return out;
}
