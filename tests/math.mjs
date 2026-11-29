import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {compileIR,linkIR} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-math-'));
try{
 const r=compileIR('examples/math.ts',{target:'wasm'});
 const w=linkIR(r,path.join(dir,'math.wasm'),{target:'wasm'});
 const {instance}=await WebAssembly.instantiate(fs.readFileSync(w));
 const vs=[NaN,Infinity,-Infinity,0,-0,1,-1,0.1,Number.MIN_VALUE,Number.MAX_VALUE];
 let count=0;
 for(const a of vs)for(const b of vs)for(const [name,f] of [['min',Math.min],['max',Math.max],['square',x=>x**2],['both',(x,y)=>x===0&&y===0],['either',(x,y)=>x===0||y===0]]){
   const args=name==='square'?[a]:[a,b],exp=f(...args);
   assert(Object.is(interpret(r.cir,name,args).value,exp),name+' interpreter');
   assert(Object.is(instance.exports[name](...args),typeof exp==='boolean'?Number(exp):exp),name+' wasm');count++;
 }
 for(const code of ['function g(x:number):boolean{return g(x);} export function f(x:number):boolean{return x===0 && g(x);}','export function f(x:number):number{return x**3;}']){
   const p=path.join(dir,'bad.ts');fs.writeFileSync(p,code);assert.throws(()=>compileIR(p));
 }
 console.log('AXS math: '+count+' edge-case pairs checked');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
