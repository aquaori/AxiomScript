import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";
import {pathToFileURL} from "node:url";import {createRequire} from "node:module";
import {spawnSync} from "node:child_process";
import {compileGraphState} from "../src/graph-state.mjs";
import {linkGraphHostStateNative,linkGraphHostStateWasm} from "../src/graph-host-state-link.mjs";

const frozen=path.resolve("build/aevia-project");
const file=path.join(frozen,"apps/frontend/src/scene/renderOrderIndex.ts");
const config=path.join(frozen,"apps/frontend/tsconfig.json");
const methods=["clear","insert","forEach","refs","lastRef","toArray","blockCount"];
const compiled=compileGraphState(file,{className:"RenderOrderIndex",methods,projectRoot:frozen,projectConfig:config});
const outdir=path.resolve("build/g26/render-integrated/hardening");fs.mkdirSync(outdir,{recursive:true});
const key=ref=>({lamport:ref,opId:"id-"+String(ref).padStart(4,"0"),sourceIndex:0,subIndex:0});
let checks=0;

async function runtime(target){
 const out=path.join(outdir,"render-"+target+(target==="native"?".node":".wasm"));
 (target==="native"?linkGraphHostStateNative:linkGraphHostStateWasm)(compiled,out,{opt:"1",className:"RenderOrderIndex"});
 const sdk=await import(pathToFileURL(out+".mjs").href+"?hard="+target+Date.now());
 const C=sdk.GraphState;
 const a=new C(key,2);for(const x of [1,2,3,4])a.insert(x);
 const before=a.toArray();assert.deepEqual(before,[1,2,3,4]);checks++;
 let nested=0;
 a.forEach(v=>{assert(before.includes(v));assert.equal(a.blockCount,2);assert.equal(a.lastRef(),4);assert.deepEqual(a.toArray(),before);assert.deepEqual([...a.refs()],before);assert(a.live>0);nested+=6;});
 checks+=nested;
 assert.throws(()=>a.forEach(()=>a.insert(9)),/mutation|state error 12|callback|visitor/);assert.deepEqual(a.toArray(),before);checks+=2;
 assert.throws(()=>a.forEach(()=>a.clear()),/mutation|state error 12|callback|visitor/);assert.deepEqual(a.toArray(),before);checks+=2;
 assert.throws(()=>a.forEach(()=>a.dispose()),/dispose|state error 12|callback|visitor/);assert.deepEqual(a.toArray(),before);checks+=2;
 assert.throws(()=>a.insert("5"),TypeError);assert.throws(()=>a.insert(5,6),TypeError);assert.throws(()=>a.forEach(1),TypeError);checks+=3;

 const it=a.refs();assert.equal(it.next().value,1);a.insert(5);assert.throws(()=>it.next(),/iterator invalidated/);checks+=2;
 const it2=a.refs();assert.equal(it2.next().value,1);a.clear();assert.throws(()=>it2.next(),/iterator invalidated|disposed/);checks+=2;
 for(const x of [1,2,3])a.insert(x);assert.deepEqual([...a.refs()],[1,2,3]);checks++;

 let b,trigger=false;
 b=new C(ref=>{if(trigger)b.dispose();return key(ref);},2);b.insert(1);trigger=true;
 assert.throws(()=>b.insert(2),/dispose|reentry|state error 12|callback/);assert.throws(()=>b.toArray(),/disposed|state/);checks+=2;

 let c,boom=false;
 c=new C(ref=>{if(boom)throw new Error("key boom");return key(ref);},2);c.insert(1);boom=true;
 assert.throws(()=>c.insert(2),/key boom/);assert.throws(()=>c.toArray(),/disposed|state/);checks+=2;

 if(target==="native"){
  const raw=createRequire(import.meta.url)(out);let h,go=false;
  h=raw.__axs_graph_state_create(ref=>{if(go)raw.__axs_graph_state_dispose(h);return key(ref);},2);
  raw.__axs_graph_state_call_insert(h,1);go=true;
  assert.throws(()=>raw.__axs_graph_state_call_insert(h,2),/dispose during callback|mutation|visitor/);
  assert.throws(()=>raw.__axs_graph_state_live(h),/disposed/);checks+=2;
 }
 a.dispose();assert.throws(()=>a.toArray(),/disposed/);checks++;
 return out;
}

const nativeOut=await runtime("native");
await runtime("wasm");

