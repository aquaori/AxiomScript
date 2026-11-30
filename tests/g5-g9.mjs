import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';
import {compileIR,linkIR} from '../src/axs.mjs';
import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g5-g9-')),file=path.join(root,'source.ts');
const write=(p,s)=>{fs.writeFileSync(p,s);return p;};
const js=async s=>(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
const arg=x=>Object.is(x,-0)?'-0':String(x);
function native(bin,inputs){const r=spawnSync(bin,inputs.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));const v=r.stdout.trim();return /^-inf$/i.test(v)?-Infinity:/^\+?inf$/i.test(v)?Infinity:/^[+-]?nan$/i.test(v)?NaN:Number(v);}
let checks=0;
const check=(bin,oracle,inputs)=>{for(const xs of inputs){assert(Object.is(native(bin,xs),oracle(...xs)),JSON.stringify(xs));checks++;}};
try{
 // G5: explicit TypeScript extension and checked JSDoc JS default import.
 write(path.join(root,'helper.ts'),'export function plus(x:number):number{return x+2;}');
 write(path.join(root,'helper.js'),'/** @param {number} x @returns {number} */\nexport default function scale(x){return x*3;}');
 for(const [i,s] of ['import {plus} from "./helper.ts";export function run(n:number):number{return plus(n);}','import scale from "./helper.js";export function run(n:number):number{return scale(n);}'].entries()){
  write(file,s);const oracle=i===0?n=>n+2:n=>n*3;
  for(const [name,compile,link] of [['cir',compileIR,linkIR],['graph',compileRegionGraph,linkRegionGraph]])check(link(compile(file,{entries:['run']}),path.join(root,'module-'+i+'-'+name),{entry:'run'}),oracle,[[0],[1],[-1],[1.5],[NaN],[Infinity]]);
 }
 write(path.join(root,'bad.js'),'export default function nope(x){return x;}');write(file,'import nope from "./bad.js";export function run(n:number):number{return nope(n);}');assert.throws(()=>compileIR(file,{entries:['run']}),/TS7006|implicitly has an .any./);
 console.log('G5 checked module tests '+checks);
 // G6/G7: compare baseline, integer register mode and guarded variant.
 const sources=[
 'export function run(n:number):number{let x=13;let s=0;for(let i=0;i<n;i++){x=((x^i)>>>1)+7;s+=(x&31)-(i>>>2);}return s;}',
 'export function run(n:number):number{let x=(n|0);return ((x>>>1)^(-1))+(x&17);}',
 'export function run(n:number):number{return (n+5)*(n-7);}',
 'export function run(n:number):number{n=n/3;return (n^7)+(n>>>2);}',
 'export function run(n:number):number{let x=n;return x*0;}',
 'export function run(n:number):number{const f=(x:number)=>x+2;return f(n)+n;}',
 ];
 for(const [i,s] of sources.entries()){
  write(file,s);const oracle=await js(s);
  const inputs=(i===0?[-1,-0,0,.1,1,2,17,257,20000,NaN]:[-Infinity,-4294967297,-2147483649,-2147483648,-100,-1,-0,0,0.5,1,17,2147483647,2147483648,4294967297,2**53,Infinity,NaN]).map(x=>[x]);
  for(const [j,opts] of [{},{integerStorage:true},{integerStorage:true,guardedIntegers:true}].entries()){
   const r=compileRegionGraph(file,{entries:['run'],...opts}),bin=linkRegionGraph(r,path.join(root,'int-'+i+'-'+j),{entry:'run'});
   assert.equal(r.functions.find(x=>x.name==='run').guardedIntegers,j===2);check(bin,oracle,inputs);
   if(j===2){const sani=bin+'-san';const c=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',sani],{encoding:'utf8'});assert.equal(c.status,0,c.stderr);check(sani,oracle,inputs);}
  }
 }
 console.log('G6/G7 integer and guard differential tests '+checks);
 // G8: finite-domain map, update/delete/presence and exact IEEE value tests.
 const maps=[
 'export function run(n:number):number{const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++){const k=i%13;m.set(k,i+2);s+=m.get(k)??-1;if(i%3===0){m.delete(k);s+=m.get(k)??11;}}return s+m.size;}',
 'export function run(n:number):number{const m=new Map<number,number>();m.set(2,n);m.set(5,-0);m.delete(2);return m.get(5)??1;}',
 'export function run(n:number):number{const m=new Map<number,number>();m.set(2,n);return m.get(2)??5;}',
 'export function run(n:number):number{const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++){const k=i%5;m.set(k,i);m.set(k,i+1);m.delete(k);m.delete(k);s+=m.size;}return s+m.size;}'
 ];
 for(const [i,s] of maps.entries()){
  write(file,s);assert.throws(()=>compileIR(file,{entries:['run']}));const oracle=await js(s),r=compileIR(file,{entries:['run'],boundedMaps:true}),bin=linkIR(r,path.join(root,'map-'+i),{entry:'run',opt:'3'});
  const inputs=(i===0||i===3?[-1,-0,0,.5,1,2,17,97,257,100000,NaN]:[-0,0,1,NaN,Infinity,-Infinity]).map(x=>[x]);check(bin,oracle,inputs);
  const sani=bin+'-san',c=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.ll',bin+'.wrapper.c','-o',sani],{encoding:'utf8'});assert.equal(c.status,0,c.stderr);check(sani,oracle,inputs);
 }
 for(const s of [
 'export function run(n:number):number{const m=new Map<number,number>();m.set(n,1);return m.size;}',
 'export function run(n:number):number{const m=new Map<number,number>();const a=m;a.set(1,2);return m.size;}',
 'export function run(n:number):number{const m=new Map<number,number>();for(let i=0;i<n;i++){i=-1;m.set(i%3,1);}return m.size;}',
 'export function run(n:number):number{const m=new Map<number,number>();m.set(1,2);return m.get(1)!;}'
 ]){write(file,s);assert.throws(()=>compileIR(file,{entries:['run'],boundedMaps:true}));}
 console.log('G8 bounded Map positive and rejection tests '+checks);
 // Explicit PGO, compare independent test inputs not used in training.
 const pgoSource='export function run(n:number):number{let s=0;for(let i=0;i<n;i++){if(i%7===0){s+=i*3;}else{s-=i;}}return s;}';
 write(file,pgoSource);const oracle=await js(pgoSource),training=write(path.join(root,'train.json'),JSON.stringify({version:1,args:[['13'],['67'],['521'],['4093']]}));
 for(const [name,compile,link] of [['cir',compileIR,linkIR],['graph',compileRegionGraph,linkRegionGraph]]){
  const out=link(compile(file,{entries:['run']}),path.join(root,'pgo-'+name),{entry:'run',opt:'3',pgoTrain:training});
  const meta=JSON.parse(fs.readFileSync(out+'.pgo.json'));assert.equal(meta.trainingRuns,4);assert(meta.rawProfiles>0);check(out,oracle,[[0],[1],[19],[257],[10001],[20000]]);
 }
 console.log('G5_G9_TEST '+JSON.stringify({checks,negativeMap:4,typedJS:true,guardFallback:true,pgo:true}));
}finally{fs.rmSync(root,{recursive:true,force:true});}
