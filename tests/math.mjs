import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {compileIR,linkIR} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
import {spawnSync} from 'node:child_process';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-math-'));
try{
 const r=compileIR('examples/math.ts',{target:'wasm'});
 const w=linkIR(r,path.join(dir,'math.wasm'),{target:'wasm'});
 const {instance}=await WebAssembly.instantiate(fs.readFileSync(w));
 const vs=[NaN,Infinity,-Infinity,0,-0,1,-1,0.1,Number.MIN_VALUE,Number.MAX_VALUE];
 let count=0;
 for(const a of vs)for(const b of vs)for(const [name,f] of [['min',Math.min],['max',Math.max],['remainder',(a,b)=>a%b],['remainderAssign',(a,b)=>a%b],['square',x=>x**2],['both',(x,y)=>x===0&&y===0],['either',(x,y)=>x===0||y===0]]){
   const args=name==='square'?[a]:[a,b],exp=f(...args);
   assert(Object.is(interpret(r.cir,name,args).value,exp),name+' interpreter');
   assert(Object.is(instance.exports[name](...args),typeof exp==='boolean'?Number(exp):exp),name+' wasm');count++;
 }
 // General powers are now supported in verified CIR; the former rejection
 // test must exercise the newly accepted behavior rather than reject it.
 const powSource=path.join(dir,'pow.ts');
 fs.writeFileSync(powSource,'export function f(x:number):number{return x**3;}');
 const powIR=compileIR(powSource,{target:'wasm'}),powWasm=linkIR(powIR,path.join(dir,'pow.wasm'),{target:'wasm'});
 const powInstance=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(powWasm)));
 for(const x of vs){
   assert(Object.is(interpret(powIR.cir,'f',[x]).value,x**3));
   assert(Object.is(powInstance.exports.f(x),x**3));count++;
 }
 const native=linkIR(compileIR('examples/math.ts',{entries:['remainder','remainderAssign']}),path.join(dir,'rem-native'),{dispatch:true,opt:'3'});
 for(const a of vs)for(const b of vs){
  const args=[a,b].map(x=>Object.is(x,-0)?'-0':String(x));
  for(const entry of ['remainder','remainderAssign']){
   const p=spawnSync(native,[entry,...args],{encoding:'utf8',timeout:5000});assert.equal(p.status,0,p.stderr);
   const s=p.stdout.trim(),v=/^[+-]?nan$/i.test(s)?NaN:/^inf$/i.test(s)?Infinity:/^-inf$/i.test(s)?-Infinity:Number(s);
   assert(Object.is(v,a%b),entry+' native '+args);count++;
  }
 }
 const raw=new DataView(new ArrayBuffer(8));let seed=0x9319201;
 const rnd=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
 const fp=()=>{raw.setUint32(0,rnd());raw.setUint32(4,rnd());return raw.getFloat64(0);};
 assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(w))).length,0);
 for(let i=0;i<200000;i++)for(const [a,b] of [[fp(),fp()],[rnd()|0,(rnd()|0)/7],[(rnd()|0)/3,rnd()|0]]){
  assert(Object.is(instance.exports.remainder(a,b),a%b),'random remainder');count++;
 }
 console.log('AXS math: '+count+' edge-case and generated pairs checked');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
