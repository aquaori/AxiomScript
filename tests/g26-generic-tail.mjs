import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g26-generic-tail-'));
const file=path.join(dir,'source.ts');
const source=`
export let EPS = 1e-6;
export const search = <T>(
  fn: (x:number)=>T,
  error: (a:T,b:T)=>number,
  q:T,
  res=8,
  iter=3,
  start=0,
  end=1,
  eps=EPS
): number => {
  if(iter<=0) return (start+end)/2;
  const delta=(end-start)/res;
  let minT=start;
  let minE=Infinity;
  for(let i=0;i<=res;i++){
    const t=start+i*delta;
    const e=error(q,fn(t));
    if(e<minE){
      if(e<=eps) return t;
      minE=e;
      minT=t;
    }
  }
  return search(fn,error,q,res,iter-1,Math.max(minT-delta,0),Math.min(minT+delta,1));
};
export function run(n:number):number {
  let sum=0;
  for(let i=0;i<n;i++) sum+=search((x:number)=>x*x,(a:number,b:number)=>Math.abs(a-b),(i%97)/97,8,3);
  return sum;
}
`;
function search(fn,error,q,res=8,iter=3,start=0,end=1,eps=1e-6){
  if(iter<=0)return(start+end)/2;
  const delta=(end-start)/res;
  let minT=start,minE=Infinity;
  for(let i=0;i<=res;i++){
    const t=start+i*delta,e=error(q,fn(t));
    if(e<minE){if(e<=eps)return t;minE=e;minT=t;}
  }
  return search(fn,error,q,res,iter-1,Math.max(minT-delta,0),Math.min(minT+delta,1),eps);
}
function oracle(n){let sum=0;for(let i=0;i<n;i++)sum+=search(x=>x*x,(a,b)=>Math.abs(a-b),(i%97)/97,8,3);return sum;}
const opts={entries:['run'],denseArrays:true,referenceLoops:true,semanticAudit:true};
let checks=0;
try{
  fs.writeFileSync(file,source);
  const graph=compileRegionGraph(file,opts);
  const generic=graph.functions.find(f=>f.name.startsWith('__axs_closed_')&&!f.name.includes('arrow'));
  assert(generic);assert.deepEqual(generic.params,['num','num','num','num','num','num']);assert.equal(generic.ret,'num');checks+=3;
  assert(graph.semantic.functions.some(f=>f.name==='run'));checks++;
  const native=linkRegionGraph(graph,path.join(dir,'native'),{entry:'run',opt:'3'});
  const inputs=[0,1,2,5,17,64];
  for(const n of inputs){
    const p=spawnSync(native,[String(n)],{encoding:'utf8'});
    assert.equal(p.status,0,p.stderr);assert(Object.is(Number(p.stdout.trim()),oracle(n)));checks+=2;
  }
  for(const opt of ['0','3']){
    const out=linkRegionGraph(graph,path.join(dir,'w'+opt+'.wasm'),{entry:'run',target:'wasm',opt});
    const sdk=await import(pathToFileURL(out+'.mjs').href);
    const raw=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(out))).exports;
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);checks++;
    for(const n of inputs){
      const expected=oracle(n);
      assert(Object.is(sdk.run(n),expected));assert(Object.is(raw.run(n),expected));assert.equal(raw.__axs_graph_status(),0);checks+=3;
    }
  }

  const mutable=path.join(dir,'mutable.ts');
  fs.writeFileSync(mutable,`export let EPS=1e-6; export function bump(){EPS=1;} export function run(n:number):number{return n+EPS;}`);
  assert.throws(()=>compileRegionGraph(mutable,{entries:['run'],denseArrays:true}),/unsupported project state/);checks++;

  const nonTail=path.join(dir,'non-tail.ts');
  fs.writeFileSync(nonTail,`function rec(n:number):number{if(n<=0)return 0;return 1+rec(n-1);} export function run(n:number):number{return rec(n);}`);
  assert.throws(()=>compileRegionGraph(nonTail,{entries:['run'],denseArrays:true}),/recursive or unresolved graph scalar call/);checks++;

  const objectGeneric=path.join(dir,'object-generic.ts');
  fs.writeFileSync(objectGeneric,`export function pick<T>(fn:(x:number)=>T,q:T):number{fn(1);return 1;} export function run(n:number):number{return pick((x:number)=>({x}),{x:n});}`);
  assert.throws(()=>compileRegionGraph(objectGeneric,{entries:['run'],denseArrays:true}),/callback identity or environment not proven|generic callback specialization requires a concrete scalar value kind/);checks++;

  console.log('G26_GENERIC_TAIL '+JSON.stringify({checks,native:true,wasm:['O0','O3'],features:['closed generic scalar specialization','unique direct tail recursion lowering','read-only top-level let proof'],independentSemanticVerifier:true,negative:3}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
