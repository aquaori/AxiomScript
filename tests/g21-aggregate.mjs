import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {buildSDK} from '../src/sdk.mjs';import {spawnSync} from 'node:child_process';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-aggregate-')),require=createRequire(import.meta.url);let checks=0;
try{
 const file=path.join(dir,'a.ts'),source='type Pair=[number,number]; export function pair(x:number,y:number):Pair{return [x+y,x-y];} export function copy(x:Pair):Pair{return [...x];} export function dot(x:Pair,y:Pair):number{const [a,b]=x;const [c,d]=y;return a*c+b*d;} export function point(x:number):{x:number;ok:boolean}{const y=x*2;const ok=x>0;return {x:y,ok};} export function maybe(x:Pair):Pair|null{if(x[0]===0)return null;return [1/x[0],x[1]];} export function seq(n:number):number[]{const out:number[]=[];for(let i=0;i<n;i++)out.push(i,out.length);return out;} function helper(x:Pair):{x:number;y:number}{const [a,b]=x;const x0=a,y=b;return {x:x0,y};} export function bounds(x:Pair,b:{x:number;y:number},same:boolean):{x:number;y:number}{if(same)return b;const pts=[helper(x),{x:0,y:1}];return {x:Math.min(...pts.map(p=>p.x)),y:Math.max(...pts.map(p=>p.y))};} type Box={x:number;y:number}; export function union(a:Box|null,b:Box):Box{if(!a)return {...b};return {x:Math.min(a.x,b.x),y:Math.max(a.y,b.y)};}';
 fs.writeFileSync(file,source);const entries=['pair','copy','dot','point','maybe','seq','bounds','union'],options={entries,valueEntries:entries,projectRoot:dir,semanticAudit:true};
 const c=compileIR(file,options),w=compileIR(file,{...options,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 const binary=linkAddon(c,path.join(dir,'a.node'),{opt:'3'}),raw=require(binary),sdk=await import(pathToFileURL(binary+'.mjs').href);
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'a.wasm'),{target:'wasm'})))).instance.exports,base=Number(wasm.__heap_base.value);
 const wxp=path.join(dir,'logical.wasm');linkIR(w,wxp,{target:'wasm',opt:'3',wasmLookup:true});const wasmLookup=await import(pathToFileURL(wxp+'.lookup.mjs').href);const logicalWasm=await import(pathToFileURL(wxp+'.mjs').href);
 const x=new Float64Array(wasm.memory.buffer,base,2);
 for(const a of [-0,0,1,-1,.5,NaN,Infinity,-Infinity,Number.MAX_VALUE])for(const b of [-0,0,1,-1,.5,NaN,Infinity,-Infinity]){
  assert.deepEqual(logicalWasm.pair(a,b),[a+b,a-b]);assert.deepEqual(logicalWasm.copy([a,b]),[a,b]);assert(Object.is(logicalWasm.dot([a,b],[b,a]),a*b+b*a));assert.deepEqual(logicalWasm.point(a),{x:a*2,ok:a>0});assert.deepEqual(logicalWasm.maybe([a,b]),a===0?null:[1/a,b]);checks+=5;
  assert.deepEqual(sdk.pair(a,b),[a+b,a-b]);assert.deepEqual(sdk.copy([a,b]),[a,b]);assert(Object.is(sdk.dot([a,b],[b,a]),a*b+b*a));assert.deepEqual(sdk.point(a),{x:a*2,ok:a>0});assert.deepEqual(sdk.maybe([a,b]),a===0?null:[1/a,b]);
  assert.equal(wasm.pair(a,b,base,2),1);assert.deepEqual([...x],[a+b,a-b]);checks+=7;
 }
 for(const n of [0,1,2,127,128,129,1000,3.5,-1,NaN]){const expected=[];for(let i=0;i<n;i++)expected.push(i,expected.length);assert.deepEqual(sdk.seq(n),expected);checks++;}
 const wx=new Float64Array(wasm.memory.buffer,base,3);assert.equal(wasm.seq(3,base,3),6);assert.deepEqual([...wx],[0,0,1]);checks+=2;
 const prefix=new Float64Array(3);assert.equal(raw.seq(3,prefix),6);assert.deepEqual([...prefix],[0,0,1]);checks+=2;
 const packed=new Float64Array([1,2,-0,0,NaN,4]),result=new Float64Array(6),tags=new Float64Array(3);sdk.pair_aggregate_batch(packed,result,tags);assert.deepEqual([...result],[3,-1,0,-0,NaN,NaN]);assert.deepEqual([...tags],[1,1,1]);assert.throws(()=>sdk.pair_aggregate_batch(packed,packed,tags));assert.throws(()=>sdk.pair_aggregate_batch(packed,result,new Float64Array(2)));checks+=4;
 const obj={x:7,y:8};assert.equal(sdk.bounds([1,2],obj,true),obj);assert.deepEqual(sdk.bounds([-2,-3],obj,false),{x:-2,y:1});checks+=2;
 const b0={x:2,y:5};const u0=sdk.union(null,b0);assert.deepEqual(u0,b0);assert.notEqual(u0,b0);assert.deepEqual(sdk.union({x:3,y:6},b0),{x:2,y:6});assert.throws(()=>sdk.union(null,{x:2,y:5,z:8}));assert.throws(()=>sdk.union(null,{y:5,x:2}));checks+=5;
 for(const n of [0,1,127,128,129,4096,1,0,NaN,-1]){assert.deepEqual(logicalWasm.seq(n),sdk.seq(n));assert.deepEqual(wasmLookup.seq(n),sdk.seq(n));checks+=2;}
 assert.deepEqual(wasmLookup.bounds([-2,-3],obj,false),sdk.bounds([-2,-3],obj,false));assert.throws(()=>wasmLookup.union(null,{get x(){throw Error('getter executed');},y:5}),TypeError);assert.throws(()=>wasmLookup.union(null,Object.defineProperty({x:2,y:5},'x',{get:undefined,set:undefined})),TypeError);assert.throws(()=>wasmLookup.copy([1,,]),TypeError);checks+=4;
 assert.equal(logicalWasm.bounds([1,2],obj,true),obj);assert.deepEqual(logicalWasm.bounds([-2,-3],obj,false),sdk.bounds([-2,-3],obj,false));assert.deepEqual(logicalWasm.union(null,b0),b0);assert.throws(()=>logicalWasm.pair('1',2),TypeError);assert.throws(()=>logicalWasm.copy([1,,]),TypeError);assert.throws(()=>logicalWasm.union(null,{y:5,x:2}),TypeError);checks+=6;
 const arg=[1,2];const got=sdk.copy(arg);assert.notEqual(got,arg);got[0]=9;assert.deepEqual(arg,[1,2]);checks+=2;
 const out=new Float64Array([12]);assert.equal(raw.pair(1,2,out),false);assert.deepEqual([...out],[12]);checks+=2;
 for(const v of [[1],[1,2,3],[1,,],new Proxy([1,2],{}),Object.assign([1,2],{[Symbol.iterator]:function*(){yield 4;yield 5;}}),[1,'2']]){assert.throws(()=>sdk.copy(v));checks++;}
 assert.throws(()=>compileIR(file,{...options,batch:true}),/aggregate output ABI/);checks++;
 // Static facade and LTO candidates: positive, identity and negative parity.
 if(process.platform==='linux'){
  for(const [name,options] of [['static',{specializedFacade:true}],['lto',{lto:true}],['combined',{specializedFacade:true,lto:true}],['scratch',{specializedFacade:true,reuseResultBuffer:true}],['scratchLto',{specializedFacade:true,reuseResultBuffer:true,lto:true}],['dynamic',{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true}],['lookup',{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true,lookup:true}]]){
   const f=linkAddon(c,path.join(dir,name+'.node'),{opt:'3',...options}),v=await import(pathToFileURL(f+'.mjs').href);
   for(const a of [-0,NaN,Infinity,-Infinity,1,2])for(const b of [-0,0,NaN,3]){assert.deepEqual(v.pair(a,b),sdk.pair(a,b));assert.deepEqual(v.point(a),sdk.point(a));assert.deepEqual(v.maybe([a,b]),sdk.maybe([a,b]));assert(Object.is(v.dot([a,b],[b,a]),sdk.dot([a,b],[b,a])));checks+=4;}
   const keep=v.pair(3,4),next=v.pair(5,6);assert.deepEqual(keep,[7,-1]);assert.deepEqual(next,[11,-1]);assert.notEqual(keep,next);keep[0]=99;assert.deepEqual(v.pair(3,4),[7,-1]);checks+=4;
   assert.equal(v.bounds([1,2],obj,true),obj);assert.deepEqual(v.bounds([-2,-3],obj,false),sdk.bounds([-2,-3],obj,false));assert.deepEqual(v.union(null,b0),b0);assert.deepEqual(v.seq(129),sdk.seq(129));assert.deepEqual(v.seq(4096),sdk.seq(4096));assert.deepEqual(v.seq(2),sdk.seq(2));checks+=6;
   for(const bad of [[1],[1,,],new Proxy([1,2],{}),Object.assign([1,2],{[Symbol.iterator]:()=>{throw Error('must not execute');}}),[1,'2']]){assert.throws(()=>v.copy(bad));checks++;}
   for(const bad of [{x:2,y:5,z:1},{y:5,x:2},Object.defineProperty({x:2,y:5},'x',{enumerable:false}),{get x(){throw Error('must not execute');},y:5}]){assert.throws(()=>v.union(null,bad),TypeError);checks++;}
   assert.throws(()=>v.pair(1));assert.throws(()=>v.pair(1,2,3));checks+=2;
   const o=new Float64Array(6),t=new Float64Array(3);v.pair_aggregate_batch(packed,o,t);assert.deepEqual([...o],[...result]);assert.deepEqual([...t],[...tags]);checks+=2;
  }
 }
 if(process.platform==='linux'){
  const out=path.join(dir,'cli.node'),args=['src/axs.mjs','build',file,'--target','addon','--select','pair','--value-entries','pair','--project-root',dir,'--out',out,'--opt','3','--addon-lto','on','--specialized-facade','on'];
  const p=spawnSync(process.execPath,args,{encoding:'utf8',timeout:120000});assert.equal(p.status,0,p.stderr||String(p.error));
  const manifest=JSON.parse(fs.readFileSync(out+'.manifest.json','utf8'));assert.deepEqual(manifest.linkOptions,{lto:true,specializedFacade:true,reuseResultBuffer:false});
  const v=await import(pathToFileURL(out+'.mjs').href);assert.deepEqual(v.pair(4,2),[6,2]);checks+=3;
  const bad=spawnSync(process.execPath,['src/axs.mjs','build',file,'--addon-lto','on'],{encoding:'utf8'});assert.notEqual(bad.status,0);assert.match(bad.stderr,/requires addon/);checks++;
 }
 const sdkDir=path.join(dir,'c-sdk'),meta=buildSDK(file,sdkDir,{entries:['pair','seq'],valueEntries:['pair','seq'],projectRoot:dir,wasm:true});assert.equal(meta.batches.length,0);assert.equal(meta.valueABI.length,2);
 const consumer=path.join(dir,'consumer.c'),exe=path.join(dir,'consumer'+(process.platform==='win32'?'.exe':''));
 fs.writeFileSync(consumer,'#include "axs_sdk.h"\n#include <assert.h>\nint main(void){double b[3]={0,0,7},n=0;int32_t ok=0;assert(axs_sdk_pair(4,2,b,2,&ok)==0&&ok==1&&b[0]==6&&b[1]==2&&b[2]==7);assert(axs_sdk_pair(4,2,b,1,&ok)==AXS_BAD_ARGUMENT);assert(axs_sdk_seq(3,b,3,&n)==0&&n==6&&b[0]==0&&b[1]==0&&b[2]==1);assert(axs_sdk_seq(3,b,3,b)==AXS_BAD_ARGUMENT);double i[4]={1,2,3,4},o[4],tags[2];assert(axs_sdk_pair_aggregate_batch(i,4,o,4,tags,2)==0&&o[0]==3&&o[1]==-1&&o[2]==7&&o[3]==-1&&tags[0]==1&&tags[1]==1);assert(axs_sdk_pair_aggregate_batch(i,4,i,4,tags,2)==AXS_BAD_ARGUMENT);return 0;}');
 const run=(cmd,args)=>{const p=spawnSync(cmd,args,{encoding:'utf8',timeout:120000});assert.equal(p.status,0,p.stderr||String(p.error));};
 run(process.env.CLANG||'clang',['-I',sdkDir,consumer,path.join(sdkDir,'libaxs.a'),...(process.platform==='win32'?[]:['-lm']),'-o',exe]);run(exe,[]);checks+=6;
 for(const source of ['export function run(x:[number,number]):[number,number]{const y=x;return y;}','export function run(x:[number,number]):number{x[0]=1;return x[0];}','export function run(x:number):{a:number;b:number}{return {b:x,a:x};}','export function run(x:[number,...number[]]):number{return x[0];}','export function run(n:number):number[]{const a:number[]=[];a.push(n);a[0]=2;return a;}','export function run(n:number):number[]{const a:number[]=[];const b=a;b.push(n);return a;}','export function run(b:Float64Array):number[]{const a:number[]=[];a.push(b[0]!);return a;}','function mutate(a:[number,number]):number{a[0]=3;return a[0];} export function run(a:[number,number]):number{return mutate(a);}','type R={x:number}; export function run(a:R|null):number{return a!.x;}']){
  fs.writeFileSync(file,source);assert.throws(()=>compileIR(file,{...options,entries:['run'],valueEntries:['run']}));checks++;
 }
 console.log('G21_AGGREGATE '+JSON.stringify({checks,scope:'fresh flat aggregate result, readonly tuple snapshot, native addon and WASM raw buffer; no persistent identity'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
