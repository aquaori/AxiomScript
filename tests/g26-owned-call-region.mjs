import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import ts from 'typescript';
import {compileReadOnlyGraph,linkReadOnlyGraph,emitReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {encodeReadOnlySnapshot,decodeRegionResult} from '../src/readonly-graph-abi.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-region-'));
try{
 const file=path.join(dir,'source.ts');
 const source='type R={s:string,n:number,next?:R};\n'+
 'export function run(a:R[],keys:number[],copy=true){const map=new Map<number,R>();for(let i=0;i<a.length;i++)map.set(keys[i]!,a[i]!);const set=new Set(keys);const order:number[]=[];for(const k of keys){if(set.has(k)){order.push(k);set.delete(k);}}const values=order.map(k=>{const r=map.get(k);if(!r)throw new Error("missing");return copy?structuredClone(r):r;});return {values,order,count:map.size};}\n'+
 'export function extrema(a:number[]){return [Math.min(...a),Math.max(...a)];}\n'+
 'export function clone(a:R){return structuredClone(a);}\n'+
 'export function local(a:R[]){const b=a.map(x=>({...x,n:Math.trunc(x.n)})).filter(x=>x.n>=0).sort((x,y)=>x.n-y.n);const p=b[0];if(p)p.n=42;return b;}\n'+
 'export function borrowed(a:R){a.n=42;return a;}';
 fs.writeFileSync(file,source);
 const js=path.join(dir,'source.mjs');fs.writeFileSync(js,ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
 const oracle=await import(pathToFileURL(js)),r=compileReadOnlyGraph(file,{entries:['run','extrema','clone','local','borrowed'],owned:true});
 let checks=0;
 const x={s:'\ud800',n:NaN};x.next=x;const y={s:'\ud801',n:-0,next:x};
 const inputs=[[x,y,x],[NaN,-0,0]];
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const p=linkReadOnlyGraph(r,path.join(dir,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
  const m=await import(pathToFileURL(p+'.mjs'));
  for(const copy of [true,false,undefined]){
   const a=m.run(...inputs,copy),b=oracle.run(...inputs,copy);assert.deepEqual(a,b);
   for(let i=0;i<a.values.length;i++){
    const match=b.values[i]===x||b.values[i]===y;
    assert.equal(a.values[i]===x||a.values[i]===y,match);
    assert.equal(a.values[i].next===a.values[i],b.values[i].next===b.values[i]);checks+=2;
   }checks++;
  }
  for(const a of [[],[0,-0],[Infinity,-Infinity],[NaN,1],[1,2,3]]){const v=m.extrema(a),w=oracle.extrema(a);assert(v.every((n,i)=>Object.is(n,w[i])));checks++;}
  const list=[{s:'b',n:2.7},{s:'a',n:1.1},{s:'c',n:2.8},{s:'d',n:-1}];assert.deepEqual(m.local(list),oracle.local(list));assert.equal(list[1].n,1.1);assert.throws(()=>m.borrowed(list[0]),/AXS call region/);assert.equal(list[0].n,2.7);checks+=4;
  const c=m.clone(y);assert.deepEqual(c,y);assert.notEqual(c,y);assert.notEqual(c.next,x);assert.equal(c.next.next,c.next);checks+=4;
  assert.throws(()=>m.clone(Object.defineProperty({s:'a',n:1},'secret',{value:2})),/nonenumerable/);checks++;
 }
 const mutators=[
  h=>h.functions[0].body.unshift({op:'mut',id:h.functions[0].params[0],mode:'push',args:[{op:'null'}]}),
  h=>h.functions[0].body.unshift({op:'let',id:100000,mutable:false,value:{op:'var',id:h.functions[0].params[0]}},{op:'mut',id:100000,mode:'push',args:[{op:'null'}]}),
  h=>h.functions[0].body.unshift({op:'let',id:100000,mutable:true,value:{op:'array',items:[]}},{op:'set',id:100000,value:{op:'var',id:h.functions[0].params[0]}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'record',fields:[{key:'x',value:{op:'null'}},{key:'x',value:{op:'null'}}]}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'map_array',array:{op:'var',id:h.functions[0].params[0]},param:100000,body:[]}}),
  h=>h.functions[0].body.unshift({op:'return',value:{op:'sort_array',array:{op:'array',items:[]},left:100000,right:100001,value:{op:'var',id:h.functions[0].params[0]}}})
 ];
 for(const mutate of mutators){const h=structuredClone(r.hir);mutate(h);assert.throws(()=>verifyReadOnlyHIR(h));checks++;}
 for(const bad of ['export function f(a:number[]){a.push(1);return a;}','export function f(a:{map:(f:(n:number)=>number)=>number[]}){return a.map(n=>n+1);}','export function f(a:number[]){const b=a;b.push(1);return b;}']){
  fs.writeFileSync(file,bad);assert.throws(()=>compileReadOnlyGraph(file,{entries:['f'],owned:true}));checks++;
 }
 for(const bad of [Buffer.from([7,1,0,0,0]),Buffer.from([8,0,0,0,0]),Buffer.from([3,2]),Buffer.from([5,0,0,0,0,1,0,0,0])]){assert.throws(()=>decodeRegionResult(bad,[]));checks++;}
 const bytes=encodeReadOnlySnapshot([x]),which=r.exports.findIndex(x=>x.name==='clone');
 const c=path.join(dir,'fuzz.c'),bin=path.join(dir,'fuzz');
 fs.writeFileSync(c,emitReadOnlyGraph(r.hir).c+'\n#include <assert.h>\n#include <string.h>\n#include <stdlib.h>\nstatic unsigned char seed[]={'+[...bytes].join(',')+'};\nint main(void){unsigned char b[sizeof(seed)];unsigned char *a=malloc(REGION_BYTES),*r=malloc(RESULT_BYTES);assert(a&&r);uint32_t n=0;for(int j=0;j<1000;j++)assert(axs_region_eval(seed,sizeof(seed),'+which+',a,r,&n)==0&&n>0);for(size_t i=0;i<sizeof(seed);i++)for(unsigned v=0;v<256;v+=31){memcpy(b,seed,sizeof(seed));b[i]=(unsigned char)v;(void)axs_region_eval(b,sizeof(seed),'+which+',a,r,&n);}free(a);free(r);return 0;}\n');
 const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all',c,'-o',bin],{encoding:'utf8'});assert.equal(cc.status,0,cc.stderr);
 const fuzz=spawnSync(bin,[],{encoding:'utf8',timeout:30000});assert.equal(fuzz.status,0,fuzz.stderr);
 console.log(JSON.stringify({checks,sanitizer:'ASan/UBSan/LSan passed',proof:r.proof}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
