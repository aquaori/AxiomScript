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
 // DataView: mixed-endian overlapping accesses, signed/unsigned conversions,
 // default big-endian, one evaluation of RHS and fixed byte offsets.
 const viewCases=[
  ['const v=new DataView(new ArrayBuffer(8));v.setUint32(0,n,true);return v.getUint32(0,true);',n=>{const v=new DataView(new ArrayBuffer(8));v.setUint32(0,n,true);return v.getUint32(0,true);}],
  ['const v=new DataView(new ArrayBuffer(8));v.setInt32(1,n);v.setUint8(2,255);return v.getInt32(1,true);',n=>{const v=new DataView(new ArrayBuffer(8));v.setInt32(1,n);v.setUint8(2,255);return v.getInt32(1,true);}],
  ['const v=new DataView(new ArrayBuffer(8));v.setInt16(3,n,true);return v.getInt8(3)*1000+v.getUint16(3);',n=>{const v=new DataView(new ArrayBuffer(8));v.setInt16(3,n,true);return v.getInt8(3)*1000+v.getUint16(3);}],
  ['const v=new DataView(new ArrayBuffer(8));v.setUint32(2,n);return v.getUint16(2)+v.getUint8(5)*65536+v.getUint8(0);',n=>{const v=new DataView(new ArrayBuffer(8));v.setUint32(2,n);return v.getUint16(2)+v.getUint8(5)*65536+v.getUint8(0);}],
  ['const b=new ArrayBuffer(12);const v=new DataView(b,2,8);const w=new DataView(b,4,4);v.setUint32(1,n,true);w.setUint8(1,255);return v.getUint32(1,true)+w.getUint16(0)+b.byteLength+v.byteOffset+w.byteLength;',n=>{const b=new ArrayBuffer(12);const v=new DataView(b,2,8);const w=new DataView(b,4,4);v.setUint32(1,n,true);w.setUint8(1,255);return v.getUint32(1,true)+w.getUint16(0)+b.byteLength+v.byteOffset+w.byteLength;}],
  ['const v=new DataView(new ArrayBuffer(8),3,5);v.setInt16(1,n);return v.getInt16(1)+v.byteOffset+v.byteLength;',n=>{const v=new DataView(new ArrayBuffer(8),3,5);v.setInt16(1,n);return v.getInt16(1)+v.byteOffset+v.byteLength;}],
  ['const b=new ArrayBuffer(8);const a=new DataView(b,0,0);const z=new DataView(b,8);return a.byteLength+z.byteOffset+z.byteLength;',n=>{const b=new ArrayBuffer(8);const a=new DataView(b,0,0);const z=new DataView(b,8);return a.byteLength+z.byteOffset+z.byteLength;}]
 ];
 for(const [i,[body,oracle]] of viewCases.entries()){
  fs.writeFileSync(file,'export function run(n:number):number{'+body+'}');
  const c=compileIR(file,{entries:['run'],narrowArrays:true,semanticAudit:true}),bin=linkIR(c,path.join(dir,'view'+i),{entry:'run'}),wasm=path.join(dir,'view'+i+'.wasm');
  linkIR(compileIR(file,{entries:['run'],narrowArrays:true,target:'wasm'}),wasm,{target:'wasm'});const w=(await WebAssembly.instantiate(fs.readFileSync(wasm))).instance.exports;
  for(const n of [-0,0,1,-1,0.5,-0.5,255,256,65535,65536,2**32-1,2**32,2**53,-1e100,1e100,NaN,Infinity,-Infinity]){
   assert(Object.is(number(run(bin,[n])),oracle(n)),'view '+i+' native '+arg(n));assert(Object.is(w.run(n),oracle(n)),'view '+i+' wasm '+arg(n));checks+=2;
  }
 }
 for(const body of [
  'const v=new DataView(new ArrayBuffer(8));return v.getUint32(6);',
  'const v=new DataView(new ArrayBuffer(8));return v.getUint32(n);',
  'const v=new DataView(new ArrayBuffer(8));return v.getUint32(0,n>0);',
  'const v=new DataView(new ArrayBuffer(8));const b=v;return b.getInt8(0);',
  'const v=new DataView(new ArrayBuffer(8));return v.getFloat32(0);',
  'const b=new ArrayBuffer(8);const v=new DataView(b,7,2);return v.byteLength;',
  'const b=new ArrayBuffer(8);const v=new DataView(b,n);return v.byteLength;',
  'const b=new ArrayBuffer(8);const v=new DataView(b,2,2);return v.getUint32(0);',
  'const b=new ArrayBuffer(8);const a=b;return a.byteLength;'
 ]){fs.writeFileSync(file,'export function run(n:number):number{'+body+'}');assert.throws(()=>compileIR(file,{entries:['run'],narrowArrays:true}));checks++;}
 console.log('G20_NARROW_ARRAY '+JSON.stringify({checks,types:7,negative:12,dataViewCases:7,native:true,wasm:true,scope:'fixed nonescaping narrow arrays and alias-preserving integer DataView slices; binary64 physical slots with exact store conversion'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
