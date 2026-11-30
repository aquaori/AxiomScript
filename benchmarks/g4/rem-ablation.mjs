// Same-host ablation on both original frozen seeds. No generated source changes.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {ts} from '../../src/compiler.mjs';import {compileIR} from '../../src/axs.mjs';
import {generate} from './generate.mjs';import {timing,compare} from './stats.mjs';
const root=path.resolve('build/g21-rem'),clang=process.env.CLANG||'clang';fs.mkdirSync(root,{recursive:true});
const write=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p;};
const run=(cmd,args)=>{const p=spawnSync(cmd,args.map(x=>Object.is(x,-0)?'-0':String(x)),{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});assert.equal(p.status,0,p.stderr||String(p.error));return p.stdout.trim();};
const driver=write(path.join(root,'driver.c'),'#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double invoke_run(double);\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!=4)return 2;double n=strtod(argv[1],0);int w=atoi(argv[2]),k=atoi(argv[3]);for(int j=0;j<w+k;j++){double t=now();double v=invoke_run(n+j%7);printf("%.17g %.12g\\n",v,now()-t);}return 0;}');
const jsDriver='\nimport {performance} from "node:perf_hooks";\nconst n=Number(process.argv[2]),w=Number(process.argv[3]),k=Number(process.argv[4]);for(let j=0;j<w+k;j++){const t=performance.now(),v=run(n+j%7);console.log((Object.is(v,-0)?"-0":String(v))+" "+(performance.now()-t));}';
const launch=(cmd,n,w,k)=>{const a=run(cmd[0],[...cmd.slice(1),n,w,k]).split('\n').map(l=>{const [x,t]=l.split(/\s+/);return {v:/^[-+]?nan$/i.test(x)?NaN:/^\+?inf(?:inity)?$/i.test(x)?Infinity:/^-inf(?:inity)?$/i.test(x)?-Infinity:Number(x),t:Number(t)};});assert.equal(a.length,w+k);return a;};
const match=(got,expected)=>{assert.equal(got.length,expected.length);for(let i=0;i<got.length;i++)assert(Object.is(got[i].v,expected[i]),'mismatch '+got[i].v+' '+expected[i]);};
const rows=[];
for(const [split,manifestFile] of [['G4','manifest.json'],['G9','holdout-g9.json']]){
 const manifest=JSON.parse(fs.readFileSync(new URL(manifestFile,import.meta.url))),cfg=manifest.protocol;
 for(const c of generate(manifest.generated).filter(x=>['numeric','closure','control','record','alias','owned-array','collection'].includes(x.family))){
  const dir=path.join(root,split,c.id),file=write(path.join(dir,'source.ts'),c.source),app=write(path.join(dir,'app.mjs'),ts.transpileModule(c.source+jsDriver,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
  const baseline=compileIR(file,{entries:['run'],boundedMaps:true,narrowArrays:true,inferJS:true,scalarInline:true,joint:true,remSpecialization:false});
  const optimized=compileIR(file,{entries:['run'],boundedMaps:true,narrowArrays:true,inferJS:true,scalarInline:true,joint:true,remSpecialization:'proven'});
  assert.deepEqual(baseline.cir,optimized.cir);assert.deepEqual(baseline.memory_plan,optimized.memory_plan);
  const engines={v8:[process.execPath,app]};
  for(const [name,a] of [['before',baseline],['after',optimized]]){
   const checked=a.checked_native,sym=checked?'axs_checked_run':'axs_fn_run',ll=write(path.join(dir,name+'.ll'),a.llvm);
   const bridge=write(path.join(dir,name+'.c'),'#include <stdint.h>\n#include <stdlib.h>\nextern double '+sym+'('+(checked?'int32_t*,':'')+'double);\ndouble invoke_run(double n){'+(checked?'int32_t s=0;double v='+sym+'(&s,n);if(s)exit(3);return v;':'return '+sym+'(n);')+'}\n');
   const bin=path.join(dir,name);run(clang,['-O3','-fno-fast-math','-ffp-contract=off',ll,bridge,driver,'-lm','-o',bin]);engines[name]=[bin];
  }
  for(const n of cfg.inputs){const oracle=launch(engines.v8,n,0,1).map(x=>x.v);for(const k of ['before','after'])match(launch(engines[k],n,0,1),oracle);}
  const hot=cfg.hotGeneratedInput,expected=launch(engines.v8,hot,0,7).map(x=>x.v);
  const raw={v8:[],before:[],after:[]},names=Object.keys(raw);
  for(let j=0;j<cfg.processes;j++)for(let k=0;k<names.length;k++){const name=names[(j+k)%names.length],a=launch(engines[name],hot,cfg.warmups,cfg.samples);match(a,a.map((_,i)=>expected[i%7]));raw[name].push(a.slice(cfg.warmups).map(x=>x.t));}
  const t=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,timing(v)])),row={split,id:c.id,family:c.family,sourceHash:createHash('sha256').update(c.source).digest('hex'),specialized:optimized.llvm.includes('@axs_rem_i32_')||optimized.llvm.includes('axs bounded remainder'),before:compare(t.v8,t.before),after:compare(t.v8,t.after),improvement:compare(t.before,t.after),timing:t};
  rows.push(row);console.log('G21_REM_CASE '+JSON.stringify({split,id:c.id,family:c.family,specialized:row.specialized,before:row.before.ratio,after:row.after.ratio,improvement:row.improvement.ratio,robustFaster:row.improvement.robustFaster}));
 }
}
const gm=a=>Math.exp(a.reduce((s,x)=>s+Math.log(x),0)/a.length),groups={};
for(const split of ['G4','G9','all'])for(const family of ['numeric','closure','control','record','alias','owned-array','collection','all']){
 const a=rows.filter(x=>(split==='all'||x.split===split)&&(family==='all'||x.family===family));
 groups[split+'/'+family]={total:a.length,correct:a.length,specialized:a.filter(x=>x.specialized).length,before:gm(a.map(x=>x.before.ratio)),after:gm(a.map(x=>x.after.ratio)),improvement:gm(a.map(x=>x.improvement.ratio)),robustFaster:a.filter(x=>x.improvement.robustFaster).length,atLeastV8:a.filter(x=>x.after.ratio>=1).length};
}
assert.equal(rows.length,84);
const report={version:1,cpu:os.cpus()[0]?.model,node:process.version,v8:process.versions.v8,clang:run(clang,['--version']).split('\n')[0],scope:'matched 84 previously CIR-validated generated units (seven families); proven-only default vs off, no claim about all V8 workloads',groups,rows};
write(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G21_REM_SUMMARY '+JSON.stringify({cpu:report.cpu,node:report.node,groups}));
