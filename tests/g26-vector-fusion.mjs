import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';
import {compileGraphHIR,compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-fold-')),file=path.join(dir,'f.ts');
const cases=[
 ['const a:number[]=[];for(let i=0;i<n;i++)a.push(i%5);return a.reduce((x,y)=>x+y,0);',true,false],
 ['const a=[n,3,-2];a.push(7);return a.reduce((x,y)=>x-y*2,1);',true,true],
 ['const a=[n,0/0,-0,1/0];return a.reduce((x,y)=>x*y,0);',true,true],
 ['const a=[n,1,2];a.push(3);return a.reduce((x,y)=>x-y,0);',true,true],
 ['const a:number[]=[];for(let i=0;i<n;i++){if(i%2===0){a.push(i);continue;}a.push(-i);if(i>100)break;}return a.reduce((x,y)=>x*2-y,0);',true,false],
 ['const a=[n,1];a.push(4);return a.reduce((x,y)=>x===0?y:x/y,0);',true,true],
 ['const a=[n,0,2];return a.reduce((x,y)=>!x?y:(x<y?x:y),0);',true,true],
 ['const a=[n,1,2];return a.reduce((x,y)=>(x<<1)^y,0);',true,true],
 ['const a=[n,1,2];return a.reduce((x,y)=>(x+y)%3,0);',true,true],
 ['const a=[n,1,2];const z=a.length;return a.reduce((x,y)=>x+y,0)+z;',false,true],
 ['const a=[n,1,2];a.pop();return a.reduce((x,y)=>x+y,0);',false,true],
 ['const a=[n,1,2];return a.reduce((x,y)=>x+y,n);',false,true],
 ['const a=[n,1,2];if(n>0)return 0;return a.reduce((x,y)=>x+y,0);',false,true],
];
let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),decode=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function native(bin,n){const r=spawnSync(bin,[arg(n)],{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr);return decode(r.stdout.trim());}
try{
 for(const [i,[body,fold,extreme]] of cases.entries()){
  const src='export function run(n:number):number{'+body+'}';
  fs.writeFileSync(file,src);
  const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const {run:ref}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
  const opts={entries:['run'],nativeVectors:true,semanticAudit:true,integerStorage:true,guardedIntegers:true};
  const r=compileRegionGraph(file,opts),baseline=compileRegionGraph(file,{...opts,vectorFusion:false});
  const proofs=r.functions.find(x=>x.name==='run').appendFoldProofs;
  assert.equal(proofs.length,fold?1:0,'fold eligibility case '+i);checks++;
  const a=linkRegionGraph(r,path.join(dir,'a'+i),{entry:'run'}),b=linkRegionGraph(baseline,path.join(dir,'b'+i),{entry:'run'});
  const wasm0=linkRegionGraph(r,path.join(dir,'w0-'+i+'.wasm'),{entry:'run',target:'wasm',opt:'0'}),wasm3=linkRegionGraph(r,path.join(dir,'w3-'+i+'.wasm'),{entry:'run',target:'wasm',opt:'3'});
  const w0=(await import(pathToFileURL(wasm0+'.mjs'))).run,w3=(await import(pathToFileURL(wasm3+'.mjs'))).run;
  const values=[0,-0,1,-1,7,64,1024,.5,-.5,NaN,...(extreme?[Infinity,-Infinity,Number.MAX_VALUE,-Number.MAX_VALUE,Number.MIN_VALUE,-Number.MIN_VALUE]:[])];
  for(const x of values){
   const y=ref(x);
   for(const got of [native(a,x),native(b,x),w0(x),w3(x)]){assert(Object.is(got,y),'case '+i+' input '+arg(x)+' expected '+arg(y)+' actual '+arg(got));checks++;}
  }
  if(i===0){
   const san=path.join(dir,'san'),p=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',a+'.c','-lm','-o',san],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);
   for(const n of [0,1,100000,NaN,-0]){assert(Object.is(native(san,n),ref(n)));checks++;}
   // Mutate real HIR. Invalid source bindings and reducer types must be
   // rejected even when the vector is a fusion candidate.
   const bad=[h=>h.functions[0].body[0].items.push({op:'bool',value:true}),h=>h.functions[0].body[0].id=99999,h=>{const f=h.functions.find(x=>x.name!=='run');f.body[0].value={op:'var',id:123456};}];
   for(const mutate of bad){const h=structuredClone(r.hir);mutate(h);assert.throws(()=>compileGraphHIR(h));checks++;}
  }
 }
 console.log('G26_VECTOR_FUSION '+JSON.stringify({checks,cases:cases.length,scope:'independently audited scalar replacement, native baseline and fused, wasm O0/O3, negative IR, ASan/UBSan'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
