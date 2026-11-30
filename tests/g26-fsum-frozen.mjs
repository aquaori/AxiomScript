import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {spawnSync} from "node:child_process";import {pathToFileURL} from "node:url";import {createHash} from "node:crypto";
import {compileRegionGraph} from "../src/region-graph.mjs";import {linkWasmGraph} from "../src/wasm-graph.mjs";import {adapter} from "../benchmarks/g4/adapters.mjs";
const root=fs.mkdtempSync(path.join(os.tmpdir(),"axs-fsum-frozen-")),repo=path.join(root,"repo"),manifest=JSON.parse(fs.readFileSync("benchmarks/g4/holdout-g9.json","utf8")),spec=manifest.sources.find(x=>x.id==="holdout-d3-array-0");assert(spec);fs.mkdirSync(path.join(repo,"src"),{recursive:true});fs.copyFileSync(path.resolve("tests/fixtures/g26-fsum/src/fsum.js"),path.join(repo,"src/fsum.js"));
fs.writeFileSync(path.join(repo,'package.json'),JSON.stringify({type:'module'}));
const blob=b=>createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex"),source=fs.readFileSync(path.join(repo,spec.path));assert.equal(blob(source),spec.blob);
const a=adapter(spec,"./src/fsum.js");assert.equal(a.entry,"fsum");const entry=path.join(repo,"__g4_holdout-d3-array-0.ts");fs.writeFileSync(entry,a.source);assert.equal(fs.readFileSync(entry,"utf8"),a.source);
const inputs=[...manifest.protocol.inputs,...Array.from({length:7},(_,i)=>manifest.protocol.externalRepeats+i)];
const expected=[0,1,3,28,190,703,4763,11522,1174852,1174894,1174937,1174981,1175026,1175072,1175119];
const ts=(await import('typescript')).default;const oracleFile=entry+'.mjs';fs.writeFileSync(oracleFile,ts.transpileModule(a.source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);const {run:oracle}=await import(pathToFileURL(oracleFile).href);assert.deepEqual(inputs.map(oracle),expected);
const graph=compileRegionGraph(entry,{entries:["run"],integerStorage:true,guardedIntegers:true,referenceLoops:true,dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,nativeVectors:true,inferJS:true,denseArrays:true,semanticAudit:true});
assert(graph.semantic);assert.deepEqual({classes:graph.typedOwnership?.classes,typedFields:graph.typedOwnership?.typedFields,typedSites:graph.typedOwnership?.typedSites},{classes:1,typedFields:1,typedSites:1});fs.mkdirSync(path.join(root,"out"),{recursive:true});
function run(cmd,args,opts={}){const r=spawnSync(cmd,args,{encoding:"utf8",timeout:120000,...opts});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||"exit "+r.status);return r.stdout.trim();}
for(const opt of ["0","3"]){
 const c=path.join(root,"out","fsum-native-o"+opt+".c"),bin=path.join(root,"out","fsum-native-o"+opt);
 fs.writeFileSync(c,graph.c+String.raw`
#include <stdio.h>
#include <stdlib.h>
int main(int argc,char**argv){for(int i=1;i<argc;i++){int s=0;double v=axs_graph_checked_run(&s,strtod(argv[i],0));if(s)return 10+s;printf("%.17g\n",v);}return 0;}
`);
 run(process.env.CLANG||"clang",["-O"+opt,"-fno-fast-math","-ffp-contract=off",c,"-lm","-o",bin]);
 const got=run(bin,inputs.map(String)).split("\n").map(Number);assert.deepEqual(got,expected);
}
for(const opt of ["0","3"]){
 const wasm=path.join(root,"out","fsum-wasm-o"+opt+".wasm");linkWasmGraph(graph,wasm,{entry:"run",opt});
 const mod=new WebAssembly.Module(fs.readFileSync(wasm));assert.deepEqual(WebAssembly.Module.imports(mod),[]);
 const api=await import(pathToFileURL(wasm+".mjs").href+"?o="+opt+"-"+Date.now()),got=inputs.map(x=>api.run(x));assert.deepEqual(got,expected);
}
console.log("G26_FSUM_FROZEN "+JSON.stringify({id:spec.id,ref:spec.ref,blob:spec.blob,adapter:a.source,inputs,expected,native:["O0","O3"],wasm:["O0","O3"],wasmImports:0,hir:graph.semantic.hirDigest,heap:graph.semantic.heapEffects?.version??null,typedOwnership:graph.typedOwnership}));fs.rmSync(root,{recursive:true,force:true});
