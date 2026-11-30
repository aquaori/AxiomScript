import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compilePersistentClass} from '../src/persistent-class.mjs';import {linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-persistent-')),require=createRequire(import.meta.url);let checks=0;
try{
 const file=path.join(dir,'store.ts'),source='type R={x:number;y:number}; function equal(a:R,b:R):boolean{return a.x===b.x;} function merge(a:R,b:R):R{return {x:a.x,y:a.y+b.y};} export class Store{private readonly rows:R[]=[];private dirty=false;add(x:R){let cur={...x};for(let i=this.rows.length-1;i>=0;i--){const old=this.rows[i]!;if(!equal(cur,old))continue;cur=merge(cur,old);this.rows.splice(i,1);i=this.rows.length;}this.rows.push(cur);this.dirty=true;} clear(){this.rows.length=0;this.dirty=false;} list(){return this.rows.map(r=>({...r}));} test(n:number,retain=false){if(!this.dirty)return false;const s=this.rows.reduce((a,r)=>a+r.y,0);return retain||s>n;}}';
 fs.writeFileSync(file,source);const options={className:'Store',methods:['add','clear','list','test'],projectRoot:dir},r=compilePersistentClass(file,options),binary=linkAddon(r,path.join(dir,'store.node'),{opt:'3'}),raw=require(binary),{Store}=await import(pathToFileURL(binary+'.class.mjs').href),{Store:JS}=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const a=new Store(),b=new JS(),c=new Store(),d=new JS();let seed=0x654321ab;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
 for(let i=0;i<1024;i++){const x={x:rand()%31,y:(rand()%100)-50},[n,j]=i%3?[a,b]:[c,d];if(i%71===0){n.clear();j.clear();}else{n.add(x);j.add(x);}assert.deepEqual(n.list(),j.list());assert.equal(n.test(10),j.test(10));assert.equal(n.test(10,true),j.test(10,true));checks+=3;}
 if(process.platform==='linux'){
  for(const [name,opts] of [['static',{specializedFacade:true}],['lto',{lto:true}],['combined',{specializedFacade:true,lto:true}],['row',{}],['rowCombined',{specializedFacade:true,lto:true}],['header',{specializedFacade:true,lto:true,lookup:true,fastReserve:true}],['handle',{specializedFacade:true,lto:true,nativeStateHandle:true}]]){
   const candidate=name.startsWith('row')||name==='header'||name==='handle'?compilePersistentClass(file,{...options,persistentRowCoalesce:true,persistentHeaderCache:name==='header'||name==='handle'}):r;
   const bin=linkAddon(candidate,path.join(dir,name+'.node'),{opt:'3',...opts}),{Store:C}=await import(pathToFileURL(bin+'.class.mjs').href),x=new C(),y=new JS();
   for(let i=0;i<256;i++){const v={x:rand()%31,y:(rand()%100)-50};if(i%71===0){x.clear();y.clear();}else{x.add(v);y.add(v);}assert.deepEqual(x.list(),y.list());assert.equal(x.test(10),y.test(10));assert.equal(x.test(10,true),y.test(10,true));checks+=3;}
   if(name==='handle'){const rawHandle=require(bin),h=rawHandle.__axs_state_create();assert.throws(()=>rawHandle.__axs_state_call_add({},1,2),TypeError);assert.throws(()=>rawHandle.__axs_state_call_add(h,'1',2),TypeError);rawHandle.__axs_state_call_add(h,1,2);assert.deepEqual([...rawHandle.__axs_state_call_list(h)],[1,2]);rawHandle.__axs_state_dispose(h);rawHandle.__axs_state_dispose(h);assert.throws(()=>rawHandle.__axs_state_call_list(h));checks+=4;}
   for(const bad of [{x:1,y:2,z:3},{y:2,x:1},new Proxy({x:1,y:2},{}),{get x(){throw Error('must not execute');},y:2}]){assert.throws(()=>x.add(bad),TypeError);checks++;}
   assert.throws(()=>x.test());assert.throws(()=>x.clear(1));x.dispose();assert.throws(()=>x.list());checks+=3;
  }
 }
 const w=compilePersistentClass(file,{...options,target:'wasm',persistentRowCoalesce:true,persistentHeaderCache:true}),wp=linkIR(w,path.join(dir,'store.wasm'),{target:'wasm',opt:'3',wasmLookup:true}),{Store:W}=await import(pathToFileURL(wp+'.lookup.class.mjs').href);
 const wx=new W(),wy=new W(),jx=new JS(),jy=new JS();
 for(let i=0;i<2048;i++){const v={x:rand()%111,y:rand()%100-50},[x,y]=i%3?[wx,jx]:[wy,jy];if(i%199===0){x.clear();y.clear();}else{x.add(v);y.add(v);}assert.deepEqual(x.list(),y.list());assert.equal(x.test(10),y.test(10));assert.equal(x.test(10,true),y.test(10,true));checks+=3;}
 for(const x of [wx,wy]){assert.throws(()=>x.add({get x(){throw Error('must not execute');},y:5}),TypeError);assert.throws(()=>x.test('1'),TypeError);x.dispose();assert.throws(()=>x.list());checks+=3;}
 const l=a.list();if(l.length){l[0].y=99999;assert.notEqual(a.list()[0].y,99999);checks++;}
 a.dispose();assert.throws(()=>a.list());checks++;
 const h=new Float64Array([0,1]),v=new Float64Array(2);assert.equal(raw.__axs_persist_Store_add(h,v,1,2),-1);assert.deepEqual([...h],[0,1]);assert.throws(()=>raw.__axs_persist_Store_add(h,h,1,2));checks+=3;
 for(const bad of [source.replace('this.rows.push(cur);','while(true)this.rows.push(cur);'),source.replace('return a.x===b.x;','return a===b;'),source.replace('return this.rows.map(r=>({...r}));','return this.rows;')]){fs.writeFileSync(file,bad);assert.throws(()=>compilePersistentClass(file,options));checks++;}
 console.log('G21_PERSISTENT '+JSON.stringify({checks,methods:4,instances:2,scope:'explicit host-owned header and numeric record vector; native state transitions; no escaping references or arbitrary dynamic class'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
