import assert from "node:assert/strict";import path from "node:path";
import {extractHIR} from "../src/frontend.mjs";import {compileGraphHIR} from "../src/region-graph.mjs";
const root=path.resolve("build/aevia-project"),file=path.join(root,"apps/frontend/src/scene/renderOrderIndex.ts"),config=path.join(root,"apps/frontend/tsconfig.json"),entries=["clear","insert","forEach","refs","lastRef","toArray","blockCount"].map(x=>"__axs_persist_RenderOrderIndex_"+x);
const hir=extractHIR(file,{entries,graphStateClass:"RenderOrderIndex",projectRoot:root,projectConfig:config,graphNumeric:true,dynamicMaps:true,nativeVectors:true,denseArrays:true});let checks=0;
const visit=(x,pred)=>{if(!x||typeof x!=="object")return null;if(pred(x))return x;for(const v of Object.values(x)){if(Array.isArray(v)){for(const z of v){const r=visit(z,pred);if(r)return r;}}else{const r=visit(v,pred);if(r)return r;}}return null;};
for(const mutate of [
 h=>{visit(h,x=>x.op==="callback_call").callback=99;},
 h=>{visit(h,x=>x.op==="callback_record_compare").fields[0].index=7;},
 h=>{h.state_abi.methods.find(m=>m.projection).projection.slot=99;},
 h=>{const f=h.functions.find(f=>visit(f.body,x=>x.op==="callback_call"));const c=structuredClone(visit(f.body,x=>x.op==="callback_call"));f.body=[{op:"return",value:c}];}
]){const bad=structuredClone(hir);mutate(bad);assert.throws(()=>compileGraphHIR(bad,{semanticAudit:true,referenceLoops:true}));checks++;}
console.log("G26_RENDER_HOST_VERIFY",JSON.stringify({checks,scope:"callback owner, comparator record plan, projection grid owner, host-record nonescape"}));
