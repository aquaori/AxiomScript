import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-loop-alias-'));
try{
 const p=path.join(dir,'loop.ts');
 fs.writeFileSync(p,'export function f(n:number,flag:boolean):number{const a={x:1},b={x:2},c={x:3};let r=a;let q=b;for(let i=0;i<n;i++){if(flag){r=q;q=c;}else{q=r;r=b;}r.x+=i;q.x+=1;}return a.x*10000+b.x*100+c.x;}');
 const c=compileIR(p,{target:'wasm',memory:'stack'}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'loop.wasm'),{target:'wasm'})))).instance;
 function ref(n,flag){const a={x:1},b={x:2},c={x:3};let r=a,q=b;for(let i=0;i<n;i++){if(flag){r=q;q=c;}else{q=r;r=b;}r.x+=i;q.x+=1;}return a.x*10000+b.x*100+c.x;}
 for(const n of [0,1,2,5,10,100])for(const flag of [false,true]){assert.equal(w.exports.f(n,Number(flag)),ref(n,flag));assert.equal(interpret(c.cir,'f',[n,flag]).value,ref(n,flag));}
 fs.writeFileSync(p,'export function f(n:number):number{let a={x:0};const alias=a;while(n>0){a={x:n};n--;}return a.x+alias.x;}');assert.throws(()=>compileIR(p));
 console.log('loop alias fixed point: 12 exact cases, escaping allocation rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
