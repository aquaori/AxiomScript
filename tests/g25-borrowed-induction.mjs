import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-borrowed-induction-')),file=path.join(dir,'src.ts'),req=createRequire(import.meta.url);
const cases=[
 ['start','for(let i=2;i<a.length;i++)s+=a[i]??0;',true],
 ['stride','for(let i=1;i<a.length/1.5;i++)s+=a[i]??0;',true],
 ['branch','for(let i=1;i<a.length;){if((a[i]??0)===3)break;else i++;s+=a[i]??0;}',false],
 ['negative','for(let i=-1;i<a.length;i++)s+=a[i]??0;',false],
 ['negzero','for(let i=-0;i<a.length;i++)s+=a[i]??0;',false],
 ['fraction','for(let i=0.5;i<a.length;i++)s+=a[i]??0;',false],
 ['smallstride','for(let i=0;i<a.length/0.5;i++)s+=a[i]??0;',false],
 ['step','for(let i=0;i<a.length;i+=2)s+=a[i]??0;',false],
 ['stores','for(let i=0;i<a.length;i++){if((a[i]??0)===3)i++;s+=a[i]??0;}',false]
];
let checks=0;
try{
 const source=cases.map(([name,body])=>'export function '+name+'(a:Float64Array):number{let s=0;'+body+'return s;}').join('\n');
 fs.writeFileSync(file,source);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const c=compileIR(file),base=compileIR(file,{induction:false}),w=compileIR(file,{target:'wasm'}),wbase=compileIR(file,{target:'wasm',induction:false});
 assert.deepEqual(c.cir,base.cir);assert.deepEqual(w.cir,wbase.cir);
 for(const [name,,proved] of cases){const match=c.llvm.match(new RegExp('define [^\\n]*@axs_(?:checked|fn)_'+name+'\\([^]*?\\n}'));assert(match,name);assert.equal(/%w\d+ = add i64 %w\d+, 1/.test(match[0]),proved,name+' proof');checks++;}
 const fast=req(linkAddon(c,path.join(dir,'fast.node'),{opt:'3'})),slow=req(linkAddon(base,path.join(dir,'slow.node'),{opt:'3'}));
 const wasm=[];for(const [i,r] of [w,wbase].entries())wasm.push((await WebAssembly.instantiate(fs.readFileSync(linkIR(r,path.join(dir,i+'.wasm'),{target:'wasm',opt:'3'})))).instance.exports);
 for(const n of [0,1,2,3,4,7,63,256,1024]){
  const a=Float64Array.from({length:n},(_,i)=>i%11-3);
  for(const [name] of cases){const exp=js[name](a);assert(Object.is(fast[name](a),exp));assert(Object.is(slow[name](a),exp));assert(Object.is(interpret(c.cir,name,[a],{fuel:10000000}).value,exp));checks+=3;
   for(const m of wasm){const at=Number(m.__heap_base.value);if(at+a.byteLength>m.memory.buffer.byteLength)m.memory.grow(Math.ceil((at+a.byteLength-m.memory.buffer.byteLength)/65536));new Float64Array(m.memory.buffer,at,n).set(a);assert(Object.is(m[name](at,n),exp));checks++;}
  }
 }
 console.log('G25_BORROWED_INDUCTION '+JSON.stringify({checks,proofs:cases.filter(x=>x[2]).length,rejectedProofs:cases.filter(x=>!x[2]).length}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
