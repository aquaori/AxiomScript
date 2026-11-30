import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-effects-'));
try{
 const p=path.join(dir,'effects.ts');
 const code='interface P{x:number} interface R{next:P} function move(r:R,p:P):R{r.next=p;return r;} function update(p:P,n:number,flag:boolean):P{for(let i=0;i<n;i++){if(flag){p.x+=i;}else{p.x+=1;}}return p;} function indirect(r:R,p:P):R{return move(r,p);} export function f(n:number,flag:boolean):number{const a={x:1},b={x:2};const r={next:a};for(let i=0;i<n;i++){if(flag){indirect(r,b);}else{indirect(r,a);}update(r.next,3,flag);}return a.x*100+b.x;}';
 fs.writeFileSync(p,code);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const c=compileIR(p,{target:'wasm',budget:1});
 assert(c.effects.f.writes.includes('next'));assert(c.effects.f.writes.includes('x'));assert(c.effects.indirect.calls.includes('move'));
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'effects.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,2,10,50])for(const flag of [false,true]){
   const expected=js.f(n,flag);assert.equal(w.exports.f(n,Number(flag)),expected);
   const v=interpret(c.cir,'f',[n,flag]);assert.equal(v.value,expected);assert.equal(v.allocations,v.releases);
 }
 console.log('transitive field effects and structured reference helpers: 10 differential cases');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
