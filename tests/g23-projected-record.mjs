import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-projected-')),file=path.join(dir,'src.ts');
const type='interface R {x:number;y:number;enabled:boolean;label:string;extra:{z:number};maybe?:number}';
const opts={entries:['run'],valueEntries:['run'],semanticAudit:true};
let checks=0;
try{
 fs.writeFileSync(file,type+'export function run(a:R,t:number){return {x:a.enabled?a.x*t:a.y,y:a.y-t};}');
 const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
 assert.deepEqual(c.hir.value_abi[0].params[0],{kind:'record',fields:[{name:'x',kind:'num'},{name:'y',kind:'num'},{name:'enabled',kind:'bool'}],projected:true});checks++;
 const load=async p=>(await import(pathToFileURL(p+'.mjs').href)).run;
 const engines=[await load(linkAddon(c,path.join(dir,'generic.node'))),await load(linkAddon(c,path.join(dir,'special.node'),{specializedFacade:true})),await load(linkIR(w,path.join(dir,'out.wasm'),{target:'wasm'}))];
 const edges=[-0,0,1,-1,Infinity,-Infinity,NaN,Number.MIN_VALUE,Number.MAX_VALUE];
 for(const fn of engines)for(const x of edges)for(const y of edges)for(const t of edges)for(const enabled of [true,false]){
  const a={x,y,enabled,label:'test',extra:{z:0}};Object.defineProperty(a,'maybe',{get(){throw Error('unused getter must not execute');}});
  assert.deepEqual(fn(a,t),{x:enabled?x*t:y,y:y-t});checks++;
 }
 for(const fn of engines)for(const bad of [null,{},new Proxy({x:1,y:2,enabled:true},{}),{x:1,y:2,enabled:1},{get x(){throw Error('getter invoked');},y:2,enabled:true},Object.create({x:1,y:2,enabled:true})]){assert.throws(()=>fn(bad,1),TypeError);checks++;}
 for(const body of ['a.x=2;return a.x;','a.x++;return a.x;','let b=a;return b.x;','return a.extra.z;','return a.maybe??0;','return a===a?1:0;','return {...a};','return a;','const b={a};return b.a.x;','return a["x"];','const f=()=>a.x;return f();']){
  fs.writeFileSync(file,type+'export function run(a:R){'+body+'}');assert.throws(()=>compileIR(file,opts));checks++;
 }
 console.log('G23_PROJECTED_RECORD '+JSON.stringify({checks,scope:'mixed-shape records, observed scalar fields only, no reference escape or mutation'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
