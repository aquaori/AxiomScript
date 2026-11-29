import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-alias-'));
try{
 const p=path.join(dir,'aliases.ts');
 const source='interface P{x:number} function add(p:P,n:number):P{p.x=p.x+n;return p;} export function f(x:number):number{const a={x:1},b={x:2};let r=a;'+Array.from({length:24},(_,i)=>'if(x>'+i+'){r=a;}else{r=b;} r.x=r.x+1;').join('')+'const q=add(r,3);if(q===a){return a.x*100+b.x;}return b.x*100+a.x;}';
 fs.writeFileSync(p,source);
 const c=compileIR(p,{target:'wasm',memory:'stack',budget:2});
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'alias.wasm'),{target:'wasm'})))).instance;
 function ref(x){const a={x:1},b={x:2};let r=a;for(let i=0;i<24;i++){r=x>i?a:b;r.x++;}r.x+=3;return r===a?a.x*100+b.x:b.x*100+a.x;}
 for(const x of [-1,0,1,3,12,24,100,NaN]){assert.equal(w.exports.f(x),ref(x));const v=interpret(c.cir,'f',[x]);assert.equal(v.value,ref(x));assert.equal(v.allocations,v.releases);}
 assert.match(invoke(['--verify-cir'],JSON.stringify(c.cir)),/verified CIR/);
 console.log('guarded non-null alias joins: 24 branch decisions without path cloning, 8 differential cases');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
