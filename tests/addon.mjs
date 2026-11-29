import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR} from '../src/axs.mjs';
import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-addon-'));
try{
  const result=compileIR('examples/loops.ts');
  const mod=createRequire(import.meta.url)(linkAddon(result,path.join(dir,'test.node')));
  assert.equal(mod.cyclicLoop(25),350);assert.equal(mod.sumSquares(10),285);
  assert.equal(mod.factorial(5),120);assert.equal(mod.invert(true),false);assert(Object.is(mod.negativeZero(),-0));
  assert.throws(()=>mod.cyclicLoop('25'),TypeError);assert.throws(()=>mod.invert(1),TypeError);assert.throws(()=>mod.cyclicLoop(1,2),TypeError);
  console.log('Node-API addon: 5 results and 3 ABI rejections passed');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
