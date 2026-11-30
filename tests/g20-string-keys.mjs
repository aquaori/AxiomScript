import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-finite-keys-')),file=path.join(dir,'source.ts');let checks=0;
function run(bin,args){const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 const cases=[
 'export function run(n:number):number{const m=new Map<string,number>();m.set("a",n);m.set("b",n+1);return (m.get("a")??0)+m.size;}',
 'export function run(n:number):number{const m=new Map<string,number>();for(let i=0;i<n;i++)m.set(i%2===0?"😀":"\\ud800",i);return (m.get("😀")??-1)+(m.get("\\ud800")??-2)*10+m.size;}',
 'export function run(n:number):number{const m=new Set<string>();m.add("a");m.add(n>0?"a":"b");return m.size+(m.delete("a")?10:0)+(m.has("b")?100:0);}',
 'export function run(n:number):number{const m=new Map<string,number>();m.set("",1);m.set("\\u0000",2);m.set("\\u0061",3);m.set("a",n);return m.size*100+(m.get("a")??0)+(m.get("")??0)+(m.get("\\u0000")??0);}',
 'type U={kind:"a";x:number}|{kind:"b";y:number};export function run(n:number):number{const u:U=n>3?{kind:"a",x:n}:{kind:"b",y:n+1};return u.kind==="a"?u.x:u.y;}',
 'type U={tag:"😀";n:number;ok:boolean}|{tag:"\\ud800";m:number}|{tag:"";n:number};export function run(n:number):number{const u:U=n>3?{tag:"😀",n:n,ok:n>7}:n<0?{tag:"\\ud800",m:-n}:{tag:"",n:2*n};if("😀"===u.tag)return u.ok?u.n+1:u.n;if(u.tag!=="")return u.m;return u.n;}',
 'type U={kind:"a";v:number}|{kind:"b";v:number};export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const u:U=i%2===0?{v:i,kind:"a"}:{kind:"b",v:i+1};s+=u.kind==="a"?u.v:-u.v;}return s;}'
 ];
 for(const [i,s] of cases.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],dynamicMaps:true,finiteStringKeys:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'case'+i),{entry:'run'}),san=bin+'-san';run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,97,-3,0.5])for(const exe of [bin,san]){assert(Object.is(Number(run(exe,[n])),ref(n)),i+' '+n);checks++;}
 }
 for(const s of ['export function run(n:number):number{const m=new Map<string,number>();m.set(String(n),1);return m.size;}','export function run(n:number):number{const m=new Map<string,number>();m.set("a"+n,1);return m.size;}']){
  fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],dynamicMaps:true,finiteStringKeys:true}),/string key/);checks++;
 }
 const pre='type U={kind:"a";x:number}|{kind:"b";y:number};export function run(n:number):number{const u:U=n>0?{kind:"a",x:n}:{kind:"b",y:n};';
 for(const body of ['const v=u;return v.kind==="a"?v.x:v.y;}','if(u.kind==="a")u.x=5;return n;}','const v={u};return n;}','return u.kind.length;}','return u.x;}']){
  fs.writeFileSync(file,pre+body);assert.throws(()=>compileRegionGraph(file,{entries:['run'],finiteStringKeys:true}));checks++;
 }
 console.log('G20_FINITE_KEYS '+JSON.stringify({checks,negative:7,finiteUnionCases:3,asanUbsan:true,scope:'closed literal keys and immutable local finite scalar tagged unions; numeric IDs unobservable'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
