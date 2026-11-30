// Matched-host isolated optimization ablation. Select j=0 in each frozen
// generated family before looking at optimization results. Preserve rejects.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {ts} from '../../src/compiler.mjs';import {compileIR} from '../../src/axs.mjs';import {compileRegionGraph} from '../../src/region-graph.mjs';import {linkNative} from '../../src/pgo.mjs';
import {generate} from './generate.mjs';import {timing,compare} from './stats.mjs';
const manifest=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url)));
const root=path.resolve('build/g4-ablation');fs.mkdirSync(root,{recursive:true});
const write=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p;};
const run=(bin,args)=>{const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();};
const project=s=>s.trim().split('\n').map(x=>x.trim().split(/\s+/)[0]).join('\n');
const training=write(path.join(root,'train.json'),JSON.stringify({version:1,args:[[137,2,3],[4093,2,3],[8191,2,3],[16381,2,3]].map(a=>a.map(String))}));
const driver=write(path.join(root,'driver.c'),'#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double invoke_run(double);\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!=4)return 2;double n=strtod(argv[1],0);int w=atoi(argv[2]),k=atoi(argv[3]);for(int j=0;j<w+k;j++){double t=now();double v=invoke_run(n+j%7);printf("%.17g %.12g\\n",v,now()-t);}return 0;}');
const scalar=s=>/^[+-]?nan$/i.test(s)?NaN:/^\+?inf(?:inity)?$/i.test(s)?Infinity:/^-inf(?:inity)?$/i.test(s)?-Infinity:Number(s);
function launch(e,n,w,k){
 const s=run(e[0],[...e.slice(1),n,w,k]).split('\n');assert.equal(s.length,w+k);
 return s.map(x=>{const [v,t]=x.trim().split(/\s+/);assert(Number.isFinite(Number(t))&&Number(t)>=0);return {value:scalar(v),ms:Number(t)};});
}
function check(a,e){assert.equal(a.length,e.length);a.forEach((v,i)=>assert(Object.is(v.value,e[i]),'oracle mismatch '+i));}
const cases=generate(manifest.generated).filter(x=>x.id.endsWith('-0')),rows=[];
const variants=[
 ['cir-o1','cir',{},'1',false],['cir-o2','cir',{},'2',false],['cir-o3','cir',{},'3',false],
 ['cir-pgo','cir',{},'3',true],['cir-map','cir',{boundedMaps:true},'3',false],
 ['graph-base','graph',{},'3',false],['graph-int','graph',{integerStorage:true},'3',false],
 ['graph-guard','graph',{integerStorage:true,guardedIntegers:true},'3',false],
 ['graph-pgo','graph',{},'3',true]
];
for(const c of cases){
 const folder=path.join(root,c.id),file=write(path.join(folder,'source.ts'),c.source);
 const app=write(path.join(folder,'app.mjs'),ts.transpileModule(c.source+'\nimport {performance} from "node:perf_hooks";const n=Number(process.argv[2]),w=Number(process.argv[3]),k=Number(process.argv[4]);for(let j=0;j<w+k;j++){const t=performance.now(),v=run(n+j%7);console.log((Object.is(v,-0)?"-0":String(v))+" "+(performance.now()-t));}',{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
 const row={id:c.id,family:c.family,results:{},rejected:{},comparisons:{}},engines={v8:[process.execPath,app]};rows.push(row);
 const n=100000,inputs=[0,1,7,19,101,257],oracle=inputs.map(x=>launch(engines.v8,x,0,1)[0].value),hot=launch(engines.v8,n,0,7).map(x=>x.value);
 for(const [label,backend,opts,opt,pgo] of variants){
  // Map variant is an isolated capability test, only on collection task.
  if(label==='cir-map'&&c.family!=='collection')continue;
  if(c.family==='collection'&&label==='cir-pgo')continue;
  try{
   const compiled=backend==='cir'?compileIR(file,{entries:['run'],...opts}):compileRegionGraph(file,{entries:['run'],...opts});
   const bin=path.join(folder,label),checked=backend==='graph'||compiled.checked_native,sym=backend==='graph'?'axs_graph_checked_run':checked?'axs_checked_run':'axs_fn_run';
   const src=write(bin+(backend==='cir'?'.ll':'.c'),backend==='cir'?compiled.llvm:compiled.c);
   const bridge=write(bin+'-bridge.c','#include <stdint.h>\n#include <stdio.h>\n#include <stdlib.h>\nextern double '+sym+'('+(checked?'int32_t *, ':'')+'double);\ndouble invoke_run(double n){'+(checked?'int32_t st=0;double v='+sym+'(&st,n);if(st)exit(3);return v;':'return '+sym+'(n);')+'}');
   const t=Date.now();linkNative(['-O'+opt,'-fno-fast-math','-ffp-contract=off',src,bridge,driver,'-lm'],bin,{...(pgo?{pgoTrain:training,projectOutput:project}:{})});
   const linkMs=Date.now()-t;
   for(let i=0;i<inputs.length;i++)check(launch([bin],inputs[i],0,1),[oracle[i]]);check(launch([bin],n,0,7),hot);
   row.results[label]={bytes:fs.statSync(bin).size,linkMs};engines[label]=[bin];
  }catch(e){row.rejected[label]=String(e.message||e).slice(0,500);}
 }
 const keys=Object.keys(engines),raw=Object.fromEntries(keys.map(k=>[k,[]]));
 for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){
  const k=keys[(j+p)%keys.length];if(row.rejected[k])continue;
  try{const o=launch(engines[k],n,8,12);check(o,o.map((_,i)=>hot[i%7]));raw[k].push(o.slice(8).map(x=>x.ms));}
  catch(e){row.rejected[k]=String(e.message||e).slice(0,500);delete row.results[k];}
 }
 for(const k of keys)if(!row.rejected[k]&&raw[k].length===3)row.results[k]={...row.results[k],...timing(raw[k])};
 for(const [base,opt] of [['v8','cir-o3'],['v8','graph-base'],['v8','graph-int'],['v8','graph-guard'],['v8','cir-map'],['cir-o1','cir-o3'],['cir-o2','cir-o3'],['cir-o3','cir-pgo'],['graph-base','graph-int'],['graph-int','graph-guard'],['graph-base','graph-pgo']]){
  if(row.results[base]?.medianMs&&row.results[opt]?.medianMs)row.comparisons[base+'->'+opt]=compare(row.results[base],row.results[opt]);
 }
 console.log('G5_ABLATION '+JSON.stringify({id:row.id,comparisons:row.comparisons,results:Object.fromEntries(Object.entries(row.results).map(([k,v])=>[k,{medianMs:v.medianMs,bytes:v.bytes,linkMs:v.linkMs}])),rejected:row.rejected}));
}
assert.equal(rows.length,10);
write(path.join(root,'report.json'),JSON.stringify({cpu:os.cpus()[0]?.model,node:process.version,trainingInputs:[137,4093,8191,16381],measurementInput:100000,rows,limits:'Targeted j=0 samples; same-host interleaved processes. Not a generalization sample and no speed-based backend selection.'},null,2)+'\n');
console.log('G5_ABLATION_SUMMARY '+JSON.stringify({cases:rows.length,cpu:os.cpus()[0]?.model,measured:rows.reduce((n,x)=>n+Object.keys(x.results).length,0)}));
