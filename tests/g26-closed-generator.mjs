import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
import {verifyClosedGenerator,emitClosedGenerator} from '../src/closed-generator.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-generator-'));
const file=path.join(dir,'source.ts');
const opts={entries:['run'],dynamicMaps:true,nativeVectors:true,denseArrays:true,referenceLoops:true};
const source='function mark(a:boolean[],i:number):void{a[i]=true;}\nfunction* gen(n:number){if(n<0)return;const a:boolean[]=[];for(let i=0;i<n;i++){if(!a[i]){yield i;mark(a,i+2);}}}\nexport function run(n:number):number{let sum=0;for(let j=0;j<n;j++){for(const p of gen(j)){sum+=p;}}return sum;}';
const oracle=n=>{let sum=0;function* gen(n){if(n<0)return;const a=[];for(let i=0;i<n;i++){if(!a[i]){yield i;a[i+2]=true;}}}for(let j=0;j<n;j++)for(const p of gen(j))sum+=p;return sum;};
try{
 fs.writeFileSync(file,source);
 const r=compileRegionGraph(file,opts);assert.equal(r.backend,'closed-generator-c');
 let checks=0;
 for(const opt of ['0','3']){
  const b=linkRegionGraph(r,path.join(dir,'native'+opt),{entry:'run',opt});
  const w=linkRegionGraph(r,path.join(dir,'wasm'+opt+'.wasm'),{entry:'run',opt,target:'wasm'});
  const mod=new WebAssembly.Module(fs.readFileSync(w));assert.deepEqual(WebAssembly.Module.imports(mod),[]);const api=new WebAssembly.Instance(mod).exports;
  for(const n of [-1,0,1,2,3,4,7,19,37,101,257]){const x=spawnSync(b,[String(n)],{encoding:'utf8'});assert.equal(x.status,0,x.stderr);assert.equal(Number(x.stdout),oracle(n));assert.equal(api.run(n),oracle(n));assert.equal(api.__axs_graph_status(),0);checks+=3;}
 }
 for(const mutate of [
  h=>h.functions.find(f=>f.ret==='gen').body.unshift({op:'yield',value:{op:'var',id:99999}}),
  h=>h.functions.find(f=>f.ret==='gen').body.unshift({op:'return',value:{op:'num',bits:'0000000000000000'}}),
  h=>h.functions.find(f=>f.ret==='gen').exported=true,
  h=>h.functions.find(f=>f.ret==='gen').body.unshift({op:'owner',id:h.functions.find(f=>f.ret==='gen').params[0].id})
 ]){const h=structuredClone(r.hir);mutate(h);assert.throws(()=>verifyClosedGenerator(h));checks++;}
 const c=path.join(dir,'san.c'),bin=path.join(dir,'san');
 fs.writeFileSync(c,emitClosedGenerator(r.hir).c+'\n#include <assert.h>\nint main(void){for(int i=0;i<1000;i++){int s=0;double v=axs_graph_checked_run(&s,37);assert(!s&&v=='+oracle(37)+');}return 0;}\n');
 const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all',c,'-lm','-o',bin],{encoding:'utf8'});assert.equal(cc.status,0,cc.stderr);
 const san=spawnSync(bin,[],{encoding:'utf8',timeout:30000});assert.equal(san.status,0,san.stderr);
 console.log('G26_CLOSED_GENERATOR '+JSON.stringify({checks,proof:r.proof,sanitizer:'ASan/UBSan/LSan pass'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
