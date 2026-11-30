import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {createWasmHost} from '../src/wasm-host.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-modules-'));
try{
 const p=path.join(dir,'main.ts');
 fs.writeFileSync(path.join(dir,'helpers.ts'),'export function twice(x:number):number{return 2*x;} export function read(a:Float64Array,i:number):number{return a[i]??0;}');
 fs.writeFileSync(path.join(dir,'other.ts'),'export function twice(x:number):number{return 3*x;}');
 fs.writeFileSync(p,'import {twice,read} from "./helpers"; import {twice as triple} from "./other"; export function run(a:Float64Array):number{let s=0;for(let i=0;i<a.length;i++){s+=twice(read(a,i))+triple(read(a,i));}return s;}');
 const r=compileIR(p,{target:'wasm'});assert.equal(r.hir.dependencies.sources.length,3);assert.equal(r.exports.length,1);
 const w=linkIR(r,path.join(dir,'modules.wasm'),{target:'wasm'});const {instance}=await WebAssembly.instantiate(fs.readFileSync(w));const host=createWasmHost(instance,r.exports);
 const h=host.alloc(4);host.view(h).set([1,2,3,4]);assert.equal(host.call('run',h),50);
 host.alloc(65536);assert.equal(host.call('run',h),50);assert.throws(()=>host.call('run',{offset:h.offset,length:h.length}),/foreign/);
 const n=compileIR(p);const out=linkAddon(n,path.join(dir,'modules.node'));const mod=createRequire(import.meta.url)(out);assert.equal(mod.run(new Float64Array([1,2,3,4])),50);assert.match(fs.readFileSync(out+'.d.ts','utf8'),/Float64Array/);
 assert.equal(JSON.parse(fs.readFileSync(out+'.manifest.json')).dependencies.sources.length,3);
 fs.writeFileSync(path.join(dir,'other.ts'),'export function twice(x:number):number{return 4*x;}');
 const edited=compileIR(p,{target:'wasm'});assert.notDeepEqual(edited.hir.dependencies.sources,r.hir.dependencies.sources);
 assert.notEqual(edited.llvm,r.llvm);
 fs.writeFileSync(path.join(dir,'other.ts'),'console.log("side effect");export function twice(x:number):number{return x;}');assert.throws(()=>compileIR(p));
 fs.writeFileSync(path.join(dir,'other.ts'),'export const SCALE=3; export const twice=(x:number)=>x*SCALE;');
 fs.writeFileSync(p,'import {twice} from "./other"; const BASE=-0; const add=(x:number,y:number)=>x+y; export const run=(a:number)=>add(twice(a),BASE); export const flag=(a:number)=>a>2;');
 const ar=compileIR(p,{target:'wasm'}),aw=(await WebAssembly.instantiate(fs.readFileSync(linkIR(ar,path.join(dir,'arrow.wasm'),{target:'wasm'})))).instance;
 for(const a of [-0,0,1,3,NaN,Infinity]){assert(Object.is(aw.exports.run(a),a*3+-0));assert.equal(aw.exports.flag(a),Number(a>2));}
 fs.writeFileSync(p,'const value=Math.random();export const run=(a:number)=>a+value;');assert.throws(()=>compileIR(p),/top-level constants/);
 fs.writeFileSync(p,'let value=1;export const run=(a:number)=>a+value;');assert.throws(()=>compileIR(p));
 console.log('arrow functions, imported literal constants, inferred scalar returns: 12 exact differential checks');
 const record='interface P{x:number;y:number;enabled:boolean}\n/** @axsValue */\nexport function project(p:P,gain:number):number{if(p.enabled)return (p.x+p.y)*gain;return -p.x;}';
 fs.writeFileSync(p,record);
 const rc=compileIR(p);assert.deepEqual(rc.exports[0].params,['num','num','bool','num']);
 assert.equal(rc.hir.value_abi[0].params[0].kind,'record');
 const rb=linkAddon(rc,path.join(dir,'record.node'));
 const facade=await import(pathToFileURL(rb+'.mjs').href);
 for(const enabled of [false,true])for(const x of [-0,1,NaN,Infinity]){
   const obj={x,y:3,enabled};const expected=enabled?(x+3)*2:-x;
   assert(Object.is(facade.project(obj,2),expected));
 }
 let getterCalled=false;
 assert.throws(()=>facade.project({get x(){getterCalled=true;return 1;},y:2,enabled:true},2),TypeError);
 assert.equal(getterCalled,false);
 assert.throws(()=>facade.project(new Proxy({x:1,y:2,enabled:true},{}),2),TypeError);
 assert.throws(()=>facade.project({x:1,y:'2',enabled:true},2),TypeError);
 assert.match(fs.readFileSync(rb+'.d.mts','utf8'),/readonly "x": number/);
 fs.writeFileSync(p,'/** @axsValue */\nexport function bad(p:{x:number}):number{p.x=2;return p.x;}');assert.throws(()=>compileIR(p));
 fs.writeFileSync(p,'/** @axsValue */\nexport function same(p:{x:number},q:{x:number}):boolean{return p===q;}');
 const identity=compileIR(p),identityBin=linkAddon(identity,path.join(dir,'identity.node')),identityFacade=await import(pathToFileURL(identityBin+'.mjs').href);
 const sameRecord={x:NaN};assert.equal(identityFacade.same(sameRecord,sameRecord),true);assert.equal(identityFacade.same(sameRecord,{x:NaN}),false);
 fs.writeFileSync(p,'/** @axsValue */\nexport function bad(p:{x:number},q:{x:number}):boolean{p=q;return p===q;}');assert.throws(()=>compileIR(p));
 fs.writeFileSync(p,'/** @axsValue */\nexport function bad(p:{x?:number}):number{return p.x??0;}');assert.throws(()=>compileIR(p));
 console.log('scalar-record ABI: 8 exact facade checks, proxy/getter/type rejection and call-local identity checks and mutation/identity-rebinding/optional-field rejection');
 const arrayCode='interface P{x:number;y:number} const distance=(x:number,y:number,p:P):number=>0; const hit=(x:number,points:P[],radius:number):boolean=>{for(let i=0;i<points.length;i++){const q=points[i]!;if((q.x-x)**2+q.y**2<=radius**2)return true;}return false;}; export function unrelated():number{return Math.random();}';
 fs.writeFileSync(p,arrayCode);assert.throws(()=>compileIR(p));
 const options={entries:['hit'],valueEntries:['hit'],batch:true};
 const ac=compileIR(p,options),awc=compileIR(p,{...options,target:'wasm'});
 assert.deepEqual(ac.exports,[{name:'hit',params:['num','buffer','num'],ret:'bool'}]);
 assert.equal(ac.batch_exports[0].buffers,1);assert.equal(ac.batch_exports[0].arity,2);
 const bin=linkAddon(ac,path.join(dir,'record-array.node')),raw=createRequire(import.meta.url)(bin),logical=await import(pathToFileURL(bin+'.mjs').href);
 const pts=[{x:1,y:0},{x:3,y:2}],packed=new Float64Array([1,0,3,2]),input=new Float64Array([1,0,0,0.5,2,1,3,2]),output=new Float64Array(4);
 const expect=[1,0,1,1];raw.hit_batch(input,output,packed);assert.deepEqual([...output],expect);
 for(let i=0;i<4;i++)assert.equal(logical.hit(input[i*2],pts,input[i*2+1]),!!expect[i]);
 assert.throws(()=>logical.hit(1,[,pts[1]],1),TypeError);assert.throws(()=>raw.hit(1,new Float64Array([1,2,3]),1),TypeError);
 assert.throws(()=>raw.hit_batch(input,output,input.subarray(0,4)),TypeError);
 const aw2=(await WebAssembly.instantiate(fs.readFileSync(linkIR(awc,path.join(dir,'record-array.wasm'),{target:'wasm'})))).instance.exports;
 const base=Number(aw2.__heap_base.value),bo=base+input.byteLength,bs=bo+output.byteLength,end=bs+packed.byteLength;
 if(end>aw2.memory.buffer.byteLength)aw2.memory.grow(Math.ceil((end-aw2.memory.buffer.byteLength)/65536));
 new Float64Array(aw2.memory.buffer,base,input.length).set(input);new Float64Array(aw2.memory.buffer,bs,packed.length).set(packed);
 assert.equal(aw2.hit_batch(base,bo,4,bs,4),0);assert.deepEqual([...new Float64Array(aw2.memory.buffer,bo,4)],expect);
 const forged=structuredClone(ac.cir);function find(xs){for(const x of xs){if(x.op==='record_load')return x;for(const k of ['yes','no','header','body'])if(Array.isArray(x[k])){const r=find(x[k]);if(r)return r;}}}
 const access=find(forged.functions[0].body);assert(access);access.field=access.stride;assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(forged)));
 fs.writeFileSync(p,'interface P{x:number} /** @axsValue */\nexport function bad(a:P[]):number{a[0]!.x=2;return a[0]!.x;}');assert.throws(()=>compileIR(p));
 console.log('selected record-array module, native/WASM shared batch, boolean output, bounds/alias and forged IR checks passed');


 // Reuse one dominating range/shape check for multiple fields of the same SSA index.
 fs.writeFileSync(p,'interface P{x:number;y:number} function twice(x:number):number{return x+x;} /** @axsValue */\nexport function sum(points:P[],i:number):number{const q=points[i]!;return twice(q.x)+q.y;}');
 const opt=compileIR(p,{entries:['sum'],valueEntries:['sum']});
 assert.equal((opt.llvm.match(/^record_bad[0-9]+:/gm)||[]).length,1);
 assert.equal((opt.llvm.match(/^call_ok[0-9]+:/gm)||[]).length,0);
 const fast=createRequire(import.meta.url)(linkAddon(opt,path.join(dir,'guard-reuse.node')));
 assert.equal(fast.sum(new Float64Array([2,3]),0),7);
 for(const i of [-1,0.5,1,NaN,Infinity])assert.throws(()=>fast.sum(new Float64Array([2,3]),i),TypeError);
 assert.throws(()=>fast.sum(new Float64Array([2,3,4]),0),TypeError);
 console.log('dominating record guard reuse and pure-call status elision: 1 guard, 6 invalid input rejections');
 console.log('three-module resolution, aliases, dependency hashes, native type declarations and checked WASM handles passed');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
