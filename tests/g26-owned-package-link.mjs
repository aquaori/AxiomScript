import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {compileReadOnlyGraph,linkReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-owned-package-'));
const write=(file,content)=>{const p=path.join(dir,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,content);return p;};
const cfg={target:'ES2022',module:'ESNext',moduleResolution:'Bundler',types:[],strict:true};
const opts={className:'Owner',methods:['append','bump','get','twice']};
let checks=0,negatives=0;
const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const reject=(f,re)=>{assert.throws(f,re);negatives++;};
try{
 // Generic closed project: the root configuration is a solution, the app
 // config owns a path alias, and the barrel re-exports an aliased function.
 fs.mkdirSync(path.join(dir,'.git'));
 write('app/tsconfig.json',JSON.stringify({files:[],references:[{path:'./tsconfig.app.json'}]}));
 write('app/tsconfig.app.json',JSON.stringify({compilerOptions:{...cfg,baseUrl:'.',paths:{'@probe/api':['../lib/index.ts'],'@probe/decl':['../lib/decl.d.ts'],'@probe/outside':['../../outside.ts']}},include:['*.ts']}));
 write('lib/tsconfig.json',JSON.stringify({compilerOptions:cfg,include:['*.ts']}));
 write('lib/constants.ts','export const OFFSET=3; export const OTHER=4;');
 const leaf=write('lib/leaf.ts','import {OFFSET} from "./constants"; export function plus(x:number,y:number=OFFSET){return x+y;}');
 const barrel=write('lib/index.ts','export {plus as increment} from "./leaf"; export {OFFSET,OTHER} from "./constants";');
 write('lib/decl.d.ts','export declare function increment(x:number):number; export declare const OFFSET:number,OTHER:number;');
 write('lib/double.ts','export function twice(x:number){return x*2;}');
 const source='import {twice as doubleValue} from "../lib/double"; import {increment as step,OFFSET,OTHER} from "@probe/api"; export class Owner {private n=0;append(x:number){this.n=step(this.n,x);return this.n;}bump(){this.n=step(this.n,OFFSET);return this.n;}get(){return this.n;}twice(){return doubleValue(this.n);}}';
 const file=write('app/owner.ts',source);
 const graph=lowerOwnedModuleGraph(file,opts);
 eq(graph.units.length,3);const barrelUnit=graph.units.find(u=>u.source===barrel);eq(barrelUnit.source,barrel);
 eq(barrelUnit.exports,[{name:'increment',arity:2,min:1,inout:false}]);
 verifyOwnedHIR(graph.root.lowered.hir);verifyReadOnlyHIR(barrelUnit.result.hir);
 const use=graph.root.lowered.hir.callUses.find(u=>u.implicitDefaults?.length);
 eq(use.implicitDefaults.length,1);eq(use.implicitDefaults[0].slot,1);
 for(const mutate of [p=>p.slot=0,p=>p.argumentSite++,p=>p.bindingSha256='0'.repeat(64),p=>p.defaultSite++]){
  const h=structuredClone(graph.root.lowered.hir);mutate(h.callUses.find(u=>u.implicitDefaults?.length).implicitDefaults[0]);
  reject(()=>verifyOwnedHIR(h),/imported constant default/);
 }
 // Same numeric value at another binding is not an identical live binding.
 write('lib/constants.ts','export const OFFSET=3; export const OTHER=3;');
 const distinct=write('app/distinct.ts',source.replace('step(this.n,OFFSET)','step(this.n,OTHER)'));
 eq(lowerOwnedModuleGraph(distinct,opts).root.lowered.hir.callUses.some(u=>u.implicitDefaults?.length),false);
 write('lib/constants.ts','export const OFFSET=3; export const OTHER=4;');
 const direct={entries:['increment'],projectRoot:dir,projectConfig:path.join(dir,'lib/tsconfig.json'),owned:true,inoutRecords:true};
 const r=compileReadOnlyGraph(barrel,direct);
 eq(r.hir.functions.filter(f=>f.exported).map(f=>f.name),['increment']);
 // Internal function and aliased public export can have identical spelling.
 write('lib/index.ts','function increment(x:number){return x-999;} export {plus as increment} from "./leaf"; export {OFFSET,OTHER} from "./constants";');
 const collision=compileReadOnlyGraph(barrel,direct);
 eq(collision.hir.functions.filter(f=>f.exported).map(f=>f.name),['increment']);
 eq(collision.hir.functions.length,1);
 // No initialization may be skipped to get to the leaf implementation.
 write('lib/index.ts','export {plus as increment} from "./leaf"; export {OFFSET,OTHER} from "./constants"; Math.random();');
 reject(()=>compileReadOnlyGraph(barrel,direct),/only plain synchronous functions/);
 write('lib/index.ts','export type {plus as increment} from "./leaf";');
 reject(()=>compileReadOnlyGraph(barrel,direct),/runtime value|unknown selected entry/);
 write('lib/index.ts','export {plus as increment,plus as alternative} from "./leaf";');
 reject(()=>compileReadOnlyGraph(barrel,{...direct,entries:['increment','alternative']}),/multiple selected exports/);
 write('lib/index.ts','export {plus as increment} from "./leaf"; export {OFFSET,OTHER} from "./constants";');
 const shadow=write('app/shadow.ts',source.replace('append(x:number){','append(x:number){const step=(a:number,b:number)=>a-b;'));
 reject(()=>lowerOwnedModuleGraph(shadow,opts),/shadowed imported call binding/);
 const decl=write('app/decl.ts',source.replace('@probe/api','@probe/decl'));
 reject(()=>lowerOwnedModuleGraph(decl,opts),/outside closed project source scope/);
 const external=write('app/external.ts',source.replace('@probe/api','@probe/outside'));
 reject(()=>lowerOwnedModuleGraph(external,opts),/outside closed project source scope/);
 const other=path.join(dir,'app','tsconfig.other.json');
 fs.copyFileSync(path.join(dir,'app','tsconfig.app.json'),other);
 write('app/tsconfig.json',JSON.stringify({files:[],references:[{path:'./tsconfig.app.json'},{path:'./tsconfig.other.json'}]}));
 reject(()=>lowerOwnedModuleGraph(file,opts),/ambiguous project configuration/);
 write('app/tsconfig.json',JSON.stringify({files:[],references:[{path:'./tsconfig.app.json'}]}));

 // Original production shared barrel, not a reimplementation of its order
 // helper. This is dependency recovery, not whole Scene restoration.
 const root=path.resolve('build/aevia-project'),manifest=JSON.parse(fs.readFileSync('benchmarks/aevia/scene-manifest.json','utf8'));
 const git=(...a)=>{const x=spawnSync('git',['-C',root,...a],{encoding:'utf8'});assert.equal(x.status,0,x.stderr);return x.stdout.trim();};
 eq(git('rev-parse','HEAD'),manifest.commit);
 const real=path.join(root,'packages/shared/src/index.ts');
 for(const rel of ['packages/shared/src/index.ts','packages/shared/src/protocol/sceneProtocol.ts','packages/shared/src/protocol/collabProtocol.ts','packages/shared/src/types/scene.ts','packages/shared/src/types/collab.ts'])eq(git('hash-object',path.join(root,rel)),git('rev-parse',manifest.commit+':'+rel));
 const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
 const realOracle=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[real],bundle:true,write:false,platform:'node',format:'esm',target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
 const realGraph=compileReadOnlyGraph(real,{entries:['sceneOperationOrderKey'],projectRoot:root,projectConfig:path.join(root,'packages/shared/tsconfig.json'),owned:true,inoutRecords:true});
 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'].filter(t=>!process.env.AXS_TEST_TARGET||t===process.env.AXS_TEST_TARGET))for(const opt of ['0','3'].filter(o=>!process.env.AXS_TEST_OPT||o===process.env.AXS_TEST_OPT)){
  const suffix=target==='native'?'.node':'.wasm',out=path.join(dir,'owner-'+target+opt+suffix);
  if(target==='native')compileOwnedClass(file,{...opts,out,opt,sanitize:process.env.AXS_OWNED_SANITIZE==='1'});else compileOwnedClassWasm(file,{...opts,out,opt,sysroot});
  if(target==='wasm')eq(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);
  const {Owner}=await import(pathToFileURL(out+'.mjs').href),o=new Owner();
  let sum=0;
  for(const x of [3,-2,0,.5,Infinity,-Infinity,NaN,1]){sum+=x;eq(o.append(x),sum);eq(o.get(),sum);}
  o.dispose();const q=new Owner();eq(q.bump(),3);eq(q.append(4),7);eq(q.bump(),10);eq(q.get(),10);eq(q.twice(),20);q.dispose();
  const ro=linkReadOnlyGraph(realGraph,path.join(dir,'real-'+target+opt+suffix),{target,opt});
  if(target==='wasm')eq(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(ro))),[]);
  const {sceneOperationOrderKey:f}=await import(pathToFileURL(ro+'.mjs').href);
  for(const operation of [{lamport:0,opId:''},{lamport:-0,opId:'中😀'},{lamport:42,opId:'test'},{lamport:Infinity,opId:'\ud800'}])for(const args of [[],[0],[7],[0,-0],[2,3],[undefined,7]])eq(f(operation,...args),realOracle.sceneOperationOrderKey(operation,...args));
 }
 console.log('G26_OWNED_PACKAGE_LINK',JSON.stringify({checks,negatives,actual:'sceneOperationOrderKey through original re-export barrel',scope:'dependency and resident linkage; not Scene restoration'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
