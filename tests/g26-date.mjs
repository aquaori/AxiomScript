import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-date-'));let checks=0;
const run=(bin,n)=>{const r=spawnSync(bin,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8',env:{...process.env,TZ:'UTC'}});if(r.status!==0)throw Error(r.stderr||'date native failed');return Number(r.stdout.trim());};
const inputs=[NaN,Infinity,-Infinity,-8640000000000001,-8640000000000000,-1001.9,-1000,-1.9,-1,-0,0,0.9,1,999.9,1000,8640000000000000,8640000000000001];
const cases=[
 ['time','export function run(n:number):number{return new Date(n).getTime();}',n=>new Date(n).getTime()],
 ['value','export function run(n:number):number{return new Date(n).valueOf();}',n=>new Date(n).valueOf()],
 ['ms','export function run(n:number):number{return new Date(n).getMilliseconds();}',n=>new Date(n).getMilliseconds()],
 ['utc-ms','export function run(n:number):number{return new Date(n).getUTCMilliseconds();}',n=>new Date(n).getUTCMilliseconds()],
 ['set-ms','export function run(n:number):number{return new Date(n).setMilliseconds(999);}',n=>new Date(n).setMilliseconds(999)]
];
try{
 for(const [name,source,oracle] of cases){
  const file=path.join(dir,name+'.ts');fs.writeFileSync(file,source);
  const graph=compileRegionGraph(file,{entries:['run'],semanticAudit:true,integerStorage:true,guardedIntegers:true});
  const native=linkRegionGraph(graph,path.join(dir,name),{entry:'run'});
  const wasm=[];for(const opt of ['0','3']){const out=linkRegionGraph(graph,path.join(dir,name+'-'+opt+'.wasm'),{target:'wasm',opt});wasm.push((await import(pathToFileURL(out+'.mjs').href)).run);}
  for(const n of inputs){const expected=oracle(n),actual=run(native,n);assert(Object.is(actual,expected),name+' native '+String(n)+' '+String(actual)+' '+String(expected));checks++;for(const f of wasm){assert(Object.is(f(n),expected),name+' wasm '+String(n));checks++;}}
 }
 for(const [name,source] of [
  ['local-year','export function run(n:number):number{return new Date(n).getFullYear();}'],
  ['local-day','export function run(n:number):number{return new Date(n).getDay();}'],
  ['multi-ctor','export function run(n:number):number{return new Date(2020,n,1).getTime();}'],
  ['now','export function run(n:number):number{return Date.now()+n;}'],
  ['dynamic','class D extends Date{} export function run(n:number):number{return new D(n).getTime();}'],
  ['set-negative','export function run(n:number):number{return new Date(n).setMilliseconds(-1);}'],
  ['set-overflow','export function run(n:number):number{return new Date(n).setMilliseconds(1000);}'],
  ['set-dynamic','export function run(n:number):number{return new Date(n).setMilliseconds(n);}']
 ]){
  const file=path.join(dir,'reject-'+name+'.ts');fs.writeFileSync(file,source);assert.throws(()=>compileRegionGraph(file,{entries:['run'],semanticAudit:true,integerStorage:true,guardedIntegers:true}),/AXS100|AXS-G2/);checks++;
 }
 console.log('G26_DATE '+JSON.stringify({checks,scope:'verified numeric Date TimeClip/getTime/valueOf/milliseconds/setMilliseconds; local-time and dynamic constructors rejected'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
