import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';
import {compileGraphState} from '../src/graph-state.mjs';
import {compileGraphHIR} from '../src/region-graph.mjs';
import {linkGraphState} from '../src/graph-state-link.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g26-state-')),file=path.join(dir,'state.ts');
const source=`export class State {
  private total:number=-0;
  private flag:boolean=false;
  private values:number[]=[];
  private buckets:number[][]=Array.from({length:4},()=>[] as number[]);
  private positions:Map<number,number>=new Map<number,number>();
  private addValue(k:number,v:number):void {
    this.values.push(v);
    this.positions.set(k,this.values.length-1);
    this.buckets[0].push(v);
    this.total+=v;
  }
  add(k:number,v:number):void {this.addValue(k,v);this.flag=true;}
  sum():number {let s=0;for(const v of this.values)s+=v;return s;}
  get(k:number):number {const i=this.positions.get(k)??-1;return this.values[i]??0;}
  bucket():number {let s=0;const b=this.buckets[0];for(const v of b)s+=v;return s;}
  grow(n:number):void {for(let i=0;i<n;i++)this.buckets.push([i]);}
  borrow(n:number):number {const row=this.buckets[0];for(let i=0;i<n;i++)this.buckets.push([i]);row.push(4);return row.length;}
  clear():void {this.values.length=0;this.positions.clear();for(const row of this.buckets)row.length=0;this.total=-0;this.flag=false;}
  tally():number{return this.total;}
  active():boolean{return this.flag;}
  size():number{return this.buckets.length;}
  remove(k:number):boolean{return this.positions.delete(k);}
  has(k:number):boolean{return this.positions.has(k);}
}`;
const methods=['add','sum','get','bucket','grow','borrow','clear','tally','active','size','remove','has'];
let checks=0;
const same=(a,b)=>{assert(Object.is(a,b),String(a)+' != '+String(b));checks++;};
try{
 fs.writeFileSync(file,source);
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
 const {State:JS}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 const result=compileGraphState(file,{className:'State',methods});
 assert.equal(result.state.fields.length,5);
 assert.equal(result.state.methods.length,methods.length);
 assert(result.semantic.functions.some(f=>f.effects.writes.some(w=>w.startsWith('state:'))));
 const stateFn=result.hir.functions.find(f=>f.name.endsWith('_get'));
 const negative=[
  h=>h.state_abi.fields[0].initial='bad',
  h=>h.state_abi.fields[1].kind='vector',
  h=>h.state_abi.fields[2].initial=[null],
  h=>h.state_abi.fields[3].initial=Array.from({length:4097},()=>[]),
  h=>h.functions[0].stateBindings[1].slot=h.functions[0].stateBindings[0].slot,
  h=>h.functions[0].stateBindings[0].id=h.functions[0].params[0].id,
  h=>h.functions[0].stateBindings.pop(),
  h=>h.functions[0].stateBindings[0].kind='map',
  h=>delete h.state_abi,
  h=>h.state_abi.methods[0].ret='bool',
  h=>h.state_abi.methods.pop(),
  h=>h.functions.find(f=>f.name===stateFn.name).body[0].value.id=stateFn.stateBindings[0].id,
  h=>{const f=h.functions.find(f=>f.name.endsWith('_addValue'));delete f.stateBindings;},
  h=>{const f=h.functions.find(f=>f.name.endsWith('_addValue'));f.body.unshift({op:'vec_init',id:f.stateBindings[2].id,items:[]});}
 ];
 for(const mutate of negative){const h=structuredClone(result.hir);mutate(h);assert.throws(()=>compileGraphHIR(h));checks++;}
 for(const [target,opt] of [['native','0'],['native','3'],['wasm','0'],['wasm','3']]){
  const out=linkGraphState(result,path.join(dir,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
  const {GraphState:C}=await import(pathToFileURL(out+'.mjs').href);
  const states=[new C(),new C()],refs=[new JS(),new JS()];
  for(let j=0;j<states.length;j++){same(states[j].tally(),-0);same(states[j].size(),4);}
  let seed=0x5d813bee;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
  const edges=[NaN,Infinity,-Infinity,-0,0,Number.MIN_VALUE,Number.MAX_VALUE];
  for(let i=0;i<3500;i++){
   const j=rand()&1,a=states[j],b=refs[j],r=rand(),key=i%13===0?edges[i%edges.length]:r%73-36,v=i%17===0?edges[(i/17|0)%edges.length]:rand()%1001-500;
   if(i%997===0){same(a.clear(),b.clear());}
   else if(i%211===0){same(a.borrow(50),b.borrow(50));}
   else if(i%191===0){same(a.grow(43),b.grow(43));}
   else if(i%7===0){same(a.remove(key),b.remove(key));}
   else{same(a.add(key,v),b.add(key,v));}
   same(a.tally(),b.tally());same(a.active(),b.active());same(a.get(key),b.get(key));same(a.has(key),b.has(key));same(a.size(),b.size());
   if(i%19===0){same(a.sum(),b.sum());same(a.bucket(),b.bucket());}
  }
  for(const [i,a] of states.entries()){
   const b=refs[i];same(a.grow(10000),b.grow(10000));same(a.size(),b.size());
   same(a.borrow(10000),b.borrow(10000));same(a.bucket(),b.bucket());
   same(a.clear(),b.clear());same(a.sum(),b.sum());same(a.bucket(),b.bucket());
   assert(a.live>=1);a.dispose();a.dispose();assert.throws(()=>a.get(0));checks+=2;
  }
  assert.throws(()=>new C(1));const a=new C();assert.throws(()=>a.add(1,'2'));assert.throws(()=>a.add(1));a.dispose();checks+=3;
 }
 // Whole generated C lifecycle under ASan/UBSan/LSan, including map rehash,
 // vector and grid table reallocations, independent owners and disposal.
 const c=path.join(dir,'san.c'),bin=path.join(dir,'san');
 fs.writeFileSync(c,result.c+`\n#include <assert.h>
 int main(void){int s=0;AXSState*a=axs_state_create(&s),*b=axs_state_create(&s);assert(a&&b&&!s);
 for(int i=0;i<12000;i++){axs_graph_checked___axs_persist_State_add(&s,a,(double)i,(double)i);assert(!s);if(i%3==0)axs_graph_checked___axs_persist_State_add(&s,b,(double)i,-1.0);assert(!s);}
 assert(axs_graph_checked___axs_persist_State_get(&s,a,11111.0)==11111.0&&!s);
 axs_graph_checked___axs_persist_State_borrow(&s,a,12000.0);assert(!s);
 axs_graph_checked___axs_persist_State_clear(&s,a);assert(!s);assert(axs_graph_checked___axs_persist_State_sum(&s,a)==0.0&&!s);
 axs_state_destroy(a);axs_state_destroy(b);return 0;}
 `);
 const clang=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fno-omit-frame-pointer','-fsanitize=address,undefined','-fno-fast-math','-ffp-contract=off',c,'-lm','-o',bin],{encoding:'utf8'});
 assert.equal(clang.status,0,clang.stderr);
 const run=spawnSync(bin,[],{encoding:'utf8',env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});
 assert.equal(run.status,0,run.stderr);checks++;
 for(const src of [
  source.replace('return row.length;','this.clear();return row.length;'),
  source.replace('return row.length;','this.buckets.length=0;return row.length;'),
  source.replace('return this.total;','return this.total+this.addValue(1,2);'),
  source.replace('this.values.push(v);','const alias=this.values;alias.push(v);'),
  source.replace('this.flag=true;','this.add(k,v);')
 ]){fs.writeFileSync(file,src);assert.throws(()=>compileGraphState(file,{className:'State',methods}));checks++;}
 console.log('G26_GRAPH_STATE '+JSON.stringify({checks,targets:['native O0/O3','wasm O0/O3'],sanitizers:['ASan','UBSan','LSan'],scope:'checked source state, nested collections, private call graph, lifetime and isolation'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
