import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {repair} from '../src/repair.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-repair-test-'));
try{
  const file=path.join(dir,'src.ts'),out=path.join(dir,'candidate.ts');
  const src='export function f(n:number):number{return Math.sqrt(n);}';
  fs.writeFileSync(file,src);
  const provider=async ctx=>{assert.match(ctx.diagnostic,/supported/);return {version:1,source:'export function f(n:number):number{return n;}',explanation:'Deliberately different semantics to test disclosure.'};};
  const r=await repair(file,{out,provider});assert.equal(r.status,'candidate-compiles');assert.equal(r.semanticEquivalenceProved,false);assert.equal(fs.readFileSync(file,'utf8'),src);
  await assert.rejects(()=>repair(file,{out,provider}),/EEXIST/);
  await assert.rejects(()=>repair(file,{out:file,provider}),/EEXIST/);
  const bad=path.join(dir,'bad.ts');
  await assert.rejects(()=>repair(file,{out:bad,provider:async()=>({version:1,source:src,explanation:'still unsupported'})}));
  assert(!fs.existsSync(bad));console.log('repair: compile validation, no overwrite, explicit semantic limitation passed');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
