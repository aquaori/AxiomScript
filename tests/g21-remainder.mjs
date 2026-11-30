import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-rem-')),require=createRequire(import.meta.url);
const divs=[1,2,3,7,17,97,65536,2147483647];let checks=0;
try{
 const file=path.join(dir,'source.ts');
 fs.writeFileSync(file,divs.map((d,i)=>'export function m'+i+'(x:number):number{return x%'+d+';}').join('\n')+'\nexport function general(x:number,y:number):number{return x%y;}');
 const a=compileIR(file,{remSpecialization:true}),b=compileIR(file,{remSpecialization:false}),w=compileIR(file,{target:'wasm',remSpecialization:true});
 assert.deepEqual(a.cir,b.cir);assert.deepEqual(a.cir,w.cir);
 assert.match(a.llvm,/define internal double @axs_rem_i32_97/);assert(!b.llvm.includes('@axs_rem_i32_'));
 const native=require(linkAddon(a,path.join(dir,'new.node'),{opt:'3'})),old=require(linkAddon(b,path.join(dir,'old.node'),{opt:'3'}));
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'new.wasm'),{target:'wasm',opt:'3'}))));assert.deepEqual(WebAssembly.Module.imports(wasm.module),[]);
 const x=[NaN,Infinity,-Infinity,-0,0,1,-1,-2147483649,-2147483648,-2147483647,2147483646,2147483647,2147483648,2**53,-(2**53),Number.MAX_VALUE,-Number.MAX_VALUE,Number.MIN_VALUE,-Number.MIN_VALUE,0.5,-0.5,2147483647.5,-2147483647.5];
 let seed=0x41a32e19;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};const buffer=Buffer.alloc(8);
 for(let i=0;i<4096;i++){buffer.writeUInt32LE(rand(),0);buffer.writeUInt32LE(rand(),4);x.push(buffer.readDoubleLE(),rand()|0,(rand()|0)/32);}
 for(const [i,d] of divs.entries())for(const v of x){const name='m'+i,e=v%d;for(const mod of [native,old,wasm.instance.exports]){const got=mod[name](v);assert(Object.is(got,e),name+' '+v+' expected '+e+' got '+got);checks++;}}
 for(const v of x.slice(0,23))for(const d of x.slice(0,23))for(const mod of [native,old,wasm.instance.exports]){assert(Object.is(mod.general(v,d),v%d));checks++;}
 console.log('G21_REMAINDER '+JSON.stringify({checks,divisors:divs.length,inputs:x.length,wasmImports:0,identicalCIR:true,scope:'exact guarded int32 specialization and original IEEE fallback'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
