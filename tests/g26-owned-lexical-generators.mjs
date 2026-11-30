import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedHIR,verifyOwnedHIR} from '../src/owned-hir.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-lexical-yield-'));
const file=path.join(dir,'probe.ts');
let checks=0,negatives=0;const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const reject=(f,re)=>{assert.throws(f,re);negatives++;};
try{
 fs.writeFileSync(file,`export class Probe {
 private n=0;
 *rows(xs:number[]){for(const x of xs){this.n++;yield x+this.n;this.n+=10;}}
 first(xs:number[]){return this.rows(xs).next().value;}
 drain(xs:number[]){return Array.from(this.rows(xs));}
 consume(xs:number[]){const a:number[]=[];for(const x of this.rows(xs)){a.push(x);this.n+=100;}return a;}
 count(){return this.n;}
 contains(s:ReadonlySet<string>,k:string){return s.has(k);}
 }`);
 const methods=['first','drain','consume','count','contains'],className='Probe';
 const {hir}=lowerOwnedHIR(file,{className,methods});verifyOwnedHIR(hir);
 eq(hir.generators.map(g=>g.consume).sort(),['array_from','first_value','for_of_visitor']);
 const forged=structuredClone(hir);forged.generators[0].consume='array_from';reject(()=>verifyOwnedHIR(forged),/proof/);
 const escape=path.join(dir,'escape.ts');fs.writeFileSync(escape,'export class P {*rows(xs:number[]){for(const x of xs)yield x;} run(xs:number[]){return this.rows(xs);}}');
 reject(()=>lowerOwnedHIR(escape,{className:'P',methods:['run']}),/consumed lexically/);
 const abrupt=path.join(dir,'abrupt.ts');fs.writeFileSync(abrupt,'export class P {*rows(xs:number[]){for(const x of xs)yield x;} run(xs:number[]){for(const x of this.rows(xs))return x;}}');
 reject(()=>lowerOwnedHIR(abrupt,{className:'P',methods:['run']}),/abrupt exit/);
 const shadow=path.join(dir,'shadow.ts');fs.writeFileSync(shadow,'const structuredClone=(x:number)=>x+1; export class P {run(){return structuredClone(1);}}');
 reject(()=>lowerOwnedHIR(shadow,{className:'P',methods:['run']}),/builtin proof/);
 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=path.join(dir,target+opt+(target==='native'?'.node':'.wasm'));
  if(target==='native')compileOwnedClass(file,{className,methods,out,opt});else compileOwnedClassWasm(file,{className,methods,out,opt,sysroot});
  if(target==='wasm')eq(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);
  const {Probe}=await import(pathToFileURL(out+'.mjs').href),p=new Probe();
  eq(p.first([10,20]),11);eq(p.count(),1);
  eq(p.drain([10,20]),[12,33]);eq(p.count(),23);
  eq(p.consume([10,20]),[34,155]);eq(p.count(),245);
  eq(p.first([]),undefined);eq(p.count(),245);
  eq(p.contains(new Set(['a','b']),'b'),true);eq(p.contains(new Set(),'b'),false);
  class CustomSet extends Set{};reject(()=>p.contains(new CustomSet(['a']),'a'),/Set|state error/);
  reject(()=>p.contains(new Set([{}]),'a'),/key|state error/);
  eq(p.contains(new Set(['a']),'a'),true);p.dispose();
 }
 console.log('G26_LEXICAL_GENERATORS '+JSON.stringify({checks,negatives}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
