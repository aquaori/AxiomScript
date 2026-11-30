import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedHIR,verifyOwnedHIR} from '../src/owned-hir.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-scene-core-owned-'));
const root=path.resolve('build/aevia-project'),manifest=JSON.parse(fs.readFileSync('benchmarks/aevia/scene-manifest.json','utf8'));
const rel=manifest.directory+'/sceneCore.ts',file=path.join(root,rel),entry=manifest.files.find(f=>f.path===rel);
const git=(...args)=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git('rev-parse','HEAD'),manifest.commit);assert.equal(git('hash-object',file),entry.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const {SceneCore:Oracle}=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.join(root,manifest.tsconfig),target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const methods=['reset','beginBulkLoad','setPage','getSceneRevision','hasPendingDependencies','quarantineMissingElements','hasQuarantinedElements','getQuarantinedElementIds','getPendingDiagnostics'];
const opts={className:'SceneCore',methods};
let checks=0,negatives=0;const targets=[];
const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const rejects=(f,re)=>{assert.throws(f,re);negatives++;};
function withHost(crypto,now,random,fn){
 const d=Object.getOwnPropertyDescriptor(globalThis,'crypto'),dn=Date.now,mr=Math.random;
 try{Object.defineProperty(globalThis,'crypto',{value:crypto,configurable:true,writable:true});Date.now=now;Math.random=random;return fn();}
 finally{if(d)Object.defineProperty(globalThis,'crypto',d);else delete globalThis.crypto;Date.now=dn;Math.random=mr;}
}
const oldCrypto=Object.getOwnPropertyDescriptor(globalThis,'crypto');
try{
 const graph=lowerOwnedModuleGraph(file,opts),hir=graph.root.lowered.hir;
 const proof=verifyOwnedHIR(hir);
 eq(graph.units.map(u=>u.className??u.lowered.hir.className).sort(),['DirtyRegionSet','RenderOrderIndex','SceneCore','SpatialGridIndex']);
 eq(hir.fields.filter(f=>f.hostBoundary).map(f=>f.hostBoundary),['uuid-or-time-random']);
 eq(hir.constructor.params,[{name:'measureText',type:'callback',optional:true}]);
 eq(proof.resetMethods.has('reset'),true);
 const poison=(mut,re)=>{const bad=structuredClone(hir);mut(bad);rejects(()=>verifyOwnedHIR(bad),re);};
 poison(h=>h.functions.find(f=>f.name==='reset').regionBarrier.pop(),/region barrier proof/);
 poison(h=>h.functions.find(f=>f.name==='onPrefixMayInvalidate').regionBarrier=h.functions.find(f=>f.name==='reset').regionBarrier,/region barrier proof/);
 poison(h=>h.constructor.assignments[0].field='atoms',/constructor assignment/);
 poison(h=>h.constructor.params[0].type='number',/constructor assignment/);
 poison(h=>h.fields.find(f=>f.hostBoundary).site++,/host capability proof/);
 poison(h=>h.sourceSha256='0'.repeat(64),/host capability source identity/);
 poison(h=>{const f=h.fields.find(f=>f.name==='materializedRevision');f.hostBoundary='uuid-or-time-random';f.initializerKind='host_intrinsic';f.scalarInit=null;},/host capability proof/);
 poison(h=>h.loops[0].receiverKind='array',/typed collection cursor/);
 const dup=hir.sites.find((s,i)=>hir.sites.some((t,j)=>j!==i&&t.id===s.id&&t.kind!==s.kind));
 if(dup)poison(h=>{const s=h.sites.find(x=>x.id===dup.id&&x.kind===dup.kind);s.region=s.region==='scratch'?'persistent':'scratch';},/allocation site region/);
 // Closed host-expression proof: source alterations below are only synthetic
 // negative fixtures; the actual production class and workload are untouched.
 const expr='globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`';
 for(const [i,changed] of [
  expr.replace('randomUUID?.()','randomUUID?.(1)'),
  expr.replace('Date.now()','Date.now(1)'),
  expr.replace('Math.random()','Math.random(1)'),
  expr.replace('}-','}x'),
  expr.replace('globalThis.crypto','globalThis?.crypto'),
  expr,expr,expr
 ].entries()){
  const p=path.join(dir,'negative-'+i+'.ts');
  fs.writeFileSync(p,(i===5?'const Math={random:()=>0};':i===6?'const Date={now:()=>0};':i===7?'const globalThis:any={crypto:{randomUUID:()=>0}};':'')+'export class HostProbe {private epoch='+changed+';read(){return this.epoch;}}');
  const h=lowerOwnedHIR(p,{className:'HostProbe',methods:['read']}).hir;
  eq(h.fields[0].hostBoundary,null);
  h.fields[0].hostBoundary='uuid-or-time-random';h.fields[0].initializerKind='host_intrinsic';h.fields[0].scalarInit=null;
  rejects(()=>verifyOwnedHIR(h),/host capability proof/);
 }
 const badCtor=path.join(dir,'ctor-read.ts');fs.writeFileSync(badCtor,'export class C {private cb?:(x:number)=>number;constructor(cb?:(x:number)=>number){this.cb=cb;}read(){return this.cb;}}');
 rejects(()=>lowerOwnedHIR(badCtor,{className:'C',methods:['read']}),/constructor callback field/);

 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'].filter(t=>!process.env.AXS_TEST_TARGET||t===process.env.AXS_TEST_TARGET))for(const opt of ['0','3'].filter(o=>!process.env.AXS_TEST_OPT||o===process.env.AXS_TEST_OPT)){
  const out=path.join(dir,target+'-'+opt+(target==='native'?'.node':'.wasm'));
  if(target==='native')compileOwnedClass(file,{...opts,out,opt,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...opts,out,opt,sysroot});
  const mod=await import(pathToFileURL(out+'.mjs').href),Compiled=mod.SceneCore;
  const snapshot=x=>methods.slice(3).filter(n=>n!=='quarantineMissingElements').map(n=>x[n]());
  let cbCalls=0;const cb=()=>{cbCalls++;return 0;};
  const x=new Compiled(cb),y=new Oracle(cb);
  eq(snapshot(x),snapshot(y));
  for(let i=0;i<64;i++){
   for(const [name,args] of [['setPage',[i%11]],['setPage',[i%11]],['beginBulkLoad',[]],['quarantineMissingElements',[]],['quarantineMissingElements',[['missing','other','missing']]],['reset',[]],['reset',[i%7]]]){
    eq(x[name](...args),y[name](...args));eq(snapshot(x),snapshot(y));
   }
  }
  eq(cbCalls,0);x.dispose();rejects(()=>x.getSceneRevision(),/disposed/);
  rejects(()=>new Compiled(1),/constructor parameter type/);
  rejects(()=>new Compiled(null),/constructor parameter type/);
  rejects(()=>new Compiled(undefined,undefined),/constructor arity/);
  const z=new Compiled(undefined);eq(z.getSceneRevision(),0);z.dispose();
  // The host capability admits bounded UTF-16 strings, and propagates
  // getter/callback failures rather than silently falling back.
  for(const value of ['', 'uuid-test', 'x'.repeat(2048)]){
   let called=0;const crypto={randomUUID(){eq(this,crypto);called++;return value;}};
   withHost(crypto,()=>{throw Error('unexpected fallback');},()=>{throw Error('unexpected fallback');},()=>{const v=new Compiled();v.dispose();});eq(called,1);
  }
  for(const crypto of [undefined,null,{}, {randomUUID:null},{randomUUID(){return undefined;}},{randomUUID(){return null;}}]){
   const order=[];
   withHost(crypto,()=>{order.push('now');return {toString(){order.push('coerce');return '100';}};},()=>{order.push('random');return .5;},()=>{const v=new Compiled();v.dispose();});eq(order,['now','coerce','random']);
  }
  withHost({randomUUID:42},()=>{throw Error('unexpected fallback');},()=>0,()=>rejects(()=>new Compiled(),/callable|function/));
  withHost({get randomUUID(){throw Error('epoch-getter');}},()=>0,()=>0,()=>rejects(()=>new Compiled(),/epoch-getter/));
  withHost({randomUUID(){throw Error('epoch-callback');}},()=>0,()=>0,()=>rejects(()=>new Compiled(),/epoch-callback/));
  for(const result of [42,'x'.repeat(2049)])withHost({randomUUID(){return result;}},()=>0,()=>0,()=>rejects(()=>new Compiled(),/host epoch result/));
  const after=new Compiled();eq(after.getSceneRevision(),0);after.dispose();

  if(target==='native'){
   const raw=createRequire(import.meta.url)(out),h=raw.__axs_owned_create();
   const before=raw.__axs_owned_debug_counts(h),graphBefore=raw.__axs_owned_debug_graph(h);
   for(let i=0;i<64;i++){raw.__axs_owned_call_reset(h,i);eq(raw.__axs_owned_debug_counts(h),before);eq(raw.__axs_owned_debug_graph(h),graphBefore);}
   raw.__axs_owned_dispose(h);
   rejects(()=>raw.__axs_owned_create({get bad(){throw Error('getter evaluated');}}),/constructor parameter type/);
  }else{
   const m=new WebAssembly.Module(fs.readFileSync(out)),imports=WebAssembly.Module.imports(m);
   assert(imports.some(i=>i.name==='axs_host_epoch'));assert(imports.every(i=>i.module==='env'&&i.kind==='function'&&['axs_host_epoch','axs_callback'].includes(i.name)));checks+=2;
   let raw,failHost=false,reenter=true;
   const env={axs_callback(){throw Error('unexpected callback');},axs_host_epoch(ptr,cap){
    if(reenter){eq(raw.__axs_owned_busy(),1);eq(raw.__axs_owned_create(0),0);eq(raw.__axs_owned_dispose(),0);eq(raw.__axs_owned_call_getSceneRevision(0),0);}
    if(failHost)return 0;new Uint16Array(raw.memory.buffer)[ptr>>>1]=65;return 2;
   }};
   raw=new WebAssembly.Instance(m,{env}).exports;raw.__wasm_call_ctors?.();
   const ptr=raw.__axs_owned_input(),cap=raw.__axs_owned_input_capacity();
   const args=(bytes)=>{new Uint8Array(raw.memory.buffer).set(bytes,ptr);return bytes.length;};
   const empty=()=>args([4,0,0,0,0]);
   eq(raw.__axs_owned_create(empty()),1);eq(raw.__axs_owned_busy(),0);eq(raw.__axs_owned_status(),0);
   const before=raw.__axs_owned_debug_persistent(),live=raw.__axs_owned_debug_graph_live();
   for(let i=0;i<64;i++){assert(raw.__axs_owned_call_reset(empty())>0);eq(raw.__axs_owned_debug_persistent(),before);eq(raw.__axs_owned_debug_scratch(),0);eq(raw.__axs_owned_debug_graph_live(),live);eq(raw.__axs_owned_debug_graph_cursors(),0);}
   failHost=true;eq(raw.__axs_owned_create(empty()),0);eq(raw.__axs_owned_busy(),0);eq(raw.__axs_owned_status(),1);
   eq(raw.__axs_owned_debug_persistent(),before);eq(raw.__axs_owned_debug_graph_live(),live);assert(raw.__axs_owned_call_getSceneRevision(empty())>0);checks++;
   failHost=false;eq(raw.__axs_owned_create(cap+1),0);eq(raw.__axs_owned_status(),2);
   eq(raw.__axs_owned_create(args([4,1,0,0,0,7])),0);eq(raw.__axs_owned_status(),1);
   eq(raw.__axs_owned_create(empty()),1);eq(raw.__axs_owned_dispose(),1);eq(raw.__axs_owned_debug_graph_live(),0);
  }
  targets.push(target+'-O'+opt);console.log('PASS '+target+' '+opt);
 }
 console.log('G26_SCENE_CORE_OWNED '+JSON.stringify({checks,negatives,targets,revision:manifest.commit,blob:entry.blob,methods,scope:'original SceneCore construction and empty-state reset/page/bulk/quarantine diagnostics; linked SpatialGridIndex, DirtyRegionSet and RenderOrderIndex; no populated operation/element/Stroke state in this slice'}));
}finally{if(oldCrypto)Object.defineProperty(globalThis,'crypto',oldCrypto);fs.rmSync(dir,{recursive:true,force:true});}
