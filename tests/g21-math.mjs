import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';import {spawnSync} from 'node:child_process';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-math-')),require=createRequire(import.meta.url);let checks=0;
try{
 const ops=['abs','sqrt','floor','ceil','trunc','round'],file=path.join(dir,'math.ts');
 fs.writeFileSync(file,ops.map(op=>'export function '+op+'(x:number):number{return Math.'+op+'(x);}').join('\n'));
 const c=compileIR(file,{semanticAudit:true}),w=compileIR(file,{target:'wasm',semanticAudit:true});
 assert.deepEqual(c.cir,w.cir);
 const n=require(linkAddon(c,path.join(dir,'math.node'),{opt:'3'})),wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'math.wasm'),{target:'wasm',opt:'3'}))));
 assert.deepEqual(WebAssembly.Module.imports(wasm.module),[]);
 const inputs=[NaN,Infinity,-Infinity,-0,0,Number.MIN_VALUE,-Number.MIN_VALUE,Number.MAX_VALUE,-Number.MAX_VALUE,.5,-.5,.49999999999999994,-.5000000000000001,1.4999999999999998,-1.5000000000000002,2**52,-(2**52),2**53,-(2**53)];
 let seed=0x516e2a49;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};const b=Buffer.alloc(8);
 for(let i=0;i<4096;i++){b.writeUInt32LE(rand(),0);b.writeUInt32LE(rand(),4);inputs.push(b.readDoubleLE(),(rand()|0)/16);}
 for(const op of ops){
  for(const v of inputs)for(const m of [n,wasm.instance.exports]){assert(Object.is(m[op](v),Math[op](v)),op+' '+v);checks++;}
  const g=compileRegionGraph(file,{entries:[op],semanticAudit:true,integerStorage:true,guardedIntegers:true}),bin=linkRegionGraph(g,path.join(dir,'graph-'+op),{entry:op});
  for(const v of inputs.slice(0,19)){const arg=Object.is(v,-0)?'-0':String(v),p=spawnSync(bin,[arg],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);const s=p.stdout.trim(),got=/nan/i.test(s)?NaN:/^-inf/i.test(s)?-Infinity:/^\+?inf/i.test(s)?Infinity:Number(s);assert(Object.is(got,Math[op](v)),op+' graph '+v+' '+s);checks++;}
 }
 fs.writeFileSync(file,'const Math={abs:(x:number)=>x};export function run(x:number):number{return Math.abs(x);}');assert.throws(()=>compileIR(file,{entries:['run']}));checks++;
 console.log('G21_MATH '+JSON.stringify({checks,operations:ops,wasmImports:0}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
