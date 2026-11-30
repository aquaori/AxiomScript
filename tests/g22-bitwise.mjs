import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const require=createRequire(import.meta.url),dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-bitwise-'));let checks=0;
try{
 const ops={and:(x,y)=>x&y,or:(x,y)=>x|y,xor:(x,y)=>x^y,shl:(x,y)=>x<<y,shr:(x,y)=>x>>y,ushr:(x,y)=>x>>>y,not:(x,y)=>~x,imul:(x,y)=>Math.imul(x,y),chain:(x,y)=>((x^y)>>>1)|((~x)<<y)};
 const syntax={and:'x&y',or:'x|y',xor:'x^y',shl:'x<<y',shr:'x>>y',ushr:'x>>>y',not:'~x',imul:'Math.imul(x,y)',chain:'((x^y)>>>1)|((~x)<<y)'};
 const file=path.join(dir,'bit.ts');fs.writeFileSync(file,Object.entries(syntax).map(([name,expr])=>'export function '+name+'(x:number,y:number):number{return '+expr+';}').join('\n'));
 const opts={nativeBitwise:true,semanticAudit:true},c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 const n=require(linkAddon(c,path.join(dir,'bit.node'),{opt:'3'})),z=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'bit.wasm'),{target:'wasm',opt:'3'}))));
 assert.deepEqual(WebAssembly.Module.imports(z.module),[]);
 const values=[-0,0,NaN,Infinity,-Infinity,Number.MIN_VALUE,-Number.MIN_VALUE,Number.MAX_VALUE,-Number.MAX_VALUE,-.9,.9,1.9,-1.9,2**31,-(2**31),2**32-1,2**32,-(2**32),2**53-1,2**53,2**63,-(2**63),2**83,2**84,2**84-2**31];
 const b=Buffer.alloc(8);let seed=0x73b6a19f;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};const random=()=>{b.writeUInt32LE(rand(),0);b.writeUInt32LE(rand(),4);return b.readDoubleLE();};
 const cases=values.flatMap(x=>values.map(y=>[x,y]));for(let i=0;i<8192;i++)cases.push([random(),random()],[random(),(rand()|0)/16]);
 for(const [x,y] of cases)for(const [key,js] of Object.entries(ops))for(const engine of [n,z.instance.exports]){assert(Object.is(engine[key](x,y),js(x,y)),key+' '+x+' '+y);checks++;}
 fs.writeFileSync(file,'export function run(n:number):number{let x=3;for(let i=0;i<n;i++){x^=i;x>>>=1;x+=7;}return x;}');
 const a=compileIR(file,opts),b1=require(linkAddon(a,path.join(dir,'loop.node'),{opt:'3'}));for(const v of [-1,0,1,2,10,1000,10000,NaN]){let x=3;for(let i=0;i<v;i++){x^=i;x>>>=1;x+=7;}assert.equal(b1.run(v),x);checks++;}
 console.log('G22_BITWISE '+JSON.stringify({checks,operations:Object.keys(ops),wasmImports:0}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
