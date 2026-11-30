import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {verifyFrozenProvenance,verifyFrozenWorkload,loadV8Factories} from '../benchmarks/aevia/scene-sequence/run.mjs';
import {runOrderTrace} from '../benchmarks/aevia/scene-sequence/workload.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-graph-child-'));
const original=path.resolve('build/aevia-project/apps/frontend/src/scene/renderOrderIndex.ts');
assert.deepEqual(fs.readFileSync(original),fs.readFileSync('benchmarks/aevia/scene-sequence/upstream/renderOrderIndex.ts'));
const rel=path.relative(dir,original);
const source=`import {RenderOrderIndex as Order} from "${rel}";
type Key={lamport:number;opId:string;sourceIndex:number;subIndex:number};
export class Composite {
 private keys:Key[]=[];
 private readonly order=new Order(ref=>this.keys[ref]!,4);
 setKeys(keys:Key[]){this.keys=keys;}
 clear(){this.order.clear();}
 reset(){this.order.clear();this.keys.length=0;}
 setup(){this.keys.push({lamport:1,opId:'a',sourceIndex:0,subIndex:0});this.keys.push({lamport:2,opId:'b',sourceIndex:1,subIndex:0});this.order.insert(0);this.order.insert(1);}
 insert(ref:number){this.order.insert(ref);}
 lastRef(){return this.order.lastRef();}
 count(){return this.order.blockCount;}
 array(){return this.order.toArray();}
 visit(){const r:number[]=[];this.order.forEach(ref=>{r.push(ref);});return r;}
 refs(){const r:number[]=[];for(const ref of this.order.refs())r.push(ref);return r;}
 first(){for(const ref of this.order.refs())return ref;}
 nested(){let n=0;this.order.forEach(ref=>{for(const other of this.order.refs())if(ref===other)n+=1;});return n;}
 interleave(next:number){const r:number[]=[];for(const ref of this.order.refs()){r.push(ref);if(r.length===1){this.order.clear();this.order.insert(next);}}return r;}
 failVisit(){this.order.forEach(ref=>{const a:number[][]=[];a[ref]!.push(1);});}
}`;
try{
 const file=path.join(dir,'root.ts');fs.writeFileSync(file,source);
 const methods=['setKeys','clear','reset','setup','insert','lastRef','count','array','visit','refs','first','nested','interleave','failVisit'],className='Composite';
 const graph=lowerOwnedModuleGraph(file,{className,methods});assert.equal(graph.units.length,2);assert(graph.units[0].graph);assert(graph.root.proof.resetMethods.has('reset'));
 const forged=structuredClone(graph.root.lowered.hir);forged.children[0].methods.find(m=>m.name==='insert').reset=true;assert.throws(()=>verifyOwnedHIR(forged),/graph child boundary/);
 const badCursor=structuredClone(graph.root.lowered.hir);badCursor.childUses.find(u=>u.consume==='for_of').consume='escape';assert.throws(()=>verifyOwnedHIR(badCursor),/child call proof/);
 const poison=structuredClone(graph.root.lowered.hir);poison.children[0].ctor[0].steps.push({kind:'call'});assert.throws(()=>verifyOwnedHIR(poison),/read recipe/);
 const bad=path.join(dir,'bad.ts');fs.writeFileSync(bad,source.replace('ref=>this.keys[ref]!','ref=>({ ...this.keys[ref]! })'));assert.throws(()=>lowerOwnedModuleGraph(bad,{className,methods}),/may only read/);
 const manifest=verifyFrozenProvenance(),{orderKeys,orderTrace}=verifyFrozenWorkload(manifest),v8=await loadV8Factories();
 const oracleTrace=runOrderTrace(v8.createRenderOrderIndex,orderKeys,orderTrace,true,manifest.workload.orderBlockSize);
 let checks=0;
 for(const target of ['native','wasm'].filter(t=>!process.env.AXS_TEST_TARGET||t===process.env.AXS_TEST_TARGET))for(const opt of ['0','3'].filter(o=>!process.env.AXS_TEST_OPT||o===process.env.AXS_TEST_OPT)){
  const out=path.join(dir,target+opt+(target==='native'?'.node':'.wasm'));
  const opts={className,methods,out,opt};
  if(target==='native')compileOwnedClass(file,{...opts,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...opts,sysroot:process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr')});
  if(target==='wasm')assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);
  const {Composite}=await import(pathToFileURL(out+'.mjs').href),got=new Composite(),expected=v8.createRenderOrderIndex(ref=>orderKeys[ref],4);
  got.setKeys(orderKeys);
  for(const step of orderTrace){
   if(step.op==='insert'){got.insert(step.ref);expected.insert(step.ref);}
   else if(step.op==='clear'){got.clear();expected.clear();}
   assert.deepEqual(got.array(),expected.toArray());assert.equal(got.lastRef(),expected.lastRef());assert.equal(got.count(),expected.blockCount);
   const visited=[];expected.forEach(ref=>visited.push(ref));
   assert.deepEqual(got.visit(),visited);assert.deepEqual(got.refs(),[...expected.refs()]);assert.equal(got.first(),expected.refs().next().value);checks+=6;
  }
  assert.equal(got.nested(),expected.toArray().length);
  if(expected.toArray().length){
   assert.throws(()=>got.failVisit());
   assert.deepEqual(got.refs(),[...expected.refs()]);
   const values=[];for(const ref of expected.refs()){values.push(ref);if(values.length===1){expected.clear();expected.insert(0);}}
   assert.deepEqual(got.interleave(0),values);assert.deepEqual(got.refs(),[...expected.refs()]);checks+=5;
  }
  got.dispose();
  // Replay the exact frozen driver. Its observation-only visitor callback
  // receives the values collected by the compiled lexical visitor; the
  // production traversal and all mutations remain inside the child.
  const driverOwner=new Composite();driverOwner.setKeys(orderKeys);
  const trace=runOrderTrace(()=>({
   insert:ref=>driverOwner.insert(ref),clear:()=>driverOwner.clear(),
   lastRef:()=>driverOwner.lastRef(),get blockCount(){return driverOwner.count();},
   toArray:()=>driverOwner.array(),refs:()=>driverOwner.refs(),
   forEach:visit=>driverOwner.visit().forEach(visit)
  }),orderKeys,orderTrace,true,manifest.workload.orderBlockSize);
  assert.deepEqual(trace.snapshots,oracleTrace.snapshots);assert.equal(trace.checksum,oracleTrace.checksum);
  driverOwner.dispose();checks+=trace.snapshots.length+1;
  // The child graph has its own C heap. Check both arenas and cursor census
  // after normal early return, visitor failure, and repeated complete resets.
  if(target==='native'){
   const raw=createRequire(import.meta.url)(out),h=raw.__axs_owned_create(),base=raw.__axs_owned_debug_counts(h),graphBase=raw.__axs_owned_debug_graph(h);
   for(let i=0;i<64;i++){raw.__axs_owned_call_setup(h);assert.equal(raw.__axs_owned_call_first(h),0);assert.throws(()=>raw.__axs_owned_call_failVisit(h));assert.equal(raw.__axs_owned_debug_graph(h)[1],0);raw.__axs_owned_call_reset(h);assert.deepEqual(raw.__axs_owned_debug_counts(h),base);assert.deepEqual(raw.__axs_owned_debug_graph(h),graphBase);checks+=5;}
   raw.__axs_owned_dispose(h);
  }else{
   const instance=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(out)),{}),x=instance.exports;x.__wasm_call_ctors?.();assert.equal(x.__axs_owned_create(),1);
   const p0=x.__axs_owned_debug_persistent(),g0=x.__axs_owned_debug_graph_live();
   const call=name=>{new Uint8Array(x.memory.buffer,x.__axs_owned_input(),5).set([4,0,0,0,0]);return x['__axs_owned_call_'+name](5);};
   for(let i=0;i<64;i++){assert(call('setup')>0);assert(call('first')>0);assert.throws(()=>call('failVisit'));assert.equal(x.__axs_owned_debug_graph_cursors(),0);assert(call('reset')>0);assert.equal(x.__axs_owned_debug_persistent(),p0);assert.equal(x.__axs_owned_debug_graph_live(),g0);assert.equal(x.__axs_owned_debug_scratch(),0);checks+=8;}
   assert.equal(x.__axs_owned_dispose(),1);
  }
  console.log('PASS',target,opt);
 }
 console.log('G26_OWNED_GRAPH_CHILD '+checks+' state projection checks');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
