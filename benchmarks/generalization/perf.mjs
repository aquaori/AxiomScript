// Independent-process G3 performance: original external functions are
// unchanged; the appended wrapper supplies a repeated-call workload.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileRegionGraph} from '../../src/region-graph.mjs';
const dir=path.resolve('build/generalization'),perf=path.join(dir,'perf');fs.mkdirSync(perf,{recursive:true});
const manifest=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url)));
function source(id){const x=manifest.sources.find(s=>s.id===id),b=fs.readFileSync(path.join(dir,'source',id,path.basename(x.path)));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),x.blob);return b.toString('utf8');}
// New post-holdout performance cases: multiple physical rows per shape.
const batches=[
 ['batch-same-shape',200000,()=> 'interface A{x:number;next:A|null} export function run(n:number):number{let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i,next:null};const b:A={x:i+2,next:a};a.next=b;if(h!==null&&h.next!==null){s+=h.x+h.next.x;if(h!==a&&h.next!==b)s+=1;}if(a!==b)s+=1;h=a;}return s;}'],
 ['batch-interleaved',200000,()=> 'interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+2,a:a};const c:A={x:i+3,b:b};a.b=b;b.a=c;if(h!==null&&h.b!==null){s+=h.x+h.b.y;if(h.b.a!==null)s+=h.b.a.x;}if(a!==c&&c!==h)s+=1;h=a;}return s;}']
];
// Hand-written C with the same two-generation storage discipline and
// observable scalar/identity operations. This is a native reference
// implementation, not a general C allocator or JS runtime comparison.
const cBatch={
 'batch-same-shape':`#include <stddef.h>
typedef struct A { double x; struct A *next; } A;
double run(double n){
 A rows[2][2]; A *h=NULL; double s=0; unsigned g=0;
 for(double i=0;i<n;i++){
  A *a=&rows[g][0],*b=&rows[g][1]; *a=(A){i,NULL}; *b=(A){i+2,a}; a->next=b;
  if(h&&h->next){s+=h->x+h->next->x;if(h!=a&&h->next!=b)s+=1;}
  if(a!=b)s+=1;h=a;g^=1;
 }return s;
}`,
 'batch-interleaved':`#include <stddef.h>
typedef struct A A;typedef struct B B;
struct A {double x; B *b;};struct B {double y; A *a;};
double run(double n){
 A as[2][2]; B bs[2]; A *h=NULL;double s=0;unsigned g=0;
 for(double i=0;i<n;i++){
  A *a=&as[g][0],*c=&as[g][1]; B *b=&bs[g];
  *a=(A){i,NULL};*b=(B){i+2,a};*c=(A){i+3,b};a->b=b;b->a=c;
  if(h&&h->b){s+=h->x+h->b->y;if(h->b->a)s+=h->b->a->x;}
  if(a!=c&&c!=h)s+=1;h=a;g^=1;
 }return s;
}`
};
const cases=[
 ...batches,
 ['provenance-fresh-cycle',200000,()=> 'interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{const root:A={x:7,b:null};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+1,a:a};a.b=b;if(a.b!==null)s+=a.b.y+root.x;}return s;}'],
 ['provenance-branch-alias',200000,()=> 'interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{const root:A={x:7,b:null};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const c:A={x:i+2,b:null};const b:B={y:i+1,a:a};let q=a;if(i%2===0){q=c;}q.b=b;if(q.b!==null)s+=q.b.y+root.x;}return s;}'],
 ['rolling-two',200000,()=>fs.readFileSync(path.join(dir,'generated/rolling-two.ts'),'utf8')],
 ['rolling-three',200000,()=>fs.readFileSync(path.join(dir,'generated/rolling-three.ts'),'utf8')],
 ['retained-root',200000,()=>fs.readFileSync(path.join(dir,'generated/retained-root.ts'),'utf8')],
 ['pixi-pow2',200000,()=>source('pixi-pow2')+'\nexport function run(n:number):number{let s=0;for(let i=0;i<n;i++){const v=i+1;s+=nextPow2(v)+log2(v);if(isPow2(v)){s+=1;}}return s;}'],
 ['pixi-distance',200000,()=>source('pixi-distance')+'\nexport function run(n:number):number{let s=0;for(let i=0;i<n;i++){s+=squaredDistanceToLineSegment(i%29,i%17,0,0,15,9);}return s;}']
];
const write=(n,s)=>{const p=path.join(perf,n);fs.writeFileSync(p,s);return p;};
function cmd(bin,args){const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
function version(b){try{return cmd(b,['--version']).split('\n')[0];}catch{return null;}}
const clang=process.env.CLANG||'clang',versions={node:process.version,bun:version('bun'),scriptc:version('scriptc'),clang:version(clang)};
const driver=write('driver.c','#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double run(double n);\nstatic double now(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char**argv){if(argc!=4)return 2;double n=atof(argv[1]);int warm=atoi(argv[2]),samples=atoi(argv[3]);for(int j=0;j<warm+samples;j++){double t=now();double v=run(n+j%7);printf("%.17g %.9g\\n",v,now()-t);}return 0;}');
const tsDriver='\nimport {performance} from "node:perf_hooks";\nconst n=Number(process.argv[2]??"0");const warm=Number(process.argv[3]??"0");const samples=Number(process.argv[4]??"1");for(let j=0;j<warm+samples;j++){const t=performance.now();const v=run(n+j%7);console.log(v+" "+(performance.now()-t));}';
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
function stat(xs){const s=[...xs].sort((a,b)=>a-b);return {medianMs:(s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2,p95Ms:s[Math.ceil(s.length*.95)-1],p99Ms:s[Math.ceil(s.length*.99)-1],samples:xs};}
const rows=[];
for(const [name,n,getSource] of cases){
 const row={name,n,results:{},missing:{},plans:{}};rows.push(row);
 const engines={};const attempt=(name,f)=>{try{engines[name]=f();}catch(e){row.missing[name]=String(e.message||e).slice(0,1200);}};
 try{
  const text=getSource(),src=write(name+'.ts',text),app=write(name+'.mjs',transpile(text+tsDriver));
  const oracle=(await import('data:text/javascript;base64,'+Buffer.from(transpile(text)).toString('base64'))).run;
  const expected=Array.from({length:7},(_,i)=>oracle(n+i));
  engines.v8=[process.execPath,app];
  const configs=[['axs-old-region',{ringReuse:false,extentChecks:true}],['axs-ring-checked',{ringReuse:true,extentChecks:true,ringStack:false}],['axs-ring-heap',{ringReuse:true,ringStack:false}],['axs-auto',{}]];
  if(name.startsWith('batch-'))configs.push(['axs-no-generation',{generationRing:false}]);
  if(name.startsWith('provenance-'))configs.push(['axs-no-provenance',{provenanceMarks:false}]);
  if(cBatch[name])attempt('c-fixed-region',()=>{const bin=path.join(perf,name+'-c'),p=write(name+'-reference.c',cBatch[name]);cmd(clang,['-O3','-fno-fast-math','-ffp-contract=off',p,driver,'-o',bin]);return [bin];});
  if(name.startsWith('pixi-'))configs.push(['axs-compute-base',{integerFacts:false,inlineScalar:false}],['axs-range-only',{inlineScalar:false}],['axs-inline-only',{integerFacts:false}],['axs-legacy-u32',{bitwiseBits:false}]);
  for(const [label,opts] of configs){
   attempt(label,()=>{
    const t=performance.now(),r=compileRegionGraph(src,{entries:['run'],...opts});
    if(name.startsWith('batch-')&&label==='axs-auto')assert(r.functions.find(f=>f.name==='run').generationRing,'expected fixed allocation batch');
    if(name.startsWith('provenance-')&&label==='axs-auto')assert(r.functions.find(f=>f.name==='run').provenanceMarks===1,'expected provenance rollback');
    row.plans[label]={functions:r.functions,compileMs:performance.now()-t};
    const bin=path.join(perf,name+'-'+label),p=write(name+'-'+label+'.c',r.c+'\ndouble run(double n){return axs_graph_run(n);}');
    cmd(clang,['-O3','-fno-fast-math','-ffp-contract=off',p,driver,'-lm','-o',bin]);return [bin];
   });
  }
  if(versions.bun)attempt('bun-aot',()=>{const bin=path.join(perf,name+'-bun');cmd('bun',['build','--compile','--aot',app,'--outfile',bin]);return [bin];});else row.missing['bun-aot']='unavailable';
  if(versions.scriptc)attempt('scriptc',()=>{const bin=path.join(perf,name+'-scriptc');cmd('scriptc',['build',write(name+'-scriptc.ts',text+tsDriver),'--optimization=speed','-o',bin]);return [bin];});else row.missing.scriptc='unavailable';
  const raw={};
  for(const [label,[bin,...args]] of Object.entries(engines)){
   try{const out=cmd(bin,[...args,n,0,7]).split('\n').map(l=>l.split(/\s+/).map(Number));assert.deepEqual(out.map(v=>v[0]),expected);raw[label]=[];}
   catch(e){row.missing[label]='oracle: '+String(e.message||e).slice(0,1000);}
  }
  const names=Object.keys(raw);
  for(let round=0;round<3;round++)for(let j=0;j<names.length;j++){
   const name=names[(round+j)%names.length],[bin,...args]=engines[name];
   if(row.missing[name])continue;
   try{
    const out=cmd(bin,[...args,n,8,12]).split('\n').map(l=>l.split(/\s+/).map(Number));assert.equal(out.length,20);for(let k=0;k<out.length;k++){assert.equal(out[k][0],expected[k%7]);assert(Number.isFinite(out[k][1])&&out[k][1]>=0);}
    raw[name].push(...out.slice(8).map(x=>x[1]));
   }catch(e){row.missing[name]='timing: '+String(e.message||e).slice(0,1000);}
  }
  for(const [label,x] of Object.entries(raw)){if(row.missing[label]||x.length!==36)continue;const [bin,...args]=engines[label];const a=stat(x);try{const f=path.join(perf,'rss.txt');cmd('/usr/bin/time',['-f','%M','-o',f,bin,...args,n,8,12]);a.rssKiB=Number(fs.readFileSync(f,'utf8'));}catch{}row.results[label]=a;}
 }catch(e){row.setupFailure=String(e.message||e).slice(0,1200);}
 console.log('G3_PERF '+JSON.stringify({...row,results:Object.fromEntries(Object.entries(row.results).map(([k,{samples,...v}])=>[k,v]))}));
}
write('report.json',JSON.stringify({cpu:os.cpus()[0]?.model,versions,method:'3 fresh processes x 8 warmups and 12 timed calls; rotated order; exact scalar results each sample; old-region toggle is current backend with ring and extent optimizations disabled, not original commit; compute-base disables integer certificates and scalar inlining; legacy-u32 isolates conversion implementation; ring-heap versus auto isolates stack backing for certified rings; external functions unchanged with appended driver; no fast-math; process RSS measured separately',rows},null,2)+'\n');
console.log('G3_PERF_DONE '+JSON.stringify({cpu:os.cpus()[0]?.model,versions,missing:rows.map(r=>({name:r.name,missing:r.missing,setup:r.setupFailure}))}));
assert(rows.every(r=>r.results.v8&&r.results['axs-auto']&&(!r.name.startsWith('batch-')||r.results['axs-no-generation']&&r.results['c-fixed-region'])&&(!r.name.startsWith('provenance-')||r.results['axs-no-provenance'])),'required G3 performance case did not validate');
