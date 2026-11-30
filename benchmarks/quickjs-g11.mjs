import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {quickjsBuild} from '../src/quickjs-partition.mjs';import {partitionBuild} from '../src/partition.mjs';import {timing,compare} from './g4/stats.mjs';
import {generate} from './g11/generate.mjs';
const root=path.resolve('build/g11-quickjs');fs.mkdirSync(root,{recursive:true});
const m=JSON.parse(fs.readFileSync(new URL('./g11/manifest.json',import.meta.url))),rows=[];
function invoke(bin,args){const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:120000,maxBuffer:2*1024*1024});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim().split('\n');}
for(const c of generate(m).filter(c=>['heavy-scalar','mixed-dynamic','polymorphic'].includes(c.id))){
 const folder=path.join(root,c.id);fs.mkdirSync(folder,{recursive:true});const file=path.join(folder,'source.ts');fs.writeFileSync(file,c.source);
 const v8=(await partitionBuild(file,path.join(folder,'v8'),{level:'O0'})).entry;
 const host=quickjsBuild(file,path.join(folder,'quickjs-host'),{level:'O0'}),native=quickjsBuild(file,path.join(folder,'quickjs-native'),{level:'O3'});assert(native.report.nativeFunctions>0);
 const driver=path.join(folder,'v8-driver.mjs');fs.writeFileSync(driver,'import {run} from "./v8/app.mjs";import {performance} from "node:perf_hooks";for(let i=0;i<Number(process.argv[2]);i++){const t=performance.now(),v=run(Number(process.argv[3]));console.log(v+" "+(performance.now()-t));}console.log("stats 0 0");');
 const row={id:c.id,compiled:native.report.nativeFunctions,tests:[]};rows.push(row);
 for(const input of [101,-3,0.5]){
  const engines={v8:[process.execPath,driver],quickjs:[host.entry],hybrid:[native.entry]},keys=Object.keys(engines),raw=Object.fromEntries(keys.map(k=>[k,[]])),dispatch={};
  const expected=Number(invoke(process.execPath,[driver,1,input])[0].split(' ')[0]);
  for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length],a=engines[k],lines=invoke(a[0],[...a.slice(1),20,input]);const stat=lines.pop().split(' ');assert.equal(stat[0],'stats');dispatch[k]={native:Number(stat[1]),host:Number(stat[2])};assert.equal(lines.length,20);const samples=lines.map(l=>l.split(/\s+/).map(Number));assert(samples.every(x=>Object.is(x[0],expected)),c.id+' '+k+' mismatch');raw[k].push(samples.slice(8).map(x=>x[1]));}
  assert(dispatch.hybrid.native>0);if(c.id==='polymorphic'&&input<0)assert(dispatch.hybrid.host>0);
  const results=Object.fromEntries(keys.map(k=>[k,timing(raw[k])])),t={input,dispatch,ms:Object.fromEntries(keys.map(k=>[k,results[k].medianMs])),vsV8:compare(results.v8,results.hybrid).ratio,vsQuickJS:compare(results.quickjs,results.hybrid).ratio};row.tests.push(t);
 }
 console.log('G11_QUICKJS '+JSON.stringify(row));
}
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({cpu:os.cpus()[0]?.model,rows,scope:'same source, QuickJS compiled into standalone executable, V8 original residual; no N-API; three independent processes. No full JS ecosystem claim.'},null,2)+'\n');
