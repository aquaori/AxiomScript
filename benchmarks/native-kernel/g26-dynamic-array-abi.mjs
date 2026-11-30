// Reproduce the frozen dynamic-array workload through the same checked
// Node-API scalar boundary on each compiler. No input or call count changes.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {compileRegionGraph} from '../../src/region-graph.mjs';
import {ts} from '../../src/compiler.mjs';
const root=path.resolve('build/g26/dynamic-abi'), prior=path.resolve(process.env.AXS_PRIOR_WORKTREE??'build/g26/perf-prior-worktree');
fs.mkdirSync(root,{recursive:true});
const {compileRegionGraph:compilePrior}=await import(pathToFileURL(path.join(prior,'src/region-graph.mjs')));
const manifest=JSON.parse(fs.readFileSync(new URL('./shard-01.json',import.meta.url))),fixture=manifest.fixtures.find(f=>f.id==='dynamic-array'),inputs=manifest.inputs;
const file=path.join(root,'driver.ts'),oracleFile=path.join(root,'oracle.mjs');
fs.writeFileSync(file,fixture.source);
fs.writeFileSync(oracleFile,ts.transpileModule(fixture.source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
const {run:ref}=await import(pathToFileURL(oracleFile));
const sha=x=>createHash('sha256').update(x).digest('hex');
const include=process.env.AXS_NODE_INCLUDE??[path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].find(p=>fs.existsSync(path.join(p,'node_api.h')));
if(!include)throw Error('Node headers not found');
const wrapper=String.raw`#include <node_api.h>
#include <stddef.h>
extern double axs_graph_checked_run(int*,double);
static napi_value run(napi_env e,napi_callback_info i){
 size_t n=2;napi_value a[2],v;napi_valuetype t;double x;
 if(napi_get_cb_info(e,i,&n,a,NULL,NULL)!=napi_ok||n!=1||napi_typeof(e,a[0],&t)!=napi_ok||t!=napi_number||napi_get_value_double(e,a[0],&x)!=napi_ok){napi_throw_type_error(e,NULL,"expected one number");return NULL;}
 int s=0;double y=axs_graph_checked_run(&s,x);if(s){napi_throw_error(e,NULL,"native execution failed");return NULL;}
 if(napi_create_double(e,y,&v)!=napi_ok)return NULL;return v;
}
static napi_value init(napi_env e,napi_value ex){napi_value v;napi_create_function(e,"run",NAPI_AUTO_LENGTH,run,NULL,&v);napi_set_named_property(e,ex,"run",v);return ex;}
NAPI_MODULE(axs_dynamic_bench,init)
`;
fs.writeFileSync(path.join(root,'wrapper.c'),wrapper);
const variants=[
 ['prior-guarded',compilePrior,{integerStorage:true,guardedIntegers:true}],
 ['prior-int',compilePrior,{integerStorage:true,guardedIntegers:false}],
 ['prior-double',compilePrior,{integerStorage:false,guardedIntegers:false}],
 ['new',compileRegionGraph,{integerStorage:true,guardedIntegers:true}]
];
const req=createRequire(import.meta.url),fns={v8:ref},metadata={};
for(const [name,compile,flags] of variants){
 const result=compile(file,{entries:['run'],nativeVectors:true,dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,inferJS:true,denseArrays:true,referenceLoops:true,...flags});
 const c=path.join(root,name+'.c'),bin=path.join(root,name+'.node');fs.writeFileSync(c,result.c);
 const r=spawnSync(process.env.CLANG||'clang',['-O3','-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',include,c,path.join(root,'wrapper.c'),'-lm','-o',bin],{encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);fns[name]=req(bin).run;
 for(const n of [...inputs,-3,-0,NaN,.5,1e4])assert(Object.is(fns[name](n),ref(n)),name+' '+n);
 assert.throws(()=>fns[name]());assert.throws(()=>fns[name]('1'));assert.throws(()=>fns[name](1,2));
 metadata[name]={cSha256:sha(result.c),flags,functions:result.functions};
}
const repeats=4096,warmup=8,samples=12,processes=3,engines=Object.keys(fns);
let expected=0;for(let i=0;i<repeats;i++)expected+=ref(inputs[i%inputs.length]);
const driver=path.join(root,'measure.mjs');
fs.writeFileSync(driver,`import {createRequire} from 'node:module';import {performance} from 'node:perf_hooks';import {run as ref} from './oracle.mjs';const name=process.argv[2],f=name==='v8'?ref:createRequire(import.meta.url)('./'+name+'.node').run;const a=${JSON.stringify(inputs)};const out=[];for(let p=0;p<${warmup+samples};p++){let sum=0,t=performance.now();for(let i=0;i<${repeats};i++)sum+=f(a[i%a.length]);out.push([sum,performance.now()-t]);}console.log(JSON.stringify(out));`);
const raw=Object.fromEntries(engines.map(n=>[n,[]]));
for(let p=0;p<processes;p++){
 const order=engines.slice(p%engines.length).concat(engines.slice(0,p%engines.length));if(p%2)order.reverse();
 for(const n of order){const r=spawnSync(process.execPath,[driver,n],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);const rows=JSON.parse(r.stdout);assert.equal(rows.length,warmup+samples);assert(rows.every(x=>Object.is(x[0],expected)),n+' checksum');raw[n].push(rows.slice(warmup).map(x=>x[1]));}
}
const median=a=>{a=a.slice().sort((x,y)=>x-y);const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;};
const med=Object.fromEntries(engines.map(n=>[n,median(raw[n].flat())])),best=variants.filter(v=>v[0].startsWith('prior')).map(v=>v[0]).sort((a,b)=>med[a]-med[b])[0];
const report={protocol:{inputs,repeats,warmup,samples,processes,scope:'full checked scalar JS to native Node-API call, all allocation and computation inside each timed call; no prepacking'},sourceSha256:sha(fixture.source),wrapperSha256:sha(wrapper),metadata,raw,medianMs:med,bestPrior:best,speedup:med[best]/med.new,ratioToV8:med.v8/med.new,priorRatioToV8:med.v8/med[best]};
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({medianMs:med,bestPrior:best,speedup:report.speedup,ratioToV8:report.ratioToV8,priorRatioToV8:report.priorRatioToV8}));
