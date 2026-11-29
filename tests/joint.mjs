import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-joint-'));
try{
 const p=path.join(dir,'test.ts');
 fs.writeFileSync(p,'interface P{x:number} function make(x:number):P{return {x};} export function f(x:number):number{const a={x};return a.x+make(x+1).x;}');
 const c=compileIR(p,{target:'wasm',memory:'stack',joint:true});
 assert(c.joint.accepted>0);assert(c.joint.selected.frame_bytes<c.joint.baseline.frame_bytes);
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'joint.wasm'),{target:'wasm'})))).instance;
 for(const x of [-1,0,1,100,NaN,Infinity]){assert(Object.is(w.exports.f(x),x+(x+1)));assert(Object.is(interpret(c.cir,'f',[x]).value,x+(x+1)));}
 console.log('joint reclamation + layout: '+JSON.stringify(c.joint));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
