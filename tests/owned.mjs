import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createRequire} from 'node:module';import {spawnSync} from 'node:child_process';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';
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

}finally{fs.rmSync(dir,{recursive:true,force:true});}
