import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedHIR,verifyOwnedHIR} from '../src/owned-hir.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-parent-features-'));
try{
 const file=path.join(dir,'p.ts');
 fs.writeFileSync(file,'export class P { private n=0; private a:number[]=[]; run(xs:number[]){const pre=++this.n;const post=this.n++;this.a.push(...xs);const key=`${xs.length}:${this.n}`;return [pre,post,this.n,...this.a,key];} fmt(x:number){return `${x}`;} bad(x:any){return `${x}`;} optional(o?:{xs:number[]}){return o?.xs.map(x=>x+1)??[];} }');
 const {hir}=lowerOwnedHIR(file,{className:'P',methods:['run']});
 assert.equal(hir.spreads.length,2);assert.equal(hir.spreads.find(x=>x.context==='call')?.kind,'array');
 verifyOwnedHIR(hir);
 const bad=structuredClone(hir);bad.spreads.find(x=>x.context==='call').context='array';assert.throws(()=>verifyOwnedHIR(bad),/spread source context|spread proof/);
 const untyped=path.join(dir,'untyped.ts');fs.writeFileSync(untyped,'export class U { private a:number[]=[]; run(x:any){this.a.push(...x);} optional(o?:{xs:number[]}){return o?.xs.map(x=>x+1)??[];} }');
 assert.throws(()=>lowerOwnedHIR(untyped,{className:'U',methods:['run']}),/unsupported typed call spread/);
 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=path.join(dir,target+'-'+opt+(target==='native'?'.node':'.wasm'));
  if(target==='native')compileOwnedClass(file,{className:'P',methods:['run','fmt','bad','optional'],out,opt});else compileOwnedClassWasm(file,{className:'P',methods:['run','fmt','bad','optional'],out,opt,sysroot});
  const {P}=await import(pathToFileURL(out+'.mjs').href+'?'+target+opt),p=new P();
  assert.deepEqual(p.run([4,5]),[1,1,2,4,5,'2:2']);
  for(const x of [0,-0,1,-1,1.25,1e-7,1e-6,1.23e-6,1e20,1e21,Number.MAX_SAFE_INTEGER,Number.MIN_VALUE,NaN,Infinity,-Infinity])assert.equal(p.fmt(x),`${x}`,target+' '+opt+' fmt '+String(x));
  assert.throws(()=>p.bad({a:1}),/template interpolation type|owned state error|owned trap/);assert.deepEqual(p.optional(),[]);assert.deepEqual(p.optional({xs:[1,2]}),[2,3]);p.dispose();
 }
 console.log('PARENT_FEATURES_OK');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
