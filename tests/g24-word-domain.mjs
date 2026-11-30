import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-word-domain-')),require=createRequire(import.meta.url);
const cases=[
 ['signed','let h=2166136261;for(let i=0;i<n;i++)h=Math.imul(h^x,16777619);return h;', (x,n)=>{let h=2166136261;for(let i=0;i<n;i++)h=Math.imul(h^x,16777619);return h;}],
 ['mixed','let h=4294967295;for(let i=0;i<n;i++){if(i%2===0)h=h^x;else h=(h^x)>>>0;}return h+0.25;', (x,n)=>{let h=4294967295;for(let i=0;i<n;i++){if(i%2===0)h=h^x;else h=(h^x)>>>0;}return h+0.25;}],
 ['zero','let h=-0;for(let i=0;i<n;i++)h=h^x;return h;', (x,n)=>{let h=-0;for(let i=0;i<n;i++)h=h^x;return h;}],
 ['unproved','let h=0;for(let i=0;i<n;i++){if(i===0)h=x;else h=h|0;}return h;', (x,n)=>{let h=0;for(let i=0;i<n;i++){if(i===0)h=x;else h=h|0;}return h;}],
 ['compare','let h=x|0;let u=x>>>0;for(let i=0;i<n;i++){if(h<u)h=~h;else u=(u+1)>>>0;}return h<u?1:0;', (x,n)=>{let h=x|0;let u=x>>>0;for(let i=0;i<n;i++){if(h<u)h=~h;else u=(u+1)>>>0;}return h<u?1:0;}],
 ['choose','let h=0;for(let i=0;i<n;i++)h=i%2===0?(x|0):(x>>>0);return h;', (x,n)=>{let h=0;for(let i=0;i<n;i++)h=i%2===0?(x|0):(x>>>0);return h;}],
 ['numeric','let h=4294967295;for(let i=0;i<n;i++)h=h^x;return h/3;', (x,n)=>{let h=4294967295;for(let i=0;i<n;i++)h=h^x;return h/3;}]
];
let checks=0;
try{
 const file=path.join(dir,'word.ts');
 fs.writeFileSync(file,cases.map(([name,body])=>'export function '+name+'(x:number,n:number):number{'+body+'}').join('\n'));
 const opts={nativeBitwise:true,semanticAudit:true};
 const c=compileIR(file,opts),base=compileIR(file,{...opts,induction:false}),w=compileIR(file,{...opts,target:'wasm'});
 assert.deepEqual(c.cir,base.cir);assert.deepEqual(c.cir,w.cir);
 const fast=require(linkAddon(c,path.join(dir,'fast.node'),{opt:'3'})),slow=require(linkAddon(base,path.join(dir,'base.node'),{opt:'3'}));
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'word.wasm'),{target:'wasm',opt:'3'})))).instance.exports;
 const xs=[-0,0,NaN,Infinity,-Infinity,-2147483648,2147483647,2147483648,4294967295,4294967296,-0.75,0.75,Number.MAX_VALUE,-Number.MAX_VALUE,2**53];
 let seed=0x6312ab4d;for(let i=0;i<128;i++){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;xs.push(seed,seed>>>0);}
 for(const [name,,js] of cases)for(const x of xs)for(const n of [-1,0,1,2,3,9,31,NaN]){
  const expected=js(x,n);
  for(const e of [fast,slow,wasm]){assert(Object.is(e[name](x,n),expected),name+' '+x+' '+n);checks++;}
  assert(Object.is(interpret(c.cir,name,[x,n]).value,expected),name+" CIR "+x+" "+n);checks++;
 }
 console.log('G24_WORD_DOMAIN '+JSON.stringify({checks,fixtures:cases.length,scope:'exact signed/unsigned union, negative zero exclusion, loop slots, joins, numeric projection, optimized/unoptimized native and WASM'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
