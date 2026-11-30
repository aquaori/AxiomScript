import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {extractHIR} from '../src/frontend.mjs';import {analyzeSemanticHIR} from '../src/semantic.mjs';import {compileIR,linkIR} from '../src/axs.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g18-')),file=path.join(dir,'source.ts');let checks=0;
const run=(bin,args)=>{const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();};
try{
 const source='function helper(x:number):number{return x*x+1;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){if(i===3)continue;if(i===9)break;s+=helper(i);}return s;}';
 fs.writeFileSync(file,source);const hir=extractHIR(file,{entries:['run']}),r=analyzeSemanticHIR(hir),f=r.functions.find(x=>x.name==='run');
 assert.deepEqual(f.effects.calls,['helper']);assert(f.effects.mayLoop);assert(!f.effects.mayAllocate);assert(f.cfg.edges.some(x=>x.kind==='continue'));assert(f.cfg.edges.some(x=>x.kind==='break'));assert(f.cfg.edges.some(x=>x.kind==='return'));checks+=6;
 assert.deepEqual(analyzeSemanticHIR(hir),r);for(const fn of r.functions){const ids=new Set(fn.cfg.nodes.map(n=>n.id));assert(fn.cfg.edges.every(e=>ids.has(e.from)&&ids.has(e.to)));}checks+=2;
 const cir=compileIR(file,{entries:['run'],semanticAudit:true}),graph=compileRegionGraph(file,{entries:['run'],semanticAudit:true});assert(cir.semantic&&graph.semantic);assert.deepEqual(cir.semantic.functions,graph.semantic.functions);checks+=2;
 const native=linkIR(cir,path.join(dir,'cir'),{entry:'run'}),g=linkRegionGraph(graph,path.join(dir,'graph'),{entry:'run'});for(const n of [0,1,3,4,9,50]){let s=0;for(let i=0;i<n;i++){if(i===3)continue;if(i===9)break;s+=i*i+1;}assert.equal(Number(run(native,[n])),s);assert.equal(Number(run(g,[n])),s);checks+=2;}
 const cli=path.join(dir,'semantic.json');run(process.execPath,['src/axs.mjs','semantic',file,'--out',cli]);assert.equal(JSON.parse(fs.readFileSync(cli,'utf8')).version,1);checks++;
 fs.writeFileSync(file,'interface R{x:number;y?:number} export function run(n:number):number{const r:R={x:n};r.y=2;const m=new Map<number,number>();m.set(n,r.y??0);let s=m.get(n)??7;delete r.y;return s+(r.y??0)+m.size;}');
 const gr=compileRegionGraph(file,{entries:['run'],dynamicMaps:true,optionalRecords:true,semanticAudit:true}),fr=gr.semantic.functions.find(x=>x.name==='run');assert(fr.effects.mayAllocate);assert(fr.effects.writes.includes('collection'));assert(fr.effects.writes.includes('field:y'));assert(fr.effects.reads.includes('field:y'));assert(fr.cfg.edges.some(e=>e.kind==='may-fail'));checks+=5;
 const graphBin=linkRegionGraph(gr,path.join(dir,'map'),{entry:'run'});for(const n of [0,-3,5]){assert.equal(Number(run(graphBin,[n])),3);checks++;}
 const malformed=[x=>x.functions.at(-1).body.push({op:'break'}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'var',id:4294967295}}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'call',function:'absent',args:[]}}),x=>x.functions.at(-1).body.push({op:'mystery'}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'num',bits:'bad'}}),x=>x.functions.push(x.functions[0])];
 for(const mutate of malformed){const bad=structuredClone(hir);mutate(bad);assert.throws(()=>analyzeSemanticHIR(bad),/semantic/);checks++;}
 const rec={version:1,functions:[{name:'a',exported:true,params:[],ret:'num',body:[{op:'return',value:{op:'call',function:'b',args:[]}}]},{name:'b',exported:false,params:[],ret:'num',body:[{op:'let',id:1,mutable:false,value:{op:'object',fields:[]}},{op:'return',value:{op:'call',function:'a',args:[]}}]}]};
 const rr=analyzeSemanticHIR(rec);for(const f of rr.functions){assert(f.effects.mayAllocate);assert(f.effects.mayLoop);assert(f.effects.calls.includes('a')&&f.effects.calls.includes('b'));checks+=3;}
 // Checked implementation resolution and re-export barrels: declarations
 // must not hide executable source or introduce an unchecked implementation.
 const write=(name,body)=>fs.writeFileSync(path.join(dir,name),body);
 write('package.json','{"type":"module"}');
 write('leaf.js','/** @param {number} x */\nexport default function(x){return x*x+1;}');
 write('leaf.d.ts','declare const misleading: (x: string)=>string; export default misleading;');
 write('barrel.js','export {default as square} from "./leaf.js";');
 write('more.mjs','/** @param {number} x */\nexport function twice(x){return x*2;}');
 fs.writeFileSync(file,'import {square} from "./barrel.js";import {twice} from "./more.mjs";export function run(n:number):number{return twice(square(n));}');
 const moduleHIR=extractHIR(file,{entries:['run']});
 assert(moduleHIR.dependencies.sources.some(x=>x.path.endsWith('leaf.js')));assert(!moduleHIR.dependencies.sources.some(x=>x.path.endsWith('leaf.d.ts')));assert(moduleHIR.dependencies.imports.length===3);checks+=3;
 const moduleCIR=linkIR(compileIR(file,{entries:['run'],semanticAudit:true}),path.join(dir,'module-cir'),{entry:'run'});
 const moduleGraph=linkRegionGraph(compileRegionGraph(file,{entries:['run'],semanticAudit:true}),path.join(dir,'module-graph'),{entry:'run'});
 const oracle=(await import('node:url')).pathToFileURL(path.join(dir,'barrel.js')).href;
 const square=(await import(oracle)).square;
 for(const n of [0,1,-4,7,0.5]){assert.equal(Number(run(moduleCIR,[n])),2*square(n));assert.equal(Number(run(moduleGraph,[n])),2*square(n));checks+=2;}
 write('leaf.js','export default function(x){return x+1;}');assert.throws(()=>extractHIR(file,{entries:['run']}),/TS7006|implicitly has an/);checks++;
 write('leaf.js','/** @param {number} x */\nexport default function(x){return x+1;}\nconsole.log("side effect");');assert.throws(()=>extractHIR(file,{entries:['run']}),/only plain/);checks++;
 write('only.d.ts','export function f(x:number):number;');fs.writeFileSync(file,'import {f} from "./only.js";export function run(n:number):number{return f(n);}');assert.throws(()=>extractHIR(file,{entries:['run']}),/checked JS\/TS source module/);checks++;
 // A declaration barrel's relative JS spelling is type-only, not a reason
 // to check unrelated implementation bodies. Executable imports still use JS.
 write('type-leaf.js','export function unchecked(x){return x;}');
 write('type-leaf.d.ts','export type Scalar=number;');
 write('type-barrel.d.ts','export type {Scalar} from "./type-leaf.js";');
 fs.writeFileSync(file,'import type {Scalar} from "./type-barrel.js";export function run(n:number):number{const x:Scalar=n;return x+1;}');
 const typeHIR=extractHIR(file,{entries:['run']});
 assert(typeHIR.dependencies.sources.every(x=>!x.path.endsWith('type-leaf.js')));checks++;
 const typeBin=linkIR(compileIR(file,{entries:['run'],semanticAudit:true}),path.join(dir,'type-barrel'),{entry:'run'});
 for(const n of [0,1,-4,0.5]){assert.equal(Number(run(typeBin,[n])),n+1);checks++;}
 fs.writeFileSync(file,'import {unchecked} from "./type-leaf.js";export function run(n:number):number{return unchecked(n);}');
 assert.throws(()=>extractHIR(file,{entries:['run']}),/TS7006|implicitly has an/);checks++;
 // Candidate inference never bypasses checkJs or the backend audit.
 write('infer.js','export function affine(x,y){return x*2+y;}\nexport function twice(x){return affine(x,x);}');
 fs.writeFileSync(file,'import {twice} from "./infer.js";export function run(n:number):number{return twice(n);}');
 assert.throws(()=>extractHIR(file,{entries:['run']}),/TS7006/);checks++;
 const inferred=extractHIR(file,{entries:['run'],inferJS:true});
 assert.equal(inferred.dependencies.jsInference.annotations.length,2);assert(inferred.dependencies.jsInference.rounds>=2);checks+=2;
 const inferredCIR=linkIR(compileIR(file,{entries:['run'],inferJS:true,semanticAudit:true}),path.join(dir,'infer-cir'),{entry:'run'});
 const inferredGraph=linkRegionGraph(compileRegionGraph(file,{entries:['run'],inferJS:true,semanticAudit:true}),path.join(dir,'infer-graph'),{entry:'run'});
 for(const n of [0,1,-4,7,0.5]){assert.equal(Number(run(inferredCIR,[n])),3*n);assert.equal(Number(run(inferredGraph,[n])),3*n);checks+=2;}
 write('infer.js','export function twice(x){return x.missing();}');assert.throws(()=>extractHIR(file,{entries:['run'],inferJS:true}),/TS2339/);checks++;
 write('infer.js','export function twice(x){return x+x;}');fs.writeFileSync(file,'import {twice} from "./infer.js";export function run(n:number):number{return twice(n)+(twice(true)?1:0);}');assert.throws(()=>extractHIR(file,{entries:['run'],inferJS:true}),/TS7006/);checks++;
 fs.writeFileSync(path.join(dir,'entry.js'),'export function run(x){return x+1;}');assert.throws(()=>extractHIR(path.join(dir,'entry.js'),{entries:['run'],inferJS:true}),/TS7006/);checks++;
 // Unused imported JS functions do not contribute executable HIR; only
 // their implicit-any diagnostics may be excluded. Active and top-level
 // diagnostics remain mandatory. Function-scoped var is checked separately.
 write('slice.js','export function unused(x){return x-(x===0);} export function used(x){var i=-1,s=0,v;while(++i<x){v=i,s+=v;if(i===1)continue;}return s;}');
 fs.writeFileSync(file,'import {used} from "./slice.js";export function run(n:number):number{return used(n);}');
 const sliced=compileRegionGraph(file,{entries:['run'],inferJS:true,semanticAudit:true,referenceLoops:true});
 assert(sliced.hir.dependencies.jsInference.excludedImplicitAny>0);assert(sliced.hir.dependencies.jsInference.excludedDeadBooleanArithmetic>0);checks++;assert(!sliced.hir.functions.some(f=>f.name.endsWith('_unused')));checks+=2;
 const slicedBin=linkRegionGraph(sliced,path.join(dir,'sliced'),{entry:'run'});
 for(const n of [0,1,4,7,0.5,-3]){let s=0;for(let i=0;i<n;i++)s+=i;assert.equal(Number(run(slicedBin,[n])),s);checks++;}
 write('slice.js','export function used(x){var v;return v+x;}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],inferJS:true,semanticAudit:true}));checks++;
 write('slice.js','export function unused(x){return x+missing;} export function used(x){return x;}');assert.throws(()=>extractHIR(file,{entries:['run'],inferJS:true}),/TS2304/);checks++;
 write('slice.js','export function unused(x){return x;} export function used(x){return x;} console.log("effect");');assert.throws(()=>extractHIR(file,{entries:['run'],inferJS:true}),/only plain/);checks++;
 // Dense arrays are local fixed shapes, with checked indexed reads and
 // identity-preserving nested reference elements. No holes or resizing.
 const denseCases=[
 'function sum(a:number[][]):number{let s=0;for(let i=0;i<a.length;i++)s+=a[i][0]+a[i][1];return s;}export function run(n:number):number{const a=[[n,1],[n+2,3]];return sum(a);}',
 'function select(a:number[][],i:number):number[]{return a[i];}export function run(n:number):number{const a=[[n,1],[n+2,3]];const b=select(a,n>0?1:0);return b===a[0]?b[0]:b[1];}',
 'export function run(n:number):number{const a=[n,3,4];return a.length+Math.hypot(a[1],a[2]);}'
 ];
 for(const [i,s] of denseCases.entries()){
  fs.writeFileSync(file,s);
  const oracle=(await import('data:text/javascript;base64,'+Buffer.from((await import('../src/compiler.mjs')).ts.transpileModule(s,{compilerOptions:{module:99,target:9}}).outputText).toString('base64'))).run;
  const a=compileRegionGraph(file,{entries:['run'],denseArrays:true,referenceLoops:true,semanticAudit:true}),exe=linkRegionGraph(a,path.join(dir,'dense'+i),{entry:'run'}),san=exe+'-san';
  run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',exe+'.c','-lm','-o',san]);
  for(const n of [0,1,7,-3,0.5])for(const bin of [exe,san]){assert.equal(Number(run(bin,[n])),oracle(n));checks++;}
 }
 fs.writeFileSync(file,'export function run(n:number):number{const a=[1,2];return a[n];}');
 const bound=linkRegionGraph(compileRegionGraph(file,{entries:['run'],denseArrays:true}),path.join(dir,'dense-bounds'),{entry:'run'});
 for(const n of [-1,2,0.5,NaN,Infinity]){assert.notEqual(spawnSync(bound,[String(n)],{encoding:'utf8'}).status,0);checks++;}
 fs.writeFileSync(file,'export function run(n:number):number{const a=[1,2];a[0]=n;return a[0];}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],denseArrays:true}));checks++;
 // Closed project source, ordered pure initialization and dead declarations.
 const projectRoot=path.join(dir,'project'),pkg=path.join(projectRoot,'pkg');
 fs.mkdirSync(pkg,{recursive:true});
 const ambient=path.join(projectRoot,'node_modules','fixture-ambient');fs.mkdirSync(ambient,{recursive:true});fs.writeFileSync(path.join(ambient,'index.d.ts'),'declare type AmbientN=number;');
 const pf=path.join(projectRoot,'run.ts'),pc=path.join(projectRoot,'tsconfig.json');
 fs.writeFileSync(pc,JSON.stringify({compilerOptions:{module:'ESNext',moduleResolution:'Bundler',baseUrl:'.',types:['fixture-ambient'],paths:{'@fixture/pkg':['pkg/index.ts']}},include:['**/*.ts']}));
 fs.writeFileSync(path.join(pkg,'leaf.ts'),'export const factor=2 as const; export const inert={keys:["x",1]}; export const set=new Set(["x","y"]); export function* gen(){yield 1;} export const generic=<T>(x:T):T=>x; export class Dead{private a=[1]; m(){return this.a;}} export type N=number;');
 fs.writeFileSync(path.join(pkg,'index.ts'),'export * from "./leaf";');
 fs.writeFileSync(pf,'import {factor,type N} from "@fixture/pkg"; const scale=factor*3+1; export function run(n:AmbientN):N{return n*scale;}');
 const project={entries:['run'],projectRoot,projectConfig:pc,semanticAudit:true};
 const pcir=compileIR(pf,project),pgraph=compileRegionGraph(pf,project);
 assert.equal(pcir.hir.dependencies.project.initializationOrder.length,3);assert(pcir.hir.dependencies.project.discardedStaticValues>=2);checks+=2;
 for(const [i,exe] of [linkIR(pcir,path.join(dir,'project-cir'),{entry:'run'}),linkRegionGraph(pgraph,path.join(dir,'project-graph'),{entry:'run'})].entries())for(const n of [0,1,-4,0.5]){assert.equal(Number(run(exe,[n])),7*n);checks++;}
 for(const source of [
 'import {inert} from "@fixture/pkg";export function run(n:number):number{return inert.keys.length+n;}',
 'import {generic} from "@fixture/pkg";export function run(n:number):number{return generic(n);}',
 'import {Dead} from "@fixture/pkg";export function run(n:number):number{const d=new Dead();return d.m().length+n;}',
 'const x=Date.now();export function run(n:number):number{return n;}',
 'const a=b+1;const b=2;export function run(n:number):number{return n+a;}'
 ]){fs.writeFileSync(pf,source);assert.throws(()=>compileIR(pf,project));checks++;}
 fs.writeFileSync(pf,'import {factor} from "@fixture/pkg";export function run(n:number):number{return factor*n;}');
 fs.writeFileSync(path.join(pkg,'leaf.ts'),'import {run} from "../run";export const factor=2;');
 assert.throws(()=>compileIR(pf,project),/cyclic runtime/);checks++;
 fs.writeFileSync(path.join(pkg,'leaf.ts'),'export const factor=2; console.log("effect");');
 assert.throws(()=>compileIR(pf,project),/only plain/);checks++;
 // Untrusted HIR, checked independently of backend type/definite-init code.
 const zero={op:'num',bits:'0000000000000000'},var1={op:'var',id:1},assign={op:'assign',id:1,value:zero},ret={op:'return',value:var1},decl={op:'declare',id:1},flag={op:'var',id:0};
 const unit=body=>({version:1,functions:[{name:'f',exported:true,params:[{id:0,kind:'bool'}],ret:'num',body}]});
 const badInit=[
  [decl,ret],
  [decl,{op:'if',cond:flag,yes:[assign],no:[]},ret],
  [decl,{op:'while',cond:flag,body:[assign]},ret],
  [decl,{op:'assign',id:1,value:var1},ret],
  [decl,{op:'while',cond:flag,body:[{op:'if',cond:flag,yes:[{op:'continue'}],no:[]},assign]},ret],
  [{op:'let',id:1,mutable:false,value:zero},assign,ret],
  [{op:'while',cond:flag,body:[decl,{op:'if',cond:flag,yes:[assign],no:[]},ret]},{op:'return',value:zero}]
 ];
 for(const b of badInit){assert.throws(()=>analyzeSemanticHIR(unit(b)),/uninitialized|immutable/);checks++;}
 for(const b of [[decl,{op:'if',cond:flag,yes:[assign],no:[assign]},ret],[decl,{op:'if',cond:flag,yes:[assign],no:[{op:'return',value:zero}]},ret],[decl,assign,{op:'while',cond:flag,body:[assign,{op:'continue'}]},ret]]){
  const a=analyzeSemanticHIR(unit(b));assert(!a.functions[0].initialization.normalFallthrough);checks++;
 }
 console.log('G18_SEMANTIC '+JSON.stringify({checks,negative:malformed.length+31,projectModules:true,denseArrays:true,jsInference:true,closedSlice:true,hoistedVar:true,definiteInitialization:true,checkedModuleResolution:true,cir:true,graph:true,cli:true,recursiveEffects:true,scope:'statement CFG and may-effects, not a memory certificate'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
