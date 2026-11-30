import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';import {buildSDK} from '../src/sdk.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g12-')),file=path.join(dir,'source.ts');
const arg=x=>Object.is(x,-0)?'-0':String(x),num=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args=[]){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:120000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
const oracle=async s=>(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
let checks=0;
try{
 const cases=[
 ['ref-loop','interface R{x:number;next:R|null} function sum(h:R|null):number{let s=0;while(h!==null){s+=h.x;h=h.next;}return s;} export function run(n:number):number{let h:R|null=null;for(let i=0;i<n;i++)h={x:i,next:h};return sum(h);}',[0,1,7,127,1024,10000]],
 ['map','export function run(n:number):number{const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++){const k=(i%17)-9;m.set(k,i+1);s+=m.get(k)??0;if(i%3===0){m.delete(k);s+=m.get(k)??11;}}return s+m.size;}',[0,1,7,127,1024,10000]],
 ['map-edge','export function run(n:number):number{const m=new Map<number,number>();m.set(n,7);m.set(0,11);m.set(n,13);return (m.get(n)??0)+m.size*100+(m.get(0)??0);}',[-0,0,-7,0.5,NaN,Infinity,-Infinity,2**53]],
 ['map-delete','export function run(n:number):number{const m=new Map<number,number>();m.set(n,1);m.delete(n);m.delete(n);m.set(n,-0);return m.get(n)??2;}',[-0,0,NaN,Infinity,-Infinity,7]],
 ['map-growth','export function run(n:number):number{const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++)m.set(i-7,i);for(let i=0;i<n;i++){if(i%2===0)m.delete(i-7);s+=m.get(i-7)??-1;}for(let i=0;i<n;i++)m.set(i+n,i+1);return s+m.size;}',[0,1,17,127,1024,10000]],
 ['map-has-clear','export function run(n:number):number{const m=new Map<number,number>();m.set(n,7);let s=m.has(n)?1:0;s+=m.delete(n)?2:0;s+=m.delete(n)?4:0;m.set(n,9);m.clear();return s+m.size+(m.has(n)?8:0);}',[-0,NaN,Infinity,1,0.5]],
 ['map-set','export function run(n:number):number{const s=new Set<number>();s.add(n);s.add(0);let v=s.size*10+(s.has(n)?1:0);v+=s.delete(n)?2:0;s.clear();return v+s.size;}',[-0,NaN,Infinity,1,0.5]],
 ['optional-shape','interface R{x:number;y?:number} export function run(n:number):number{const a:R={x:1};const b=a;let s=a.y??7;if(n>0)b.y=n;s+=(a.y??11);if("y" in a)s+=5;delete b.y;return s+(a.y??13)+("y" in a?100:0);}',[0,1,7,-1,-0,NaN,Infinity]],
 ['optional-join','interface R{x:number;y?:number} export function run(n:number):number{let a:R={x:n};if(n>0)a={x:n,y:3};return a.x+(a.y??2);}',[0,1,7,-1,0.5]],
 ['map-cycle','export function run(n:number):number{const m=new Map<number,number>();m.set(1,n);return m.get(1)??0;}',[NaN,-0,Infinity,-Infinity,1]]
 ];
 for(const [id,s,inputs] of cases){
  fs.writeFileSync(file,s);const ref=await oracle(s),r=compileRegionGraph(file,{entries:['run'],dynamicMaps:id.startsWith('map'),optionalRecords:id.startsWith('optional'),referenceLoops:true});
  if(id.startsWith('optional'))assert(r.functions.find(f=>f.name==='run').schemas.some(s=>s.fields.some(f=>f.name.startsWith('__axs_optional_'))));else assert(id.startsWith('map')?r.functions.find(f=>f.name==='run').nativeMaps===1:r.functions.find(f=>f.name==='run').referenceLoops);
  const bin=linkRegionGraph(r,path.join(dir,id),{entry:'run'}),san=bin+'-san';
  run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const x of inputs)for(const exe of [bin,san]){assert(Object.is(num(run(exe,[x])),ref(x)),id+' '+arg(x));checks++;}
 }
 for(const s of [
  'export function run(n:number):number{const m=new Map<number,number>();const x=m;x.set(1,n);return x.size;}',
  'export function run(n:number):number{const m=new Map<number,number>();m.set(n,1);return m.get(n)!;}',
  'export function run(n:number):number{const m=new Map<number,number>();m.set(n,1);return m.keys().next().done?1:0;}'
 ]){fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],dynamicMaps:true}));}
 console.log('G12_TEST '+JSON.stringify({checks,negative:3,asanUbsan:true}));
 const s='export function run(x:number):number{return x*x+3*x-2;} export function flag(x:number,b:boolean):boolean{return b&&x>0;}';
 fs.writeFileSync(file,s);const out=path.join(dir,'sdk'),r=buildSDK(file,out,{wasm:true});assert.equal(r.abi,1);assert(r.nativeOnly&&!r.globalGC);
 const c=path.join(dir,'consumer.c'),body='#include "axs_sdk.h"\n#include <assert.h>\n#include <math.h>\nint main(void){double x=0,in[4]={0,1,-2,3},out[4]={0};int32_t b=0;assert(axs_sdk_abi_version()==1);assert(axs_sdk_run(3,&x)==0&&x==16);assert(axs_sdk_run(3,0)==AXS_BAD_ARGUMENT);assert(axs_sdk_flag(1,2,&b)==AXS_BAD_ARGUMENT);assert(axs_sdk_flag(1,1,&b)==0&&b==1);assert(axs_sdk_run_batch(in,4,out,4,4)==0);for(int i=0;i<4;i++)assert(out[i]==in[i]*in[i]+3*in[i]-2);assert(axs_sdk_run_batch(in,4,in,4,4)==AXS_BAD_ARGUMENT);assert(axs_sdk_run_batch(in,3,out,4,4)==AXS_BAD_ARGUMENT);assert(axs_sdk_run_soa(in,4,out,4)==0);assert(axs_sdk_run_soa(in,4,in,4)==AXS_BAD_ARGUMENT);return 0;}\n';
 fs.writeFileSync(c,body);
 for(const lang of ['c','c++']){
  const exe=path.join(dir,'consumer-'+lang.replace(/\+/g,'p'));run(process.env.CLANG||'clang',['-x',lang,'-I',out,c,'-x','none',path.join(out,'libaxs.a'),'-lm','-o',exe]);run(exe);checks++;
 }
 const shared=path.join(out,process.platform==='darwin'?'libaxs.dylib':'libaxs.so'),exe=path.join(dir,'shared');run(process.env.CLANG||'clang',['-I',out,c,shared,'-Wl,-rpath,'+out,'-lm','-o',exe]);run(exe);checks++;
 const w=(await WebAssembly.instantiate(fs.readFileSync(path.join(out,'axs.wasm')))).instance.exports;assert.equal(w.run(3),16);assert.equal(w.flag(1,1),1);checks+=2;
 if(process.platform==='linux'){
  const arm=path.join(dir,'arm');const p=buildSDK(file,arm,{triple:'aarch64-linux-gnu'});assert.equal(p.triple,'aarch64-linux-gnu');const elf=fs.readFileSync(path.join(arm,'kernel.o'));assert.equal(elf.readUInt16LE(18),183);
  const a=fs.readFileSync(path.join(arm,'abi.o'));assert.equal(a.readUInt16LE(18),183);checks+=2;
 }
 fs.writeFileSync(file,cases[1][1]);const g=path.join(dir,'graph');buildSDK(file,g,{backend:'graph',dynamicMaps:true,entries:['run']});
 const gc=path.join(dir,'graph.c');fs.writeFileSync(gc,'#include "axs_sdk.h"\n#include <assert.h>\nint main(void){double x;assert(axs_sdk_run(0,&x)==0&&x==0);return 0;}');run(process.env.CLANG||'clang',['-I',g,gc,path.join(g,'libaxs.a'),'-lm','-o',gc+'.exe']);run(gc+'.exe');checks++;
 fs.writeFileSync(file,'export function update(a:Float64Array,x:number):number{a[0]=x;return a[0]??0;} export function read(a:Float64Array):number{return a[0]??0;}');const owned=path.join(dir,'owned-sdk');buildSDK(file,owned);const oc=path.join(dir,'owned.c');fs.writeFileSync(oc,'#include "axs_sdk.h"\n#include <assert.h>\nint main(void){axs_sdk_buffer *h=0;double v=0,*data=0;uint32_t n=0;assert(axs_sdk_buffer_create(4,&h)==0);assert(axs_sdk_update_ctx(h,23,&v)==0&&v==23);assert(axs_sdk_read_ctx(h,&v)==0&&v==23);assert(axs_sdk_buffer_view(h,&data,&n)==0&&n==4&&data[0]==23);axs_sdk_buffer_destroy(h);return 0;}');run(process.env.CLANG||'clang',['-I',owned,oc,path.join(owned,'libaxs.a'),'-lm','-o',oc+'.exe']);run(oc+'.exe');checks++;
 console.log('G14_TEST '+JSON.stringify({checks,static:true,shared:true,cxx:true,wasm:true,aarch64Object:process.platform==='linux',graphSDK:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
