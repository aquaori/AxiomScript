import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {emitOwnedCallChild} from '../src/owned-call-child.mjs';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-owned-stroke-child-'));
const target=path.resolve('build/aevia-project/apps/frontend/src/scene/strokeCompiler.ts');
const root=path.resolve('build/aevia-project'),manifest=JSON.parse(fs.readFileSync('benchmarks/aevia/scene-manifest.json','utf8'));
const git=spawnSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'});assert.equal(git.status,0);assert.equal(git.stdout.trim(),manifest.commit);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const {compileStrokeSample,finishCompiledStroke}=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[target],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.join(root,manifest.tsconfig),target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const rel=path.relative(dir,target).replaceAll('\\','/');
const file=path.join(dir,'parent.ts');
const source='import {compileStrokeSample,finishCompiledStroke} from "'+rel+'";\n'+
'export class StrokeOwner { private state:any=null; '+
'start(input:any){const r=compileStrokeSample(input);this.state=r.state;return r;} '+
'next(input:any){input.previousState=this.state;const r=compileStrokeSample(input);this.state=r.state;return r;} '+
'finish(input:any){input.state=this.state;return finishCompiledStroke(input);} '+
'alias(input:any){input.previousState=this.state;const r=compileStrokeSample(input);const ok=r.state===this.state&&r.state.lastOrder===input.order&&r.atoms[0].order===input.order&&r.atoms[0].style===input.descriptor.style;this.state=r.state;return ok;} '+
'getState(){return this.state;} }';
fs.writeFileSync(file,source);
let checks=0;
const mkStyle=(size=3)=>({color:'#123456',size,strokePattern:'solid',opacity:1});
const mkOrder=(i)=>({lamport:100+i,opId:'op-'+i,sourceIndex:i,subIndex:0});
const mkInput=(i,p=.5,tool='pen')=>({elementId:'el',elementRevision:7,pageId:2,descriptor:{elementKind:'path',toolId:tool,recipeId:'stroke',style:mkStyle(2.5)},point:{x:i*.25,y:i*.125,p,lamport:100+i},order:mkOrder(i),sourceIndex:i});
const same=(a,b,p='root')=>{if(typeof a!=='object'||a===null||typeof b!=='object'||b===null){assert(Object.is(a,b),p);checks++;return;}assert.equal(Array.isArray(a),Array.isArray(b),p+' array');checks++;assert.deepEqual(Reflect.ownKeys(a),Reflect.ownKeys(b),p+' keys');checks++;for(const k of Reflect.ownKeys(a))same(a[k],b[k],p+'.'+String(k));};

