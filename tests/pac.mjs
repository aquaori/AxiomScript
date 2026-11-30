import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileIR} from '../src/axs.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-pac-'));
try{
  const source=path.join(dir,'source.ts'),cache=path.join(dir,'cache.json');
  fs.copyFileSync(path.join(root,'examples/graph.ts'),source);
  const a=compileIR(source,{cache});
  const b=compileIR(source,{cache});
  assert.deepEqual(a.cir,b.cir);assert.equal(a.llvm,b.llvm);
  assert(a.pac.misses>0);assert(b.pac.hits>0);assert.equal(b.pac.misses,0);assert(b.pac.query_hits>0);assert(b.pac.queries>0);
  fs.writeFileSync(source,fs.readFileSync(source,'utf8').replace('alias.x = x + 3','alias.x = x + 4'));
  const c=compileIR(source,{cache});
  assert.notEqual(c.llvm,b.llvm);assert(c.pac.hits>0);assert.equal(c.pac.misses,0);
  const d=JSON.parse(fs.readFileSync(cache,'utf8'));
  assert(d.queries.length>0);const invalid=structuredClone(d);invalid.queries[0].entry=999999;
  fs.writeFileSync(cache,JSON.stringify(invalid));assert.throws(()=>compileIR(source,{cache}),/query dependency/);
  const e=d.entries.find(e=>e.proof.witness.length>0);assert(e);e.proof.witness=[];
  fs.writeFileSync(cache,JSON.stringify(d));assert.throws(()=>compileIR(source,{cache}),/witness/);
  console.log(JSON.stringify({cold:a.pac,warm:b.pac,scalarEdit:c.pac,forgedWitnessRejected:true},null,2));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
