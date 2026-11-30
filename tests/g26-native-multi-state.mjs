import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {compilePersistentClass} from '../src/persistent-class.mjs';
import {linkAddon} from '../src/addon.mjs';
import {ts} from '../src/compiler.mjs';

const source=`type A={x:number;y:number};type B={key:number;v:number;total:number};
export class Multi{
 private a:A[]=[];private b:B[]=[];private dirty=false;
 private addA(x:number){this.a.push({x,y:this.b.length});}
 private addB(x:number){this.b.push({key:x,v:this.a.length,total:this.b.length});}
 update(x:number){this.addA(x);if(x>0)this.addB(x);this.addA(x+1);this.addB(x+2);this.dirty=true;}
 clearA(){this.a.length=0;this.dirty=false;} clearB(){this.b.length=0;}
 listA(){return this.a.map(r=>({...r}));} listB(){return this.b.map(r=>({...r}));}
 test(n:number){if(!this.dirty)return false;return this.a.length+this.b.length>n;}
}`;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-native-multi-')),file=path.join(dir,'multi.ts'),req=createRequire(import.meta.url);
try{
 fs.writeFileSync(file,source);
 const opts={className:'Multi',methods:['update','clearA','clearB','listA','listB','test'],projectRoot:dir,persistentRowCoalesce:true,persistentHeaderCache:true};
 const r=compilePersistentClass(file,opts),p=r.hir.persistent_abi;
 assert.equal(p.vectors.length,2);assert.equal(p.methods.find(m=>m.name==='listB').resultVector,1);
 const bin=linkAddon(r,path.join(dir,'multi.node'),{opt:'3',specializedFacade:true,nativeStateHandle:true});
 const raw=req(bin),{Multi:N}=await import(pathToFileURL(bin+'.class.mjs').href);
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const {Multi:J}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
 for(let instance=0;instance<2;instance++){
   const n=new N(),j=new J();
   for(let i=0;i<96;i++){
     if(i%19===0){n.clearA();j.clearA();}
     else if(i%23===0){n.clearB();j.clearB();}
     else {const x=i%17-8;n.update(x);j.update(x);}
     assert.deepEqual(n.listA(),j.listA());assert.deepEqual(n.listB(),j.listB());assert.equal(n.test(i%13),j.test(i%13));
   }
   assert.throws(()=>n.update('1'),/scalar argument/);
   n.dispose();assert.throws(()=>n.listA(),/disposed/);
 }
 const h=raw.__axs_state_create();
 assert.equal(raw.__axs_state_call_listA(h) instanceof Float64Array,true);
 assert.equal(raw.__axs_state_call_listB(h) instanceof Float64Array,true);
 assert.throws(()=>raw.__axs_state_call_listA({}),/foreign state handle/);
 raw.__axs_state_dispose(h);assert.throws(()=>raw.__axs_state_call_listB(h),/disposed/);
 console.log('G26_NATIVE_MULTI_STATE '+JSON.stringify({vectors:2,instances:2,facade:true,raw:true,resultVector:true,dispose:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
