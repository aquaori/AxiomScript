import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {compilePersistentClass} from '../src/persistent-class.mjs';
import {compileHIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
import {validateMultiPersistent} from '../src/multi-persistent-facade.mjs';
import {ts} from '../src/compiler.mjs';
const source=`type A={x:number;y:number};type B={key:number;v:number;total:number};
export class Multi{
 private a:A[]=[];private b:B[]=[];private dirty=false;
 private addA(x:number){this.a.push({x,y:this.b.length});}
 private addB(x:number){this.b.push({key:x,v:this.a.length,total:this.b.length});}
 private append(x:number){this.addA(x);if(x>0)this.addB(x);this.addA(x+1);}
 update(x:number){this.append(x);this.addB(x+2);this.dirty=true;}
 remove(a:number,b:number){this.a.splice(a,1);this.b.splice(b,1);}
 clearA(){this.a.length=0;this.dirty=false;}
 clearB(){this.b.length=0;}
 listA(){return this.a.map(r=>({...r}));}
 listB(){return this.b.map(r=>({...r}));}
 test(n:number){if(!this.dirty)return false;const aa=this.a.reduce((s,r)=>s+r.x+r.y,0);const bb=this.b.reduce((s,r)=>s+r.key+r.v+r.total,0);return aa+bb>n;}
 copy(n:number){const r=this.a[n]!;this.b.push({key:r.x,v:r.y,total:this.a.length+this.b.length});}
}`;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-multi-state-')),file=path.join(dir,'multi.ts'),req=createRequire(import.meta.url);
const opts={className:'Multi',methods:['update','remove','clearA','clearB','listA','listB','test','copy'],projectRoot:dir,persistentRowCoalesce:true,persistentHeaderCache:true};
let checks=0;
try{
 fs.writeFileSync(file,source);const r=compilePersistentClass(file,opts),p=r.hir.persistent_abi;
 assert.deepEqual(p.vectors.map(v=>[v.name,v.width,v.countOffset]),[['a',2,1],['b',3,2]]);
 assert.deepEqual(p.methods.find(m=>m.name==='update').appendBounds,[2,2]);
 assert.equal(p.methods.find(m=>m.name==='listB').resultVector,1);checks+=3;
 const bin=linkAddon(r,path.join(dir,'multi.node'),{opt:'3'}),raw=req(bin);
 const {Multi:N}=await import(pathToFileURL(bin+'.class.mjs').href);
 const {Multi:J}=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const cs=[N];
 const {linkV8State}=await import("../src/v8-state-addon.mjs"); const v8bin=linkV8State(r,path.join(dir,"multi-v8.node"));cs.push((await import(pathToFileURL(v8bin+".class.mjs").href)).Multi); const {State}=req(v8bin);const rawState=new State();assert.throws(()=>State.prototype.listA.call({}));assert.throws(()=>rawState.update("1"));rawState.dispose();assert.throws(()=>rawState.listA());checks+=3;
 if(process.env.AXS_FAST_HEADER){const fastbin=linkV8State(r,path.join(dir,'multi-fast.node'),{fastHeader:process.env.AXS_FAST_HEADER});cs.push((await import(pathToFileURL(fastbin+'.class.mjs').href)).Multi);const {State:FastState}=req(fastbin),f=new FastState();assert.throws(()=>FastState.prototype.__axs_fast_0.call({}));assert.throws(()=>FastState.prototype.__axs_fast_0.call(new State(),1));assert.throws(()=>f.__axs_fast_0('1'));f.dispose();assert.throws(()=>f.update(1));checks+=4;}

 for(const opt of ['0','3']){const w=compilePersistentClass(file,{...opts,target:'wasm'}),b=linkIR(w,path.join(dir,'multi-'+opt+'.wasm'),{target:'wasm',opt,wasmLookup:true,wasmPersistentOwner:true});cs.push((await import(pathToFileURL(b+'.lookup.class.mjs').href)).Multi,(await import(pathToFileURL(b+'.owner.class.mjs').href)).Multi);}
 for(const C of cs){
  const xs=[new C(),new C()],ys=[new J(),new J()];
  for(let i=0;i<1800;i++){const k=i%3===0?1:0,x=xs[k],y=ys[k];
   const n=i%23-11;
   if(i%307===0){x.clearA();y.clearA();}
   else if(i%503===0){x.clearB();y.clearB();}
   else if(i%7===0){const a=i%9===0?NaN:i%31-15,b=i%17===0?Infinity:i%53-26;x.remove(a,b);y.remove(a,b);}
   else if(i%11===0&&y.listA().length){const j=i%y.listA().length;x.copy(j);y.copy(j);}
   else{x.update(n);y.update(n);}
   assert.deepEqual(x.listA(),y.listA());assert.deepEqual(x.listB(),y.listB());assert.equal(x.test(i*4),y.test(i*4));checks+=3;
  }
  for(const x of xs){const a=x.listA();if(a.length){a[0].x=99999;assert.notEqual(x.listA()[0].x,99999);checks++;}assert.throws(()=>x.update('1'));x.dispose();assert.throws(()=>x.listB());checks+=2;}
 }
 const h=new Float64Array([0,0,0]),a=new Float64Array(8),b=new Float64Array(3);
 assert.equal(raw.__axs_persist_Multi_update(h,a,b,5),-1);assert.deepEqual([...h],[0,0,0]);assert.deepEqual([...a],Array(8).fill(0));assert.deepEqual([...b],[0,0,0]);checks+=4;
 assert.throws(()=>raw.__axs_persist_Multi_update(h,a,a,5));checks++;
 for(const count of [-1,.5,NaN,Infinity,10]){h[2]=count;assert.equal(raw.__axs_persist_Multi_update(h,a,b,1),-1);assert.equal(h[0],0);assert.equal(h[1],0);checks+=3;}
 for(const edit of [p=>p.vectors[1].countOffset=p.vectors[0].countOffset,p=>p.methods[0].appendBounds=[0],p=>p.methods.find(m=>m.kind==='records').resultVector=99,p=>p.vectors[1].width=0]){
  const m=structuredClone(p);edit(m);assert.throws(()=>validateMultiPersistent(m,r.exports));checks++;
 }
 const badHIR=structuredClone(r.hir);badHIR.functions.find(f=>f.exported).params[0].kind='num';assert.throws(()=>compileHIR(badHIR,{semanticAudit:true}));checks++;
 for(const bad of [source.replace('this.addA(x);if','while(x>0)this.addA(x);if'),source.replace('this.addA(x);if','this.append(x);if'),source.replace('return this.b.map(r=>({...r}));','return this.b;'),source.replace('copy(n:number){const r=this.a[n]!;this.b.push({key:r.x,v:r.y,total:this.a.length+this.b.length});}','copy(r:A){this.a.push(r);}'),source.replace('copy(n:number){const r=this.a[n]!;this.b.push({key:r.x,v:r.y,total:this.a.length+this.b.length});}','copy(r:A){let z=r;this.a.push(z);}')] ){
  fs.writeFileSync(file,bad);assert.throws(()=>compilePersistentClass(file,opts));checks++;
 }
 console.log('G26_MULTI_PERSISTENT '+JSON.stringify({checks,scope:'multi-vector state, per-vector reservation, native/WASM O0/O3, two independent instances, forged layouts and invalid buffers rejected'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
