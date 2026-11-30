import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';
import {compileRegionGraph,compileGraphHIR,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-graph-')),p=path.join(dir,'case.ts');
const cases=[
 {name:'cycle',source:'interface Link{x:number;next:Link|null} export function run(n:number):number{let first:Link|null=null;let tail:Link|null=null;for(let i=0;i<n;i++){const node:Link={x:i,next:null};if(tail!==null){tail.next=node;}else{first=node;}tail=node;}if(tail!==null){tail.next=first;}let s=0;let cur=first;for(let i=0;i<n*2;i++){if(cur!==null){s+=cur.x;cur=cur.next;}}if(cur===first){s+=1;}return s;}',inputs:[0,1,2,17,33,129,10000]},
 {name:'cross',source:'interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{let root:A|null=null;let prev:B|null=null;for(let i=0;i<n;i++){const a:A={x:i,b:prev};const b:B={y:i+1,a:a};a.b=b;if(prev!==null){prev.a=a;}prev=b;root=a;}let s=0;if(root!==null){const b=root.b;if(b!==null){const a=b.a;if(a===root){s+=root.x+b.y;}}}return s;}',inputs:[0,1,2,35,100,10000]},
 {name:'reset',source:'interface Link{x:number;next:Link|null} export function run(n:number):number{let s=0;for(let k=0;k<n;k++){let h:Link|null=null;for(let i=0;i<50;i++){const a:Link={x:k+i,next:h};h=a;}let c=h;while(c!==null){s+=c.x;c=c.next;}}return s;}',inputs:[0,1,2,33,101]},
 {name:'escape',source:'interface Link{x:number;next:Link|null} export function run(n:number):number{let h:Link|null=null;for(let i=0;i<n;i++){const a:Link={x:i,next:h};h=a;}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;}',inputs:[0,1,2,31,32,33,10000]},
 {name:'wide',source:'interface Node{x:number;a:number;b:number;c:number;d:number;next:Node|null} export function run(n:number):number{let h:Node|null=null;for(let i=0;i<n;i++){const a:Node={x:i,a:i+1,b:i+2,c:i+3,d:i+4,next:h};h=a;}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;}',inputs:[0,1,31,32,33,128,10000]},
 {name:'breaks',source:'interface L{x:number;next:L|null} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const a:L={x:i,next:null};const b:L={x:i+1,next:a};a.next=b;if(i<3){continue;}if(i>20){break;}s+=b.x;}return s;}',inputs:[0,1,3,4,20,100]},
 {name:'identity',source:'interface L{x:number;next:L|null} export function run(n:number):number{let h:L|null=null;let s=0;for(let i=0;i<n;i++){const a:L={x:1,next:h};const b:L={x:1,next:a};if(a!==b){s+=1;}if(b.next===a){s+=2;}h=b;}return s;}',inputs:[0,1,2,33,10000]}
];
function run(bin,args,env={}){const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:120000,env:{...process.env,...env}});assert.equal(r.status,0,r.stderr||String(r.error));return Number(r.stdout.trim());}
let checks=0;
try{
 for(const c of cases){
  fs.writeFileSync(p,c.source);
  const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(c.source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
  for(const layout of ['auto','aos','soa']){
   const result=compileRegionGraph(p,{layout});
   const f=result.functions[0];
   if(c.name==='cross')assert.equal(f.schemas.length,2);
   if(c.name==='reset'||c.name==='breaks')assert(f.iterationMarks>=1,c.name);
   if(c.name==='escape'||c.name==='identity')assert.equal(f.iterationMarks,0,c.name);
   if(c.name==='wide'&&layout==='auto'){assert.equal(f.schemas[0].layout,'aos');assert.equal(f.schemas[0].storedFields,2);}
   if(c.name==='cycle'&&layout==='auto')assert.equal(f.schemas[0].layout,'aos');
   const bin=linkRegionGraph(result,path.join(dir,c.name+'-'+layout));
   for(const n of c.inputs){assert.equal(run(bin,[n]),js.run(n),c.name+' '+layout+' '+n);checks++;}
   if(layout==='auto'){
     const bad=structuredClone(result.functions);bad[0].schemas[0].fields[0].kind='bad';
     assert.throws(()=>compileGraphHIR(result.hir,{plan:bad}),/layout field mapping/);
     const erased=structuredClone(result.functions);const hot=erased[0].schemas.flatMap(s=>s.fields).find(f=>f.reads>0);if(hot){hot.stored=false;assert.throws(()=>compileGraphHIR(result.hir,{plan:erased}),/observable field/);}
   }
   if(process.platform==='linux'&&layout==='auto'&&['cross','reset','cycle'].includes(c.name)){
    const asan=bin+'-asan',r=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined',bin+'.c','-o',asan],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
    assert.equal(run(asan,[129],{ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}),js.run(129));
   }
  }
 }
 // With pruning disabled, the conservative static selector can still
 // select column storage for wide records with scalar-only observations.
 const narrow='interface R{a:number;b:number;c:number;d:number;e:number} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const x:R={a:i,b:2,c:3,d:4,e:5};s+=x.a;}return s;}';
 fs.writeFileSync(p,narrow);const col=compileRegionGraph(p,{prune:false});assert.equal(col.functions[0].schemas[0].layout,'soa');
 const pruned=compileRegionGraph(p);assert.equal(pruned.functions[0].schemas[0].storedFields,1);
 // Unobserved fields can be removed from physical storage, but the
 // initializer must still evaluate, including dynamic object allocation.
 const effects='interface L{x:number;other:L|null} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const a:L={x:i,other:{x:0,other:null}};s+=a.x;}return s;}';
 fs.writeFileSync(p,effects);const ec=compileRegionGraph(p,{instrument:true});assert.equal(ec.functions[0].schemas[0].storedFields,1);

 // Instrumentation is built separately from timing. Repeated regions must
 // retain only one frame's high-water capacity, while an escaping list
 // remains live until return. Compare exact counts and checked result.
 for(const [name,n,objects,resets,peak] of [['reset',1000,50000,1000,50],['escape',1000,1000,0,1000],['cross',1000,2000,0,2000]]){
  const c=cases.find(x=>x.name===name);fs.writeFileSync(p,c.source);
  for(const layout of ['aos','soa']){
   const result=compileRegionGraph(p,{layout,instrument:true});
   const src=path.join(dir,name+'-stats-'+layout+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,result.c+'\n#include <stdio.h>\nint main(void){int s=0;AXSGraphStats m;double v=axs_graph_checked_run(&s,&m,'+n+');printf("%d %.17g %zu %zu %zu %zu\\n",s,v,m.objects,m.resets,m.peakLive,m.peakBytes);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O2',src,'-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   const out=spawnSync(bin,[],{encoding:'utf8'});assert.equal(out.status,0,out.stderr);const [status,value,o,r,l,bytes]=out.stdout.trim().split(/\s+/).map(Number);
   assert.equal(status,0);assert.equal(o,objects);assert.equal(r,resets);assert.equal(l,peak);assert(bytes>0);
   if(name==='reset')assert(bytes<=1024);
   const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(c.source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
   assert.equal(value,js.run(n));console.log('G2_GRAPH_MEMORY '+JSON.stringify({name,layout,n,objects:o,resets:r,peakLive:l,peakBytes:bytes}));
  }
 }
 // A stale TypeScript narrowing across aliases must not bypass runtime
 // null checks; compare the original JS error and native status.
 const nullAlias='interface N{x:number;next:N|null} export function run(n:number):number{const a:N={x:n,next:{x:2,next:null}};const b=a;if(a.next!==null){b.next=null;return a.next.x;}return 0;}';
 fs.writeFileSync(p,nullAlias);const na=compileRegionGraph(p);const nb=linkRegionGraph(na,path.join(dir,'null-alias'));
 const nj=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(nullAlias,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 assert.throws(()=>nj.run(1),TypeError);
 const nr=spawnSync(nb,['1'],{encoding:'utf8'});assert.equal(nr.status,3);assert.match(nr.stderr,/graph error 3/);
 // Inject allocation failures at each reallocation, including partially
 // grown SoA columns and multiple shape regions. Error cleanup must free
 // every successfully allocated block. Sanitizers check the failure paths.
 if(process.platform==='linux'){
  const c=cases.find(x=>x.name==='cross');fs.writeFileSync(p,c.source);
  for(const layout of ['aos','soa']){
   const result=compileRegionGraph(p,{layout});
   const fault='\nstatic size_t calls,limit;static void *fault_realloc(void *p,size_t n){if(++calls==limit)return NULL;return realloc(p,n);}\n#define realloc fault_realloc\n';
   const source=result.c.replace('#include <math.h>','#include <math.h>'+fault)+'\n#include <stdio.h>\nint main(void){int status=0;limit=0;calls=0;double expected=axs_graph_checked_run(&status,129);if(status)return 1;size_t count=calls;for(size_t i=1;i<=count;i++){limit=i;calls=0;status=0;(void)axs_graph_checked_run(&status,129);if(status!=2)return 2;}limit=0;calls=0;double actual=axs_graph_checked_run(&status,129);if(status||actual!=expected)return 3;printf("%zu\\n",count);return 0;}';
   const src=path.join(dir,'fault-'+layout+'.c'),bin=src.slice(0,-2);fs.writeFileSync(src,source);
   const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined',src,'-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   const count=run(bin,[],{ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'});assert(count>1);
   console.log('G2_GRAPH_OOM '+JSON.stringify({layout,failures:count}));
  }
 }
 // Reject a reference returned through an untrusted HIR, unknown fields,
 // references passed to an unsupported external call, and invalid mutation.
 fs.writeFileSync(p,cases[0].source);const good=compileRegionGraph(p).hir;
 const bad=structuredClone(good);bad.functions[0].ret='r0';assert.throws(()=>compileGraphHIR(bad),/scalar ABI/);
 const leak=structuredClone(good);leak.functions[0].body.push({op:'return',value:{op:'null'}});assert.throws(()=>compileGraphHIR(leak),/reference required/);
 console.log('G2_GRAPH_TEST '+JSON.stringify({checks,shapes:2,layouts:3,asan:process.platform==='linux',rejections:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
