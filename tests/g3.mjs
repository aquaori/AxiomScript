import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';
import {compileRegionGraph,compileGraphHIR,linkRegionGraph} from '../src/region-graph.mjs';
import {compileIR,linkIR} from '../src/axs.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g3-')),file=path.join(dir,'source.ts');
const js=async s=>(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
const exec=(bin,args)=>{const r=spawnSync(bin,args.map(v=>Object.is(v,-0)?'-0':String(v)),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();};
const number=s=>s==='inf'?Infinity:s==='-inf'?-Infinity:Number(s);
const cases=[
 ['two','interface R{x:number;y:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let s=0;for(let i=0;i<n;i++){b=a;a={x:i,y:2};if(b!==null){s+=b.x;}s+=a.x;}return s;}',2],
 ['three','interface R{x:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let c:R|null=null;let s=0;for(let i=0;i<n;i++){c=b;b=a;a={x:i};if(c!==null){s+=c.x;}if(b!==null){s+=b.x;}if(a!==b){s+=1;}}return s;}',3],
 ['retain','interface R{x:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let s=0;for(let i=0;i<n;i++){a={x:i};if(b===null){b=a;}s+=a.x;}if(b!==null){s+=b.x;}return s;}',3],
 ['retain-late','interface R{x:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let s=0;for(let i=0;i<n;i++){a={x:i};if(i>3&&b===null){b=a;}s+=a.x;}if(b!==null){s+=b.x;}return s;}',null],
 ['linked','interface R{x:number;next:R|null} export function run(n:number):number{let a:R|null=null;for(let i=0;i<n;i++){a={x:i,next:a};}let s=0;while(a!==null){s+=a.x;a=a.next;}return s;}',null],
 ['conditional','interface R{x:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let s=0;for(let i=0;i<n;i++){b=a;if(i>4){a={x:i};}if(b!==null){s+=b.x;}}return s;}',null],
 ['same','interface R{x:number} export function run(n:number):number{let a:R|null=null;let b:R|null=null;let s=0;for(let i=0;i<n;i++){b=a;a={x:i};if(a!==b){s+=1;}if(b!==null){b.x+=1;s+=b.x;}}return s;}',null],
 ['scalar-call','function helper(x:number):number{const p={x:x,y:x+1};return p.x+p.y;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){s+=helper(i);}return s;}',null],
 ['definite','export function run(n:number):number{let a;let b;if(n>0){a=n;b=n+1;}else{a=-n;b=2;}return a+b;}',null]
];
let checks=0;
try{
 for(const [name,source,cap] of cases){
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const opts of [{},{ringReuse:false},{extentChecks:true},{layout:'soa'},{ringStack:false},{layout:'soa',ringStack:false}]){
   const r=compileRegionGraph(file,{entries:['run'],...opts});const f=r.functions.find(f=>f.name==='run');assert.equal(f.ringCapacity,opts.ringReuse===false?null:cap,name);assert.equal(f.pinnedSlots,opts.ringReuse!==false&&name==='retain'?1:0);assert.equal(f.ringStorage,opts.ringReuse===false||cap===null?null:opts.ringStack===false?'heap':'stack');
   const bin=linkRegionGraph(r,path.join(dir,name+'-'+checks),{entry:'run'});
   for(const n of [0,1,2,3,17,33,101,10000]){assert.equal(number(exec(bin,[n])),oracle(n),name);checks++;}
  }
  if(cap!==null||name==='retain-late'){
   for(const reuse of [false,true]){
    const r=compileRegionGraph(file,{entries:['run'],instrument:true,ringReuse:reuse});
    const src=path.join(dir,name+'-stats-'+reuse+'.c'),bin=src.slice(0,-2);
    fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(void){int s=0;AXSGraphStats m;double v=axs_graph_checked_run(&s,&m,100000);printf("%d %.17g %zu %zu\\n",s,v,m.peakLive,m.peakBytes);return 0;}');
    const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
    const [status,value,peak,bytes]=exec(bin,[]).split(/\s+/).map(Number);assert.equal(status,0);assert.equal(value,oracle(100000));assert.equal(peak,reuse&&cap!==null?cap:100000);
    console.log('G3_RING '+JSON.stringify({name,reuse,capacity:cap,peak,bytes}));
   }
  }
 }
 // Independent untrusted HIR check: missing else assignment must not read
 // an uninitialized native variable even if the type constraints resolve.
 fs.writeFileSync(file,cases.at(-1)[1]);const h=compileRegionGraph(file).hir;
 const forged=structuredClone(h);forged.functions[0].body.find(x=>x.op==='if').no=[];
 assert.throws(()=>compileGraphHIR(forged),/uninitialized/);
 const ops=['&','|','^','<<','>>','>>>','%'];
 const inputs=[[-1,0],[-2147483648,31],[4294967297,1],[-4294967297,33],[1.9,-1.5],[NaN,7],[Infinity,Infinity],[-0,2],[3,0],[1e40,2],[1e-300,2],[2147483648,32]];
 for(const op of ops){
  const s='export function run(a:number,b:number):number{return a '+op+' b;}';
  fs.writeFileSync(file,s);const f=await js(s),r=compileRegionGraph(file),bin=linkRegionGraph(r,path.join(dir,'op-'+ops.indexOf(op)));
  for(const args of inputs){assert(Object.is(number(exec(bin,args)),f(...args)),op+' '+args);checks++;}
 }
 // Independently validate the emitted ToUint32 helper against V8 on raw
 // binary64 samples, including negative zero, NaNs, subnormals and wide exponents.
 if(os.endianness()==='LE'){
  fs.writeFileSync(file,'export function run(x:number):number{return x>>>0;}');
  const count=262144,buf=Buffer.alloc(count*12);let seed=0x91bc2a45;
  const rnd=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
  for(let i=0;i<count;i++){
   const o=i*12;
   if(i%3===0)buf.writeDoubleLE((rnd()|0)/8,o);
   else if(i%3===1){buf.writeUInt32LE(rnd(),o);buf.writeUInt32LE(rnd(),o+4);}
   else buf.writeDoubleLE((rnd()|0)*2**(rnd()%55-5),o);
   if(i<12)buf.writeDoubleLE([0,-0,NaN,Infinity,-Infinity,2**32,-(2**32),2**53,-(2**53),2**84,-(2**84),Number.MIN_VALUE][i],o);
   buf.writeUInt32LE(buf.readDoubleLE(o)>>>0,o+8);
  }
  const input=path.join(dir,'numeric.bin');fs.writeFileSync(input,buf);
  for(const bitwiseBits of [false,true]){
   const r=compileRegionGraph(file,{bitwiseBits}),src=path.join(dir,'u32-'+bitwiseBits+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(int argc,char **argv){if(argc!=2)return 2;FILE *f=fopen(argv[1],"rb");if(!f)return 3;for(size_t i=0;i<'+count+';i++){double x;uint32_t y;int status=0;if(fread(&x,8,1,f)!=1||fread(&y,4,1,f)!=1)return 4;double v=axs_graph_checked_run(&status,x);if(status||v!=(double)y)return 5;}fclose(f);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O2','-g','-fno-fast-math','-ffp-contract=off','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   exec(bin,[input]);checks+=count;
  }
 }
 const truth='export function run(n:number):boolean{return !!n;}';fs.writeFileSync(file,truth);
 const tr=linkRegionGraph(compileRegionGraph(file),path.join(dir,'truth'));
 for(const n of [0,-0,1,-1,NaN,Infinity,-Infinity]){assert.equal(number(exec(tr,[n])),Number(!!n));checks++;}
 // Reference helpers share the caller's handles, including alias mutations.
 // Integer certificates must not silently narrow external parameters.
 const math=[
 ['export function run(n:number):number{let s=0;for(let i=0;i<n;i++){s+=i%7;}return s;}',true],
 ['function mod(x:number):number{return x%7;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){s+=mod(i);}return s;}',true],
 ['export function run(n:number):number{let s=n%7;n=3;return s;}',false],
 ['export function run(n:number):number{let s=n%7;if(n>0){n=1;}return s;}',false],
 ['export function run(n:number):number{let i=0;let s=0;while(i<n){s+=(i&7)>>>1;i++;}return s;}',true]
 ];
 for(const [j,[source,canonical]] of math.entries()){
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const options of [{},{integerFacts:false},{inlineScalar:false}]){
   const rr=compileRegionGraph(file,{entries:['run'],...options});
   if(canonical&&options.integerFacts!==false)assert(rr.functions.find(f=>f.name==='run').integerCounters>=1);
   const bin=linkRegionGraph(rr,path.join(dir,'integer-'+j+'-'+checks),{entry:'run'});
   for(const n of [-9,-0,0,.5,1,7,17,101,NaN]){assert(Object.is(number(exec(bin,[n])),oracle(n)));checks++;}
  }
 }
 const refs=[
 'interface R{x:number;y:number} function make(x:number):R{return {x:x,y:2};} function mutate(a:R):number{a.x+=1;return a.x;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const p=make(i);const q=p;s+=mutate(q)+p.x;}return s;}',
 'interface R{x:number;next:R|null} function make(x:number):R{return {x:x,next:null};} function join(a:R,b:R):R{a.next=b;return a;} function alias(a:R):R{return a;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const a=make(i);const b=make(i+1);const c=alias(join(a,b));if(c===a&&c.next===b){s+=b.x;}}return s;}',
 'interface R{x:number} function make(x:number):R{return {x:x};} function choose(a:R,b:R,flag:boolean):R{let c;if(flag){c=a;}else{c=b;}return c;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const a=make(i);const b=make(i+3);const c=choose(a,b,i>3);c.x+=2;s+=a.x+b.x;}return s;}'
 ];
 for(const [i,s] of refs.entries()){
  fs.writeFileSync(file,s);const f=await js(s),r=compileRegionGraph(file,{entries:['run']});assert(r.hir.inline_functions.length>=2);
  for(const layout of ['aos','soa']){
   const rr=compileRegionGraph(file,{entries:['run'],layout}),bin=linkRegionGraph(rr,path.join(dir,'refs-'+i+'-'+layout));
   for(const n of [0,1,3,17,33,10000]){assert.equal(number(exec(bin,[n])),f(n));checks++;}
  }
  if(i===0){const forged=structuredClone(r.hir);forged.functions[0].body.push({op:'return',value:{op:'inline',params:[],args:[],body:[],result:{op:'num',bits:'0000000000000000'}}});assert.throws(()=>compileGraphHIR(forged),/internal inline/);}
 }
 // Read-only older roots must not force unrelated young allocations to
 // survive until function exit. Scalar writes are allowed, reference
 // writes and outer-handle rebinding must keep the region alive.
 const lifetime=[
 ['nested-read','export function run(n:number):number{const root={x:7};let s=0;for(let i=0;i<n;i++){const o={x:i};for(let j=0;j<3;j++){const p={x:j};s+=p.x+o.x+root.x;}}return s;}',2,3],
 ['scalar-write','export function run(n:number):number{const root={x:0};for(let i=0;i<n;i++){const p={x:i};root.x+=p.x;}return root.x;}',1,2],
 ['alias-write','interface R{x:number;next:R|null} export function run(n:number):number{const root:R={x:0,next:null};for(let i=0;i<n;i++){const p:R={x:i,next:null};const q=root;q.next=p;}return root.next===null?0:root.next.x;}',0,null],
 ['external-rebind','interface R{x:number} export function run(n:number):number{let root:R|null=null;for(let i=0;i<n;i++){const p:R={x:i};root=p;}return root===null?0:root.x;}',0,null],
 ['inner-escape','interface R{x:number;next:R|null} export function run(n:number):number{const root:R={x:0,next:null};let s=0;for(let i=0;i<n;i++){for(let j=0;j<3;j++){const p:R={x:i+j,next:null};root.next=p;}if(root.next!==null)s+=root.next.x;}return s;}',0,null],
 ['old-ref-in-new','interface R{x:number;next:R|null} export function run(n:number):number{const root:R={x:9,next:null};let s=0;for(let i=0;i<n;i++){const p:R={x:i,next:root};if(p.next!==null)s+=p.next.x+p.x;}return s;}',1,2]
 ];
 for(const [name,source,marks,peak] of lifetime){
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const layout of ['aos','soa'])for(const readOnlyMarks of [false,true]){
   const r=compileRegionGraph(file,{layout,readOnlyMarks,instrument:true});
   assert.equal(r.functions[0].iterationMarks,readOnlyMarks?marks:0,name);
   const src=path.join(dir,'lifetime-'+name+'-'+layout+'-'+readOnlyMarks+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(int argc,char **argv){if(argc!=2)return 2;int st=0;AXSGraphStats m;double v=axs_graph_checked_run(&st,&m,strtod(argv[1],0));printf("%d %.17g %zu %zu\\n",st,v,m.peakLive,m.peakBytes);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fno-fast-math','-ffp-contract=off','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   for(const n of [0,1,3,17,100000]){
    const [st,v,live,bytes]=exec(bin,[n]).split(/\s+/).map(Number);assert.equal(st,0);assert.equal(v,oracle(n),name);checks++;
    if(n===100000){if(readOnlyMarks&&peak!==null)assert.equal(live,peak,name);console.log('G3_LIFETIME '+JSON.stringify({name,layout,readOnlyMarks,live,bytes}));}
   }
  }
 }
 // Heterogeneous generations: reference cycles stay within a generation.
 const groupCases=[
 ['cycle','let a:A|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+1,a:x};x.b=y;if(a!==null&&a.b!==null){s+=a.b.y;if(a!==x&&a.b!==y){s+=1;}}a=x;}return s;',true],
 ['alias-cycle','let a:A|null=null;let b:B|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+2,a:x};const z=x;z.b=y;if(b!==null&&b.a!==null){b.a.x+=1;s+=b.a.x;}a=x;b=y;}if(a!==null)s+=a.x;return s;',true],
 ['cross-generation','let a:A|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+1,a:a};x.b=y;if(a!==null)s+=a.x;a=x;}return s;',false],
 ['conditional-retain','let a:A|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+1,a:x};x.b=y;if(a===null){a=x;}s+=a.x;}return s;',false],
 ['old-write','let a:A|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+1,a:x};x.b=y;if(a!==null){a.b=y;s+=a.x;}a=x;}return s;',false],
 ['skipped','let a:A|null=null;let s=0;for(let i=0;i<n;i++){const x:A={x:i,b:null};const y:B={y:i+1,a:x};x.b=y;if(i%2===0){continue;}a=x;s+=y.y;}return s;',false]
 ];
 for(const [name,body,eligible] of groupCases){
  const source='interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{'+body+'}';
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const layout of ['aos','soa'])for(const options of [{generationRing:false},{},{ringStack:false}]){
   const r=compileRegionGraph(file,{layout,instrument:true,...options}),fn=r.functions[0],active=eligible&&options.generationRing!==false;
   assert.equal(!!fn.generationRing,active,name);
   if(active){assert.deepEqual(fn.generationRing.capacities.map(x=>x.capacity),[2,2]);assert.equal(fn.ringStorage,options.ringStack===false?'heap':'stack');}
   const src=path.join(dir,'generation-'+name+'-'+layout+'-'+checks+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(int argc,char **argv){int st=0;AXSGraphStats m;double v=axs_graph_checked_run(&st,&m,strtod(argv[1],0));printf("%d %.17g %zu %zu\\n",st,v,m.peakLive,m.peakBytes);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fno-fast-math','-ffp-contract=off','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   for(const n of [0,1,2,3,17,100000]){const [st,v,live,bytes]=exec(bin,[n]).split(/\s+/).map(Number);assert.equal(st,0);assert.equal(v,oracle(n),name);checks++;if(n===100000){if(active)assert.equal(live,4);console.log('G3_GENERATION '+JSON.stringify({name,layout,active,storage:fn.ringStorage,live,bytes}));}}
  }
 }
 // Fixed-size allocation batches may contain multiple objects of the
 // same shape. Test interleaving, two distinct identities in the same
 // generation, and same-shape cycles under both physical layouts.
 const batchCases=[
 ['same-shape','interface A{x:number;next:A|null} export function run(n:number):number{let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i,next:null};const b:A={x:i+2,next:a};a.next=b;if(h!==null&&h.next!==null){s+=h.x+h.next.x;if(h!==a&&h.next!==b)s+=1;}if(a!==b)s+=1;h=a;}return s;}',[4],4],
 ['interleaved','interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+2,a:a};const c:A={x:i+3,b:b};a.b=b;b.a=c;if(h!==null&&h.b!==null){s+=h.x+h.b.y;if(h.b.a!==null)s+=h.b.a.x;}if(a!==c&&c!==h)s+=1;h=a;}return s;}',[2,4],6]
 ];
 for(const [name,source,capacities,peak] of batchCases){
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const layout of ['aos','soa'])for(const opts of [{},{ringStack:false},{generationRing:false}]){
   const r=compileRegionGraph(file,{layout,instrument:true,...opts}),fn=r.functions[0],active=opts.generationRing!==false;
   assert.equal(!!fn.generationRing,active,name);
   if(active)assert.deepEqual(fn.generationRing.capacities.map(x=>x.capacity).sort((a,b)=>a-b),capacities);
   const src=path.join(dir,'batch-generation-'+name+'-'+layout+'-'+checks+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(int argc,char **argv){int st=0;AXSGraphStats m;double v=axs_graph_checked_run(&st,&m,strtod(argv[1],0));printf("%d %.17g %zu %zu\\n",st,v,m.peakLive,m.peakBytes);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fno-fast-math','-ffp-contract=off','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   for(const n of [0,1,2,3,17,100000]){const [st,v,live,bytes]=exec(bin,[n]).split(/\s+/).map(Number);assert.equal(st,0);assert.equal(v,oracle(n),name);checks++;if(n===100000){if(active)assert.equal(live,peak);console.log('G3_GENERATION_BATCH '+JSON.stringify({name,layout,active,storage:fn.ringStorage,live,bytes}));}}
  }
 }
 // An old prefix stays closed even if new objects form cyclic graphs.
 const provenanceCases=[
 ['fresh-cycle','const root:A={x:7,b:null};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+1,a:a};a.b=b;if(a.b!==null)s+=a.b.y+root.x;}return s;',true,3],
 ['branch-alias','const root:A={x:7,b:null};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const c:A={x:i+2,b:null};const b:B={y:i+1,a:a};let q=a;if(i%2===0){q=c;}q.b=b;if(q.b!==null)s+=q.b.y+root.x;}return s;',true,4],
 ['old-to-old','const root:A={x:7,b:null};const prior:B={y:3,a:root};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+1,a:a};a.b=b;root.b=prior;if(root.b!==null)s+=root.b.y+b.y;}return s;',true,4],
 ['uncertain-target','const root:A={x:7,b:null};let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};const b:B={y:i+1,a:a};let q=a;if(i%2===0){q=root;}q.b=b;if(q.b!==null)s+=q.b.y;}if(root.b!==null)s+=root.b.y;return s;',false,null],
 ['old-deref-write','const root:A={x:7,b:null};const prior:B={y:3,a:root};root.b=prior;let s=0;for(let i=0;i<n;i++){const a:A={x:i,b:null};if(root.b!==null){root.b.a=a;s+=a.x;}}if(prior.a!==null)s+=prior.a.x;return s;',false,null]
 ];
 for(const [name,body,eligible,peak] of provenanceCases){
  const source='interface A{x:number;b:B|null} interface B{y:number;a:A|null} export function run(n:number):number{'+body+'}';
  fs.writeFileSync(file,source);const oracle=await js(source);
  for(const layout of ['aos','soa'])for(const provenanceMarks of [false,true]){
   const r=compileRegionGraph(file,{layout,instrument:true,provenanceMarks}),fn=r.functions[0],active=eligible&&provenanceMarks;
   assert.equal(fn.provenanceMarks,active?1:0,name);
   const src=path.join(dir,'provenance-'+name+'-'+layout+'-'+checks+'.c'),bin=src.slice(0,-2);
   fs.writeFileSync(src,r.c+'\n#include <stdio.h>\nint main(int argc,char **argv){int st=0;AXSGraphStats m;double v=axs_graph_checked_run(&st,&m,strtod(argv[1],0));printf("%d %.17g %zu %zu\\n",st,v,m.peakLive,m.peakBytes);return 0;}');
   const b=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fno-fast-math','-ffp-contract=off','-fsanitize=address,undefined',src,'-lm','-o',bin],{encoding:'utf8'});assert.equal(b.status,0,b.stderr);
   for(const n of [0,1,2,3,17,100000]){const [st,v,live,bytes]=exec(bin,[n]).split(/\s+/).map(Number);assert.equal(st,0);assert.equal(v,oracle(n),name);checks++;if(n===100000){if(active)assert.equal(live,peak);console.log('G3_PROVENANCE '+JSON.stringify({name,layout,active,live,bytes}));}}
  }
 }
 // Scalar lambda lifting. Mutable captures are read at invocation, not
 // frozen at declaration; no local function object may escape.
 const closureCases=[
 'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const f=(x:number)=>x+i+3;s+=f(7);}return s;}',
 'export function run(n:number):number{let x=n;const f=(a:number)=>a+x;x+=2;const r=f(3);x+=4;return r+f(5);}',
 'export function run(n:number):number{let flag=n>0;const f=(a:number)=>flag?a+1:a-1;const r=f(n);flag=!flag;return r+f(n);}',
 'function add(x:number,y:number):number{return x+y;} export function run(n:number):number{const f=(x:number):number=>{return add(x,n);};return f(3)+f(7);}',
 'export function run(n:number):number{const f=()=>n*2;return f();}'
 ];
 for(const [i,source] of closureCases.entries()){
  fs.writeFileSync(file,source);const oracle=await js(source);
  const c=compileIR(file),g=compileRegionGraph(file);
  const native=linkIR(c,path.join(dir,'closure-native-'+i),{entry:'run',opt:'3'}),graph=linkRegionGraph(g,path.join(dir,'closure-graph-'+i),{entry:'run'});
  const wasm=compileIR(file,{target:'wasm'}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasm,path.join(dir,'closure-'+i+'.wasm'),{target:'wasm'})))).instance;
  for(const n of [-1,-0,0,.5,1,3,17,100000,NaN]){const v=oracle(n);assert(Object.is(number(exec(native,[n])),v));assert(Object.is(number(exec(graph,[n])),v));assert(Object.is(w.exports.run(n),v));checks++;}
 }
 const rejectedClosures=[
 'export function run(n:number):number{const f=(x:number)=>x+n;const g=f;return g(1);}',
 'export function run(n:number):number{const f=(x:number)=>x+n;return f===f?1:0;}',
 'export function run(n:number):number{const o={x:n};const f=()=>o.x;return f();}',
 'export function run(n:number):number{let f=(x:number)=>x+n;return f(1);}',
 'export function run(n:number):number{const f=(x:number)=>x+n;const g=(x:number)=>f(x);return g(1);}'
 ];
 for(const source of rejectedClosures){fs.writeFileSync(file,source);assert.throws(()=>compileIR(file));assert.throws(()=>compileRegionGraph(file));}
 console.log('G3_CLOSURE '+JSON.stringify({programs:closureCases.length,checks:closureCases.length*9,rejected:rejectedClosures.length}));
 const hot='export function run(n:number):number{const a={x:n,y:2,z:3,w:4};let s=0;for(let i=0;i<n;i++){for(let j=0;j<n;j++){s+=a.x;}}return s+a.y+a.z+a.w;}';
 fs.writeFileSync(file,hot);const hr=compileRegionGraph(file);assert.equal(hr.functions[0].schemas[0].layout,'soa');assert.equal(hr.functions[0].schemas[0].storedFields,4);
 console.log('G3_TEST '+JSON.stringify({checks,ring:true,definiteAssignment:true,numeric:true,scalarCalls:true,hotLayout:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
