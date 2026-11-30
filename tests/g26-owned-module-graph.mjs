import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {verifyFrozenProvenance,verifyFrozenWorkload,loadV8Factories} from '../benchmarks/aevia/scene-sequence/run.mjs';
import {runSpatialTrace} from '../benchmarks/aevia/scene-sequence/workload.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-owned-modules-'));
const original=path.resolve('build/aevia-project/apps/frontend/src/scene/spatialGridIndex.ts');
const manifest=verifyFrozenProvenance(),workload=verifyFrozenWorkload(manifest),oracle=await loadV8Factories();
assert.deepEqual(fs.readFileSync(original),fs.readFileSync('benchmarks/aevia/scene-sequence/upstream/spatialGridIndex.ts'));
const dirtyFile=path.join(path.dirname(original),'dirtyRegionSet.ts');
const dirtyRel=path.relative(dir,dirtyFile);
const relative=path.relative(dir,original).replace(/\\/g,'/');const spec=relative.startsWith('.')?relative:'./'+relative;
const source=`import {SpatialGridIndex as Grid} from "${spec}";
import {DirtyRegionSet as Dirty} from "${dirtyRel}";
class AliasOwner {
 private rows:number[][]=[];
 remember(x:number[]){this.rows.push(x);}
 get(){return this.rows[0];}
 clear(){this.rows.length=0;}
}
export class Composite {
 private readonly grid=new Grid();
 private readonly alias=new AliasOwner();
 private readonly dirty=new Dirty();
 private items:number[][]=[];
 addAtom(id:string,ref:number,bounds:{minX:number;minY:number;maxX:number;maxY:number}){this.grid.addAtom(id,ref,bounds);}
 query(bounds:{minX:number;minY:number;maxX:number;maxY:number}){return this.grid.query(bounds);}
 getElementAtomRefs(id:string){return this.grid.getElementAtomRefs(id);}
 reindexElement(id:string,cb:(ref:number)=>{minX:number;minY:number;maxX:number;maxY:number}){this.grid.reindexElement(id,cb);}
 stats(){return this.grid.stats();}
 dirtyAdd(bounds:{minX:number;minY:number;maxX:number;maxY:number;width:number;height:number}){this.dirty.add(bounds);}
 dirtyRects(){return this.dirty.toArray();}
 dirtyFull(w:number,h:number,c:number,v:number,retain=false){return this.dirty.shouldRenderFull(w,h,c,v,retain);}
 dirtyDefault(w:number,h:number,c:number,v:number){return this.dirty.shouldRenderFull(w,h,c,v);}
 identity(){const a:number[]=[];this.items.push(a);this.alias.remember(a);a.push(1);const b=this.alias.get();b.push(2);return [a===b,this.items[0]===b,a];}
 clear(){this.grid.clear();this.alias.clear();this.dirty.clear();this.items.length=0;}
}`;
try{
 const file=path.join(dir,'root.ts');fs.writeFileSync(file,source);
 const className='Composite',methods=['addAtom','query','getElementAtomRefs','reindexElement','stats','dirtyAdd','dirtyRects','dirtyFull','dirtyDefault','identity','clear'];
 const graph=lowerOwnedModuleGraph(file,{className,methods});assert.equal(graph.units.length,4);assert(graph.root.proof.resetMethods.has('clear'));
 const poisoned=structuredClone(graph.root.lowered.hir);poisoned.childUses[0].argc++;assert.throws(()=>verifyOwnedHIR(poisoned),/child call proof/);
 const bad=path.join(dir,'bad.ts');fs.writeFileSync(bad,source.replace('identity(){','identity(){const escape=this.grid;'));assert.throws(()=>lowerOwnedModuleGraph(bad,{className,methods}),/may not escape/);
 const dirtyJs=await import('data:text/javascript;base64,'+Buffer.from((await import('typescript')).default.transpileModule(fs.readFileSync(dirtyFile,'utf8'),{compilerOptions:{target:99,module:99}}).outputText).toString('base64'));
 const oracleResult=runSpatialTrace(oracle.createSpatialGridIndex,workload.spatialTrace,true);
 let checks=0;
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=path.join(dir,target+opt+(target==='native'?'.node':'.wasm'));
  const opts={className,methods,out,opt};
  if(target==='native')compileOwnedClass(file,opts);else compileOwnedClassWasm(file,{...opts,sysroot:process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr')});
  const {Composite}=await import(pathToFileURL(out+'.mjs').href);
  const state=new Composite();const got=runSpatialTrace(()=>state,workload.spatialTrace,true);
  assert.deepEqual(got.snapshots,oracleResult.snapshots);assert.equal(got.checksum,oracleResult.checksum);assert.equal(got.reindexBoundsLookups,oracleResult.reindexBoundsLookups);checks+=got.snapshots.length;
  state.clear();const d=new dirtyJs.DirtyRegionSet();let seed=1234;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let i=0;i<256;i++){
   if(i%31===0){state.clear();d.clear();}
   const x=rand()*100,y=rand()*100,w=rand()*20,h=rand()*20,box={minX:x,minY:y,maxX:x+w,maxY:y+h,width:w,height:h};
   state.dirtyAdd(box);d.add(box);assert.deepEqual(state.dirtyRects(),d.toArray());assert.equal(state.dirtyFull(100,100,i%17,23,true),d.shouldRenderFull(100,100,i%17,23,true));assert.equal(state.dirtyDefault(100,100,i%17,23),d.shouldRenderFull(100,100,i%17,23));checks+=3;
  }
  state.clear();assert.deepEqual(state.identity(),[true,true,[1,2]]);state.clear();state.dispose();
  if(target==='native'){
   const raw=createRequire(import.meta.url)(out),h=raw.__axs_owned_create(),base=raw.__axs_owned_debug_counts(h);
   for(let i=0;i<64;i++){assert.deepEqual(raw.__axs_owned_call_identity(h),[true,true,[1,2]]);raw.__axs_owned_call_clear(h);assert.deepEqual(raw.__axs_owned_debug_counts(h),base);checks+=2;}
   raw.__axs_owned_dispose(h);
  }else{
   const mod=new WebAssembly.Module(fs.readFileSync(out));const instance=new WebAssembly.Instance(mod,{env:{axs_callback(){throw new Error('unexpected callback');}}});const x=instance.exports;x.__wasm_call_ctors?.();assert.equal(x.__axs_owned_create(),1);
   const base=x.__axs_owned_debug_persistent();
   for(let i=0;i<64;i++){const w=new Uint8Array(x.memory.buffer,x.__axs_owned_input(),5);w.set([4,0,0,0,0]);assert(x.__axs_owned_call_identity(5)>0);new Uint8Array(x.memory.buffer,x.__axs_owned_input(),5).set([4,0,0,0,0]);assert(x.__axs_owned_call_clear(5)>0);assert.equal(x.__axs_owned_debug_persistent(),base);assert.equal(x.__axs_owned_debug_scratch(),0);checks+=2;}
   assert.equal(x.__axs_owned_dispose(),1);
  }
 }
 console.log('G26_OWNED_MODULE_GRAPH '+checks+' exact checks, original spatial trace through linked child, explicit shared region reset');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
