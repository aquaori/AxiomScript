import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createRequire} from 'node:module';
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
}finally{fs.rmSync(dir,{recursive:true,force:true});}
