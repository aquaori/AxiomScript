import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-invariant-'));
try{
 const p=path.join(dir,'invariant.ts');
 fs.writeFileSync(p,'interface N{x:number;next:N|null} export function state(n:number,flag:boolean):number{const a:N={x:0,next:null};const b={x:1,next:a};a.next=b;for(let i=0;i<n;i++){if(flag){const t={x:i};a.x=a.x+t.x;}else{b.x=b.x+i;} }return a.x+b.x;}');
 for(const memory of ['auto','stack','scalar']){
  const c=compileIR(p,{target:'wasm',memory});
  const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,memory+'.wasm'),{target:'wasm'})))).instance;
  for(const n of [0,1,2,10,100])for(const flag of [false,true]){
   const exp=1+n*(n-1)/2;
   assert.equal(w.exports.state(n,Number(flag)),exp);const v=interpret(c.cir,'state',[n,flag]);assert.equal(v.value,exp);assert.equal(v.allocations,v.releases);
  }
 }
 console.log('loop-carried cyclic heap, stable identities, scalar mutations, branch-local allocation: 30 exact cases');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
