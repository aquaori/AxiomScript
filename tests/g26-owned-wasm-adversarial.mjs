import assert from "node:assert/strict";
import fs from "node:fs";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileOwnedClassWasm} from "../src/native-owned-class.mjs";
import {cellBounds} from "../benchmarks/aevia/scene-sequence/workload.mjs";

const file=path.resolve("build/aevia-project/apps/frontend/src/scene/spatialGridIndex.ts"),out=path.resolve("build/spatial-adv.wasm"),sysroot=path.resolve(process.env.AXS_WASI_SYSROOT??"build/g26/spatial-worker/build/wasm-sysroot/usr");
compileOwnedClassWasm(file,{className:"SpatialGridIndex",methods:["clear","addAtom","query","getElementAtomRefs","reindexElement","stats"],out,opt:"1",sysroot});
const module=new WebAssembly.Module(fs.readFileSync(out));assert.deepEqual(WebAssembly.Module.imports(module),[{module:"env",name:"axs_callback",kind:"function"}]);

// Raw malformed ABI: no host business callback is involved.
const raw=new WebAssembly.Instance(module,{env:{axs_callback(){return 0}}}).exports;raw.__wasm_call_ctors?.();assert.equal(raw.__axs_owned_create(),1);
const mem=()=>new Uint8Array(raw.memory.buffer),ptr=raw.__axs_owned_input(),cap=raw.__axs_owned_input_capacity();
mem()[ptr]=255;assert.throws(()=>raw.__axs_owned_call_stats(1),WebAssembly.RuntimeError);assert.equal(raw.__axs_owned_status(),1);assert.equal(raw.__axs_owned_debug_scratch(),0);
let u=mem();u[ptr]=4;new DataView(u.buffer).setUint32(ptr+1,1,true); // array claims one missing value
assert.throws(()=>raw.__axs_owned_call_stats(5),WebAssembly.RuntimeError);assert.equal(raw.__axs_owned_debug_scratch(),0);
assert.equal(raw.__axs_owned_call_stats(cap+1),0);assert.equal(raw.__axs_owned_status(),2);
u=mem();u[ptr]=4;new DataView(u.buffer).setUint32(ptr+1,0,true);const n=raw.__axs_owned_call_stats(5);assert(n>0);assert.equal(raw.__axs_owned_status(),0);assert.equal(raw.__axs_owned_debug_scratch(),0);
raw.__axs_owned_dispose();

// Facade callback/reentrancy exercises the only allowed host callback contract.
const {SpatialGridIndex}=await import(pathToFileURL(out+".mjs").href+"?adv="+Date.now()),x=new SpatialGridIndex();
x.addAtom("split",1,cellBounds(1,0));let calls=0;
x.reindexElement("split",ref=>{calls++;assert.throws(()=>x.stats(),/reentrant call/);return cellBounds(31-(ref%17),10);});
assert.equal(calls,1);assert.deepEqual(x.getElementAtomRefs("split"),[1]);
assert.throws(()=>x.reindexElement("split",()=>{throw new Error("wasm-cb-boom")}),/wasm-cb-boom/);
assert.equal(typeof x.stats().chunks,"number");x.clear();assert.deepEqual(x.stats(),{chunks:0,gridReferences:0,largeChunks:0});x.dispose();
// Shared core semantics are also checked across the WASM codec boundary.
const semFile=path.resolve("build/wasm-semantics.ts"),semOut=path.resolve("build/wasm-semantics.wasm");
fs.writeFileSync(semFile,"export class WasmSemantics{ private nums:number[]=[];private smap=new Map<string,number>();private nmap=new Map<number,number>();private u=new Uint32Array(4); push(x:number){this.nums.push(x);} includes(x:number){return this.nums.includes(x);} index(x:number){return this.nums.indexOf(x);} setS(k:string,v:number){this.smap.set(k,v);} getS(k:string){return this.smap.get(k)??-1;} setN(k:number,v:number){this.nmap.set(k,v);} getN(k:number){return this.nmap.get(k)??-1;} write(i:number,v:number){this.u[i]=v;} read(i:number){return this.u[i];} clear(){this.nums.length=0;this.smap.clear();this.nmap.clear();this.u.fill(0);} }");
compileOwnedClassWasm(semFile,{className:"WasmSemantics",methods:["push","includes","index","setS","getS","setN","getN","write","read","clear"],out:semOut,opt:"1",sysroot});
const {WasmSemantics}=await import(pathToFileURL(semOut+".mjs").href+"?sem="+Date.now()),y=new WasmSemantics();
y.push(NaN);assert.equal(y.includes(NaN),true);assert.equal(y.index(NaN),-1);
y.setN(NaN,31);assert.equal(y.getN(Number.NaN),31);y.setN(-0,32);assert.equal(y.getN(+0),32);
const lone="x\ud800y",replacement="x\ufffdy";y.setS(lone,41);y.setS(replacement,42);assert.equal(y.getS(lone),41);assert.equal(y.getS(replacement),42);
y.write(0,-1);y.write(1,4294967297);y.write(2,NaN);y.write(3,Infinity);assert.deepEqual([0,1,2,3].map(i=>y.read(i)),[4294967295,1,0,0]);
assert.throws(()=>y.write(NaN,1),/WASM owned trap 1/);assert.equal(y.read(0),4294967295);y.clear();assert.equal(y.read(0),0);y.dispose();
console.log("G26_WASM_ADVERSARIAL "+JSON.stringify({malformedTag:true,truncatedCodec:true,oversize:true,scratchCleanup:true,recovery:true,reentrancy:true,callbackThrow:true,wasmSameValueZero:true,wasmUtf16:true,wasmToUint32:true,imports:WebAssembly.Module.imports(module)}));
