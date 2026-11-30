// Compare local mark-sweep to the ordinary region path on a conditional
// retention workload, and retain-all as an adversarial memory control.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';import {median} from '../g4/stats.mjs';
const dir=path.resolve('build/g10/gc');fs.mkdirSync(dir,{recursive:true});const rows=[];
const cases=[
 ['conditional-retention','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;let s=0;for(let i=0;i<n;i++){const p:R={x:i,next:null};p.next=p;if(i%7===0)h=p;if(h!==null){s+=h.x;if(h.next===h)s+=1;}s+=p.x;}return s;}',1000000],
 ['retain-all','interface R{x:number;next:R|null} export function run(n:number):number{let h:R|null=null;for(let i=0;i<n;i++){h={x:i,next:h};}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;}',300000]
];
for(const [id,source,n] of cases){
 const folder=path.join(dir,id);fs.mkdirSync(folder,{recursive:true});const file=path.join(folder,'source.ts'),app=path.join(folder,'v8.mjs');fs.writeFileSync(file,source);
 fs.writeFileSync(app,ts.transpileModule(source+'\nconsole.log(run(Number(process.argv[2])));',{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText);
 const engines={v8:[process.execPath,app]},res={};
 for(const [k,opts] of [['region',{}],['localGC',{localGC:true}]]){
  const r=compileRegionGraph(file,{entries:['run'],...opts}),bin=linkRegionGraph(r,path.join(folder,k),{entry:'run'});engines[k]=[bin];
 }
 const expected=Number(spawnSync(process.execPath,[app,String(n)],{encoding:'utf8'}).stdout.trim()),keys=Object.keys(engines);
 for(let i=0;i<3;i++)for(let j=0;j<keys.length;j++){
  const k=keys[(i+j)%keys.length],rss=path.join(folder,k+'.rss'),t=performance.now(),r=spawnSync('/usr/bin/time',['-f','%M','-o',rss,...engines[k],String(n)],{encoding:'utf8',timeout:120000});
  assert.equal(r.status,0,r.stderr);assert.equal(Number(r.stdout.trim()),expected);
  (res[k]??={wallMs:[],rssKiB:[]}).wallMs.push(performance.now()-t);res[k].rssKiB.push(Number(fs.readFileSync(rss,'utf8')));
 }
 for(const v of Object.values(res)){v.medianWallMs=median(v.wallMs);v.medianRssKiB=median(v.rssKiB);}
 const row={id,n,expected,res};rows.push(row);console.log('G10_GC '+JSON.stringify(row));
}
fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({cpu:os.cpus()[0]?.model,rows,limits:'cold full process wall/RSS; fixed-shape local graph only; collector disabled when ring reuse or rollback selected; retain-all deliberately exposes overhead'},null,2)+'\n');
