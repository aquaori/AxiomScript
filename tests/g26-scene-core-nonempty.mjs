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
const file=path.join(root,manifest.directory,'sceneCore.ts');
const git=(...args)=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git('rev-parse','HEAD'),manifest.commit);
for(const row of [...manifest.files,...manifest.tests])assert.equal(git('hash-object',path.join(root,row.path)),row.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const {SceneCore:Oracle}=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.join(root,manifest.tsconfig),target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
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
const opts={className:'SceneCore',methods};
const graph=lowerOwnedModuleGraph(file,opts);verifyOwnedHIR(graph.root.lowered.hir);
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
  const out=path.join(dir,'legacy-O'+opt+(target==='native'?'.node':'.wasm'));
  if(!process.env.AXS_SCENE_REUSE){if(target==='native')compileOwnedClass(file,{...opts,out,opt,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...opts,out,opt,sysroot});}
  const meta=JSON.parse(fs.readFileSync(out+'.owned.json','utf8'));eq(meta.sourceSha256,graph.root.lowered.hir.sourceSha256);
  if(target==='wasm'){const imports=WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out)));assert(imports.every(i=>i.module==='env'&&i.kind==='function'&&['axs_host_epoch','axs_callback'].includes(i.name)));checks++;}
  const {SceneCore:Compiled}=await import(pathToFileURL(out+'.mjs').href);
  const a=new Compiled(),b=new Oracle();
  const state=()=>{for(const name of ['getStats','getVisibleAtomOrder','getSceneRevision'])sameCall(a,b,name);for(const id of ['element-a','other']){sameCall(a,b,'getElementPoints',[id]);sameCall(a,b,'getElementBounds',[id]);}};
  const replayAdapter=Object.fromEntries(['ingestFlatPoint','finishAllOpenStrokes'].map(name=>[name,(...args)=>{sameCall(a,b,name,args);state();}]));
  replay(replayAdapter);
  assert(b.getStats().atoms>0);state();
  // Supplemental full logical state transitions, separately counted from
  // the unchanged upstream prefix. These are not the frozen denominator.
  const command={id:'other',type:'path',pageId:0,userId:'actor-a',tool:'pen',color:'#111111',size:4,isDeleted:false,strokePattern:'solid',points:[]};
  sameCall(a,b,'appendCommandPoints',[command,[{x:.1,y:.2,p:.5,lamport:4},{x:.3,y:.4,p:.5,lamport:5}]]);state();
  sameCall(a,b,'appendCommandPoints',[command,[{x:.6,y:.7,p:.5,lamport:6}]]);state();
  sameCall(a,b,'finishElement',['other']);state();
  sameCall(a,b,'removeElement',['element-a']);state();
  sameCall(a,b,'setPage',[1]);state();sameCall(a,b,'setPage',[0]);state();
  sameCall(a,b,'reset',[]);state();replay(replayAdapter);state();
  a.dispose();assert.throws(()=>a.getStats(),/disposed/);negatives++;
  targets.push(target+'-O'+opt);console.log('PASS',target,opt);
 }
 console.log('G26_SCENE_CORE_NONEMPTY '+JSON.stringify({checks,negatives,steps,targets,revision:manifest.commit,methods,scope:'original SceneCore; unchanged upstream legacy ingest prefix plus supplemental state operations; not complete original SceneEngine/V2 scenario'}));
}finally{if(!process.env.AXS_SCENE_OUTPUT)fs.rmSync(dir,{recursive:true,force:true});}
