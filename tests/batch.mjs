import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';
import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-batch-'));
try{
  const n=compileIR('examples/math.ts',{batch:true});
  const w=compileIR('examples/math.ts',{target:'wasm',batch:true});
  const a=createRequire(import.meta.url)(linkAddon(n,path.join(dir,'batch.node')));
  const {instance}=await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'batch.wasm'),{target:'wasm'})));
  const {memory,__heap_base,min_batch}=instance.exports;
  const start=Number(__heap_base.value),input=new Float64Array([0,-0,NaN,1,7,-4,Infinity,-Infinity]),output=new Float64Array(4);
  a.min_batch(input,output);
  const expected=[-0,NaN,-4,-Infinity];expected.forEach((x,i)=>assert(Object.is(output[i],x)));
  const end=start+input.byteLength+output.byteLength;
  if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
  new Float64Array(memory.buffer,start,input.length).set(input);
  assert.equal(min_batch(start,start+input.byteLength,4),0);
  expected.forEach((x,i)=>assert(Object.is(new Float64Array(memory.buffer,start+input.byteLength,4)[i],x)));
  assert.equal(min_batch(start,start,10000001),1);
  assert.throws(()=>a.min_batch(input,new Float64Array(3)),TypeError);
  assert.throws(()=>a.min_batch(new Float32Array(8),output),TypeError);
  assert.throws(()=>a.min_batch(input,input.subarray(0,4)),TypeError);
  if(typeof SharedArrayBuffer==='function')assert.throws(()=>a.min_batch(new Float64Array(new SharedArrayBuffer(64)),output),TypeError);
  a.min_batch(new Float64Array(0),new Float64Array(0));
  console.log('bulk ABI: native + WASM exact edge values, length/type/overlap guards passed');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
