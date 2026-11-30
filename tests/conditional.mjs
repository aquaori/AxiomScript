import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-conditional-'));
try{
 const p=path.join(dir,'cond.ts');
 fs.writeFileSync(p,'interface P{x:number} function touch(p:P):boolean{p.x+=1;return true;} function val(p:P,n:number):number{p.x+=n;return p.x;} export function f(flag:boolean):number{const p={x:0};const a=flag&&touch(p);const b=flag||touch(p);const r=flag?val(p,3):val(p,7);return r+p.x+(a?1:0)+(b?2:0);} function never(x:number):boolean{return never(x);} export function lazy(x:number):boolean{return x===0&&never(x);}');
 const c=compileIR(p,{target:'wasm'}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'cond.wasm'),{target:'wasm'})))).instance;
 for(const [flag,expected] of [[false,18],[true,11]]){assert.equal(w.exports.f(Number(flag)),expected);assert.equal(interpret(c.cir,'f',[flag]).value,expected);}
 assert.equal(w.exports.lazy(1),0);assert.equal(interpret(c.cir,'lazy',[1]).value,false);
 console.log('lazy short circuit and conditional expressions preserve mutation and skip unreachable recursive calls');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
