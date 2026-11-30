import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-joins-'));
try{
 const p=path.join(dir,'join.ts');
 const n=64;
 const branches=Array.from({length:n},(_,i)=>'if(x>'+i+'){const p={x:'+i+'};s+=p.x;}else{s-=1;}').join('\n');
 fs.writeFileSync(p,'export function many(x:number):number{let s=0;'+branches+'return s;}');
 const c=compileIR(p,{target:'wasm',budget:1});
 assert.equal(c.cir.functions[0].body.filter(x=>x.op==='join').length,n);
 const w=await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'join.wasm'),{target:'wasm'})));
 for(const x of [-1,0,1,16,64,100,NaN]){
  let exp=0;for(let i=0;i<n;i++)exp+=x>i?i:-1;
  assert.equal(w.instance.exports.many(x),exp);assert.equal(interpret(c.cir,'many',[x]).value,exp);
 }
 const forged=structuredClone(c.cir);
 const j=forged.functions[0].body.find(x=>x.op==='join');
 j.yes=j.yes.filter(x=>x.op!=='release');
 assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(forged)));
 console.log('64 independent branches (2^64 theoretical paths): shared continuations, 7 exact outputs, forged join rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
