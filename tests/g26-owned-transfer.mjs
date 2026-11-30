import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileOwnedClass,compileOwnedClassWasm} from "../src/native-owned-class.mjs";
import {lowerOwnedHIR,verifyOwnedHIR} from "../src/owned-hir.mjs";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"axs-transfer-"));
const file=path.join(dir,"probe.ts");
fs.writeFileSync(file,`export class TransferProbe {
 private rows:number[][]=[]; private seen=new Uint32Array(4);
 put(){const x:number[]=[];this.rows.push(x);x.push(7);this.rows[1]=x;x.push(8);return this.rows[0]===this.rows[1];}
 read(){return this.rows.flatMap(x=>x);}
 grow(){this.seen=new Uint32Array(8);}
 capacity(){return this.seen.length;}
 clear(){this.rows.length=0;this.seen.fill(0);}
 conditional(flag:boolean){if(flag)this.rows.length=0;this.seen.fill(0);}
 early(flag:boolean){if(flag)return;this.rows.length=0;this.seen.fill(0);}
 after(){this.rows.length=0;this.seen.fill(0);this.rows.push([9]);}
}`);
const methods=["put","read","grow","capacity","clear","conditional","early","after"],className="TransferProbe";
try {
 const {hir}=lowerOwnedHIR(file,{className,methods});
 const proof=verifyOwnedHIR(hir);assert.deepEqual([...proof.resetMethods],["clear"]);
 const poisoned=structuredClone(hir);poisoned.functions.find(f=>f.name==="clear").resets.push({field:"rows",kind:"truncate"});assert(!verifyOwnedHIR(poisoned).resetMethods.has("clear"));
 for(const target of ["native","wasm"]){
  const out=path.join(dir,target==="native"?"test.node":"test.wasm");
  if(target==="native")compileOwnedClass(file,{className,methods,out,opt:"3"});
  else compileOwnedClassWasm(file,{className,methods,out,opt:"3",sysroot:process.env.AXS_WASI_SYSROOT??path.resolve("build/g26/spatial-worker/build/wasm-sysroot/usr")});
  const {TransferProbe}=await import(pathToFileURL(out+".mjs").href),x=new TransferProbe();
  assert.equal(x.put(),true);assert.deepEqual(x.read(),[7,8,7,8]);x.grow();assert.equal(x.capacity(),8);
  x.conditional(false);assert.deepEqual(x.read(),[7,8,7,8]);x.early(true);assert.deepEqual(x.read(),[7,8,7,8]);
  x.after();assert.deepEqual(x.read(),[9]);x.clear();assert.deepEqual(x.read(),[]);assert.equal(x.capacity(),8);x.dispose();
 }
 console.log("G26_OWNED_TRANSFER identity, direct persistent index, conditional/early/post-reset rejection, typed length preserved");
}finally{fs.rmSync(dir,{recursive:true,force:true});}
