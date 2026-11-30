import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import ts from 'typescript';
import {compileReadOnlyGraph,linkReadOnlyGraph,emitReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {encodeReadOnlySnapshot} from '../src/readonly-graph-abi.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-ro-'));
try{
 const file=path.join(dir,'source.ts');
 const source='type R={x:number,s:string,next?:R,values:number[]};\n'+
 'function eq(a:R,b:R):boolean{return a===b||(a.x===b.x&&a.s===b.s&&a.next?.x===b.next?.x);}\n'+
 'export function same(a:R,b:R):boolean {if(!eq(a,b)||a.values.length!==b.values.length)return false;for(let i=0;i<a.values.length;i++){if(a.values[i]!==b.values[i])return false;}return true;}\n'+
 'export function sum(a:R):number{let s=a.next?.x??0;for(let i=0;i<a.values.length;i++)s+=a.values[i]!;return s;}\n'+
 'export function index(a:R,i:number):boolean{return a.values[i]===undefined;}\n'+
 'export function classify(a:R):number{switch(a.s){case "":return 0;case "hi":return 1;}return 2;}\n'+
 'export function invoke(a:R):boolean{return !!a.s;}';
 fs.writeFileSync(file,source);
 const js=path.join(dir,'source.mjs');fs.writeFileSync(js,ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
 const oracle=await import(pathToFileURL(js));
 const r=compileReadOnlyGraph(file,{entries:['same','sum','index','classify','invoke']});
 assert.equal(r.proof.functions,6);
 let checks=0;
 const fixtures=[{x:NaN,s:'\ud800',values:[1,2]},{x:-0,s:'',values:[-0,Infinity,-Infinity]},{x:2,s:'hi',values:[1,2],next:{x:4,s:'a',values:[]}},{x:0,s:'\ud801',values:[]}];
 fixtures[3].next=fixtures[3];
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=linkReadOnlyGraph(r,path.join(dir,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
  const actual=await import(pathToFileURL(out+'.mjs'));
  for(const a of fixtures){
   for(const b of [...fixtures,structuredClone(a)]){assert.equal(actual.same(a,b),oracle.same(a,b));checks++;}
   for(const f of ['sum','classify','invoke']){assert.ok(Object.is(actual[f](a),oracle[f](a)));checks++;}
   for(const i of [-Infinity,Infinity,NaN,-1,0,1,0.5,4294967296]){assert.equal(actual.index(a,i),oracle.index(a,i));checks++;}
  }
  for(const input of [new Proxy(fixtures[0],{}),{get x(){throw Error('getter invoked');}}, {x:1,s:'a',values:Array(1)}, new Date()]){assert.throws(()=>actual.same(input,input),/AXS read-only graph/);checks++;}
 }
 for(const mutate of [
  h=>h.functions[0].body.unshift({op:'set',id:999999,value:{op:'null'}}),
  h=>h.functions[0].body.unshift({op:'set_field',id:0}),
  h=>h.functions[0].body.unshift({op:'let',id:999999,mutable:false,value:{op:'var',id:999998}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'call',name:h.functions[0].name,args:h.functions[0].params.map(id=>({op:'var',id}))}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'get',object:{op:'null'},field:'constructor',optional:false}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'null',extra:true}}),
 ]){
  const h=structuredClone(r.hir);mutate(h);assert.throws(()=>verifyReadOnlyHIR(h),/AXS read-only graph/);checks++;
 }
 fs.writeFileSync(file,'export function bad(x:{n:number}):number{x.n=2;return x.n;}');
 assert.throws(()=>compileReadOnlyGraph(file,{entries:['bad']}));checks++;
 // Raw malformed snapshots: independently exercise the generated C with
 // ASan/UBSan, including truncation and forged node/offset/child fields.
 const bytes=encodeReadOnlySnapshot([fixtures[0],fixtures[0]]);
 const which=r.exports.findIndex(x=>x.name==='same');
 const c=path.join(dir,'fuzz.c'),bin=path.join(dir,'fuzz');
 fs.writeFileSync(c,emitReadOnlyGraph(r.hir).c+'\n#include <assert.h>\n#include <string.h>\nstatic unsigned char seed[]={'+[...bytes].join(',')+'};\nint main(void){unsigned char b[sizeof(seed)]; double out=0;assert(axs_ro_eval(seed,sizeof(seed),'+which+',&out)==0&&out==1);for(size_t n=0;n<sizeof(seed);n++)assert(axs_ro_eval(seed,n,'+which+',&out)!=0);for(size_t i=0;i<sizeof(seed);i++)for(unsigned x=0;x<256;x+=17){memcpy(b,seed,sizeof(seed));b[i]=(unsigned char)x;(void)axs_ro_eval(b,sizeof(seed),'+which+',&out);}return 0;}\n');
 const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all',c,'-o',bin],{encoding:'utf8'});assert.equal(cc.status,0,cc.stderr);
 const fuzz=spawnSync(bin,[],{encoding:'utf8',timeout:30000});assert.equal(fuzz.status,0,fuzz.stderr);
 console.log(JSON.stringify({checks,sanitizer:'ASan/UBSan malformed snapshot mutations passed',proof:r.proof}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
