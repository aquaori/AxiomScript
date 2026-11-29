import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-ref-'));
try{
 const p=path.join(dir,'ref.ts');
 fs.writeFileSync(p,'interface Point{x:number;y:number} function shift(p:Point,x:number):Point{p.x=p.x+x;return p;} function make(x:number):Point{return {x,y:2};} function pair(p:Point,q:Point):[Point,Point]{return [p,q];} export function run(n:number):number{const a=make(n);const b=shift(a,3);const c=pair(a,b);c[1].y=7;const d:[number,number]=[c[0].x,c[1].y];d[0]=d[0]+1;return d[0]+d[1]+d.length;}');
 const c=compileIR(p,{target:'wasm'}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'ref.wasm'),{target:'wasm'})))).instance;
 for(const n of [-10,0,1,100]){
  assert.equal(w.exports.run(n),n+13);const v=interpret(c.cir,'run',[n]);assert.equal(v.value,n+13);assert.equal(v.allocations,v.releases);
 }
 for(const code of ['export function f(x:number):number{const a=[x];return a[1];}','export function f(x:number):number{const a=[x];a.length=2;return a[0];}','export function f(x:number):number{const a=[x];return a[x];}','interface P{x:number} function r(p:P):P{return r(p);} export function f(x:number):number{return r({x}).x;}']){
  fs.writeFileSync(p,code);assert.throws(()=>compileIR(p));
 }
 console.log('fixed arrays, object identity across inlined helpers, reference returns and mutation: exact outputs and 4 rejection cases');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
