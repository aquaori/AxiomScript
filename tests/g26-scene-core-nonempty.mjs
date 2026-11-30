import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import ts from 'typescript';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
const root=path.resolve('build/aevia-project'),manifest=JSON.parse(fs.readFileSync('benchmarks/aevia/scene-manifest.json','utf8'));
const hierarchy=process.env.AXS_SCENE_HIERARCHY==='1',className=hierarchy?'SceneEngine':'SceneCore';
const file=path.join(root,manifest.directory,hierarchy?'sceneEngine.ts':'sceneCore.ts');
const git=(...args)=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git('rev-parse','HEAD'),manifest.commit);
for(const row of [...manifest.files,...manifest.tests])assert.equal(git('hash-object',path.join(root,row.path)),row.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const {[className]:Oracle}=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.join(root,manifest.tsconfig),target:'node22',define:{'import.meta.env':'{}'},logLevel:'silent'}).outputFiles[0].text).toString('base64'));
// Replay the exact legacy ingest prefix of a pinned upstream test, without
// copying/rewriting its inputs or pretending its later V2 operations passed.
const testFile=path.join(root,manifest.directory,'sceneEngine.spec.ts');
const sf=ts.createSourceFile(testFile,fs.readFileSync(testFile,'utf8'),ts.ScriptTarget.Latest,true);
const points=sf.statements.find(s=>ts.isVariableStatement(s)&&s.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='points'));
let original;
function walk(n){if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='it'&&ts.isStringLiteral(n.arguments[0])&&n.arguments[0].text==='adopts V2 path geometry from the ordered init stream without duplicating atoms')original=n.arguments[1].body;ts.forEachChild(n,walk);}
walk(sf);assert(points&&original&&ts.isBlock(original));
const prefix=original.statements.slice(1,3);
assert.equal(prefix.length,2);assert.match(prefix[0].getText(sf),/^points\.forEach/);assert.match(prefix[1].getText(sf),/^engine\.finishAllOpenStrokes\(\)/);
const fixture=ts.transpileModule(points.getText(sf)+'\nexport function replay(engine:any){'+prefix.map(s=>s.getText(sf)).join('\n')+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {replay}=await import('data:text/javascript;base64,'+Buffer.from(fixture).toString('base64'));
const methods=['ingestFlatPoint','appendCommandPoints','finishElement','finishAllOpenStrokes','getElementPoints','getVisibleAtomOrder','getStats','removeElement','reset','setPage','getElementBounds','getSceneRevision'];
if(hierarchy)methods.push('hasValidPrefixCache');
const withIR=process.env.AXS_SCENE_IR==='1';if(withIR)methods.push('getRenderIR','getRenderIRDelta','resolveAtomHandle');
const withQuery=process.env.AXS_SCENE_QUERY==='1';if(withQuery)methods.push('queryDirtyCandidates');
const opts={className,methods};
const graph=lowerOwnedModuleGraph(file,opts);const proof=verifyOwnedHIR(graph.root.lowered.hir);
const sceneHIR=(graph.base??graph.root).lowered.hir;
if(withIR){assert(sceneHIR.generators.some(g=>g.consume==='for_of_visitor'));assert(sceneHIR.generators.some(g=>g.consume==='first_value'));for(const tamper of [h=>h.generators[0].site++,h=>h.builtins.find(b=>b.kind==='structuredClone').site++,h=>h.iterableCtors[0].sourceKind='map']){const h=structuredClone(sceneHIR);tamper(h);assert.throws(()=>verifyOwnedHIR(h),/proof/);}}
if(withQuery){assert(sceneHIR.sorts.length>0);for(const tamper of [h=>h.sorts[0].projection.push('field:fake'),h=>h.sorts[0].fields.pop(),h=>h.sorts[0].reverse=!h.sorts[0].reverse]){const h=structuredClone(sceneHIR);tamper(h);assert.throws(()=>verifyOwnedHIR(h),/sort source proof/);}}
if(hierarchy){assert(graph.hierarchy&&graph.base);assert(graph.hierarchy.barriers.includes('reset')&&graph.base.proof.resetMethods.has('reset'));assert(graph.hierarchy.virtual.some(m=>m.name==='finishElement'));assert(graph.hierarchy.superArgs.some(a=>a.kind==='unobserved-callback'));for(const mutate of [h=>h.hierarchy.base.sourceSha256='0'.repeat(64),h=>h.hierarchy.virtual.pop(),h=>h.hierarchy.barriers.pop(),h=>h.hierarchy.superArgs[0].factorySite++]){const h=structuredClone(graph.root.lowered.hir);mutate(h);assert.throws(()=>verifyOwnedHIR(h),/hierarchy source proof/);}}else assert(proof.resetMethods.has('reset'));
const childUnits=graph.units.filter(u=>u.callGraph);
for(const u of childUnits)verifyReadOnlyHIR(u.result.hir);
for(const name of ['compileStrokeSample','finishCompiledStroke','cloneMatrix','compareRenderOrder'])assert(childUnits.some(u=>u.exports.some(e=>e.name===name)));
const dir=process.env.AXS_SCENE_OUTPUT?path.resolve(process.env.AXS_SCENE_OUTPUT):fs.mkdtempSync(path.join(os.tmpdir(),'axs-scene-nonempty-'));
fs.mkdirSync(dir,{recursive:true});let checks=0,negatives=0,steps=0;
const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const sameCall=(a,b,name,args=[])=>{const expected=b[name](...structuredClone(args));let actual;try{actual=a[name](...structuredClone(args));eq(actual,expected);}catch(e){throw new Error(name+' '+JSON.stringify(args),{cause:e});}steps++;return actual;};
const targets=[];
try{
 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'].filter(t=>!process.env.AXS_TEST_TARGET||t===process.env.AXS_TEST_TARGET))for(const opt of ['0','3'].filter(o=>!process.env.AXS_TEST_OPT||o===process.env.AXS_TEST_OPT)){
  const out=path.join(dir,(hierarchy?'engine-O':'legacy-O')+opt+(target==='native'?'.node':'.wasm'));
  if(!process.env.AXS_SCENE_REUSE){if(target==='native')compileOwnedClass(file,{...opts,out,opt,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...opts,out,opt,sysroot});}
  const meta=JSON.parse(fs.readFileSync(out+'.owned.json','utf8'));eq(meta.sourceSha256,graph.root.lowered.hir.sourceSha256);assert(meta.resetMethods.includes('reset'));
  if(target==='wasm'){const imports=WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out)));assert(imports.every(i=>i.module==='env'&&i.kind==='function'&&['axs_host_epoch','axs_callback'].includes(i.name)));checks++;}
  const {[className]:Compiled}=await import(pathToFileURL(out+'.mjs').href);
  const savedCrypto=Object.getOwnPropertyDescriptor(globalThis,'crypto');
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=> 'verified-scene-epoch'}});
  const a=new Compiled(),b=new Oracle();
  if(savedCrypto)Object.defineProperty(globalThis,'crypto',savedCrypto);else delete globalThis.crypto;
  const fullRect={minX:0,minY:0,maxX:1000,maxY:800,width:1000,height:800};
  const state=()=>{if(withQuery){sameCall(a,b,'queryDirtyCandidates',[fullRect,1000,800]);sameCall(a,b,'queryDirtyCandidates',[fullRect,1000,800,new Set(['element-a']),false]);sameCall(a,b,'queryDirtyCandidates',[fullRect,1000,800,new Set(['other']),true]);}for(const name of ['getStats','getVisibleAtomOrder','getSceneRevision',...(hierarchy?['hasValidPrefixCache']:[])])sameCall(a,b,name);for(const id of ['element-a','other']){sameCall(a,b,'getElementPoints',[id]);sameCall(a,b,'getElementBounds',[id]);}};
  const replayAdapter=Object.fromEntries(['ingestFlatPoint','finishAllOpenStrokes'].map(name=>[name,(...args)=>{sameCall(a,b,name,args);state();}]));
  replay(replayAdapter);
  assert(b.getStats().atoms>0);state();
  let previous=withIR?sameCall(a,b,'getRenderIR'):null;
  if(withIR){assert(previous.items.length>0);sameCall(a,b,'getRenderIRDelta',[previous]);sameCall(a,b,'resolveAtomHandle',[previous.items[0].handle]);sameCall(a,b,'resolveAtomHandle',[{...previous.items[0].handle,epoch:'wrong'}]);}
  // Supplemental full logical state transitions, separately counted from
  // the unchanged upstream prefix. These are not the frozen denominator.
  const command={id:'other',type:'path',pageId:0,userId:'actor-a',tool:'pen',color:'#111111',size:4,isDeleted:false,strokePattern:'solid',points:[]};
  sameCall(a,b,'appendCommandPoints',[command,[{x:.1,y:.2,p:.5,lamport:4},{x:.3,y:.4,p:.5,lamport:5}]]);state();
  sameCall(a,b,'appendCommandPoints',[command,[{x:.6,y:.7,p:.5,lamport:6}]]);state();
  sameCall(a,b,'finishElement',['other']);state();
  if(withIR){const d=sameCall(a,b,'getRenderIRDelta',[previous]);assert(d.upserted.length>0);previous=sameCall(a,b,'getRenderIR');}
  sameCall(a,b,'removeElement',['element-a']);state();
  if(withIR){const d=sameCall(a,b,'getRenderIRDelta',[previous]);assert(d.removed.length>0);previous=sameCall(a,b,'getRenderIR');}
  sameCall(a,b,'setPage',[1]);state();if(withIR)assert.equal(sameCall(a,b,'getRenderIRDelta',[previous]),null);sameCall(a,b,'setPage',[0]);state();
  sameCall(a,b,'reset',[]);state();replay(replayAdapter);state();
  a.dispose();assert.throws(()=>a.getStats(),/disposed/);negatives++;

  // Exercise allocation counts through the actual raw ABI, in addition to the
  // differential facade. A reset must reclaim populated arenas, not merely
  // hide the old records; repeated operations must reuse the same owner.
  {
  let call,dispose,census;
  if(target==='native'){
   const raw=createRequire(import.meta.url)(out),h=raw.__axs_owned_create();
   call=(name,args=[])=>raw['__axs_owned_call_'+name](h,...args);
   dispose=()=>raw.__axs_owned_dispose(h);
   census=()=>[...raw.__axs_owned_debug_counts(h),...raw.__axs_owned_debug_graph(h)];
  }else{
   const m=new WebAssembly.Module(fs.readFileSync(out));
   let raw;
   raw=new WebAssembly.Instance(m,{env:{axs_callback(){throw Error('unexpected callback');},axs_host_epoch(ptr){new Uint16Array(raw.memory.buffer)[ptr>>>1]=65;return 2;}}}).exports;
   raw.__wasm_call_ctors?.();
   const bytes=(value)=>{
    const chunks=[],u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);chunks.push(b);};
    const tag=n=>chunks.push(Buffer.from([n]));
    const put=v=>{
     if(v===undefined)tag(0);else if(v===null)tag(7);else if(typeof v==='number'){tag(1);const b=Buffer.alloc(8);b.writeDoubleLE(v);chunks.push(b);}
     else if(typeof v==='boolean'){tag(2);tag(+v);}
     else if(typeof v==='string'){tag(3);u32(v.length);chunks.push(Buffer.from(v,'utf16le'));}
     else if(Array.isArray(v)){tag(4);u32(v.length);v.forEach(put);}
     else{tag(5);u32(Object.keys(v).length);for(const [k,x] of Object.entries(v)){const b=Buffer.from(k,'utf8');u32(b.length);chunks.push(b);put(x);}}
    };put(value);return Buffer.concat(chunks);
   };
   const put=args=>{const b=bytes(args);new Uint8Array(raw.memory.buffer).set(b,raw.__axs_owned_input());return b.length;};
   eq(raw.__axs_owned_create(put([])),1);
   call=(name,args=[])=>{assert(raw['__axs_owned_call_'+name](put(args))>0);eq(raw.__axs_owned_status(),0);};
   census=()=>[raw.__axs_owned_debug_persistent(),raw.__axs_owned_debug_scratch(),!!raw.__axs_owned_busy(),raw.__axs_owned_debug_graph_live(),raw.__axs_owned_debug_graph_cursors()];
   dispose=()=>{eq(raw.__axs_owned_dispose(),1);eq(raw.__axs_owned_debug_persistent(),0);eq(raw.__axs_owned_debug_graph_live(),0);};
  }
  const baseline=census();
  const replayRaw=Object.fromEntries(['ingestFlatPoint','finishAllOpenStrokes'].map(name=>[name,(...args)=>call(name,args)]));
  for(let i=0;i<(process.env.AXS_SCENE_CYCLES?Number(process.env.AXS_SCENE_CYCLES):12);i++){
   replay(replayRaw);
   assert(census()[0]>baseline[0]);checks++;
   call('reset',[i%2]);eq(census(),baseline);
   call('setPage',[0]);
  }
  dispose();
  }
  targets.push(target+'-O'+opt);console.log('PASS',target,opt);
 }
 console.log('G26_SCENE_CORE_NONEMPTY '+JSON.stringify({checks,negatives,steps,targets,revision:manifest.commit,methods,scope:className+' original production class; unchanged upstream legacy ingest prefix plus supplemental state operations; not complete original SceneEngine/V2 scenario',hierarchy}));
}finally{if(!process.env.AXS_SCENE_OUTPUT)fs.rmSync(dir,{recursive:true,force:true});}
