import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-rem-')),require=createRequire(import.meta.url);
const divs=[1,2,3,7,17,97,65536,2147483647];let checks=0;
try{
 const file=path.join(dir,'source.ts');
 fs.writeFileSync(file,divs.map((d,i)=>'export function m'+i+'(x:number):number{return x%'+d+';}').join('\n')+'\nexport function general(x:number,y:number):number{return x%y;}\nexport function bounded(x:number):number{return (x%97+3)%97;}\nexport function recurrence(n:number):number{let x=-97;for(let i=0;i<n;i++)x=(x+3)%97;return x;}\nexport function fractional(n:number):number{let x=-97.5;for(let i=0;i<n;i++)x=(x+0.25)%97;return x;}\nexport function positive(n:number):number{let x=97;for(let i=0;i<n;i++)x=(x+3)%97;return x;}\nexport function mixed(n:number):number{let x=-0;for(let i=0;i<n;i++)x=x%97;return x;}\nexport function unsignedLoop(n:number):number{let s=0;for(let i=0;i<n;i++)s+=i%97;return s;}');
 const a=compileIR(file,{remSpecialization:true}),b=compileIR(file,{remSpecialization:false}),w=compileIR(file,{target:'wasm',remSpecialization:true}),def=compileIR(file),dw=compileIR(file,{target:'wasm'});
 assert.deepEqual(def.cir,b.cir);assert.equal(def.rem_proven_only,true);assert(!def.llvm.includes('define internal double @axs_rem_i32_1(double'));assert(def.llvm.includes('@axs_rem_i32_97_unsigned'));
 const nativeDefault=require(linkAddon(def,path.join(dir,'default.node'),{opt:'3'}));const wasmDefault=(await WebAssembly.instantiate(fs.readFileSync(linkIR(dw,path.join(dir,'default.wasm'),{target:'wasm',opt:'3'})))).instance.exports;
 assert.deepEqual(a.cir,b.cir);assert.deepEqual(a.cir,w.cir);
 assert.match(a.llvm,/define internal double @axs_rem_i32_97/);assert(!b.llvm.includes('@axs_rem_i32_'));assert(a.llvm.includes('axs bounded remainder'));assert(a.llvm.includes('axs bounded remainder nonnegative'));assert(a.llvm.includes('@axs_rem_i32_97_unsigned'));
 const native=require(linkAddon(a,path.join(dir,'new.node'),{opt:'3'})),old=require(linkAddon(b,path.join(dir,'old.node'),{opt:'3'}));
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'new.wasm'),{target:'wasm',opt:'3'}))));assert.deepEqual(WebAssembly.Module.imports(wasm.module),[]);
 const x=[NaN,Infinity,-Infinity,-0,0,1,-1,-2147483649,-2147483648,-2147483647,2147483646,2147483647,2147483648,2**53,-(2**53),Number.MAX_VALUE,-Number.MAX_VALUE,Number.MIN_VALUE,-Number.MIN_VALUE,0.5,-0.5,2147483647.5,-2147483647.5];
 let seed=0x41a32e19;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};const buffer=Buffer.alloc(8);
 for(let i=0;i<4096;i++){buffer.writeUInt32LE(rand(),0);buffer.writeUInt32LE(rand(),4);x.push(buffer.readDoubleLE(),rand()|0,(rand()|0)/32);}
 for(const [i,d] of divs.entries())for(const v of x){const name='m'+i,e=v%d;for(const mod of [native,old,wasm.instance.exports,nativeDefault,wasmDefault]){const got=mod[name](v);assert(Object.is(got,e),name+' '+v+' expected '+e+' got '+got);checks++;}}
 for(const v of x.slice(0,23))for(const d of x.slice(0,23))for(const mod of [native,old,wasm.instance.exports,nativeDefault,wasmDefault]){assert(Object.is(mod.general(v,d),v%d));checks++;}
 for(const v of x){for(const mod of [native,old,wasm.instance.exports,nativeDefault,wasmDefault]){assert(Object.is(mod.bounded(v),(v%97+3)%97));checks++;}}
 for(const n of [0,1,2,3,32,96,97,200,10000,1.5,NaN,-1]){let a=-97,b=-97.5,c=97,s=0;for(let i=0;i<n;i++){a=(a+3)%97;b=(b+0.25)%97;c=(c+3)%97;s+=i%97;}for(const mod of [native,old,wasm.instance.exports,nativeDefault,wasmDefault]){assert(Object.is(mod.recurrence(n),a));assert(Object.is(mod.fractional(n),b));assert(Object.is(mod.positive(n),c));assert(Object.is(mod.mixed(n),-0));assert(Object.is(mod.unsignedLoop(n),s));checks+=5;}}
 console.log('G21_REMAINDER '+JSON.stringify({checks,divisors:divs.length,inputs:x.length,wasmImports:0,identicalCIR:true,scope:'exact guarded int32 specialization and original IEEE fallback'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
