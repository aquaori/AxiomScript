// Differential test for actual native collection implementation. Fixed
// seeds and mixed finite/nonfinite domains; no performance-based selection.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph,compileGraphHIR} from '../src/region-graph.mjs';import {extractHIR} from '../src/frontend.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-map-diff-'));let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),number=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 for(const seed of [17,73,191,809]){
  const source='export function run(n:number,k:number):number{const m=new Map<number,number>();const s=new Set<number>();let x='+seed+';let total=0;for(let i=0;i<n;i++){x=((x*1664525+1013904223)>>>0);const key=x%97-48+k;const op=x%11;if(op<4){m.set(key,i);s.add(key);}else if(op<7){total+=m.delete(key)?1:0;total+=s.delete(key)?2:0;}else if(op===10){m.clear();s.clear();}else{total+=(m.get(key)??-7);total+=s.has(key)?3:0;}total+=m.size+s.size;}return total;}';
  const file=path.join(dir,'source-'+seed+'.ts');fs.writeFileSync(file,source);
  const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run,r=compileRegionGraph(file,{entries:['run'],dynamicMaps:true}),bin=linkRegionGraph(r,path.join(dir,'map-'+seed),{entry:'run'}),san=bin+'-san';
  run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,97,1024,10000])for(const k of [-0,-17,0.5,NaN,Infinity,-Infinity])for(const b of [bin,san]){assert(Object.is(number(run(b,[n,k])),ref(n,k)),seed+' '+n+' '+arg(k));checks++;}
  const hir=extractHIR(file,{entries:['run'],graphNumeric:true,dynamicMaps:true}),bad=structuredClone(hir);let changed=false;function corrupt(x){if(!x||typeof x!=='object')return;if(!changed&&x.op==='map_set'){x.id=99999999;changed=true;}for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(corrupt):corrupt(v);}corrupt(bad);assert(changed);assert.throws(()=>compileGraphHIR(bad),/scope/);
 }
 console.log('G12_RANDOM '+JSON.stringify({checks,seeds:4,asanUbsan:true,forgedMapIds:4}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
