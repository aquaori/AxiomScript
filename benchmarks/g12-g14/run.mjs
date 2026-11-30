import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR,invoke} from '../../src/axs.mjs';import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';import {linkAddon} from '../../src/addon.mjs';import {timing,compare} from '../g4/stats.mjs';
const root=path.resolve('build/g12-g14'),m=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url))),require=createRequire(import.meta.url);fs.mkdirSync(root,{recursive:true});
const arg=x=>Object.is(x,-0)?'-0':String(x),num=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
const write=(p,s)=>{fs.writeFileSync(p,s);return p;};
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const rows=[];
for(const seed of m.seeds)for(const family of m.newFamilies){
 const id=family+'-'+seed,dir=path.join(root,id);fs.mkdirSync(dir,{recursive:true});
 const k=seed%19+5;
 const source=family==='reference-loop'?'interface R{x:number;next:R|null} function sum(h:R|null):number{let s=0;while(h!==null){s+=h.x;h=h.next;}return s;} export function run(n:number):number{let h:R|null=null;for(let i=0;i<n;i++)h={x:i%'+k+',next:h};return sum(h);}':
 family==='dynamic-map'?'export function run(n:number):number{const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++){const k=i%'+k+'-7;m.set(k,i);s+=m.get(k)??0;if(i%5===0)m.delete(k);}return s+m.size;}':
 family==='map-shift'?'export function run(n:number):number{const m=new Map<number,number>();m.set(n,3);m.set(0,4);m.set(n,7);m.delete(0);return (m.get(n)??11)+m.size*'+k+';}':
 'export function run(n:number):number{return n*n+'+k+'*n-2;}';
 const file=write(path.join(dir,'source.ts'),source),oracle=(await import('data:text/javascript;base64,'+Buffer.from(transpile(source)).toString('base64'))).run,row={id,family,attempts:[],correct:false,timed:false};rows.push(row);
 try{
  let c,backend;
  for(const b of ['cir','graph']){
   try{c=b==='cir'?compileIR(file,{entries:['run'],boundedMaps:true,batch:true,scalarInline:true,joint:true}):compileRegionGraph(file,{entries:['run'],dynamicMaps:true,referenceLoops:true,integerStorage:true,guardedIntegers:true});backend=b;row.attempts.push({backend:b,compiled:true});break;}catch(e){row.attempts.push({backend:b,compiled:false,reason:String(e.message||e).slice(0,600)});}
  }
  if(!c)throw Error('no native backend');
  const bin=path.join(dir,'native'),link=backend==='cir'?linkIR:linkRegionGraph;link(c,bin,{entry:'run',opt:'3'});
  row.backend=backend;row.noTracingGC=true;
  const inputs=family==='map-shift'||family==='scalar-batch'?[...m.inputs,...m.shift.map(Number)]:m.inputs;
  for(const n of inputs)assert(Object.is(num(run(bin,[n])),oracle(n)),id+' '+arg(n));row.correct=true;
  const n=family==='reference-loop'||family==='dynamic-map'?10000:10001,reps=family==='map-shift'||family==='scalar-batch'?4096:1;let expected=0;for(let j=0;j<reps;j++)expected+=oracle(n+j%7);
  // Same native and JS entry call repeated in independent processes.
  const csrc=backend==='cir'?bin+'.ll':write(path.join(dir,'graph.c'),c.c),checked=backend==='graph'||c.checked_native,sym=backend==='graph'?'axs_graph_checked_run':checked?'axs_checked_run':'axs_fn_run';
  const driver=write(path.join(dir,'driver.c'),'#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdint.h>\n#include <stdlib.h>\n#include <time.h>\nextern double '+sym+'('+(checked?'int32_t*,':'')+'double);\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(void){for(int i=0;i<20;i++){double t=now();double sum=0;for(int j=0;j<'+reps+';j++){double v;'+(checked?'int32_t st=0;v='+sym+'(&st,'+n+'+j%7);if(st)return 3;':'v='+sym+'('+n+'+j%7);')+'sum+=v;}double v=sum;printf("%.17g %.12g\\n",v,now()-t);}return 0;}');
  const hot=path.join(dir,'hot');run(process.env.CLANG||'clang',['-O3','-fno-fast-math','-ffp-contract=off',csrc,driver,'-lm','-o',hot]);
  const app=write(path.join(dir,'driver.mjs'),transpile(source+'\nimport {performance} from "node:perf_hooks";for(let i=0;i<20;i++){let t=performance.now(),v=0;for(let j=0;j<'+reps+';j++)v+=run('+n+'+j%7);console.log(v+" "+(performance.now()-t));}'));
  const raw={v8:[],axs:[]};for(let i=0;i<3;i++)for(const key of i%2?['axs','v8']:['v8','axs']){
   const a=run(key==='axs'?hot:process.execPath,key==='axs'?[]:[app]).split('\n').map(l=>l.split(/\s+/).map(Number));assert.equal(a.length,20);assert(a.every(x=>Object.is(x[0],expected)));raw[key].push(a.slice(8).map(x=>x[1]));
  }
  const stats=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,timing(v)]));row.timed=true;row.repetitionsPerSample=reps;row.ratio=compare(stats.v8,stats.axs).ratio;row.ms=Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,v.medianMs]));
 }catch(e){row.error=String(e.message||e).slice(0,800);}
 console.log('G14_CASE '+JSON.stringify(row));
}
const summary={total:rows.length,correct:rows.filter(r=>r.correct).length,noTracingGC:rows.filter(r=>r.correct&&r.noTracingGC).length,timed:rows.filter(r=>r.timed).length,wins:rows.filter(r=>r.ratio>1.05).length};
console.log('G14_COVERAGE '+JSON.stringify(summary));
// Strict binary64 pointwise batch ablation: no fast-math, no reduction
// reassociation. Old IR is reconstructed by removing only new annotations.
const dir=path.join(root,'vector');fs.mkdirSync(dir,{recursive:true});
const file=write(path.join(dir,'source.ts'),'export function run(x:number):number{return x*x+3*x-2;}'),c=compileIR(file,{entries:['run'],batch:true});
invoke(['--verify-cir'],JSON.stringify(c.cir));
const old={...c,llvm:c.llvm.replace(/ptr noalias %input/g,'ptr %input').replace(/ptr noalias %output/g,'ptr %output').replace(/ alwaysinline(?=\n)/g,'')};
const engines={old:require(linkAddon(old,path.join(dir,'old.node'),{opt:'3'})),vector:require(linkAddon(c,path.join(dir,'vector.node'),{opt:'3'}))};
const ir=write(path.join(dir,'kernel.ll'),c.llvm),optimized=path.join(dir,'optimized.ll');
run(process.env.CLANG||'clang',['-O3','-S','-emit-llvm','-fno-fast-math','-ffp-contract=off',ir,'-o',optimized]);
const vectorIR=fs.readFileSync(optimized,'utf8'),vectorInstructions=(vectorIR.match(/(?:fadd|fsub|fmul|load|store)\s+<\d+ x double>/g)||[]).length;
const batchRows=[];
for(const n of [4096,65536,524288]){
 const x=Float64Array.from({length:n},(_,i)=>i%97-48),y=new Float64Array(n),expected=Float64Array.from(x,v=>v*v+3*v-2);
 x[0]=-0;x[1]=NaN;x[2]=Infinity;x[3]=-Infinity;for(let i=0;i<4;i++)expected[i]=x[i]*x[i]+3*x[i]-2;
 const f={v8:()=>{for(let i=0;i<n;i++)y[i]=x[i]*x[i]+3*x[i]-2;},old:()=>engines.old.run_batch(x,y),vector:()=>engines.vector.run_batch(x,y)};
 const raw=Object.fromEntries(Object.keys(f).map(k=>[k,[]])),keys=Object.keys(f);
 for(const fn of Object.values(f)){fn();assert(y.every((v,i)=>Object.is(v,expected[i])));}
 for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length],samples=[];for(let w=0;w<20;w++){const t=performance.now();f[k]();if(w>=8)samples.push(performance.now()-t);}assert(y.every((v,i)=>Object.is(v,expected[i])));raw[k].push(samples);}
 const stats=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,timing(v)])),r={n,ms:Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,v.medianMs])),vsOld:compare(stats.old,stats.vector).ratio,vsV8:compare(stats.v8,stats.vector).ratio};batchRows.push(r);console.log('G13_VECTOR '+JSON.stringify(r));
}
const report={version:1,cpu:os.cpus()[0]?.model,summary,rows,vector:{vectorInstructions,rows:batchRows,limits:'Same process rounds, not independent process clusters; strict pointwise batch only. Old ABI required disjoint IO. Counts vector IR instructions, not hardware counters.'}};
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G13_VECTOR_SUMMARY '+JSON.stringify({vectorInstructions,cpu:report.cpu}));
