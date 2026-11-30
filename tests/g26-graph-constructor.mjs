import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {compileGraphState} from '../src/graph-state.mjs';
import {compileGraphHIR} from '../src/region-graph.mjs';
import {linkGraphState} from '../src/graph-state-link.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-graph-ctor-')),file=path.join(dir,'state.ts');
const bits=x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return b.toString('hex');};
const source='export class Owner{private value:number=0;private enabled:boolean=false;private data:number[]=[];read():number{return this.value;}active():boolean{return this.enabled;}add(n:number):void{this.data.push(n);this.value+=n;}count():number{return this.data.length;}}';
const methods=['read','active','add','count'];
let checks=0;
try{
 fs.writeFileSync(file,source);
 const base=compileGraphState(file,{className:'Owner',methods}),hir=structuredClone(base.hir);
 hir.state_abi.ctor={params:[{kind:'num',default:bits(-0)},{kind:'bool',default:true}],bindings:[{slot:0,param:0},{slot:1,param:1}]};
 const result=compileGraphHIR(hir,{semanticAudit:true,referenceLoops:true});
 for(const mut of [
  h=>h.state_abi.ctor.params[0].kind='bool',
  h=>h.state_abi.ctor.params[0].default='bogus',
  h=>h.state_abi.ctor.params[1].default=0,
  h=>h.state_abi.ctor.bindings[0].slot=2,
  h=>h.state_abi.ctor.bindings[0].param=2,
  h=>h.state_abi.ctor.bindings.push({slot:0,param:0}),
  h=>h.state_abi.ctor.params[0].extra=true
 ]){const x=structuredClone(hir);mut(x);assert.throws(()=>compileGraphHIR(x,{semanticAudit:true}));checks++;}
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=linkGraphState(result,path.join(dir,'state-'+target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
  const {GraphState:C,createGraphState}=await import(pathToFileURL(out+'.mjs').href);
  const a=new C(),b=createGraphState(NaN,false);
  assert(Object.is(a.read(),-0));assert(a.active());assert(Number.isNaN(b.read()));assert(!b.active());checks+=4;
  for(const n of [0,-0,1,-1,Infinity,-Infinity,NaN,Number.MIN_VALUE,Number.MAX_VALUE])for(const flag of [true,false]){
   const x=new C(n,flag);assert(Object.is(x.read(),n));assert.equal(x.active(),flag);
   x.add(3);assert(Object.is(x.read(),n+3));assert.equal(x.count(),1);assert.equal(a.count(),0);x.dispose();assert.throws(()=>x.read());checks+=6;
  }
  assert.throws(()=>new C('x'));assert.throws(()=>new C(1,0));assert.throws(()=>new C(1,true,3));checks+=3;a.dispose();b.dispose();
  if(target==='native'){const raw=createRequire(import.meta.url)(out);assert.throws(()=>raw.__axs_graph_state_create());assert.throws(()=>raw.__axs_graph_state_create(1,2));checks+=2;}
  else {const m=new WebAssembly.Module(fs.readFileSync(out));assert.deepEqual(WebAssembly.Module.imports(m),[]);const raw=new WebAssembly.Instance(m).exports;raw.__axs_graph_state_create(1,2);assert.notEqual(raw.__axs_graph_state_status(),0);assert.equal(raw.__axs_graph_state_live(),0);checks+=3;}
 }
 const real='export class Owner{private value:number;private enabled:boolean;private data:number[]=[];constructor(value:number=-0,enabled:boolean=true){this.value=value;this.enabled=enabled;}get read():number{return this.value;}get active():boolean{return this.enabled;}add(n:number):void{this.data.push(n);this.value+=n;}get count():number{return this.data.length;}}';
 fs.writeFileSync(file,real);
 const sourceResult=compileGraphState(file,{className:'Owner',methods});
 assert.deepEqual(sourceResult.hir.state_abi.ctor,hir.state_abi.ctor);
 assert.equal(sourceResult.state.methods.filter(m=>m.accessor).length,3);checks+=2;
 for(const target of ['native','wasm']){
  const bin=linkGraphState(sourceResult,path.join(dir,'source-'+target+(target==='native'?'.node':'.wasm')),{target,opt:'3'});
  const {GraphState:C}=await import(pathToFileURL(bin+'.mjs').href);
  for(const value of [-0,NaN,Infinity,-123,0.25])for(const enabled of [true,false]){
   const a=new C(value,enabled),b=new C();
   assert(Object.is(a.read,value));assert.equal(a.active,enabled);assert(Object.is(b.read,-0));assert.equal(b.active,true);
   a.add(5);assert(Object.is(a.read,value+5));assert.equal(a.count,1);assert.equal(b.count,0);a.dispose();b.dispose();assert.throws(()=>a.read);checks+=8;
  }
 }
 for(const bad of [
  real.replace('this.value=value;','this.value=value+1;'),
  real.replace('this.enabled=enabled;','this.enabled=enabled;this.enabled=enabled;'),
  real.replace('value:number=-0','value:number=Math.random()'),
  real.replace('get active():boolean','private get active():boolean')
 ]){fs.writeFileSync(file,bad);assert.throws(()=>compileGraphState(file,{className:'Owner',methods}));checks++;}
 const san=path.join(dir,'san.c'),exe=path.join(dir,'san');fs.writeFileSync(san,result.c+'\n#include <assert.h>\nint main(void){int s=0;for(int i=0;i<2000;i++){AXSState*a=axs_state_create(&s,i,i%2);assert(a&&!s);for(int j=0;j<100;j++)axs_graph_checked___axs_persist_Owner_add(&s,a,j);assert(!s);axs_state_destroy(a);}assert(!axs_state_create(&s,1.0,2)&&s==3);return 0;}\n');
 const c=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-fast-math','-ffp-contract=off',san,'-lm','-o',exe],{encoding:'utf8'});assert.equal(c.status,0,c.stderr);
 const run=spawnSync(exe,[],{encoding:'utf8',env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(run.status,0,run.stderr);checks++;
 console.log('G26_GRAPH_CONSTRUCTOR '+JSON.stringify({checks,scope:'independent HIR constructor schema, scalar defaults, native/WASM O0/O3, sanitizers'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
