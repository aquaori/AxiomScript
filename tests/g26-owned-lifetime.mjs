import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {createRequire} from "node:module";
import {compileOwnedClass,compileOwnedClassWasm} from "../src/native-owned-class.mjs";
import {cellBounds} from "../benchmarks/aevia/scene-sequence/workload.mjs";

const file=path.resolve("build/aevia-project/apps/frontend/src/scene/spatialGridIndex.ts"),methods=["clear","addAtom","query","getElementAtomRefs","reindexElement","stats"],dir=fs.mkdtempSync(path.join(os.tmpdir(),"axs-owner-life-"));
const req=createRequire(import.meta.url),sysroot=path.resolve(process.env.AXS_WASI_SYSROOT??"build/g26/spatial-worker/build/wasm-sysroot/usr");
try{
 const nodeOut=path.join(dir,"spatial.node");compileOwnedClass(file,{className:"SpatialGridIndex",methods,out:nodeOut,opt:"0"});
 const raw=req(nodeOut),h=raw.__axs_owned_create(),base=raw.__axs_owned_debug_counts(h)[0];
 for(let cycle=0;cycle<64;cycle++){
   for(let i=0;i<8;i++)raw.__axs_owned_call_addAtom(h,"life-"+cycle+"-"+i,i,cellBounds(i,cycle%8));
   raw.__axs_owned_call_query(h,cellBounds(cycle%8,cycle%8));assert.equal(raw.__axs_owned_debug_counts(h)[1],0);assert(raw.__axs_owned_debug_counts(h)[0]>base);
   raw.__axs_owned_call_clear(h);assert.deepEqual(raw.__axs_owned_debug_counts(h),[base,0,false]);
 }
 raw.__axs_owned_dispose(h);

 const wasmOut=path.join(dir,"spatial.wasm");compileOwnedClassWasm(file,{className:"SpatialGridIndex",methods,out:wasmOut,opt:"1",sysroot});
 const module=new WebAssembly.Module(fs.readFileSync(wasmOut)),inst=new WebAssembly.Instance(module,{env:{axs_callback(){throw new Error("unexpected callback");}}}),w=inst.exports;w.__wasm_call_ctors?.();assert.equal(w.__axs_owned_create(),1);
 const wb=w.__axs_owned_debug_persistent();
 const enc=(values)=>{
   let u=new Uint8Array(w.memory.buffer),p=w.__axs_owned_input(),start=p,dv=new DataView(u.buffer);
   const b=x=>{u[p++]=x},u32=x=>{dv.setUint32(p,x,true);p+=4},f64=x=>{dv.setFloat64(p,x,true);p+=8};
   const val=(v,d=0)=>{if(d>8)throw Error("depth");if(v===undefined){b(0);return;}if(typeof v==="number"){b(1);f64(v);return;}if(typeof v==="boolean"){b(2);b(v?1:0);return;}if(typeof v==="string"){b(3);u32(v.length);for(let i=0;i<v.length;i++){const c=v.charCodeAt(i);b(c);b(c>>>8);}return;}if(Array.isArray(v)){b(4);u32(v.length);for(const x of v)val(x,d+1);return;}if(v&&typeof v==="object"){const keys=Object.keys(v);b(5);u32(keys.length);for(const k of keys){const kb=new TextEncoder().encode(k);u32(kb.length);u.set(kb,p);p+=kb.length;val(v[k],d+1);}return;}throw Error("type");};
   val(values);return p-start;
 };
 const call=(name,args)=>{const n=w["__axs_owned_call_"+name](enc(args));assert(n>0);assert.equal(w.__axs_owned_status(),0);assert.equal(w.__axs_owned_debug_scratch(),0);};
 for(let cycle=0;cycle<64;cycle++){
   for(let i=0;i<8;i++)call("addAtom",["wasm-life-"+cycle+"-"+i,i,cellBounds(i,cycle%8)]);
   call("query",[cellBounds(cycle%8,cycle%8)]);assert(w.__axs_owned_debug_persistent()>wb);
   call("clear",[]);assert.equal(w.__axs_owned_debug_persistent(),wb);assert.equal(w.__axs_owned_debug_scratch(),0);
 }
 assert.equal(w.__axs_owned_dispose(),1);
 console.log("G26_OWNED_LIFETIME "+JSON.stringify({cycles:64,atomsPerCycle:8,nativeBaseline:base,wasmBaseline:wb,scratchZero:true,persistentReset:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
