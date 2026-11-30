import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {createRequire} from 'node:module';import {interpret} from '../src/interpret.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-ref-iteration-')),file=path.join(dir,'source.ts'),req=createRequire(import.meta.url);
const args=[-Infinity,-9,-2,-1,-0,0,.25,1,2,3,4,9,NaN,Infinity,Number.MAX_VALUE];
const cases=[
 'function f(a:number[],k=2):number{let s=0;for(const x of a){if(x===k)return s;s+=x;}return s;}export function run(n:number):number{return f([n,2,3])+f([1,n,3],3);}',
 'function f(a:number[],b:number[]):number{let s=0;for(const x of a){for(const y of b){if(x===y)return s;s+=x+y;}}return s;}export function run(n:number):number{return f([n,2,3],[4,1,n]);}',
 'function f(a:number[],k=3):boolean{for(let x of a){if(x===k)continue;x+=1;if(x>k)return true;}return false;}export function run(n:number):number{return f([n,2,3])?1:0;}',
 'function f(a:{x:number}[]):number{let s=0;for(const r of a){s+=r.x;if(s>5)break;}return s;}export function run(n:number):number{return f([{x:n},{x:2},{x:3}]);}',
 'function f(n:number,k=-0):number{return n+k;}export function run(n:number):number{return f(n);}',
 'function f(n:number,k=3):number{return n*k;}function g(n:number,k=2):number{return f(n+k);}export function run(n:number):number{return g(n)+g(n,4);}'
];
let checks=0;
try{
 for(const [i,source] of cases.entries()){
  fs.writeFileSync(file,source);
  const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const g=compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,nativeVectors:true,semanticAudit:true});
  const bin=linkRegionGraph(g,path.join(dir,'case'+i),{entry:'run'});
  const graphWasm=(await import(pathToFileURL(linkRegionGraph(g,path.join(dir,'graph'+i+'.wasm'),{target:'wasm'})+'.mjs').href)).run;
  for(const n of args){assert(Object.is(graphWasm(n),ref(n)));checks++;}
  for(const n of args){const r=spawnSync(bin,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8',timeout:2000});assert.equal(r.status,0,r.stderr);const s=r.stdout.trim(),v=/^[+-]?nan$/i.test(s)?NaN:/^-inf$/i.test(s)?-Infinity:/^\+?inf$/i.test(s)?Infinity:Number(s);assert(Object.is(v,ref(n)),i+' '+n+' '+v+' vs '+ref(n));checks++;}
  if(i>=4){
    const c=compileIR(file,{entries:['run'],semanticAudit:true}),w=compileIR(file,{entries:['run'],semanticAudit:true,target:'wasm'});
    const native=req(linkAddon(c,path.join(dir,'case'+i+'.node'))),wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'case'+i+'.wasm'),{target:'wasm'})))).instance.exports;
    for(const n of args){for(const fn of [native.run,wasm.run]){assert(Object.is(fn(n),ref(n)));checks++;}assert(Object.is(interpret(c.cir,'run',[n]).value,ref(n)));checks++;}
  }
 }
 const bad=[
 'function f(a:number[],b=a.length):number{return b;}export function run(n:number):number{return f([n]);}',
 'function f(a:number[]):number|undefined{for(const x of a){if(x>0)return x;}}export function run(n:number):number{return f([n])!;}',
 'function f(a:number[]):number{let s=0;for(const x of a)s+=x;return s;}export function run(n:number):number{return f([,n] as number[]);}',
 'function f(n:number,k=1):number{return n+k;}export function run(n:number,k=1):number{return f(n,k);}'
 ];
 for(const s of bad){fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,semanticAudit:true}));checks++;}
 console.log('G25_REFERENCE_ITERATION '+JSON.stringify({checks,fixtures:cases.length,negative:bad.length}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
