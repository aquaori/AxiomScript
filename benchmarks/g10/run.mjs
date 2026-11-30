// G10: same-host interleaved four-way comparison. All compiler choices are
// finalized using training data before held-out or distribution-shift timing.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR} from '../../src/axs.mjs';import {compileRegionGraph} from '../../src/region-graph.mjs';import {collectFeedback,arg,number} from '../../src/feedback.mjs';import {linkNative} from '../../src/pgo.mjs';
import {timing,compare,median} from '../g4/stats.mjs';import {generate} from './generate.mjs';
const m=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url))),root=path.resolve('build/g10'),rows=[];
const write=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p;};
const argv=xs=>xs.map(x=>typeof x==='number'?arg(x):String(x));
const run=(bin,args)=>{const r=spawnSync(bin,argv(args),{encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();};
const project=s=>s.trim().split('\n').map(x=>x.trim().split(/\s+/)[0]).join('\n');
const driver=write(path.join(root,'driver.c'),'#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double invoke_run(double,double);\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!=5)return 2;double n=strtod(argv[1],0),k=strtod(argv[2],0);int w=atoi(argv[3]),c=atoi(argv[4]);for(int j=0;j<w+c;j++){double t=now();double v=invoke_run(n,k);printf("%.17g %.12g\\n",v,now()-t);}return 0;}');
const train=write(path.join(root,'llvm-train.json'),JSON.stringify({version:1,args:m.training.map(x=>argv([...x,4,6]))}));
const jsDriver='\nimport {performance} from "node:perf_hooks";const n=Number(process.argv[2]),k=Number(process.argv[3]),w=Number(process.argv[4]),c=Number(process.argv[5]);for(let j=0;j<w+c;j++){const t=performance.now(),v=run(n,k);console.log((Object.is(v,-0)?"-0":String(v))+" "+(performance.now()-t));}';
function launch(engine,input,w,k){const lines=run(engine[0],[...engine.slice(1),...input,w,k]).split('\n');assert.equal(lines.length,w+k);return lines.map(l=>{const a=l.trim().split(/\s+/);assert.equal(a.length,2);const ms=Number(a[1]);assert(Number.isFinite(ms)&&ms>=0);return {value:number(a[0]),ms};});}
function checked(engine,input,expected,w,k){const o=launch(engine,input,w,k);for(const x of o)assert(Object.is(x.value,expected),'mismatch '+JSON.stringify(input)+' '+arg(x.value)+' vs '+arg(expected));return o.slice(w).map(x=>x.ms);}
function compile(file,backend,opts){return backend==='cir'?compileIR(file,{entries:['run'],...opts}):compileRegionGraph(file,{entries:['run'],...opts});}
function link(folder,label,backend,c,pgo=false){
 const bin=path.join(folder,label),checked=backend==='graph'||c.checked_native,sym=backend==='graph'?'axs_graph_checked_run':checked?'axs_checked_run':'axs_fn_run',src=write(bin+(backend==='cir'?'.ll':'.c'),backend==='cir'?c.llvm:c.c);
 const bridge=write(bin+'-bridge.c','#include <stdint.h>\n#include <stdlib.h>\nextern double '+sym+'('+(checked?'int32_t *, ':'')+'double,double);\ndouble invoke_run(double n,double k){'+(checked?'int32_t st=0;double v='+sym+'(&st,n,k);if(st)exit(3);return v;':'return '+sym+'(n,k);')+'}');
 const t=performance.now();linkNative(['-O3','-fno-fast-math','-ffp-contract=off',src,bridge,driver,'-lm'],bin,pgo?{pgoTrain:train,projectOutput:project}:{});
 return {engine:[bin],linkMs:performance.now()-t,bytes:fs.statSync(bin).size,backend,scalarInlined:c.scalarInlined||0,functions:c.functions?.map(f=>({name:f.name,feedbackRanges:f.feedbackRanges,profileCapacity:f.profileCapacity,schemas:f.schemas.map(s=>({id:s.id,layout:s.layout}))}))};
}
function measure(engines,input,oracle){
 const raw=Object.fromEntries(Object.keys(engines).map(k=>[k,[]])),errors={},keys=Object.keys(engines);
 for(let p=0;p<m.processes;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length];if(errors[k])continue;try{raw[k].push(checked(engines[k],input,oracle,m.warmups,m.samples));}catch(e){errors[k]=String(e.message||e).slice(0,700);}}
 const stats={};for(const k of keys)if(!errors[k]&&raw[k].length===m.processes)try{stats[k]=timing(raw[k]);}catch(e){errors[k]=String(e.message||e).slice(0,700);}
 return {stats,errors};
}
function encode(x){return arg(x);}
for(const c of generate(m)){
 const folder=path.join(root,c.id),file=write(path.join(folder,'source.ts'),c.source),app=write(path.join(folder,'v8.mjs'),ts.transpileModule(c.source+jsDriver,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText),v8=[process.execPath,app];
 const row={id:c.id,family:c.family,training:{},errors:{},groups:{},tests:[]};rows.push(row);
 let baseline;
 try{
  const trainOracle=m.training.map(x=>launch(v8,x,0,1)[0].value);
  for(const backend of ['cir','graph']){
   try{const result=compile(file,backend,{}),linked=link(folder,'static',backend,result);baseline={backend,result,linked};break;}catch(e){row.errors['static-'+backend]=String(e.message||e).slice(0,700);}
  }
  if(!baseline)throw Error('no static backend');
  for(let i=0;i<m.training.length;i++)checked(baseline.linked.engine,m.training[i],trainOracle[i],0,1);
  row.groups.static=baseline.linked;
  try{row.groups['llvm-pgo']=link(folder,'llvm-pgo',baseline.backend,baseline.result,true);}catch(e){row.errors['llvm-pgo']=String(e.message||e).slice(0,700);}
  let profile=null;
  try{
   profile=collectFeedback(file,{training:m.training,root:path.join(folder,'trace')});
   assert.deepEqual(profile.trainingOutputs,trainOracle.map(encode));
   write(path.join(folder,'semantic-profile.json'),JSON.stringify(profile,null,2)+'\n');row.profile={events:profile.events.length,parameters:profile.functions[0].parameters,trainingDigest:profile.trainingDigest};
  }catch(e){row.errors.profile=String(e.message||e).slice(0,700);profile=null;}
  const candidates=[{label:'static',...baseline}];
  // Diagnostic controls: same Graph backend, broad i32 guard without a
  // profile versus the profile-selected narrow value envelope.
  row.diagnostics={};
  try{const r=compile(file,'graph',{integerStorage:true,guardedIntegers:true});row.diagnostics['graph-broad']=link(folder,'graph-broad','graph',r);}catch(e){row.errors['graph-broad']=String(e.message||e).slice(0,700);}
  for(const [label,backend,opts] of [['cir-inline','cir',{scalarInline:true}],['cir-joint-inline','cir',{joint:true,scalarInline:true}],...(profile?[['graph-profile','graph',{integerStorage:true,guardedIntegers:true,semanticProfile:profile}]]:[])]){
   try{const result=compile(file,backend,opts),linked=link(folder,label,backend,result);candidates.push({label,backend,result,linked});if(label==='graph-profile')row.diagnostics['graph-profile']=linked;}catch(e){row.errors[label]=String(e.message||e).slice(0,700);}
  }
  // Train all candidates in rotated order on the same four inputs. A 5%
  // threshold prevents replacing the baseline for a tiny measured gain.
  const raw={};for(const x of candidates)raw[x.label]=[];
  for(let i=0;i<m.training.length;i++)for(let j=0;j<candidates.length;j++){
   const x=candidates[(i+j)%candidates.length];if(row.errors['train-'+x.label])continue;
   try{raw[x.label].push(median(checked(x.linked.engine,m.training[i],trainOracle[i],4,6)));}catch(e){row.errors['train-'+x.label]=String(e.message||e).slice(0,700);}
  }
  // Normalize each input against the baseline, then use geomean. No test
  // sample participates in selecting layout, backend, or candidate.
  for(const x of candidates)if(raw[x.label].length===m.training.length)row.training[x.label]={ms:raw[x.label],ratio:Math.exp(raw[x.label].reduce((s,v,i)=>s+Math.log(raw.static[i]/v),0)/m.training.length)};
  let chosen=baseline;let label='static',best=1;
  for(const x of candidates)if(row.training[x.label]?.ratio>best*1.05){chosen=x;label=x.label;best=row.training[x.label].ratio;}
  row.selected=label;row.groups.semantic=chosen.linked;
  try{row.groups.combined=link(folder,'combined',chosen.backend,chosen.result,true);}catch(e){row.errors.combined=String(e.message||e).slice(0,700);}
 }catch(e){row.errors.setup=String(e.message||e).slice(0,700);}
 // Preserve every row and every input even if a group is unsupported.
 const engines={v8,...Object.fromEntries(Object.entries(row.groups).map(([k,v])=>[k,v.engine])),...Object.fromEntries(Object.entries(row.diagnostics||{}).map(([k,v])=>[k,v.engine]))};
 for(const [distribution,inputs] of [['edge',m.edge],['id',m.inDistribution],['shift',m.shift]])for(const input of inputs){
  const t={distribution,input,stats:{},errors:{},comparisons:{}};row.tests.push(t);
  try{const oracle=launch(v8,input,0,1)[0].value;t.oracle=encode(oracle);
   if(distribution==='edge'){for(const [k,e] of Object.entries(engines))try{checked(e,input,oracle,0,1);t.stats[k]={correct:true};}catch(e){t.errors[k]=String(e.message||e).slice(0,700);}continue;}
   const r=measure(engines,input,oracle);t.stats=r.stats;t.errors=r.errors;
   for(const k of m.groups)if(t.stats[k]&&t.stats.v8)t.comparisons[k]=compare(t.stats.v8,t.stats[k]);
   for(const k of ['llvm-pgo','semantic','combined'])if(t.stats[k]&&t.stats.static)t.comparisons['static->'+k]=compare(t.stats.static,t.stats[k]);
   if(t.stats['graph-broad']&&t.stats['graph-profile'])t.comparisons['broad->profile']=compare(t.stats['graph-broad'],t.stats['graph-profile']);
  }catch(e){t.errors.setup=String(e.message||e).slice(0,700);}
 }
 write(path.join(folder,'row.json'),JSON.stringify(row,null,2)+'\n');
 console.log('G10_CASE '+JSON.stringify({id:row.id,selected:row.selected,training:row.training,profile:row.profile,errors:row.errors,groups:Object.fromEntries(Object.entries(row.groups).map(([k,v])=>[k,{backend:v.backend,bytes:v.bytes,linkMs:v.linkMs,functions:v.functions,scalarInlined:v.scalarInlined}])),tests:row.tests.map(t=>({distribution:t.distribution,input:t.input,errors:t.errors,ratios:Object.fromEntries(Object.entries(t.comparisons).map(([k,v])=>[k,v.ratio])),ms:Object.fromEntries(Object.entries(t.stats).map(([k,v])=>[k,v.medianMs??v.correct]))}))}));
}
const summary={};
for(const d of ['id','shift']){const all=rows.flatMap(r=>r.tests.filter(t=>t.distribution===d));summary[d]={};for(const k of m.groups){const good=all.filter(t=>t.comparisons[k]),ratios=good.map(t=>t.comparisons[k].ratio),vs=good.map(t=>t.comparisons['static->'+k]?.ratio).filter(Number.isFinite);summary[d][k]={total:all.length,matched:good.length,wins:good.filter(t=>t.comparisons[k].outcome==='faster').length,geomeanVsV8:ratios.length?Math.exp(ratios.reduce((s,x)=>s+Math.log(x),0)/ratios.length):null,geomeanVsStatic:vs.length?Math.exp(vs.reduce((s,x)=>s+Math.log(x),0)/vs.length):null};}}
assert.equal(rows.length,m.families.length*m.perFamily);
const diagnostics={};for(const d of ['id','shift']){const a=rows.flatMap(r=>r.tests.filter(t=>t.distribution===d&&t.comparisons['broad->profile']));diagnostics[d]={matched:a.length,geomeanProfileVsBroad:a.length?Math.exp(a.reduce((s,t)=>s+Math.log(t.comparisons['broad->profile'].ratio),0)/a.length):null};}
const report={version:1,diagnostics,cpu:os.cpus()[0]?.model,node:process.version,manifest:m,summary,rows,limits:'Same-host comparisons; generated families only. Profile selection on training only. Host dynamic partition measured separately. Not a representative JS population.'};
write(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G10_SUMMARY '+JSON.stringify({cpu:report.cpu,summary,diagnostics,selected:rows.map(r=>[r.id,r.selected]),setupFailures:rows.filter(r=>r.errors.setup).length}));