// Numeric constructor defaults are transported as raw IEEE-754 bits, never JSON numbers.
const bits=x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return b.toString("hex");};
for(const value of [-0,Infinity,NaN]){
 const special={...compiled,hir:structuredClone(compiled.hir)};
 special.hir.state_abi.ctor.params[1].default=bits(value);
 const out=path.join(outdir,"default-"+(Object.is(value,-0)?"negzero":Number.isNaN(value)?"nan":"inf")+".node");
 linkGraphHostStateNative(special,out,{opt:"0",className:"RenderOrderIndex"});
 const text=fs.readFileSync(out+".mjs","utf8");assert(text.includes('"defaultBits":"'+bits(value)+'"'));
 const {GraphState:C}=await import(pathToFileURL(out+".mjs").href+"?d="+Date.now()+Math.random());
 const x=new C(key);x.insert(1);x.insert(2);
 if(Object.is(value,-0))assert.equal(x.blockCount,2);else assert.equal(x.blockCount,1);
 x.dispose();checks+=2;
}

// Exact comparator proof: altered order, UTF-8 tail, or an injected effect must be rejected.
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"axs-render-proof-"));
try{
 fs.mkdirSync(path.join(tmp,"apps/frontend/src/scene"),{recursive:true});
 fs.copyFileSync(file,path.join(tmp,"apps/frontend/src/scene/renderOrderIndex.ts"));
 fs.mkdirSync(path.join(tmp,"packages/shared"),{recursive:true});
 fs.cpSync(path.join(frozen,"packages/shared/src"),path.join(tmp,"packages/shared/src"),{recursive:true});
 fs.writeFileSync(path.join(tmp,"tsconfig.json"),JSON.stringify({compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",baseUrl:"./apps/frontend",paths:{"@collaborative-whiteboard/shared":["../../packages/shared/src/index.ts"]},strict:true,allowJs:true,checkJs:true,noEmit:true}}));
 const collab=path.join(tmp,"packages/shared/src/protocol/collabProtocol.ts"),original=fs.readFileSync(collab,"utf8"),entry=path.join(tmp,"apps/frontend/src/scene/renderOrderIndex.ts"),cfg=path.join(tmp,"tsconfig.json");
 const compile=()=>compileGraphState(entry,{className:"RenderOrderIndex",methods,projectRoot:tmp,projectConfig:cfg});
 assert.equal(compile().state.className,"RenderOrderIndex");checks++;
 const variants=[
  s=>s.replace("return leftId < rightId ? -1 : 1;","return leftId < rightId ? 1 : -1;"),
  s=>s.replace("return left.length - right.length;","return right.length - left.length;"),
  s=>s.replace("if (leftId === rightId) return 0;","console.log(leftId);\n\tif (leftId === rightId) return 0;"),
  s=>s.replace("return left[i]! - right[i]!;","return right[i]! - left[i]!;")
 ];
 for(const mutate of variants){const v=mutate(original);assert.notEqual(v,original);fs.writeFileSync(collab,v);assert.throws(compile);checks++;}
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

// ASan/UBSan the native handle wrapper under callback-triggered raw dispose.
{
 const san=path.join(outdir,"render-san.node"),src=nativeOut+".c",wrap=nativeOut+".wrapper.c";
 const nodeInclude=process.env.AXS_NODE_INCLUDE||path.resolve(path.dirname(process.execPath),"../include/node");
 const cc=spawnSync(process.env.CLANG||"clang",["-O1","-g","-fno-omit-frame-pointer","-fsanitize=address,undefined","-fno-sanitize-recover=all","-shared","-fPIC","-DNAPI_VERSION=8","-I",nodeInclude,src,wrap,"-lm","-o",san],{encoding:"utf8",timeout:120000});
 assert.equal(cc.status,0,cc.stderr);
 const runner=path.join(outdir,"san-run.cjs");
 fs.writeFileSync(runner,`const raw=require("./render-san.node");const key=r=>({lamport:r,opId:"id-"+r,sourceIndex:0,subIndex:0});let h,go=false;h=raw.__axs_graph_state_create(r=>{if(go)raw.__axs_graph_state_dispose(h);return key(r)},2);raw.__axs_graph_state_call_insert(h,1);go=true;try{raw.__axs_graph_state_call_insert(h,2)}catch{}try{raw.__axs_graph_state_live(h)}catch{}\n`);
 const asan=spawnSync(process.env.CLANG||"clang",["-print-file-name=libclang_rt.asan-x86_64.so"],{encoding:"utf8"}).stdout.trim();
 const run=spawnSync(process.execPath,[runner],{cwd:outdir,encoding:"utf8",timeout:30000,env:{...process.env,LD_PRELOAD:asan,ASAN_OPTIONS:"detect_leaks=0:halt_on_error=1",UBSAN_OPTIONS:"halt_on_error=1:print_stacktrace=1"}});
 assert.equal(run.status,0,run.stderr);checks++;
}

console.log("G26_RENDER_HARDENING",JSON.stringify({checks,scope:"exact UTF-8 comparator AST proof; Native/WASM callback/visitor reentry guards; raw dispose guard; callback exception cleanup; lazy cursor with mutation invalidation; scalar type checks; IEEE-754 constructor defaults; ASan/UBSan"}));