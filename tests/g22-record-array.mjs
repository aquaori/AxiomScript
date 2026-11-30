import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {pathToFileURL} from 'node:url';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-record-array-'));let checks=0;
try{
 const file=path.join(dir,'a.ts');fs.writeFileSync(file,'type R={x:number;y:number};export function sum(a:R[],b:R[],k:number):number{let s=0;for(let i=0;i<a.length;i++)s+=a[i]!.x*k+a[i]!.y;for(let j=0;j<b.length;j++)s-=b[j]!.x+b[j]!.y;return s;}');
 const opts={entries:['sum'],valueEntries:['sum'],semanticAudit:true},c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 const native={};for(const [k,v] of Object.entries({old:{},specialized:{specializedFacade:true,recordArray:true},lookup:{specializedFacade:true,recordArray:true,lookup:true}})){const p=linkAddon(c,path.join(dir,k+'.node'),{opt:'3',...v});native[k]=(await import(pathToFileURL(p+'.mjs').href)).sum;}
 const wp=linkIR(w,path.join(dir,'w.wasm'),{target:'wasm',opt:'3',wasmLookup:true});native.wasm=(await import(pathToFileURL(wp+'.mjs').href)).sum;native.wasmLookup=(await import(pathToFileURL(wp+'.lookup.mjs').href)).sum;
 const js=(a,b,k)=>{let s=0;for(const r of a)s+=r.x*k+r.y;for(const r of b)s-=r.x+r.y;return s;};
 for(const n of [0,1,2,31,32,33,1024,4096,2,8192,0,1])for(const m of [0,1,9,64,1024]){
  const a=Array.from({length:n},(_,i)=>({x:i%7-3,y:i/2})),b=Array.from({length:m},(_,i)=>({x:i%3,y:-i/2}));
  for(const k of [-0,1,-3,NaN,Infinity])for(const fn of Object.values(native)){assert(Object.is(fn(a,b,k),js(a,b,k)));checks++;}
 }
 let read=0;const getter={get x(){read++;return 1;},y:2};
 const bad=[new Proxy([{x:1,y:2}],{}),[,,],Object.defineProperty([{x:1,y:2}],'0',{get(){read++;return {x:1,y:2};}}),[getter],[Object.create({x:1,y:2})],[{x:1,y:'2'}],[Object.defineProperty({x:1,y:2},'x',{get:undefined,set:undefined})]];
 for(const fn of Object.values(native)){for(const a of bad){assert.throws(()=>fn(a,[],1),TypeError);checks++;}assert.equal(fn([{x:2,y:3}],[],2),7);checks++;}
 assert.equal(read,0);checks++;
 console.log('G22_RECORD_ARRAY '+JSON.stringify({checks,scope:'multiple live input snapshots, growing private buffers, exact JS validation, no getter execution'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
