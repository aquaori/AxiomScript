import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {spawnSync} from 'node:child_process';
import {partitionBuild} from '../src/partition.mjs';import {choosePartition,levelConfig} from '../src/partition-cost.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g11-')),file=path.join(dir,'source.ts');
const source='export function heavy(n:number):number {let s=0;for(let i=0;i<n;i++){s+=(i%17)*(i%13);}return s;}\\n'+
'export function tiny(x:number):number{return x*x+1;}\\n'+
'export function map(input:Float64Array):Float64Array{const out=new Float64Array(input.length);for(let i=0;i<input.length;i++){out[i]=tiny(input[i]);}return out;}\\n'+
'let state=0; export function stateful(n:number):number{state+=n;return state;}\\n'+
'export function dynamic(n:number):number{let x=n;eval("x+=1");const f=new Function("x","return x*2");const m=new Map([[1,f(x)]]);try{throw 2;}catch(e){return m.get(1)+Number(e);}}\\n'+
'export function run(n:number):number{let s=heavy(n*1000)+dynamic(n);const a=map(Float64Array.from({length:100},(_,i)=>i+n));for(const v of a)s+=v;return s;}\\n';
fs.writeFileSync(file,source.replaceAll('\\n','\n'));
const load=p=>import(pathToFileURL(p).href);
let checks=0;
try{
 const b=await partitionBuild(file,path.join(dir,'o0'),{level:'O0'}),ref=await load(b.entry);assert.equal(b.report.nativeFunctions,0);
 const o=await partitionBuild(file,path.join(dir,'o2'),{level:'O2'}),app=await load(o.entry);
 assert(o.report.decisions.some(x=>x.name==='heavy'&&x.status==='native'));assert(o.report.decisions.some(x=>x.name==='stateful'&&x.status==='host'));
 assert(o.report.decisions.some(x=>x.name==='dynamic'&&x.status==='host'));assert.equal(o.report.fusedLoops,1);
 for(const x of [0,1,17,100,0.5,-1,NaN,Infinity,-0]){if(x!==Infinity){assert(Object.is(app.heavy(x),ref.heavy(x)));checks++;}assert(Object.is(app.dynamic(x),ref.dynamic(x)));checks++;}
 for(const n of [0,1,5,97]){assert.equal(app.run(n),ref.run(n));checks++;}
 const a=new Float64Array([0,-0,1,NaN,Infinity,2.5]);assert.deepEqual(app.map(a),ref.map(a));assert(app.__axs_stats.batchCalls>0);checks++;
 const custom=new Float64Array([1,2,3]);Object.defineProperty(custom,'length',{get(){return 2;}});const before=app.__axs_stats.batchCalls;assert.deepEqual(app.map(custom),ref.map(custom));assert.equal(app.__axs_stats.batchCalls,before);checks++;
 const sh=new Float64Array(new SharedArrayBuffer(24));sh.set([1,2,3]);assert.deepEqual(app.map(sh),ref.map(sh));assert.equal(app.__axs_stats.batchCalls,before);checks++;
 assert.equal(app.stateful(2),ref.stateful(2));assert.equal(app.stateful(5),ref.stateful(5));checks+=2;
 assert.equal(app.heavy('17'),ref.heavy('17'));assert(app.__axs_stats.host>0);checks++;
 const train={entry:'run',args:[[2],[3],[5],[7]]};
 const p=await partitionBuild(file,path.join(dir,'o4'),{level:'O4',training:train}),pmod=await load(p.entry);
 assert(fs.existsSync(path.join(dir,'o4','profile.json')));assert(p.report.decisions.some(x=>x.name==='heavy'&&x.candidates.some(c=>c.training?.length)));
 for(const n of [11,19,23,0.5,-1]){assert.equal(pmod.run(n),ref.run(n));checks++;}
 const reused=await partitionBuild(file,path.join(dir,'reuse'),{level:'O2',profilePath:path.join(dir,'o4','profile.json')});assert.equal((await load(reused.entry)).run(11),ref.run(11));checks++;
 const altered=path.join(dir,'changed.ts');fs.writeFileSync(altered,source+'\n// changed');await assert.rejects(partitionBuild(altered,path.join(dir,'mismatch'),{level:'O2',profilePath:path.join(dir,'o4','profile.json')}),/source mismatch/);
 assert.equal(choosePartition([{label:'x',available:true,training:[{hostNs:10,nativeNs:20,correct:true}]}],{calls:100,eligible:100},levelConfig('O4')).selected,null);
 assert.equal(choosePartition([{label:'x',available:true,training:[{hostNs:1000,nativeNs:300,correct:true}]}],{calls:100,eligible:100},levelConfig('O4')).selected,'x');
 const cli=spawnSync(process.execPath,['src/axs.mjs','partition',file,'--level','O1','--out',path.join(dir,'cli')],{encoding:'utf8'});assert.equal(cli.status,0,cli.stderr);
 assert.equal((await load(path.join(dir,'cli','app.mjs'))).run(13),ref.run(13));checks++;
 console.log('G11_TEST '+JSON.stringify({checks,autoPartition:true,batchFusion:true,profileReuse:true,hostFallback:true,levels:true,stats:app.__axs_stats,o4:p.report.decisions.map(x=>({name:x.name,status:x.status,reason:x.reason}))}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
