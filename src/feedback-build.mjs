// Native feedback-driven build. Deterministic candidate enumeration; all
// candidate scores use training inputs only, never evaluation/holdout data.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {compileIR,linkIR} from './axs.mjs';import {compileRegionGraph,linkRegionGraph} from './region-graph.mjs';
import {collectFeedback,arg,number} from './feedback.mjs';import {linkNative} from './pgo.mjs';
const median=xs=>{const a=[...xs].sort((x,y)=>x-y);return (a[Math.floor((a.length-1)/2)]+a[Math.ceil((a.length-1)/2)])/2;};
function run(bin,args){const r=spawnSync(bin,args.map(x=>typeof x==='number'?arg(x):String(x)),{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
export function feedbackBuild(file,out,{entry='run',training,opt='3',pgoTrain}={}){
 if(!['linux','darwin'].includes(process.platform))throw Error('feedback-build currently requires POSIX native host');
 if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry)||!Array.isArray(training)||training.length<4||training.length>512||training.some(xs=>!Array.isArray(xs)||xs.length!==training[0].length||xs.length>32||xs.some(x=>typeof x!=='number'))||!['0','1','2','3'].includes(String(opt)))throw Error('invalid feedback build request');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-feedback-build-')),trials=[],candidates=[];
 let profile=null,profileError=null;
 const opts={entries:[entry]};
 function add(label,backend,options){
  const row={label,backend,compiled:false,validated:false};trials.push(row);
  try{
   const r=backend==='cir'?compileIR(file,{...opts,...options}):compileRegionGraph(file,{...opts,...options});
   const f=(backend==='cir'?r.exports:r.functions).find(f=>f.name===entry);
   if(!f||f.ret!=='num'||f.params.some(k=>k!=='num')||f.params.length!==training[0].length)throw Error('requires numeric scalar entry and matching training arity');
   const checked=backend==='graph'||r.checked_native,sym=backend==='graph'?'axs_graph_checked_'+entry:checked?'axs_checked_'+entry:'axs_fn_'+entry;
   const args=f.params.map((_,i)=>'strtod(argv['+(i+1)+'],0)'),types=f.params.map(()=> 'double');
   const base=path.join(dir,label),src=base+(backend==='cir'?'.ll':'.c');fs.writeFileSync(src,backend==='cir'?r.llvm:r.c);
   const driver=base+'-driver.c';
   fs.writeFileSync(driver,'#define _POSIX_C_SOURCE 200809L\n#include <stdint.h>\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double '+sym+'('+[...(checked?['int32_t *']:[]),...types].join(',')+');\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!='+(args.length+1)+')return 2;for(int j=0;j<12;j++){'+(checked?'int32_t st=0;':'')+'double t=now();double v='+sym+'('+[...(checked?['&st']:[]),...args].join(',')+');double dt=now()-t;'+(checked?'if(st)return 3;':'')+'printf("%.17g %.12g\\n",v,dt);}return 0;}\n');
   linkNative(['-O'+opt,'-fno-fast-math','-ffp-contract=off',src,driver,'-lm'],base);row.compiled=true;candidates.push({label,backend,r,base,row});
  }catch(e){row.reason=String(e.message||e).slice(0,1000);}
 }
 try{
  add('cir-static','cir',{});add('graph-static','graph',{});
  const baseline=candidates[0];if(!baseline)throw Error('no verified static backend: '+JSON.stringify(trials));
  const execute=(c,input)=>{const lines=run(c.base,input).split('\n');if(lines.length!==12)throw Error('invalid training output');const values=lines.map(x=>x.trim().split(/\s+/));const first=number(values[0][0]);if(values.some(x=>!Object.is(number(x[0]),first)||!Number.isFinite(Number(x[1]))||Number(x[1])<0))throw Error('nondeterministic training result');return {value:first,ms:Math.max(1e-9,median(values.slice(4).map(x=>Number(x[1]))))};};
  const oracle=training.map(xs=>execute(baseline,xs).value);
  try{profile=collectFeedback(file,{entry,training,root:path.join(dir,'trace')});if(profile.trainingOutputs.some((v,i)=>!Object.is(number(v),oracle[i])))throw Error('profile trace disagrees with baseline');}catch(e){profile=null;profileError=String(e.message||e).slice(0,1000);}
  add('cir-inline','cir',{scalarInline:true});add('cir-joint-inline','cir',{joint:true,scalarInline:true});
  if(profile)add('graph-profile','graph',{integerStorage:true,guardedIntegers:true,semanticProfile:profile});
  // Compare against static broad guards as a separate candidate. Profile
  // is never required to win, and cold/shifted calls retain full guards.
  add('graph-broad','graph',{integerStorage:true,guardedIntegers:true});
  const samples=new Map(candidates.map(c=>[c.label,[]]));
  for(let i=0;i<training.length;i++)for(let j=0;j<candidates.length;j++){const c=candidates[(i+j)%candidates.length];if(c.row.reason)continue;try{const v=execute(c,training[i]);if(!Object.is(v.value,oracle[i]))throw Error('training result differs from verified baseline');samples.get(c.label).push(v.ms);}catch(e){c.row.reason=String(e.message||e).slice(0,1000);}}
  const b=samples.get(baseline.label);if(b.length!==training.length)throw Error('baseline training failed');
  let chosen=baseline,best=1;
  for(const c of candidates){const xs=samples.get(c.label);if(c.row.reason||xs.length!==training.length)continue;c.row.validated=true;c.row.trainingMedianMs=xs;c.row.speedup=Math.exp(xs.reduce((s,x,i)=>s+Math.log(b[i]/x),0)/xs.length);if(c.row.speedup>best*1.05){chosen=c;best=c.row.speedup;}}
  out=path.resolve(out);
  if(chosen.backend==='cir')linkIR(chosen.r,out,{entry,opt,pgoTrain});else linkRegionGraph(chosen.r,out,{entry,opt,pgoTrain});
  // Recheck final linked artifact on every training input.
  for(let i=0;i<training.length;i++)if(!Object.is(number(run(out,training[i])),oracle[i]))throw Error('final artifact differs from baseline');
  const report={version:1,entry,selected:chosen.label,backend:chosen.backend,trainingRuns:training.length,trainingSpeedup:best,trials,profile,profileError,llvmPGO:!!pgoTrain,limits:'Train-only candidate selection; relative training speed not a held-out performance claim. Numeric scalar native boundary only. Guarded profile hints do not override semantic verification.'};
  fs.writeFileSync(out+'.feedback.json',JSON.stringify(report,null,2)+'\n');return {out,report};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
