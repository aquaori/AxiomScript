import assert from "node:assert/strict";
import fs from "node:fs";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileOwnedClass} from "../src/native-owned-class.mjs";
import {verifyFrozenProvenance,verifyFrozenWorkload,loadV8Factories} from "../benchmarks/aevia/scene-sequence/run.mjs";
import {runSpatialTrace} from "../benchmarks/aevia/scene-sequence/workload.mjs";
const manifest=verifyFrozenProvenance(),workload=verifyFrozenWorkload(manifest),v8=await loadV8Factories();
const file=path.resolve("build/aevia-project/apps/frontend/src/scene/spatialGridIndex.ts");
const frozen=path.resolve("benchmarks/aevia/scene-sequence/upstream/spatialGridIndex.ts");
assert.deepEqual(fs.readFileSync(file),fs.readFileSync(frozen));
const out=path.resolve("build/spatial.node");compileOwnedClass(file,{className:"SpatialGridIndex",methods:["clear","addAtom","query","getElementAtomRefs","reindexElement","stats"],out,opt:process.env.AXS_OWNED_OPT??"0",sanitize:process.env.AXS_OWNED_SANITIZE==="1"});
const {SpatialGridIndex}=await import(pathToFileURL(out+".mjs").href+"?v="+Date.now());
const oracle=runSpatialTrace(v8.createSpatialGridIndex,workload.spatialTrace,true);
let got;try{got=runSpatialTrace(()=>new SpatialGridIndex(),workload.spatialTrace,true);}catch(e){console.error("NATIVE_THROW",e.stack||e);throw e;}
if(JSON.stringify(got.snapshots)!==JSON.stringify(oracle.snapshots)){
 const i=got.snapshots.findIndex((x,j)=>JSON.stringify(x)!==JSON.stringify(oracle.snapshots[j]));
 console.error("FIRST_DIVERGENCE",i,JSON.stringify(workload.spatialTrace[i]),"\nGOT",JSON.stringify(got.snapshots[i]),"\nWANT",JSON.stringify(oracle.snapshots[i]));
}
assert.deepEqual(got.snapshots,oracle.snapshots);assert.equal(got.checksum,oracle.checksum);assert.equal(got.reindexBoundsLookups,oracle.reindexBoundsLookups);
console.log("G26_SPATIAL_OWNED "+JSON.stringify({operations:workload.spatialTrace.length,snapshots:got.snapshots.length,checksum:got.checksum,reindexBoundsLookups:got.reindexBoundsLookups,source:manifest.upstream.commit}));
