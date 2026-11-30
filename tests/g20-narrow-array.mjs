import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {compileIR,linkIR} from '../src/axs.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-narrow-')),file=path.join(dir,'source.ts');let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),number=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 for(const C of [Uint8Array,Uint16Array,Uint32Array,Int8Array,Int16Array,Int32Array,Float32Array]){
  fs.writeFileSync(file,'export function run(n:number):number{const a=new '+C.name+'([n,0,3]);a[1]=n;return a[1]??0;}');
  const c=compileIR(file,{entries:['run'],narrowArrays:true,semanticAudit:true}),bin=linkIR(c,path.join(dir,C.name),{entry:'run'}),wasm=path.join(dir,C.name+'.wasm');
  linkIR(compileIR(file,{entries:['run'],narrowArrays:true,target:'wasm'}),wasm,{target:'wasm'});const w=(await WebAssembly.instantiate(fs.readFileSync(wasm))).instance.exports;
  for(const n of [-0,0,1,-1,-0.5,0.5,255,256,65535,65536,2**32-1,2**32,-(2**32)-3,2**53,1e100,-1e100,NaN,Infinity,-Infinity,1e-45,1e-46,1.23456789]){
   const ref=new C([n])[0];assert(Object.is(number(run(bin,[n])),ref),C.name+' native '+arg(n));assert(Object.is(w.run(n),ref),C.name+' wasm '+arg(n));checks+=2;
  }
 }
 for(const s of ['export function run(n:number):number{const a=new Uint32Array(2);a[n]=n;return a[0]??0;}','export function run(n:number):number{const a=new Uint32Array(2);const b=a;b[0]=n;return a[0]??0;}','export function run(n:number):number{const a=new Uint32Array(2);return a.byteLength;}']){
  fs.writeFileSync(file,s);assert.throws(()=>compileIR(file,{entries:['run'],narrowArrays:true}));checks++;
 }
 console.log('G20_NARROW_ARRAY '+JSON.stringify({checks,types:7,negative:3,native:true,wasm:true,scope:'fixed nonescaping narrow arrays; binary64 physical slots with exact store conversion'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
