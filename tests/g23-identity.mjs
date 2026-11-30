import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-identity-')),file=path.join(dir,'src.ts');
const opts={entries:['record','tuple','triple'],valueEntries:['record','tuple','triple'],semanticAudit:true};let checks=0;
try{
 fs.writeFileSync(file,'interface R{x:number;y:number} export function record(a:R,b:R):boolean{return a===b||(a.x===b.x&&a.y===b.y);} export function tuple(a:[number,number],b:[number,number]):boolean{return a===b||(a[0]===b[0]&&a[1]===b[1]);} export function triple(a:R,b:R,c:R):number{return (a===b?1:0)+(b!==c?2:0)+(a===c?4:0)+(b===a?8:0);}');
 const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 assert.deepEqual(c.hir.value_abi.find(f=>f.name==='triple').identityPairs,[{left:0,right:1},{left:1,right:2},{left:0,right:2}]);checks++;
 assert.throws(()=>compileIR(file,{...opts,batch:true}),/identity witness/);checks++;
 const load=async p=>import(pathToFileURL(p+'.mjs').href);
 const engines=[await load(linkAddon(c,path.join(dir,'generic.node'))),await load(linkAddon(c,path.join(dir,'special.node'),{specializedFacade:true})),await load(linkIR(w,path.join(dir,'out.wasm'),{target:'wasm'}))];
 const edges=[-0,0,1,-1,Infinity,-Infinity,NaN,Number.MIN_VALUE,Number.MAX_VALUE];
 const rs=edges.flatMap(x=>edges.map(y=>({x,y}))),ts=rs.map(r=>[r.x,r.y]);
 for(const e of engines){
  for(let i=0;i<rs.length;i++){const a=rs[i],t=ts[i];assert(e.record(a,a));assert(e.tuple(t,t));checks+=2;
   for(let j=0;j<rs.length;j++){const b=rs[j],u=ts[j];assert.equal(e.record(a,b),a===b||a.x===b.x&&a.y===b.y);assert.equal(e.tuple(t,u),t===u||t[0]===u[0]&&t[1]===u[1]);checks+=2;}
  }
  const a={x:NaN,y:0},b={x:NaN,y:0},d={x:NaN,y:0};for(const x of [a,b,d])for(const y of [a,b,d])for(const z of [a,b,d]){assert.equal(e.triple(x,y,z),(x===y?1:0)+(y!==z?2:0)+(x===z?4:0)+(y===x?8:0));checks++;}
  const proxy=new Proxy(a,{});assert.throws(()=>e.record(proxy,proxy),TypeError);checks++;
 }
 for(const body of ['a=b;return a===b;','a.x=1;return a===b;','const c=a;return a===b;','const c={a};return a===b;','const f=()=>a===b;return f();']){
  fs.writeFileSync(file,'interface R{x:number;y:number} export function run(a:R,b:R):boolean{'+body+'}');
  assert.throws(()=>compileIR(file,{entries:['run'],valueEntries:['run'],semanticAudit:true}));checks++;
 }
 console.log('G23_IDENTITY '+JSON.stringify({checks,scope:'immutable flat record and tuple call-level equality witnesses; no persistent identity, raw row batch disabled'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
