import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {compileOwnedClass,compileOwnedClassWasm} from '../src/native-owned-class.mjs';
import {lowerOwnedHIR,verifyOwnedHIR} from '../src/owned-hir.mjs';
const source=`export class CollectionProbe{
 private ids=new Set<string>();private map=new Map<string,number>();private mixed=new Set<number>();private count=0;
 add(k:string,v:number){this.ids.add(k);this.map.set(k,v);}
 erase(k:string){return [this.ids.delete(k),this.map.delete(k)];}
 has(k:string){return [this.ids.has(k),this.map.has(k),this.ids.size,this.map.size];}
 collect(){const a:string[]=[];for(const k of this.ids)a.push(k);const b:string[]=[];for(const k of this.map.keys())b.push(k);const c:number[]=[];for(const v of this.map.values())c.push(v);return {a,b,c};}
 live(){const out:string[]=[];for(const k of this.ids){out.push(k);if(k==="a"){this.ids.delete("b");this.ids.add("d");}if(k==="c"){this.ids.clear();this.ids.add("e");}}return out;}
 liveMap(){const out:number[]=[];for(const v of this.map.values()){out.push(v);if(v===1){this.map.delete("b");this.map.set("c",33);this.map.set("d",4);}if(v===33){this.map.clear();this.map.set("e",5);}}return out;}
 pairs(){const out:Array<[string,number]>=[];for(const [k,v] of this.map)out.push([k,v]);return {out,spread:[...this.map],keys:[...this.map.keys()],values:[...this.map.values()],ids:[...this.ids]};}
 livePairs(){const out:Array<[string,number]>=[];for(const [k,v] of this.map){out.push([k,v]);if(k==="a"){this.map.delete("b");this.map.set("c",33);this.map.set("d",4);}if(k==="c"){this.map.clear();this.map.set("e",5);}}return out;}
 numeric(v:number){this.mixed.add(v);return Array.from(this.mixed);}
 tick(){this.count+=1;return this.count;}
 logic(v:string){return [v&&this.tick(),v||this.tick(),this.map.get("none")??this.tick(),this.tick()-this.tick(),this.count];}
 nullish(v:{x:number}|null|undefined){return [v,v?.x,v?.x??this.tick(),v===null,v===undefined];}
 splice(start:number,count:number){const a:number[]=[1,2,3];const removed=a.splice(start,count,8,9);return {a,removed};}
 clear(){this.ids.clear();this.map.clear();this.mixed.clear();this.count=0;}
}`;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-owned-collections-'));
try{
 const file=path.join(dir,'probe.ts');fs.writeFileSync(file,source);
 const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const oracleFile=path.join(dir,'oracle.mjs');fs.writeFileSync(oracleFile,js);
 const {CollectionProbe:Oracle}=await import(pathToFileURL(oracleFile).href);
 const className='CollectionProbe',methods=['add','erase','has','collect','live','liveMap','pairs','livePairs','numeric','tick','logic','nullish','splice','clear'];
 const {hir}=lowerOwnedHIR(file,{className,methods});assert(verifyOwnedHIR(hir).resetMethods.has('clear'));
 const bad=structuredClone(hir);bad.loops[0].kind='map';bad.loops[0].mode='direct';assert.throws(()=>verifyOwnedHIR(bad),/typed collection cursor/);
 const badBoth=structuredClone(hir);badBoth.loops[0].kind='map';badBoth.loops[0].receiverKind='map';assert.throws(()=>verifyOwnedHIR(badBoth),/typed collection cursor/);
 const badSpread=structuredClone(hir);badSpread.spreads[0].kind='array';assert.throws(()=>verifyOwnedHIR(badSpread),/typed collection cursor source proof/);
 const shadow=path.join(dir,'shadow.ts');fs.writeFileSync(shadow,'class Set<T>{}; export class Bad {private s=new Set<string>();run(){for(const x of this.s){} }}');assert.throws(()=>lowerOwnedHIR(shadow,{className:'Bad',methods:['run']}),/unsupported typed collection iteration/);
 let checks=0;
 for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const out=path.join(dir,target+opt+(target==='native'?'.node':'.wasm'));
  const opts={className,methods,out,opt};
  if(target==='native')compileOwnedClass(file,opts);else compileOwnedClassWasm(file,{...opts,sysroot:process.env.AXS_WASI_SYSROOT??path.resolve('build/g26/spatial-worker/build/wasm-sysroot/usr')});
  if(target==='wasm')assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(out))),[]);
  const {CollectionProbe}=await import(pathToFileURL(out+'.mjs').href);const a=new CollectionProbe(),b=new Oracle();
  const check=(name,...args)=>{assert.deepEqual(a[name](...args),b[name](...args),target+opt+' '+name);checks++;};
  for(let round=0;round<32;round++){
   for(const [k,v] of [['a',1],['b',2],['c',3],['x\ud800',6],['x\ufffd',7]])check('add',k,v);
   check('add','a',1);check('has','b');check('has','missing');check('collect');check('pairs');check('live');check('livePairs');check('collect');check('pairs');for(const [k,v] of [['a',1],['b',2],['c',3]])check('add',k,v);check('liveMap');check('collect');check('pairs');
   for(const n of [NaN,-0,+0,Infinity,-Infinity,NaN,1])check('numeric',n);
   check('logic','');check('logic','ok');for(const v of [null,undefined,{x:0},{x:9}])check('nullish',v);
   for(const [start,count] of [[NaN,Infinity],[-Infinity,1],[Infinity,2],[-1,2],[1.9,0],[-1.8,NaN]])check('splice',start,count);check('erase','missing');check('erase','e');check('collect');check('clear');check('collect');check('pairs');
  }
  a.dispose();
 }
 console.log('G26_OWNED_COLLECTIONS '+checks+' exact differential checks');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
