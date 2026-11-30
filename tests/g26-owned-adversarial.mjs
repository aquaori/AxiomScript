import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {createRequire} from "node:module";import {pathToFileURL} from "node:url";
import {compileOwnedClass} from "../src/native-owned-class.mjs";
import {lowerOwnedHIR,verifyOwnedHIR} from "../src/owned-hir.mjs";

const source=`export class SemanticsProbe{
 private nums:number[]=[];private smap=new Map<string,number>();private nmap=new Map<number,number>();private u=new Uint32Array(4);
 push(x:number){this.nums.push(x);} includes(x:number){return this.nums.includes(x);} index(x:number){return this.nums.indexOf(x);}
 setS(k:string,v:number){this.smap.set(k,v);} getS(k:string){return this.smap.get(k)??-1;}
 setN(k:number,v:number){this.nmap.set(k,v);} getN(k:number){return this.nmap.get(k)??-1;}
 write(i:number,v:number){this.u[i]=v;} read(i:number){return this.u[i];}
 call(cb:(n:number)=>{x:number}){return cb(1).x;}
 clear(){this.nums.length=0;this.smap.clear();this.nmap.clear();this.u.fill(0);}
}`;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"axs-owned-adv-")),req=createRequire(import.meta.url);
try{
 const file=path.join(dir,"probe.ts"),out=path.join(dir,"probe.node");fs.writeFileSync(file,source);
 const lowered=lowerOwnedHIR(file,{className:"SemanticsProbe",methods:["push","includes","index","setS","getS","setN","getN","write","read","call","clear"]});
 const proof=verifyOwnedHIR(lowered.hir);
 assert(proof.resetMethods.has("clear"));assert.equal(proof.callbacks,1);
 const poisoned=structuredClone(lowered.hir);poisoned.sites[0].region="bogus";assert.throws(()=>verifyOwnedHIR(poisoned),/allocation site/);
 const callbackPoison=structuredClone(lowered.hir);callbackPoison.callbacks[0].sync=false;assert.throws(()=>verifyOwnedHIR(callbackPoison),/callback effect/);
 const badFile=path.join(dir,"callback-escape.ts");fs.writeFileSync(badFile,"export class BadOwner{private a:any[]=[];leak(cb:(n:number)=>{x:number}){const alias=cb;this.a.push(alias);}}");
 const bad=lowerOwnedHIR(badFile,{className:"BadOwner",methods:["leak"]});assert(bad.hir.callbackEscapes.length>0);assert.throws(()=>verifyOwnedHIR(bad.hir),/callback escape forbidden/);
 compileOwnedClass(file,{className:"SemanticsProbe",methods:["push","includes","index","setS","getS","setN","getN","write","read","call","clear"],out,opt:"0"});
 const raw=req(out),{SemanticsProbe}=await import(pathToFileURL(out+".mjs").href);
 const h=raw.__axs_owned_create(),base=raw.__axs_owned_debug_counts(h);assert.equal(base[1],0);assert.equal(base[2],false);
 raw.__axs_owned_call_push(h,NaN);assert.equal(raw.__axs_owned_call_includes(h,NaN),true);assert.equal(raw.__axs_owned_call_index(h,NaN),-1);
 raw.__axs_owned_call_setN(h,NaN,11);assert.equal(raw.__axs_owned_call_getN(h,Number.NaN),11);
 raw.__axs_owned_call_setN(h,-0,12);assert.equal(raw.__axs_owned_call_getN(h,+0),12);
 const lone="x\ud800y",replacement="x\ufffdy";raw.__axs_owned_call_setS(h,lone,21);raw.__axs_owned_call_setS(h,replacement,22);assert.equal(raw.__axs_owned_call_getS(h,lone),21);assert.equal(raw.__axs_owned_call_getS(h,replacement),22);
 raw.__axs_owned_call_write(h,0,-1);raw.__axs_owned_call_write(h,1,4294967297);raw.__axs_owned_call_write(h,2,NaN);raw.__axs_owned_call_write(h,3,Infinity);
 assert.deepEqual([0,1,2,3].map(i=>raw.__axs_owned_call_read(h,i)),[4294967295,1,0,0]);
 for(const bad of [NaN,Infinity,-1,1.5,1e100])assert.throws(()=>raw.__axs_owned_call_write(h,bad,1),/index/);
 assert.equal(raw.__axs_owned_debug_counts(h)[1],0);
 assert.throws(()=>raw.__axs_owned_call_read({},0),/foreign owned handle/);
 assert.throws(()=>raw.__axs_owned_call_read(h),/method arity/);
 assert.throws(()=>raw.__axs_owned_create(1),/constructor arity/);
 assert.throws(()=>raw.__axs_owned_debug_counts(h,1),/debug arity/);
 raw.__axs_owned_call_clear(h);const after=raw.__axs_owned_debug_counts(h);assert.equal(after[0],base[0]);assert.equal(after[1],0);
 raw.__axs_owned_dispose(h);assert.throws(()=>raw.__axs_owned_call_read(h,0),/disposed/);

 const x=new SemanticsProbe();x.write(0,7);
 assert.equal(x.call(()=>{assert.throws(()=>x.read(0),/reentrant call/);return {x:9};}),9);assert.equal(x.read(0),7);
 assert.equal(x.call(()=>{assert.throws(()=>x.dispose(),/reentrant dispose/);return {x:10};}),10);assert.equal(x.read(0),7);
 assert.throws(()=>x.call(()=>{throw new Error("cb-boom")}),/cb-boom/);assert.equal(x.read(0),7);
 x.dispose();
 console.log("G26_OWNED_ADVERSARIAL "+JSON.stringify({hir:true,sameValueZero:true,utf16:true,toUint32:true,indexChecks:true,reentrancy:true,malformedAbi:true,scratchReset:true,ownerReset:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
