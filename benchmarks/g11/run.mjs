import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {partitionBuild} from '../../src/partition.mjs';import {timing,compare} from '../g4/stats.mjs';import {generate} from './generate.mjs';
const m=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url))),root=path.resolve('build/g11');fs.mkdirSync(root,{recursive:true});
const driver=path.join(root,'driver.mjs');fs.writeFileSync(driver,'import {pathToFileURL} from "node:url";import {performance} from "node:perf_hooks";const [p,n,w,k]=process.argv.slice(2);const app=await import(pathToFileURL(p).href);for(let j=0;j<Number(w)+Number(k);j++){const t=performance.now(),v=app.run(Number(n));console.log(JSON.stringify({value:Object.is(v,-0)?"-0":String(v),ms:performance.now()-t}));}console.log(JSON.stringify(app.__axs_stats));');
function execute(entry,n,w,k){const r=spawnSync(process.execPath,[driver,entry,String(n),String(w),String(k)],{encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);const a=r.stdout.trim().split('\n').map(JSON.parse),stats=a.pop();assert.equal(a.length,w+k);return {samples:a,stats};}
const rows=[];
for(const c of generate(m)){
 const dir=path.join(root,c.id);fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'source.ts');fs.writeFileSync(file,c.source);
 const row={id:c.id,builds:{},tests:[],errors:{}},entries={};rows.push(row);
 // Active training first; all other profiled levels reuse exactly that file.
 for(const level of ['O4','O0','O1','O2','O3']){
  try{const r=await partitionBuild(file,path.join(dir,level),{level,...(level==='O4'?{training:{entry:'run',args:m.training.map(x=>[x])}}:level==='O2'||level==='O3'?{profilePath:path.join(dir,'O4','profile.json')}: {})});entries[level]=r.entry;row.builds[level]={buildMs:r.report.buildMs,nativeFunctions:r.report.nativeFunctions,batchOnlyFunctions:r.report.batchOnlyFunctions,fusedLoops:r.report.fusedLoops,decisions:r.report.decisions.map(d=>({name:d.name,status:d.status,reason:d.reason,selected:d.selected,calls:d.calls}))};}catch(e){row.errors[level]=String(e.message||e).slice(0,1000);}
 }
 assert(entries.O0,'host baseline build failure');
 for(const [distribution,inputs] of [['holdout',m.holdout],['shift',m.shift]])for(const n of inputs){
  const t={distribution,n,stats:{},ratios:{},errors:{},dispatch:{}},keys=Object.keys(entries),raw=Object.fromEntries(keys.map(k=>[k,[]]));row.tests.push(t);
  const oracle=execute(entries.O0,n,0,1).samples[0].value;
  for(let p=0;p<m.processes;p++)for(let j=0;j<keys.length;j++){const k=keys[(j+p)%keys.length];if(t.errors[k])continue;try{const r=execute(entries[k],n,m.warmups,m.samples);assert(r.samples.every(x=>x.value===oracle),'whole-program result mismatch');raw[k].push(r.samples.slice(m.warmups).map(x=>x.ms));t.dispatch[k]=r.stats;}catch(e){t.errors[k]=String(e.message||e).slice(0,800);}}
  for(const k of keys)if(raw[k].length===m.processes&&!t.errors[k])t.stats[k]=timing(raw[k]);
  for(const k of keys)if(t.stats[k]&&t.stats.O0)t.ratios[k]=compare(t.stats.O0,t.stats[k]).ratio;
 }
 fs.writeFileSync(path.join(dir,'row.json'),JSON.stringify(row,null,2)+'\n');console.log('G11_CASE '+JSON.stringify({id:row.id,builds:row.builds,errors:row.errors,tests:row.tests.map(t=>({distribution:t.distribution,n:t.n,ratios:t.ratios,errors:t.errors,dispatch:t.dispatch}))}));
}
const summary={};for(const d of ['holdout','shift']){const a=rows.flatMap(r=>r.tests.filter(x=>x.distribution===d));summary[d]={};for(const k of m.levels){const good=a.filter(t=>Number.isFinite(t.ratios[k])),ratios=good.map(t=>t.ratios[k]);summary[d][k]={total:a.length,correct:good.length,wins:ratios.filter(x=>x>1.05).length,geomean:ratios.length?Math.exp(ratios.reduce((s,x)=>s+Math.log(x),0)/ratios.length):null};}}
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({cpu:os.cpus()[0]?.model,summary,rows,manifest:m,limits:'Generated full modules; host V8 baseline O0 (residual transpilation); not representative real applications. No native eval or cross-module partition claim.'},null,2)+'\n');console.log('G11_SUMMARY '+JSON.stringify({cpu:os.cpus()[0]?.model,summary,buildErrors:rows.map(x=>[x.id,x.errors])}));
