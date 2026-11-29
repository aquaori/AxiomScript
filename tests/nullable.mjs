import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-nullable-'));
try{
 const p=path.join(dir,'nullable.ts');
 const code='interface P{x:number} interface R{next:P|null} export function f(n:number,flag:boolean):number{const a={x:1},b={x:2};const r:R={next:a};let q:P|null=null;for(let i=0;i<n;i++){if(flag){r.next=b;q=a;}else{r.next=null;q=null;}const v=r.next;if(v!==null){v.x+=i;}if(q!==null){q.x+=1;}if(r.next===null){a.x+=2;}}return a.x*100+b.x;}';
 fs.writeFileSync(p,code);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 const c=compileIR(p,{target:'wasm',budget:1});
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,'nullable.wasm'),{target:'wasm'})))).instance;
 for(const n of [0,1,2,10,50])for(const flag of [false,true]){
   const expected=js.f(n,flag);assert.equal(w.exports.f(n,Number(flag)),expected);const v=interpret(c.cir,'f',[n,flag]);assert.equal(v.value,expected);assert.equal(v.allocations,v.releases);
 }
 console.log('nullable finite aliases and heap edges: 10 differential cases');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
