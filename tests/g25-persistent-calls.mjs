import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';
import {compilePersistentClass} from '../src/persistent-class.mjs';import {linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-persistent-calls-')),file=path.join(dir,'store.ts'),require=createRequire(import.meta.url);
const source=`type R={x:number;y:number};
export class Store{
 private rows:R[]=[];private sum=0;
 private append(x:number,y:number=2):void{this.rows.push({x,y});this.sum=this.sum+y;}
 private pair(x:number):void{this.append(x);if(x>0)this.append(x+1,3);}
 private total():number{return this.sum+this.rows.length;}
 private positive(n:number):boolean{return this.total()>n;}
 add(x:number):void{this.pair(x);this.append(x,5);}
 clear():void{this.rows.length=0;this.sum=0;}
 list(){return this.rows.map(r=>({...r}));}
 test(n:number):boolean{return this.positive(n);}
}`;
const options={className:'Store',methods:['add','clear','list','test'],projectRoot:dir,persistentHeaderCache:true,persistentRowCoalesce:true};
let checks=0;
try{
 fs.writeFileSync(file,source);const r=compilePersistentClass(file,options);
 const bin=linkAddon(r,path.join(dir,'store.node'),{opt:'3'});
 const raw=require(bin),{Store}=await import(pathToFileURL(bin+'.class.mjs').href);
 const {Store:JS}=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const w=compilePersistentClass(file,{...options,target:'wasm'}),wp=linkIR(w,path.join(dir,'store.wasm'),{target:'wasm',opt:'3',wasmLookup:true}),{Store:W}=await import(pathToFileURL(wp+'.lookup.class.mjs').href);
 for(const C of [Store,W]){const a=new C(),b=new C(),j=new JS(),k=new JS();for(let i=0;i<600;i++){const [x,y]=i%3?[a,j]:[b,k];if(i%37===0){x.clear();y.clear();}else{x.add(i%17-8);y.add(i%17-8);}assert.deepEqual(x.list(),y.list());assert.equal(x.test(i%200),y.test(i%200));checks+=2;}a.dispose();b.dispose();}
 assert.equal(raw.__axs_persist_Store_append,undefined);
 const header=new Float64Array([0,0]),data=new Float64Array(4);
 assert.equal(raw.__axs_persist_Store_add(header,data,2),-1);assert.deepEqual([...header],[0,0]);checks+=3;
 for(const bad of [source.replace('this.append(x);','this.pair(x);'),source.replace('this.pair(x);','while(x>0)this.pair(x);'),source.replace('this.pair(x);','this.add(x);')]){fs.writeFileSync(file,bad);assert.throws(()=>compilePersistentClass(file,options));checks++;}
 console.log('G25_PERSISTENT_CALLS '+JSON.stringify({checks,scope:'private scalar method graph, transitive reservation, native/WASM, multi-instance'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
