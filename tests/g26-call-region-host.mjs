import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {compileReadOnlyGraph,linkReadOnlyGraph,emitReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {encodeReadOnlySnapshot} from '../src/readonly-graph-abi.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-host-region-'));
try{
 const file=path.join(dir,'source.ts'),source='export function run(a:{x:number},n:number,convert:(x:number,y:number)=>{u:number,v:number}=(x,y)=>({u:x,v:y})){let sum=0;const sample=(i:number)=>{const t=convert(a.x,i);return t.u+t.v;};for(let i=0;i<n;i++)sum+=sample(i);return sum;}';
 fs.writeFileSync(file,source);
 const r=compileReadOnlyGraph(file,{entries:['run'],owned:true});let checks=0;
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=linkReadOnlyGraph(r,path.join(dir,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
  const m=await import(pathToFileURL(out+'.mjs'));const a={x:2};
  assert.equal(m.run(a,4),14);
  const calls=[];assert.equal(m.run(a,4,(x,y)=>{calls.push([x,y]);return {u:x*2,v:y*3};}),34);assert.deepEqual(calls,[[2,0],[2,1],[2,2],[2,3]]);checks+=3;
  assert.throws(()=>m.run(a,4,()=>({u:1,v:'invalid'})),/host record/);checks++;
  assert.throws(()=>m.run(a,4,()=>{a.x=3;return {u:1,v:2};}),/mutated borrowed/);a.x=2;checks++;
  assert.throws(()=>m.run(a,4,()=>{throw Error('original callback failure');}),/original callback failure/);checks++;
  const x={u:1,v:2};assert.throws(()=>m.run(a,4,()=>x),/identity or mutation/);checks++;
  assert.throws(()=>m.run(a,4,()=>({u:m.run(a,1),v:0})),/reentrant/);checks++;
  assert.equal(m.run(a,4),14);checks++;
 }
 const find=(v,pred)=>{if(!v||typeof v!=='object')return null;if(pred(v))return v;for(const x of Object.values(v)){const z=find(x,pred);if(z)return z;}return null;};
 for(const mutate of [
  h=>{find(h,x=>x.op==='host_inline').slot=99;},
  h=>{find(h,x=>x.op==='host_inline').id=99999;},
  h=>{const f=h.functions[0],x=find(h,x=>x.op==='host_inline');f.body.unshift({op:'return',value:structuredClone(x)});},
  h=>{h.functions[0].defaults[2].fields.push('u');}
 ]){const h=structuredClone(r.hir);mutate(h);assert.throws(()=>verifyReadOnlyHIR(h));checks++;}
 fs.writeFileSync(file,'export function run(n:number,cb:(x:number)=>{u:number}=x=>({u:x})){const v=cb(n);return v;}');
 assert.throws(()=>compileReadOnlyGraph(file,{entries:['run'],owned:true}),/host record|unbound lexical read/);checks++;
 const seed=encodeReadOnlySnapshot([{x:2},4,true]),c=path.join(dir,'san.c'),bin=path.join(dir,'san');
 fs.writeFileSync(c,emitReadOnlyGraph(r.hir).c+'\n#include <stdlib.h>\n#include <string.h>\n#include <assert.h>\nstatic int axs_region_host_invoke(void*h,uint32_t slot,uint32_t n,const double*a,uint32_t f,double*out){if(!h||slot!=2||n!=2||f!=2)return 0;out[0]=2*a[0];out[1]=3*a[1];return 1;}\nstatic unsigned char seed[]={'+[...seed].join(',')+'};\nint main(void){unsigned char *a=malloc(REGION_BYTES),*r=malloc(RESULT_BYTES);assert(a&&r);uint32_t n=0;int host=1;for(int i=0;i<1000;i++)assert(axs_region_eval(seed,sizeof(seed),0,a,r,&n,&host)==0&&n==9);for(size_t i=0;i<sizeof(seed);i++){unsigned char b[sizeof(seed)];for(unsigned v=0;v<256;v+=31){memcpy(b,seed,sizeof(seed));b[i]=(unsigned char)v;(void)axs_region_eval(b,sizeof(seed),0,a,r,&n,&host);}}free(a);free(r);return 0;}\n');
 const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all',c,'-lm','-o',bin],{encoding:'utf8'});assert.equal(cc.status,0,cc.stderr);
 const san=spawnSync(bin,[],{encoding:'utf8',timeout:30000});assert.equal(san.status,0,san.stderr);
 console.log('G26_CALL_REGION_HOST '+JSON.stringify({checks,sanitizer:'ASan/UBSan/LSan pass',proof:r.proof}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
