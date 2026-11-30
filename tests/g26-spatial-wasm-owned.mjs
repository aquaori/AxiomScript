import assert from "node:assert/strict";
import fs from "node:fs";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileOwnedClassWasm} from "../src/native-owned-class.mjs";
import {verifyFrozenProvenance,verifyFrozenWorkload,loadV8Factories} from "../benchmarks/aevia/scene-sequence/run.mjs";
import {runSpatialTrace} from "../benchmarks/aevia/scene-sequence/workload.mjs";

const manifest=verifyFrozenProvenance(),workload=verifyFrozenWorkload(manifest),v8=await loadV8Factories();
const file=path.resolve("build/aevia-project/apps/frontend/src/scene/spatialGridIndex.ts");
const frozen=path.resolve("benchmarks/aevia/scene-sequence/upstream/spatialGridIndex.ts");
assert.deepEqual(fs.readFileSync(file),fs.readFileSync(frozen));
const out=path.resolve("build/spatial.wasm"),sysroot=path.resolve(process.env.AXS_WASI_SYSROOT??"build/g26/spatial-worker/build/wasm-sysroot/usr");
compileOwnedClassWasm(file,{className:"SpatialGridIndex",methods:["clear","addAtom","query","getElementAtomRefs","reindexElement","stats"],out,opt:process.env.AXS_OWNED_OPT??"1",sysroot});
const mod=new WebAssembly.Module(fs.readFileSync(out));
assert.deepEqual(WebAssembly.Module.imports(mod),[{module:"env",name:"axs_callback",kind:"function"}]);
const {SpatialGridIndex}=await import(pathToFileURL(out+".mjs").href+"?v="+Date.now());
const oracle=runSpatialTrace(v8.createSpatialGridIndex,workload.spatialTrace,true);
const got=runSpatialTrace(()=>new SpatialGridIndex(),workload.spatialTrace,true);
if(JSON.stringify(got.snapshots)!==JSON.stringify(oracle.snapshots)){
 const i=got.snapshots.findIndex((x,j)=>JSON.stringify(x)!==JSON.stringify(oracle.snapshots[j]));
 console.error("WASM_FIRST_DIVERGENCE",i,JSON.stringify(workload.spatialTrace[i]),"\nGOT",JSON.stringify(got.snapshots[i]),"\nWANT",JSON.stringify(oracle.snapshots[i]));
}
assert.deepEqual(got.snapshots,oracle.snapshots);assert.equal(got.checksum,oracle.checksum);assert.equal(got.reindexBoundsLookups,oracle.reindexBoundsLookups);
console.log("G26_SPATIAL_WASM_OWNED "+JSON.stringify({operations:workload.spatialTrace.length,snapshots:got.snapshots.length,checksum:got.checksum,reindexBoundsLookups:got.reindexBoundsLookups,imports:WebAssembly.Module.imports(mod),source:manifest.upstream.commit}));
