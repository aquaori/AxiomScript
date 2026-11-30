import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {compileIR,linkIR} from '../../src/axs.mjs';
import {ts} from '../../src/compiler.mjs';
const dir=path.resolve('build/feasibility');fs.mkdirSync(dir,{recursive:true});
const clang=process.env.CLANG||'clang',flags=['-O3','-fno-fast-math','-ffp-contract=off'];
const cases=[
 {name:'numeric',n:500000,ts:'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){s=s+(i*0.25+1)/(i+2);}return s;}',c:'double run(double n){double s=0;for(double i=0;i<n;i++)s=s+(i*.25+1)/(i+2);return s;}',rust:'let mut s=0.;let mut i=0.;while i<n{s=s+(i*0.25+1.)/(i+2.);i+=1.;}s',as:'export function run(n:f64):f64{let s:f64=0;for(let i:f64=0;i<n;i++){s=s+(i*0.25+1)/(i+2);}return s;}'},
 {name:'cycle',n:500000,ts:'interface Link{x:number;next:Link|null} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const a:Link={x:i,next:null};const b={x:i+1,next:a};a.next=b;s=s+a.next.x+b.next.x;}return s;}',c:'double run(double n){double s=0;for(double i=0;i<n;i++){s=s+(i+1)+i;}return s;}',rust:'let mut s=0.;let mut i=0.;while i<n{s=s+(i+1.)+i;i+=1.;}s',as:'class Link{x:f64;next:Link|null=null;constructor(x:f64){this.x=x;}} export function run(n:f64):f64{let s:f64=0;for(let i:f64=0;i<n;i++){let a=new Link(i),b=new Link(i+1);a.next=b;b.next=a;s=s+a.next!.x+b.next!.x;}return s;}'},
 {name:'record',n:500000,ts:'export function run(n:number):number{let a={x:1,y:2};for(let i=0;i<n;i++){a={x:a.y+i,y:a.x+1};}return a.x*100+a.y;}',c:'double run(double n){double x=1,y=2;for(double i=0;i<n;i++){double a=y+i,b=x+1;x=a;y=b;}return x*100+y;}',rust:'let(mut x,mut y)=(1.,2.);let mut i=0.;while i<n{let a=y+i;let b=x+1.;x=a;y=b;i+=1.;}x*100.+y',as:'class P{x:f64;y:f64;constructor(x:f64,y:f64){this.x=x;this.y=y;}} export function run(n:f64):f64{let a=new P(1,2);for(let i:f64=0;i<n;i++){a=new P(a.y+i,a.x+1);}return a.x*100+a.y;}'},
 {name:'owned',n:12000,ts:'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){let len=64;if(i>n/2){len=96;}const a=new Float64Array(len);for(let j=0;j<a.length;j++){a[j]=i+j;}for(let j=a.length-1;j>=0;j--){s+=(a[j]??0)*0.25;}}return s;}',c:'double run(double n){double s=0;for(double i=0;i<n;i++){int len=i>n/2?96:64;double *a=calloc(len,sizeof(double));if(!a)abort();for(int j=0;j<len;j++)a[j]=i+j;for(int j=len-1;j>=0;j--)s+=a[j]*.25;free(a);}return s;}',rust:'let mut s=0.;let mut i=0.;while i<n{let len=if i>n/2.{96}else{64};let mut a=vec![0.;len];for j in 0..len{a[j]=i+j as f64;}for j in (0..len).rev(){s+=a[j]*0.25;}i+=1.;}s',as:'export function run(n:f64):f64{let s:f64=0;for(let i:f64=0;i<n;i++){let len:i32=i>n/2?96:64;let a=new Float64Array(len);for(let j:i32=0;j<a.length;j++){a[j]=i+<f64>j;}for(let j:i32=a.length-1;j>=0;j--){s+=a[j]*0.25;}}return s;}'},
 {name:'regions',n:12000,ts:'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){{let len=128;const a=new Float64Array(len);for(let j=0;j<a.length;j++){a[j]=i+j;}for(let j=a.length-1;j>=0;j--){s+=(a[j]??0)*0.25;}}{let len=256;const b=new Float64Array(len);for(let j=0;j<b.length;j++){b[j]=i-j;}for(let j=b.length-1;j>=0;j--){s+=(b[j]??0)*0.5;}}}return s;}',c:'double run(double n){double s=0;double a[256];for(double i=0;i<n;i++){for(int j=0;j<128;j++)a[j]=i+j;for(int j=127;j>=0;j--)s+=a[j]*.25;for(int j=0;j<256;j++)a[j]=i-j;for(int j=255;j>=0;j--)s+=a[j]*.5;}return s;}',rust:'let mut s=0.;let mut i=0.;let mut a=[0.;256];while i<n{for j in 0..128{a[j]=i+j as f64;}for j in (0..128).rev(){s+=a[j]*0.25;}for j in 0..256{a[j]=i-j as f64;}for j in (0..256).rev(){s+=a[j]*0.5;}i+=1.;}s',as:'export function run(n:f64):f64{let s:f64=0;for(let i:f64=0;i<n;i++){{let a=new Float64Array(128);for(let j:i32=0;j<a.length;j++){a[j]=i+<f64>j;}for(let j:i32=a.length-1;j>=0;j--)s+=a[j]*0.25;}{let b=new Float64Array(256);for(let j:i32=0;j<b.length;j++){b[j]=i-<f64>j;}for(let j:i32=b.length-1;j>=0;j--)s+=b[j]*0.5;}}return s;}'}
];
function cmd(bin,args,options={}){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024,...options});if(r.error||r.status!==0)throw Error(bin+' '+args.join(' ')+'\n'+(r.error?.message||r.stderr||r.stdout));return r.stdout.trim();}
function version(bin,args=['--version']){try{return cmd(bin,args).split('\n')[0];}catch{return null;}}
function write(name,data){const p=path.join(dir,name);fs.writeFileSync(p,data);return p;}
const driver=write('driver.c','#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\n#ifdef AXS\nextern double axs_fn_run(double);\n#define run axs_fn_run\n#else\nextern double run(double);\n#endif\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!=4)return 2;double n=atof(argv[1]);int warm=atoi(argv[2]),samples=atoi(argv[3]);for(int j=0;j<warm+samples;j++){double t=now();double v=run(n+j%7);double ms=now()-t;printf("%.17g %.9g\\n",v,ms);}return 0;}');
const jsDriver='const [n,warm,samples]=process.argv.slice(2).map(Number);for(let j=0;j<warm+samples;j++){let t=performance.now();let v=run(n+j%7);let ms=performance.now()-t;console.log(v+" "+ms);}';
const wasmDriver="import fs from 'node:fs';const {instance}=await WebAssembly.instantiate(fs.readFileSync(new URL('./MODULE',import.meta.url)),{env:{abort(){throw Error('wasm abort')}}});const run=instance.exports.run;";
const missing=[],rows=[],versions={node:process.version,clang:version(clang),rust:version('rustc'),bun:version('bun'),asc:null,scriptc:version('scriptc')};
const asc=process.env.AXS_ASC;
if(asc)versions.asc=version(process.execPath,[asc,'--version']);
function stat(xs){let s=[...xs].sort((a,b)=>a-b);const q=p=>s[Math.ceil(s.length*p)-1];return {medianMs:(s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2,p95Ms:q(.95),p99Ms:q(.99),minMs:s[0],maxMs:s.at(-1),samples:xs};}
function parse(out){return out.split('\n').map(l=>l.trim().split(/\s+/).map(Number));}
for(const c of cases){
 const name=c.name,file=write(name+'.ts',c.ts),js=ts.transpileModule(c.ts,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const app=write(name+'.mjs',js+'\n'+jsDriver),engines=[],builds={};
 const add=(label,bin,args,bytes,ms)=>{engines.push({label,bin,args,bytes,buildMs:ms});};
 const attempt=(label,fn)=>{try{fn();}catch(e){missing.push({case:name,engine:label,reason:String(e).slice(-1600)});}};
 add('v8',process.execPath,[app],fs.statSync(process.execPath).size,null);
 attempt('c',()=>{const start=performance.now(),src=write(name+'.c','#include <stdlib.h>\n'+c.c),bin=path.join(dir,name+'-c');cmd(clang,[...flags,src,driver,'-o',bin]);add('c',bin,[],fs.statSync(bin).size,performance.now()-start);});
 if(versions.rust)attempt('rust',()=>{const start=performance.now(),src=write(name+'.rs','#[no_mangle] pub extern "C" fn run(n:f64)->f64{'+c.rust+'}'),lib=path.join(dir,name+'.a'),bin=path.join(dir,name+'-rust');cmd('rustc',['--edition=2021','-O','--crate-type','staticlib','-C','panic=abort',src,'-o',lib]);cmd(clang,[...flags,driver,lib,'-ldl','-lpthread','-lm','-o',bin]);add('rust',bin,[],fs.statSync(bin).size,performance.now()-start);});
 for(const memory of ['auto','heap','stack','scalar'])attempt('axs-'+memory,()=>{const start=performance.now(),r=compileIR(file,{memory}),ll=write(name+'-'+memory+'.ll',r.llvm),bin=path.join(dir,name+'-axs-'+memory);cmd(clang,[...flags,'-DAXS',ll,driver,'-o',bin]);builds['axs-'+memory]={plan:r.memory_plan,llvmBytes:r.llvm.length,compileLinkMs:performance.now()-start};add('axs-'+memory,bin,[],fs.statSync(bin).size,performance.now()-start);});
 if(name==='regions'){
   const budget=2048,base=compileIR(file,{frameBudget:budget}),f=base.memory_plan.functions[0];
   assert.equal(f.owned_regions.length,1);assert.equal(f.owned_sites.length,2);assert.equal(f.owned_frame_bytes,2048);assert.equal(f.heap_sites,0);
   for(const label of ['axs-budget-reuse','axs-budget-no-reuse']){
     const start=performance.now();let r=base;
     if(label.endsWith('no-reuse')){
       const plan=structuredClone(base.memory_plan),p=plan.functions[0];
       const id=Object.keys(p.owned_stack).find(k=>p.owned_stack[k]===256);
       p.owned_stack={[id]:256};p.owned_regions=[{members:[Number(id)],bytes:2048}];p.heap_sites=1;
       r=compileIR(file,{frameBudget:budget,plan:write('regions-no-reuse.json',JSON.stringify(plan))});
     }
     const ll=write(label+'.ll',r.llvm),bin=path.join(dir,label);cmd(clang,[...flags,'-DAXS',ll,driver,'-o',bin]);builds[label]={plan:r.memory_plan,llvmBytes:r.llvm.length,compileLinkMs:performance.now()-start};add(label,bin,[],fs.statSync(bin).size,performance.now()-start);
   }
 }
 attempt('axs-wasm',()=>{const start=performance.now(),bin=linkIR(compileIR(file,{target:'wasm'}),path.join(dir,name+'-axs.wasm'),{target:'wasm',opt:'3'});const app=write(name+'-axs-wasm.mjs',wasmDriver.replace('MODULE',path.basename(bin))+jsDriver);add('axs-wasm',process.execPath,[app],fs.statSync(bin).size,performance.now()-start);});
 if(versions.bun){
   add('bun-jit','bun',[app],null,null);
   for(const aot of [false,true])attempt(aot?'bun-aot':'bun-exe',()=>{const start=performance.now(),bin=path.join(dir,name+(aot?'-bun-aot':'-bun'));cmd('bun',['build','--compile',...(aot?['--aot']:[]),app,'--outfile',bin]);add(aot?'bun-aot':'bun-exe',bin,[],fs.statSync(bin).size,performance.now()-start);});
 }
 if(versions.scriptc)attempt('scriptc-native',()=>{
   const start=performance.now();
   // Same kernel verbatim. Only the executable timing/argument harness differs.
   const driver='import { performance } from "node:perf_hooks";\nconst n=Number(process.argv[2] ?? "0");const warm=Number(process.argv[3] ?? "0");const samples=Number(process.argv[4] ?? "1");for(let j=0;j<warm+samples;j++){const t=performance.now();const v=run(n+j%7);const ms=performance.now()-t;console.log(v+" "+ms);}';
   const source=write(name+'.scriptc.ts',c.ts+'\n'+driver),bin=path.join(dir,name+'-scriptc');
   cmd('scriptc',['build',source,'--optimization=speed','-o',bin]);
   add('scriptc-native',bin,[],fs.statSync(bin).size,performance.now()-start);
 });else missing.push({case:name,engine:'scriptc-native',reason:'scriptc unavailable'});
 if(asc)attempt('as-gc',()=>{const start=performance.now(),src=write(name+'.as.ts',c.as),bin=path.join(dir,name+'-as.wasm');cmd(process.execPath,[asc,src,'--outFile',bin,'--optimize','--runtime','incremental']);const app=write(name+'-as.mjs',wasmDriver.replace('MODULE',path.basename(bin))+jsDriver);add('as-gc',process.execPath,[app],fs.statSync(bin).size,performance.now()-start);});
 const oracle=parse(cmd(process.execPath,[app,String(c.n),'0','7'])).map(x=>x[0]);
 const results={};
 for(const e of engines){try{
   const check=parse(cmd(e.bin,[...e.args,String(c.n),'0','7']));assert.deepEqual(check.map(x=>x[0]),oracle,e.label);
   results[e.label]={bytes:e.bytes,buildMs:e.buildMs,warmup:[],samples:[],cold:[],rssKiB:null};
 }catch(err){missing.push({case:name,engine:e.label,reason:'oracle '+String(err).slice(-1200)});}}
 const active=engines.filter(e=>results[e.label]);
 for(let round=0;round<3;round++)for(let k=0;k<active.length;k++){
   const e=active[(k+round)%active.length],r=results[e.label],warm=12,samples=40;
   const out=parse(cmd(e.bin,[...e.args,String(c.n),String(warm),String(samples)]));assert.equal(out.length,warm+samples);
   for(let j=0;j<out.length;j++){assert.equal(out[j][0],oracle[j%7]);assert(Number.isFinite(out[j][1])&&out[j][1]>=0);}
   r.warmup.push(out.slice(0,warm).map(x=>x[1]));r.samples.push(out.slice(warm).map(x=>x[1]));
 }
 for(let round=0;round<9;round++)for(let k=0;k<active.length;k++){
   const e=active[(k+round)%active.length],t=performance.now();cmd(e.bin,[...e.args,'0','0','1']);results[e.label].cold.push(performance.now()-t);
 }
 for(const e of active){
   const r=results[e.label];
   try{const f=path.join(dir,'rss.tmp');cmd('/usr/bin/time',['-f','%M','-o',f,e.bin,...e.args,String(c.n),'12','40']);r.rssKiB=Number(fs.readFileSync(f,'utf8').trim());}catch{}
   r.hot=stat(r.samples.flat());r.launch=stat(r.cold);r.processMedians=r.samples.map(x=>stat(x).medianMs);
 }
 let gc=null;try{const trace=cmd(process.execPath,['--trace-gc',app,String(c.n),'12','40']);gc={scavenge:(trace.match(/Scavenge/g)||[]).length,major:(trace.match(/Mark-(?:Compact|sweep)/gi)||[]).length};}catch{}
 rows.push({name,n:c.n,results,builds,gc,oracle});
 console.log('FEASIBILITY_CASE '+JSON.stringify({name,n:c.n,results:Object.fromEntries(Object.entries(results).map(([k,v])=>[k,{medianMs:v.hot.medianMs,p95Ms:v.hot.p95Ms,p99Ms:v.hot.p99Ms,launchMs:v.launch.medianMs,rssKiB:v.rssKiB,bytes:v.bytes,buildMs:v.buildMs,processMedians:v.processMedians}])),gc,missing:missing.filter(x=>x.case===name)}));
}
const report={version:1,cpu:os.cpus()[0]?.model,platform:process.platform,arch:process.arch,versions,method:'3 fresh processes x 12 warmup and 40 measured calls; rotated process order; exact 7 input checks and all timed checksums; CLOCK_MONOTONIC/performance.now wall; 9 separate process launches with n=0; separate one-process peak RSS; empirical p99, not service SLO; C/Rust hand scalarized cycle/record; AS class-based adaptation; no fast-math; no JS engine in native drivers; scriptc static speed mode, unchanged TS kernel and separate typed timing driver.',rows,missing};
write('report.json',JSON.stringify(report,null,2)+'\n');
console.log('FEASIBILITY_DONE '+JSON.stringify({cpu:report.cpu,versions,missing}));
assert(rows.every(r=>r.results['axs-auto']&&r.results.c&&r.results.v8),'required baseline missing');
const rg=rows.find(r=>r.name==='regions');assert(rg.results['axs-budget-reuse']&&rg.results['axs-budget-no-reuse'],'required G2 ablation missing');
