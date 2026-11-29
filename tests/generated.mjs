import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-generated-'));
let seed=0x41585301;
function random(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
try{
  const functions=[];
  for(let i=0;i<32;i++){
    const a=(random()%10000+1)/1000,b=(random()%10000+1)/1000;
    functions.push('export function f'+i+'(x:number,flag:boolean):number {let v=x; const a={x:'+a+'};const b={x:'+b+'};let r=a;if(flag){r=b;v=v+a.x;}else{v=v-b.x;}return v+r.x;}');
  }
  const source=functions.join('\n'),file=path.join(dir,'generated.ts');fs.writeFileSync(file,source);
  const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
  const c=compileIR(file,{target:'wasm',memory:'stack'});
  assert.match(invoke(['--verify-cir'],JSON.stringify(c.cir)),/verified CIR/);
  const out=linkIR(c,path.join(dir,'generated.wasm'),{target:'wasm',opt:'0'});
  const wasm=(await WebAssembly.instantiate(fs.readFileSync(out))).instance;
  let cases=0;
  for(let i=0;i<32;i++)for(const flag of [true,false])for(const x of [-0,0,-1,0.1,1e20,NaN,Infinity]){
    const name='f'+i,v=js[name](x,flag),a=interpret(c.cir,name,[x,flag]);
    assert(Object.is(a.value,v));assert.equal(a.allocations,a.releases);assert(Object.is(wasm.exports[name](x,Number(flag)),v));cases++;
  }
  assert.throws(()=>interpret(c.cir,'f0',[1,true],{fuel:1}),/fuel/);
  console.log(JSON.stringify({generatedFunctions:32,interpreted:cases,wasm:cases,exactFloatRoundTrip:true,fuelLimit:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
