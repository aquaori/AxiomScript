import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
import {interpret} from '../src/interpret.mjs';
const require=createRequire(import.meta.url),dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-byte-buffer-')),file=path.join(dir,'src.ts');let checks=0;
const ctor={Uint8Array},kinds=Object.keys(ctor);
const hash=a=>{let h=2166136261;for(const x of a)h=Math.imul(h^x,16777619);return h>>>0;};
const sum=a=>{let s=0;for(const x of a){if(x===3)continue;if(x===5)break;s+=x;}return s+a.length;};
try{
 const names=kinds.map((_,i)=>'hash'+i),sums=kinds.map((_,i)=>'sum'+i);
 fs.writeFileSync(file,kinds.flatMap((t,i)=>[
  'export function '+names[i]+'(a:'+t+'):number{let h=2166136261;for(const x of a)h=Math.imul(h^x,16777619);return h>>>0;}',
  'export function '+sums[i]+'(a:'+t+'):number{let s=0;for(const x of a){if(x===3)continue;if(x===5)break;s+=x;}return s+a.length;}'
 ]).join('\n'));
 const opts={entries:[...names,...sums],valueEntries:[...names,...sums],narrowArrays:true,byteBuffers:true,nativeBitwise:true,semanticAudit:true};
 const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 assert(c.hir.value_abi.every(f=>f.params[0].kind==='typed_snapshot'&&f.params[0].borrowBytes));
 const raw=require(linkAddon(c,path.join(dir,'raw.node'),{opt:'3'}));
 const generic=await import(pathToFileURL(path.join(dir,'raw.node.mjs')).href);
 const specialized=await import(pathToFileURL(linkAddon(c,path.join(dir,'static.node'),{opt:'3',specializedFacade:true})+'.mjs').href);
 const wp=linkIR(w,path.join(dir,'typed.wasm'),{target:'wasm',opt:'3',wasmLookup:true});
 const wasm=await import(pathToFileURL(wp+'.mjs').href),lookup=await import(pathToFileURL(wp+'.lookup.mjs').href);
 let seed=0x3e8167b9;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
 for(const [i,k] of kinds.entries()){
  const T=ctor[k];
  const arrays=[new T(),new T([0,-0,NaN,Infinity,-Infinity,-1,1,.5,-.5,2**32-1,2**32,Number.MAX_VALUE]),new T([1,3,2,5,9]),new T([0,1,2,3,4,5,6]).subarray(2,5)];
  for(const len of [1,2,31,127,128,129,1024,2049])arrays.push(T.from({length:len},()=>rand()/2-2**30));
  for(const a of arrays){
   const original=a.slice(),h=hash(a),s=sum(a),packed=a;
   for(const e of [generic,specialized,wasm,lookup]){assert(Object.is(e[names[i]](a),h));assert(Object.is(e[sums[i]](a),s));checks+=2;}
   assert(Object.is(raw[names[i]](packed),h));assert(Object.is(raw[sums[i]](packed),s));assert(Object.is(interpret(c.cir,names[i],[packed]).value,h));assert.deepEqual(a,original);checks+=4;
  }
  const detached=new T([1]);structuredClone(detached.buffer,{transfer:[detached.buffer]});
  const spoof=new (k==='Uint8Array'?Uint16Array:Uint8Array)([1]);Object.setPrototypeOf(spoof,T.prototype);
  const malicious=new T([1]);Object.defineProperty(malicious,'length',{get(){throw Error('getter executed');}});
  const iterator=new T([1]);iterator[Symbol.iterator]=()=>{throw Error('iterator executed');};
  const bad=[null,[1],new Proxy(new T([1]),{}),new T(new SharedArrayBuffer(T.BYTES_PER_ELEMENT)),detached,spoof,malicious,iterator,new (class extends T{})(1)];
  if(Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable'))bad.push(new T(new ArrayBuffer(T.BYTES_PER_ELEMENT,{maxByteLength:T.BYTES_PER_ELEMENT*2})));
  for(const v of bad)for(const e of [generic,specialized,wasm,lookup]){assert.throws(()=>e[names[i]](v),TypeError);checks++;}
 }
 for(const body of ['a[0]=1;return 0;','const b=a;return b.length;','return a[0];','const f=()=>a.length;return f();','return a.buffer.byteLength;']){
  fs.writeFileSync(file,'export function run(a:Uint8Array):number{'+body+'}');assert.throws(()=>compileIR(file,{...opts,entries:['run'],valueEntries:['run']}));checks++;
 }
 fs.writeFileSync(file,'export function run(a:Uint8Array):number{let x=0;for(const v of a){if(v>3)return v;x+=v;}return x;}');
 const early=compileIR(file,{...opts,entries:['run'],valueEntries:['run']});const earlySdk=await import(pathToFileURL(linkAddon(early,path.join(dir,'early.node'))+'.mjs').href);
 for(const a of [new Uint8Array(),new Uint8Array([1,2,3]),new Uint8Array([1,2,9,5])]){assert.equal(earlySdk.run(a),a.find(v=>v>3)??a.reduce((x,y)=>x+y,0));checks++;}
 for(const v of [null,new Float64Array([1]),new Uint16Array([1]),new Uint8Array(new SharedArrayBuffer(8)),new Proxy(new Uint8Array([1]),{}),detachedByte()]){assert.throws(()=>raw.hash0(v),TypeError);checks++;}
 function detachedByte(){const a=new Uint8Array(1);structuredClone(a.buffer,{transfer:[a.buffer]});return a;}
 assert.throws(()=>compileIR(file,{...opts,entries:['run'],valueEntries:['run'],batch:true}));checks++;
 console.log('G24_BYTE_BUFFER '+JSON.stringify({checks,types:kinds,scope:'read-only physical byte buffers, intrinsic for-of, length, exact Math.imul; direct native borrow, WASM byte copy'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
