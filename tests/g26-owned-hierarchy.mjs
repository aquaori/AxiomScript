import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedModuleGraph} from '../src/owned-module-graph.mjs';
import {verifyOwnedHIR} from '../src/owned-hir.mjs';
import {discoverClosedHierarchy,verifyClosedHierarchy} from '../src/owned-hierarchy.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-closed-hierarchy-'));
const write=(name,text)=>{const f=path.join(dir,name);fs.writeFileSync(f,text);return f;};
const cfg=write('tsconfig.json',JSON.stringify({compilerOptions:{target:'ES2022',module:'ESNext',moduleResolution:'Bundler',strict:true,types:[]},include:['*.ts']}));
const file=write('owner.ts',[
 'class Base { protected state:number; constructor(n:number){this.state=n;} add(x:number){this.state+=x;this.hook();return this.state;} protected hook(){this.state+=1;} read(){return this.state;} }',
 'export class Derived extends Base {private calls=0;constructor(){super(7);} protected override hook(){this.calls++;this.state+=2;} override add(x:number){return super.add(x)+this.calls;} getCalls(){return this.calls;} }'
].join('\n'));
const opts={className:'Derived',methods:['add','read','getCalls']};
let checks=0,negatives=0;const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const reject=(fn,re)=>{assert.throws(fn,re);negatives++;};
try{
 const graph=lowerOwnedModuleGraph(file,opts),plan=graph.hierarchy;
 eq(plan.base.className,'Base');eq(plan.virtual.map(x=>x.name),['hook','add']);
 eq(plan.superArgs.map(x=>x.kind),['literal']);verifyOwnedHIR(graph.root.lowered.hir);verifyClosedHierarchy(plan);
 for(const mutate of [p=>p.base.className='Derived',p=>p.virtual[0].arity++,p=>p.superArgs[0].site++,p=>p.base.sourceSha256='0'.repeat(64)]){
  const h=structuredClone(graph.root.lowered.hir);mutate(h.hierarchy);reject(()=>verifyOwnedHIR(h),/hierarchy source proof/);
 }
 // Escaping methods and observing a retained callback are not admitted.
 const escape=write('escape.ts',fs.readFileSync(file,'utf8').replace('return this.calls;','return this.add;'));
 reject(()=>discoverClosedHierarchy(escape,'Derived',opts.methods),/hierarchy method cannot escape/);fs.rmSync(escape);
 const effect=write('effect.ts','class Base {private cb?:(x:number)=>number;constructor(cb?:(x:number)=>number){this.cb=cb;} read(){return 1;}} const factory=()=>{Math.random();return (x:number)=>x;};export class Derived extends Base{constructor(){super(factory());} own(){return this.read();}}');
 reject(()=>discoverClosedHierarchy(effect,'Derived',['read','own']),/inert closure factory/);fs.rmSync(effect);
 const observed=write('observed.ts','class Base {private cb?:(x:number)=>number;constructor(cb?:(x:number)=>number){this.cb=cb;} read(){return this.cb?.(1);}} const factory=()=> (x:number)=>x;export class Derived extends Base{constructor(){super(factory());} own(){return this.read();}}');
 reject(()=>lowerOwnedModuleGraph(observed,{className:'Derived',methods:['read','own']}),/constructor callback field/);fs.rmSync(observed);
 const sysroot=process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr');
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=path.join(dir,target+opt+(target==='native'?'.node':'.wasm'));
  if(target==='native')compileOwnedClass(file,{...opts,out,opt});else compileOwnedClassWasm(file,{...opts,out,opt,sysroot});
  if(target==='wasm')eq(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);
  const {Derived}=await import(pathToFileURL(out+'.mjs').href),d=new Derived();
  eq(d.read(),7);eq(d.getCalls(),0);eq(d.add(3),13);eq(d.read(),12);eq(d.getCalls(),1);eq(d.add(-2),14);eq(d.read(),12);eq(d.getCalls(),2);d.dispose();
 }
 console.log('G26_CLOSED_HIERARCHY '+JSON.stringify({checks,negatives,scope:'shared base state, explicit super and closed virtual dispatch, actual scalar constructor argument, independent source proof'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
