import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {interpret} from '../src/interpret.mjs';import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-edges-'));
try{
 const p=path.join(dir,'edges.ts');
 const code='export function run(n:number,flag:boolean):number{const a={x:1},b={x:2},c={x:3};const r={next:a};for(let i=0;i<n;i++){if(flag){r.next=b;}else{r.next=c;}r.next.x+=i;if(r.next===b){r.next=a;}else{r.next=b;}r.next.x+=1;}return a.x*10000+b.x*100+c.x;}';
 fs.writeFileSync(p,code);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
 let checks=0;
 for(const memory of ['auto','stack','scalar']){
  const c=compileIR(p,{target:'wasm',memory,budget:1}),w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(c,path.join(dir,memory+'.wasm'),{target:'wasm'})))).instance;
  assert.match(JSON.stringify(c.cir),/\$axs\$edge\$/);
  for(const n of [0,1,2,5,10,100])for(const flag of [false,true]){
    const expected=js.run(n,flag);assert.equal(w.exports.run(n,Number(flag)),expected);
    const v=interpret(c.cir,'run',[n,flag]);assert.equal(v.value,expected);assert.equal(v.allocations,v.releases);checks++;
  }
 }
 fs.writeFileSync(p,'export function bad(n:number):number{const a={x:1},r={next:a};while(n>0){r.next={x:n};n--;}return r.next.x;}');assert.throws(()=>compileIR(p));
 console.log('finite changing heap edges: '+checks+' differential cases, escaping new edge rejected');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
