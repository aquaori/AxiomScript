import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-aggregate-')),require=createRequire(import.meta.url);let checks=0;
try{
 const file=path.join(dir,'a.ts'),source='type Pair=[number,number]; export function pair(x:number,y:number):Pair{return [x+y,x-y];} export function copy(x:Pair):Pair{return [...x];} export function dot(x:Pair,y:Pair):number{const [a,b]=x;const [c,d]=y;return a*c+b*d;} export function point(x:number):{x:number;ok:boolean}{const y=x*2;return {x:y,ok:x>0};} export function maybe(x:Pair):Pair|null{if(x[0]===0)return null;return [1/x[0],x[1]];}';
 fs.writeFileSync(file,source);const entries=['pair','copy','dot','point','maybe'],options={entries,valueEntries:entries,projectRoot:dir,semanticAudit:true};
 const c=compileIR(file,options),w=compileIR(file,{...options,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 const binary=linkAddon(c,path.join(dir,'a.node'),{opt:'3'}),raw=require(binary),sdk=await import(pathToFileURL(binary+'.mjs').href);
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'a.wasm'),{target:'wasm'})))).instance.exports,base=Number(wasm.__heap_base.value);
 const x=new Float64Array(wasm.memory.buffer,base,2);
 for(const a of [-0,0,1,-1,.5,NaN,Infinity,-Infinity,Number.MAX_VALUE])for(const b of [-0,0,1,-1,.5,NaN,Infinity,-Infinity]){
  assert.deepEqual(sdk.pair(a,b),[a+b,a-b]);assert.deepEqual(sdk.copy([a,b]),[a,b]);assert(Object.is(sdk.dot([a,b],[b,a]),a*b+b*a));assert.deepEqual(sdk.point(a),{x:a*2,ok:a>0});assert.deepEqual(sdk.maybe([a,b]),a===0?null:[1/a,b]);
  assert.equal(wasm.pair(a,b,base,2),1);assert.deepEqual([...x],[a+b,a-b]);checks+=7;
 }
 const arg=[1,2];const got=sdk.copy(arg);assert.notEqual(got,arg);got[0]=9;assert.deepEqual(arg,[1,2]);checks+=2;
 const out=new Float64Array([12]);assert.equal(raw.pair(1,2,out),false);assert.deepEqual([...out],[12]);checks+=2;
 for(const v of [[1],[1,2,3],[1,,],new Proxy([1,2],{}),Object.assign([1,2],{[Symbol.iterator]:function*(){yield 4;yield 5;}}),[1,'2']]){assert.throws(()=>sdk.copy(v));checks++;}
 assert.throws(()=>compileIR(file,{...options,batch:true}),/aggregate output ABI/);checks++;
 for(const source of ['export function run(x:[number,number]):[number,number]{return x;}','export function run(x:[number,number]):number{x[0]=1;return x[0];}','export function run(x:number):{a:number;b:number}{return {b:x,a:x};}','export function run(x:[number,...number[]]):number{return x[0];}']){
  fs.writeFileSync(file,source);assert.throws(()=>compileIR(file,{...options,entries:['run'],valueEntries:['run']}));checks++;
 }
 console.log('G21_AGGREGATE '+JSON.stringify({checks,scope:'fresh flat aggregate result, readonly tuple snapshot, native addon and WASM raw buffer; no persistent identity'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
