import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-indexed-'));
try{
 const p=path.join(dir,'indexed.ts');
 fs.writeFileSync(p,'export function f(i:number,x:number):number{const a=new Float64Array([1,2,3,4,5,6,7,8,9,10,11,12]);a[i]=x;return (a[i]??-1)+(a[0]??0)+(a[10]??0);} export function sum(n:number):number{const a=new Float64Array(8);for(let i=0;i<n;i++){a[i]=i*2;}let s=0;for(let i=0;i<a.length;i++){s+=a[i]??0;}return s;} export function plain(i:number):number{const a=[4,5,6];return a[i]??-9;} export function empty(i:number):number{const a=new Float64Array(0);a[i]=1;return a[i]??-8;}');
 let checks=0;
 for(const memory of ['auto','stack','scalar']){
  const c=compileIR(p,{target:'wasm',memory});
  const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,memory+'.wasm'),{target:'wasm'})))).instance;
  for(const i of [-1,-0,0,1,2,10,11,12,1.25,NaN,Infinity,-Infinity,1e100])for(const x of [-0,9,NaN]){
   const a=new Float64Array([1,2,3,4,5,6,7,8,9,10,11,12]);a[i]=x;
   const exp=(a[i]??-1)+(a[0]??0)+(a[10]??0);
   assert(Object.is(w.exports.f(i,x),exp));assert(Object.is(interpret(c.cir,'f',[i,x]).value,exp));checks++;
  }
  for(const n of [0,1,5,8,20]){const a=new Float64Array(8);for(let i=0;i<n;i++)a[i]=i*2;assert.equal(w.exports.sum(n),a.reduce((a,b)=>a+b,0));checks++;}
  for(const i of [0,2,3,-1,NaN,1.5]){assert.equal(w.exports.plain(i),[4,5,6][i]??-9);assert.equal(w.exports.empty(i),-8);checks+=2;}
  const forged=structuredClone(c.cir);const ix=forged.functions[0].body.find(x=>x.op==='index_store');ix.len++;
  assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(forged)));
 }
 console.log('indexed local arrays: '+checks+' exact differential cases and forged length rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
