import assert from "node:assert/strict";
import fs from "node:fs";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileGraphState} from "../src/graph-state.mjs";
import {linkGraphHostStateNative,linkGraphHostStateWasm} from "../src/graph-host-state-link.mjs";
import {verifyFrozenProvenance,verifyFrozenWorkload,loadV8Factories} from "../benchmarks/aevia/scene-sequence/run.mjs";
import {runOrderTrace} from "../benchmarks/aevia/scene-sequence/workload.mjs";
const root=path.resolve("build/aevia-project"),file=path.join(root,"apps/frontend/src/scene/renderOrderIndex.ts"),config=path.join(root,"apps/frontend/tsconfig.json"),methods=["clear","insert","forEach","refs","lastRef","toArray","blockCount"];
const manifest=verifyFrozenProvenance(),{orderKeys,orderTrace}=verifyFrozenWorkload(manifest);assert.equal(orderTrace.length,227);
const compiled=compileGraphState(file,{className:"RenderOrderIndex",methods,projectRoot:root,projectConfig:config});
assert.equal(compiled.state.className,"RenderOrderIndex");assert.equal(compiled.functions.length,3);assert.equal(compiled.hir.state_abi.callbacks.length,1);
const v8=await loadV8Factories();
const runFactory=create=>{let calls=0;const out=runOrderTrace((keyFor,blockSize)=>create((ref)=>{calls++;return keyFor(ref);},blockSize),orderKeys,orderTrace,true,4);out.index.dispose?.();return {...out,keyForCalls:calls};};
const oracle=runFactory(v8.createRenderOrderIndex);assert.equal(oracle.snapshots.length,227);assert.equal(oracle.checksum,778734347);
fs.mkdirSync("build/g26/render-integrated/final",{recursive:true});let checks=0;
for(const opt of ["0","3"])for(const target of ["native","wasm"]){
 const out=path.resolve("build/g26/render-integrated/final/render-"+target+"-O"+opt+(target==="native"?".node":".wasm"));
 (target==="native"?linkGraphHostStateNative:linkGraphHostStateWasm)(compiled,out,{opt,className:"RenderOrderIndex"});
 const sdk=await import(pathToFileURL(out+".mjs").href+"?"+target+opt+Date.now());
 const actual=runFactory((keyFor,blockSize)=>new sdk.GraphState(keyFor,blockSize));
 assert.equal(actual.snapshots.length,227);assert.equal(actual.checksum,oracle.checksum,target+" O"+opt+" checksum");assert.equal(actual.keyForCalls,oracle.keyForCalls,target+" O"+opt+" keyFor calls");assert.deepEqual(actual.snapshots,oracle.snapshots,target+" O"+opt+" snapshots");checks+=230;
 console.log("PASS",target,"O"+opt,{checksum:actual.checksum,keyForCalls:actual.keyForCalls,snapshots:actual.snapshots.length});
 // New differential workload, independent of the unchanged frozen trace.
 // Suspended nested array iterators retain the actual selected row.
 const key=ref=>({lamport:ref,opId:"ref-"+ref,sourceIndex:0,subIndex:0});
 const expected=v8.createRenderOrderIndex(key,2),got=new sdk.GraphState(key,2);
 let a=[],b=[],liveChecks=0;
 const insert=x=>{expected.insert(x);got.insert(x);assert.deepEqual(got.toArray(),expected.toArray());liveChecks++;};
 const start=()=>{a.push(expected.refs());b.push(got.refs());};
 const next=i=>{assert.deepEqual(b[i].next(),a[i].next());liveChecks++;};
 const end=i=>{assert.deepEqual(b[i].return(),a[i].return());liveChecks++;};
 const clear=()=>{expected.clear();got.clear();assert.deepEqual(got.toArray(),expected.toArray());liveChecks++;};
 for(const x of [10,20,30,40])insert(x);
 start();start();next(0);next(1);next(1);
 insert(15);next(0);insert(12);insert(13);insert(14);next(0);next(1);
 clear();insert(100);insert(200);insert(300);insert(400);next(0);next(1);next(1);end(1);
 for(let n=0;n<20;n++)next(0);
 const baseline=got.live;
 for(let i=0;i<64;i++){start();next(a.length-1);end(a.length-1);assert.equal(got.live,baseline);liveChecks++;}
 let rng=0x245227;const random=()=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng;};
 for(let i=0;i<500;i++){
  const op=random()%8;
  if(op<3)insert(random()%1000);
  else if(op===3)clear();
  else if(op===4)start();
  else if(op===5)end(random()%a.length);
  else next(random()%a.length);
 }
 for(let i=0;i<a.length;i++)end(i);
 got.dispose();console.log("G26_RENDER_LIVE",target,opt,liveChecks);

}
console.log("G26_RENDER_ORIGINAL",JSON.stringify({checks,operations:227,checksum:oracle.checksum,keyForCalls:oracle.keyForCalls,targets:["native O0/O3","wasm O0/O3"],sourceCommit:manifest.upstream.commit,sourceBlob:manifest.upstream.sources["renderOrderIndex.ts"]}));
