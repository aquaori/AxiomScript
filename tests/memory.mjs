import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {compileIR,linkIR} from '../src/axs.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-memory-'));
try{
  const source=path.resolve('examples/loops.ts');
  const rows=[];
  for(const target of ['native','wasm'])for(const memory of ['auto','scalar','stack',...(target==='native'?['heap']:[])]){
    const c=compileIR(source,{target,memory});
    const out=linkIR(c,path.join(dir,target+'-'+memory+(target==='wasm'?'.wasm':'')),{target,entry:'cyclicLoop'});
    let v;
    if(target==='native'){
      const p=spawnSync(out,['25'],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);v=Number(p.stdout);
    }else{const {instance}=await WebAssembly.instantiate(fs.readFileSync(out));v=instance.exports.cyclicLoop(25);}
    assert.equal(v,350);
    rows.push({target,memory,bytes:fs.statSync(out).size,frame:c.memory_plan.functions.find(f=>f.name==='cyclicLoop').frame_bytes,heapSites:c.memory_plan.functions.find(f=>f.name==='cyclicLoop').heap_sites});
  }
  const c=compileIR(source,{memory:'auto'});
  assert(!c.llvm.includes('declare ptr @malloc'));
  const p=path.join(dir,'plan.json');fs.writeFileSync(p,JSON.stringify(c.memory_plan));
  assert.equal(compileIR(source,{plan:p}).llvm,c.llvm);
  const bad=structuredClone(c.memory_plan);
  const o=Object.values(bad.functions.find(f=>f.name==='cyclicLoop').objects)[0];
  o.fields[0].offset=o.bytes;fs.writeFileSync(p,JSON.stringify(bad));
  assert.throws(()=>compileIR(source,{plan:p}),/field offset/);
  console.log(JSON.stringify({plans:rows,forgedLayoutRejected:true},null,2));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
