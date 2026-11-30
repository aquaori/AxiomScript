import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createRequire} from 'node:module';import {spawnSync} from 'node:child_process';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-owned-'));
try{
 const p=path.join(dir,'owned.ts');
 fs.writeFileSync(p,'export function f(n:number,k:number):number{const a=new Float64Array(n);const b=a;let s=0;for(let i=0;i<a.length;i++){b[i]=i*k;s+=a[i]??0;}return s+(a[0]??-1)+a.length;} export function repeat(n:number):number{let s=0;for(let i=0;i<n;i++){const a=new Float64Array(i);a[0]=i;s+=a[0]??0;}return s;}');
 const native=compileIR(p),wasm=compileIR(p,{target:'wasm'});
 const a=createRequire(import.meta.url)(linkAddon(native,path.join(dir,'owned.node'))),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasm,path.join(dir,'owned.wasm'),{target:'wasm'})))).instance;
 function ref(n,k){const a=new Float64Array(n),b=a;let s=0;for(let i=0;i<a.length;i++){b[i]=i*k;s+=a[i]??0;}return s+(a[0]??-1)+a.length;}
 let checks=0;
 for(const n of [NaN,-0,-0.9,0,1,1.9,7,32,4096])for(const k of [0,1,-2,NaN]){
   const exp=ref(n,k);assert(Object.is(a.f(n,k),exp));assert(Object.is(w.exports.f(n,k),exp));
   const v=interpret(wasm.cir,'f',[n,k]);assert(Object.is(v.value,exp));assert.equal(v.allocations,v.releases);checks++;
 }
 for(const n of [0,1,5,30]){let exp=0;for(let i=0;i<n;i++)exp+=i;assert.equal(a.repeat(n),exp);assert.equal(w.exports.repeat(n),exp);const v=interpret(wasm.cir,'repeat',[n]);assert.equal(v.value,exp);assert.equal(v.allocations,v.releases);checks++;}
 assert.throws(()=>w.exports.f(-1,1),WebAssembly.RuntimeError);assert.throws(()=>w.exports.f(4097,1),WebAssembly.RuntimeError);
 assert.throws(()=>compileIR(p,{target:'wasm',frameBudget:1024}),/owned/);
 const forged=structuredClone(wasm.cir);forged.functions[0].body.find(x=>x.op==='owned_alloc').length.kind='bool';assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(forged)));
 console.log('owned dynamic arrays: '+checks+' differential cases, capacity/forged-IR checks');
 assert.throws(()=>a.f(-1,1),RangeError);assert.throws(()=>a.f(4097,1),RangeError);
 assert(Object.is(a.f(3,2),ref(3,2)));
 const nested='function child(n:number):number{const a=new Float64Array(n);return a.length;} export function run(n:number):number{const p={x:2};const a=new Float64Array(3);a[0]=p.x;const result=child(n);return result+(a[0]??0)+p.x;}';
 fs.writeFileSync(p,nested);
 const nc=compileIR(p,{memory:'heap',batch:true});
 assert.equal(nc.checked_native,true);
 const addon=createRequire(import.meta.url)(linkAddon(nc,path.join(dir,'checked.node')));
 for(let i=0;i<20;i++){assert.throws(()=>addon.run(-1),RangeError);assert.equal(addon.run(2),6);}
 const out=new Float64Array([99,99,99]);assert.throws(()=>addon.run_batch(new Float64Array([2,-1,3]),out),RangeError);
 assert.deepEqual([...out],[6,99,99]);
 const exe=linkIR(nc,path.join(dir,'checked'),{entry:'run'});
 const fail=spawnSync(exe,['-1'],{encoding:'utf8'});assert.equal(fail.status,3);assert.match(fail.stderr,/AXS native error 1/);
 if(process.platform==='linux'){
   const asan=path.join(dir,'checked-asan');
   const build=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address',exe+'.ll',exe+'.wrapper.c','-o',asan],{encoding:'utf8'});
   assert.equal(build.status,0,build.stderr);
   const checked=spawnSync(asan,['-1'],{encoding:'utf8',env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1'}});
   assert.equal(checked.status,3,checked.stderr);assert.match(checked.stderr,/AXS native error 1/);assert.doesNotMatch(checked.stderr,/AddressSanitizer|LeakSanitizer/);
 }
 console.log('checked native allocation failure: RangeError, nested cleanup, repeat calls, batch partial output and ASan/LSan exit test');
 // Capacity inference covers all reaching definitions, including both sides
 // of a join. Heap mode is the independently compiled reference.
 const bounded='export function bounded(n:number,flag:boolean):number{let sum=0;for(let i=0;i<n;i++){let len=3;if(flag){len=7;}const a=new Float64Array(len);a[0]=i;sum+=(a[0]??-1)+(a[len-1]??-1)+a.length;}return sum;}';
 fs.writeFileSync(p,bounded);
 const sc=compileIR(p),hc=compileIR(p,{memory:'heap'}),tiny=compileIR(p,{frameBudget:0});
 const plan=sc.memory_plan.functions[0];assert.deepEqual(Object.values(plan.owned_stack),[7]);assert.equal(plan.owned_frame_bytes,56);assert.equal(plan.heap_sites,0);
 assert.equal(hc.memory_plan.functions[0].heap_sites,1);assert.equal(tiny.memory_plan.functions[0].heap_sites,1);
 const sa=createRequire(import.meta.url)(linkAddon(sc,path.join(dir,'bounded-stack.node'))),ha=createRequire(import.meta.url)(linkAddon(hc,path.join(dir,'bounded-heap.node')));
 for(const n of [0,1,2,7,100,1.5,NaN])for(const flag of [false,true]){
   let exp=0;for(let i=0;i<n;i++){let len=flag?7:3;const a=new Float64Array(len);a[0]=i;exp+=a[0]+a[len-1]+a.length;}
   assert.equal(sa.bounded(n,flag),exp);assert.equal(ha.bounded(n,flag),exp);
 }
 const forgedPlan=structuredClone(sc.memory_plan),fp=forgedPlan.functions[0],id=Object.keys(fp.owned_stack)[0];
 fp.owned_stack[id]=1;fp.owned_frame_bytes=8;fp.frame_bytes-=48;
 const pp=path.join(dir,'undersized.json');fs.writeFileSync(pp,JSON.stringify(forgedPlan));assert.throws(()=>compileIR(p,{plan:pp}),/owned stack/);
 console.log('owned stack capacity inference: 14 differential cases, undersized certificate rejected and heap fallback verified');
 // Two canonical induction directions, and deliberately noncanonical
 // stride, fractional initialization, mutable index and offset accesses.
 const loops=[
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0;i<a.length;i++){a[i]=i*2+1;}for(let j=a.length-1;j>=0;j--){s+=a[j]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0;i<a.length;i+=2){a[i]=i+1;s+=a[i]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0.5;i<a.length;i++){a[i]=i;s+=a[i]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0;i<a.length;i++){a[i+1]=i;s+=a[i+1]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0;i<a.length;i++){i+=1;s+=a[i]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);let s=0;for(let i=0;i<a.length;i++){if(i===3)break;a[i]=i;s+=a[i]??-1;}return s;}',
  'export function run(n:number):number{const a=new Float64Array(n);const b=a;let s=b[0]??-1;for(let i=0;i<a.length;i++){a[i]=i+1;}return s+(b[0]??-1);}',
  'export function run(n:number):number{let s=0;for(let k=0;k<3;k++){const a=new Float64Array(n);const b=a;for(let i=0;i<a.length;i++){s+=b[i]??-1;a[i]=k+i+1;}}return s;}'
 ];
 let comparisons=0;
 for(const [j,source] of loops.entries()){
   fs.writeFileSync(p,source);
   const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
   const baseline=compileIR(p,{induction:false,zeroElision:false}),fast=compileIR(p),wasmFast=compileIR(p,{target:'wasm'});
   assert.deepEqual(baseline.cir,fast.cir);
   const fa=createRequire(import.meta.url)(linkAddon(fast,path.join(dir,'induction-fast-'+j+'.node')));
   const ba=createRequire(import.meta.url)(linkAddon(baseline,path.join(dir,'induction-base-'+j+'.node')));
   const wa=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasmFast,path.join(dir,'induction-'+j+'.wasm'),{target:'wasm'})))).instance;
   if(j===0){
     assert.match(fast.llvm,/icmp slt i32 %i/);assert.match(fast.llvm,/icmp sge i32 %i/);
     assert.doesNotMatch(fast.llvm,/own_load[0-9]+:|own_store[0-9]+:/);
     assert.match(baseline.llvm,/own_load[0-9]+:/);
     assert.doesNotMatch(fast.llvm,/store volatile double/);assert.match(baseline.llvm,/store volatile double/);
   }
   if([1,2,4,5].includes(j))assert.match(fast.llvm,/own_load[0-9]+:/);
   if(j!==0)assert.match(fast.llvm,/store volatile double/);
   if(j===3)assert.match(fast.llvm,/own_store[0-9]+:/);
   for(const n of [NaN,-0,-0.5,0,1,1.9,2,3,17,96,4096]){
     const v=interpret(fast.cir,'run',[n]);assert(Object.is(v.value,js.run(n)));assert(Object.is(fa.run(n),v.value));assert(Object.is(ba.run(n),v.value));assert(Object.is(wa.exports.run(n),v.value));assert.equal(v.allocations,v.releases);comparisons++;
   }
 }
 console.log('owned induction: '+comparisons+' exact cases across JS/optimized native/native baseline/WASM/CIR, canonical and rejection controls');




 // A length alias is safe only when every definition is an exact bounded
 // integer and neither the slot nor the allocation can change.
 const aliasCases=[
  ['branch','export function run(n:number):number{let sum=0;for(let k=0;k<n;k++){let len=3;if(k%2===0){len=7;}const a=new Float64Array(len);for(let i=0;i<len;i++){a[i]=k+i;}for(let j=len-1;j>=0;j--){sum+=a[j]??0;}}return sum;}',true],
  ['fraction','export function run(n:number):number{let len=3.5;const a=new Float64Array(len);let sum=0;for(let i=0;i<len;i++){a[i]=n+i;sum+=a[i]??-1;}return sum;}',false],
  ['changed','export function run(n:number):number{let len=3;const a=new Float64Array(len);len=7;let sum=0;for(let i=0;i<len;i++){a[i]=n+i;sum+=a[i]??-1;}return sum;}',false],
  ['parameter','export function run(n:number):number{let len=n;const a=new Float64Array(len);let sum=0;for(let i=0;i<len;i++){a[i]=i;sum+=a[i]??-1;}return sum;}',false],
  ['inside','export function run(n:number):number{let len=3;const a=new Float64Array(len);let sum=0;for(let i=0;i<len;i++){if(i===0){len=7;}a[i]=n+i;sum+=a[i]??-1;}return sum;}',false]
 ];
 for(const [name,source,expected] of aliasCases){
  fs.writeFileSync(p,source);
  const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
  const fast=compileIR(p),base=compileIR(p,{induction:false,zeroElision:false}),wasm=compileIR(p,{target:'wasm'});
  if(expected){assert.match(fast.llvm,/icmp slt i32 %i/);assert.match(fast.llvm,/icmp sge i32 %i/);assert.doesNotMatch(fast.llvm,/own_load[0-9]+:|own_store[0-9]+:|store volatile double/);}
  else assert.match(fast.llvm,/own_load[0-9]+:/);
  const aa=createRequire(import.meta.url)(linkAddon(fast,path.join(dir,'alias-'+name+'.node'))),bb=createRequire(import.meta.url)(linkAddon(base,path.join(dir,'alias-base-'+name+'.node')));
  const ww=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasm,path.join(dir,'alias-'+name+'.wasm'),{target:'wasm'})))).instance;
  for(const n of [0,1,2,3,7,17,96,1.5,NaN]){
   const v=js.run(n);assert(Object.is(aa.run(n),v));assert(Object.is(bb.run(n),v));assert(Object.is(ww.exports.run(n),v));assert(Object.is(interpret(fast.cir,'run',[n]).value,v));
  }
 }
 console.log('G3 length alias: 45 exact differential cases, checked fractional, changed, unknown and in-loop mutation controls');

 // G2: sequential scopes have distinct allocation sites, but their owned
 // buffers cannot be live together. Reallocation must retain JS zeroing.
 const regions='export function run(n:number):number{let s=0;for(let k=0;k<n;k++){{let len=128;const a=new Float64Array(len);a[0]=k+1;s+=a[0]??0;}{let len=256;const b=new Float64Array(len);s+=b[0]??0;b[0]=k+2;s+=b[0]??0;}}return s;}';
 fs.writeFileSync(p,regions);
 const rc=compileIR(p,{frameBudget:2048}),rh=compileIR(p,{memory:'heap'}),rw=compileIR(p,{target:'wasm',frameBudget:32768});
 assert.equal(rc.memory_plan.functions[0].owned_regions.length,1);
 assert.equal(rc.memory_plan.functions[0].owned_regions[0].members.length,2);
 assert.equal(rc.memory_plan.functions[0].owned_frame_bytes,2048);
 assert.equal(rc.memory_plan.functions[0].heap_sites,0);
 assert.equal(rw.memory_plan.functions[0].owned_frame_bytes,32768);
 const ra=createRequire(import.meta.url)(linkAddon(rc,path.join(dir,'regions.node')));
 const ha2=createRequire(import.meta.url)(linkAddon(rh,path.join(dir,'regions-heap.node')));
 const wa2=(await WebAssembly.instantiate(fs.readFileSync(linkIR(rw,path.join(dir,'regions.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,2,10,100,1.5,NaN]){
   let exp=0;for(let k=0;k<n;k++)exp+=k+1+k+2;
   assert.equal(ra.run(n),exp);assert.equal(ha2.run(n),exp);assert.equal(wa2.exports.run(n),exp);
 }
 const overlap='export function run(n:number):number{let m=128;let k=256;const a=new Float64Array(m);const b=new Float64Array(k);a[0]=n;b[0]=n+1;return (a[0]??0)+(b[0]??0);}';
 fs.writeFileSync(p,overlap);
 const ov=compileIR(p,{frameBudget:3072}),of=ov.memory_plan.functions[0];
 assert.equal(of.owned_regions.length,2);
 const bad=structuredClone(ov.memory_plan),bf=bad.functions[0];
 bf.owned_regions=[{members:bf.owned_sites,bytes:2048}];bf.owned_frame_bytes=2048;bf.frame_bytes=2048;
 const bp=path.join(dir,'overlap.json');fs.writeFileSync(bp,JSON.stringify(bad));
 assert.throws(()=>compileIR(p,{frameBudget:3072,plan:bp}),/overlapping live owned arrays/);
 console.log('G2 owned regions: 7 differential cases, zero-fill on reuse and forged overlapping plan rejection');

}finally{fs.rmSync(dir,{recursive:true,force:true});}
