import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-gc-')),file=path.join(dir,'source.ts');
const cases=[
 ['replace','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;let s=0;for(let i=0;i<n;i++){const p:R={x:i,next:null};p.next=p;if(i%7===0){h=p;}if(h!==null){s+=h.x;if(h.next===h)s+=1;}s+=p.x;}return s;}'],
 ['cross-shape','interface A{x:number;next:B|null} interface B{y:number;next:A|null} export function run(n:number):number{let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i,next:null};const b:B={y:i+1,next:a};a.next=b;if(i%13===0)h=a;if(h!==null&&h.next!==null){s+=h.next.y;if(h.next.next===h)s+=1;}}return s;}'],
 ['retain-all','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;for(let i=0;i<n;i++){h={x:i,next:h};}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;}'],
 ['continue','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;let s=0;for(let i=0;i<n;i++){const a:R={x:i,next:null};a.next=a;if(i%2===0){h=a;continue;}if(h!==null&&h.next===h)s+=h.x;s+=a.x;}return s;}'],
 ['nested','interface R{x:number;next:R|null} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){const root:R={x:i,next:null};root.next=root;let h:R|null=null;for(let j=0;j<17;j++){const a:R={x:j,next:root};if(j%2===0)h=a;else continue;}if(h!==null&&h.next===root)s+=h.x+root.x;if(root.next===root)s+=1;}return s;}'],
 ['old-to-young','interface R{x:number;next:R|null} export function run(n:number):number{const root:R={x:0,next:null};let s=0;for(let i=0;i<n;i++){const a:R={x:i,next:root};if(i%3===0)root.next=a;if(root.next!==null){s+=root.next.x;if(root.next.next===root)s+=1;}}return s;}'],
 ['nullable','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;let s=0;for(let i=0;i<n;i++){let a:R|null=null;if(i%2===0){a={x:i,next:null};h=a;}if(a!==null)s+=a.x;if(h!==null)s+=h.x;}return s;}']
];
let checks=0;
const exec=(bin,n)=>{const r=spawnSync(bin,[String(n)],{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return Number(r.stdout.trim());};
try{
 for(const [id,source] of cases){
  fs.writeFileSync(file,source);const js=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  for(const layout of ['aos','soa']){
   const r=compileRegionGraph(file,{entries:['run'],localGC:true,layout});assert.equal(r.functions.find(f=>f.name==='run').localGC,true);
   const bin=linkRegionGraph(r,path.join(dir,id+'-'+layout),{entry:'run'});
   const san=bin+'-san',c=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san],{encoding:'utf8'});assert.equal(c.status,0,c.stderr);
   for(const x of [0,1,127,128,129,500,10000])for(const b of [bin,san]){assert.equal(exec(b,x),js(x),id+' '+layout+' '+x);checks++;}
  }
 }
 console.log('G10_LOCAL_GC_TEST '+JSON.stringify({checks,cases:cases.length,layouts:2,sanitized:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
