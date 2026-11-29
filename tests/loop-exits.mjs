import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-loop-exits-'));
try{
 const p=path.join(dir,'exits.ts');
 const code='export function f(n:number,flag:boolean):number{let sum=0;for(let i=0;i<n;i++){if(i===2){continue;}const a={x:i};if(i===5&&flag){break;}let j=0;while(j<4){j++;if(j===2){continue;}if(j===3&&flag){break;}sum+=a.x*j;}}return sum;}';
 fs.writeFileSync(p,code);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const c=compileIR(p,{target:'wasm',budget:64}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'exits.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,2,3,5,6,10,100])for(const flag of [false,true]){
   const expected=js.f(n,flag);assert.equal(w.exports.f(n,Number(flag)),expected);const v=interpret(c.cir,'f',[n,flag]);assert.equal(v.value,expected);assert.equal(v.allocations,v.releases);
 }
 const early='export function find(n:number,flag:boolean):number{for(let i=0;i<n;i++){const a={x:i};for(let j=0;j<4;j++){if(i+j===5&&flag)return a.x+j*10;}}return -1;}';
 fs.writeFileSync(p,early);
 const ej=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(early,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const ec=compileIR(p,{target:'wasm',budget:64}),ew=(await WebAssembly.instantiate(fs.readFileSync(linkIR(ec,path.join(dir,'early.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,3,5,10])for(const flag of [false,true]){
  const expected=ej.find(n,flag);assert.equal(ew.exports.find(n,Number(flag)),expected);const v=interpret(ec.cir,'find',[n,flag]);assert.equal(v.value,expected);assert.equal(v.allocations,v.releases);
 }
 console.log('nested scalar early return: 10 differential cases');
 console.log('nested break/continue: 16 differential cases with for increment and allocation release');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
