import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-borrowed-'));
try{
 const p=path.join(dir,'buffers.ts');
 fs.writeFileSync(p,'function read(a:Float64Array,i:number):number{return a[i]??0;} export function blend(a:Float64Array,b:Float64Array,gain:number):number{let s=0;for(let i=0;i<a.length;i++){const x=read(a,i)*gain+read(b,i);b[i]=x;s+=x;}return s;} export function edge(a:Float64Array,i:number,v:number):number{a[i]=v;return a[i]??-99;}');
 const native=compileIR(p),wasm=compileIR(p,{target:'wasm'});
 const a=createRequire(import.meta.url)(linkAddon(native,path.join(dir,'borrowed.node')));
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasm,path.join(dir,'borrowed.wasm'),{target:'wasm'})))).instance.exports;
 const base=Number(w.__heap_base.value);
 function ref(a,b,g){let s=0;for(let i=0;i<a.length;i++){const x=(a[i]??0)*g+(b[i]??0);b[i]=x;s+=x;}return s;}
 for(const size of [0,1,17,2048,65536]){
  const input=Float64Array.from({length:size},(_,i)=>i/7),old=Float64Array.from({length:Math.floor(size/2)},(_,i)=>-i);
  const expected=old.slice(),actual=old.slice(),interp=old.slice(),exp=ref(input,expected,2);
  assert(Object.is(a.blend(input,actual,2),exp));assert.deepEqual(actual,expected);
  assert(Object.is(interpret(native.cir,'blend',[input,interp,2],{fuel:10000000}).value,exp));assert.deepEqual(interp,expected);
  const offset=base+input.byteLength,end=offset+old.byteLength;
  if(end>w.memory.buffer.byteLength)w.memory.grow(Math.ceil((end-w.memory.buffer.byteLength)/65536));
  new Float64Array(w.memory.buffer,base,size).set(input);new Float64Array(w.memory.buffer,offset,old.length).set(old);
  assert(Object.is(w.blend(base,size,offset,old.length,2),exp));assert.deepEqual(new Float64Array(w.memory.buffer,offset,old.length),expected);
 }
 const x=new Float64Array([1,2,3,4]),y=x.slice();
 assert.equal(a.blend(x.subarray(0,3),x.subarray(1),2),ref(y.subarray(0,3),y.subarray(1),2));assert.deepEqual(x,y);
 for(const i of [-0,0,3,-1,1.5,NaN,Infinity]){const x=new Float64Array([1,2,3]);x[i]=7;const y=new Float64Array([1,2,3]);assert(Object.is(a.edge(y,i,7),x[i]??-99));assert.deepEqual(x,y);}
 assert.throws(()=>a.blend(new Float32Array(2),new Float64Array(2),2),TypeError);
 assert.throws(()=>a.blend(new Float64Array(new SharedArrayBuffer(16)),new Float64Array(2),2),TypeError);
 const detached=new Float64Array(3);structuredClone(detached.buffer,{transfer:[detached.buffer]});assert.throws(()=>a.edge(detached,0,1),TypeError);
 console.log('borrowed Float64Array: variable sizes, zero-copy native, WASM, overlapping views and ABI rejections passed');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