try{
 const graph=lowerOwnedModuleGraph(file,{className:'StrokeOwner',methods:['start','next','finish','alias','getState']});
 assert.equal(graph.units.length,2);checks++;
 const child=graph.units.find(u=>u.callGraph),root=graph.root;
 assert(child);assert.equal(child.result.hir.kind,'owned-call-graph-inout');checks+=2;
 verifyReadOnlyHIR(child.result.hir);verifyOwnedHIR(root.lowered.hir);checks+=2;
 const reordered={...child,exports:[...child.exports].reverse()};assert.throws(()=>emitOwnedCallChild(reordered),/export order or signature/);checks++;
 assert.equal(root.lowered.hir.callChildren.length,1);assert.equal(root.lowered.hir.callUses.length,4);checks+=2;
 const poison=structuredClone(root.lowered.hir);poison.callUses[0].unit=999;assert.throws(()=>verifyOwnedHIR(poison),/call child/);checks++;
 const poison2=structuredClone(root.lowered.hir);poison2.callChildren[0].hirDigest='bad';assert.throws(()=>verifyOwnedHIR(poison2),/call child/);checks++;
 const badFile=path.join(dir,'bad-parent.ts');fs.writeFileSync(badFile,source.replace('const r=compileStrokeSample(input);this.state=r.state;return r;','const fn=compileStrokeSample;const r=fn(input);this.state=r.state;return r;'));
 assert.throws(()=>lowerOwnedModuleGraph(badFile,{className:'StrokeOwner',methods:['start','next','finish','alias','getState']}),/imported call target may not escape/);checks++;

 const shadow=path.join(dir,'shadow.ts');fs.writeFileSync(shadow,source.replace('start(input:any){','start(input:any){const compileStrokeSample=(x:any)=>x;'));
 assert.throws(()=>lowerOwnedModuleGraph(shadow,{className:'StrokeOwner',methods:['start','next','finish','alias','getState']}),/shadowed imported call binding/);checks++;
 const targets=[];
 const sysroot=process.env.AXS_WASI_SYSROOT??[path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr'),path.resolve('../spatial-worker/build/wasm-sysroot/usr')].find(x=>fs.existsSync(x));
 for(const targetName of ['native','wasm'].filter(t=>!process.env.AXS_TEST_TARGET||t===process.env.AXS_TEST_TARGET))for(const opt of ['0','3']){
  const out=path.join(dir,targetName+'-'+opt+(targetName==='native'?'.node':'.wasm'));
  const options={className:'StrokeOwner',methods:['start','next','finish','alias','getState'],out,opt};
  if(targetName==='native')compileOwnedClass(file,{...options,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...options,sysroot});
  if(targetName==='wasm'){
   const imports=WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out)));
   assert.deepEqual(imports,[]);checks++;
  }
  const manifest=JSON.parse(fs.readFileSync(out+'.owned.json','utf8')),unit=manifest.units.find(u=>u.backend==='owned-call-region-c');
  assert(unit&&unit.hirDigest===child.hirDigest&&unit.sourceSha256===child.sourceSha256);checks++;
  const mod=await import(pathToFileURL(out+'.mjs').href+'?'+Math.random()),Owner=mod.StrokeOwner,got=new Owner();

  const oracle={state:null};
  let input0=mkInput(0,.2,'pen'),expected=compileStrokeSample(structuredClone(input0));oracle.state=expected.state;
  let actual=got.start(structuredClone(input0));same(actual,expected,targetName+opt+'.start');same(got.getState(),oracle.state,targetName+opt+'.state0');

  for(let i=1;i<=12;i++){
   const inp=mkInput(i,(i%7)/6,i===5?'eraser':'pen');
   const eIn=structuredClone(inp);eIn.previousState=oracle.state;expected=compileStrokeSample(eIn);oracle.state=expected.state;
   actual=got.next(structuredClone(inp));same(actual,expected,targetName+opt+'.next'+i);same(got.getState(),oracle.state,targetName+opt+'.state'+i);
  }

  const aliasInput=mkInput(13,.75,'pen');
  assert.equal(got.alias(structuredClone(aliasInput)),true);checks++;
  const eAlias=structuredClone(aliasInput);eAlias.previousState=oracle.state;compileStrokeSample(eAlias);oracle.state=eAlias.previousState;
  same(got.getState(),oracle.state,targetName+opt+'.aliasState');

  const invalid=mkInput(14,.5,'pen');invalid.sourceIndex=1.25;
  assert.throws(()=>got.next(invalid));same(got.getState(),oracle.state,targetName+opt+'.failedChildUnchanged');checks++;
  const recovery=mkInput(14,.5,'pen'),recoveryOracle=structuredClone(recovery);recoveryOracle.previousState=oracle.state;
  expected=compileStrokeSample(recoveryOracle);oracle.state=expected.state;
  same(got.next(recovery),expected,targetName+opt+'.recover');same(got.getState(),oracle.state,targetName+opt+'.recoverState');
  const finishInput={elementId:'el',elementRevision:7,pageId:2,descriptor:{elementKind:'path',toolId:'pen',recipeId:'stroke',style:mkStyle(2.5)}};
  const eFinish=structuredClone(finishInput);eFinish.state=oracle.state;expected=finishCompiledStroke(eFinish);
  actual=got.finish(structuredClone(finishInput));same(actual,expected,targetName+opt+'.finish');oracle.state=eFinish.state;
  same(got.getState(),oracle.state,targetName+opt+'.finalState');
  assert.equal(got.getState().finished,true);checks++;
  got.dispose();
  targets.push(targetName+'-O'+opt);
 }
 console.log('G26_OWNED_STROKE_CHILD '+JSON.stringify({checks,targets,callSites:root.lowered.hir.callUses.length,childFunctions:child.proof.functions,childNodes:child.proof.nodes,scope:'persistent owned parent -> verified owned-call-graph-inout stroke child via internal bounded snapshot ABI; no JS child serialization'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
