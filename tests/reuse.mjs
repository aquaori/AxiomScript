import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-reuse-'));
try{
 const p=path.join(dir,'reuse.ts');
 const code='export function f(n:number):number{let a={x:1,y:2};for(let i=0;i<n;i++){a={x:a.y+i,y:a.x+1};}return a.x*100+a.y;}';
 fs.writeFileSync(p,code);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const c=compileIR(p,{target:'wasm'}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'reuse.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,2,3,10,100]){
   const expected=js.f(n);assert.equal(w.exports.f(n),expected);const v=interpret(c.cir,'f',[n]);assert.equal(v.value,expected);assert.equal(v.allocations,1);assert.equal(v.releases,1);
 }
 fs.writeFileSync(p,'export function f(n:number):number{let a={x:1};const b=a;while(n>0){a={x:n};n--;}return a.x+b.x;}');assert.throws(()=>compileIR(p));
 console.log('identity-erased loop replacement: 6 exact cases, 1 allocation across 100 iterations, escaped identity rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
