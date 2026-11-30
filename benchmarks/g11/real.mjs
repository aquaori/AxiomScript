// Unmodified upstream source modules pinned by commit. The workload driver
// is ours; do not report the result as the entire upstream package benchmark.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {partitionProject} from '../../src/partition-project.mjs';import {timing,compare} from '../g4/stats.mjs';
const root=path.resolve('build/g11-real'),repo=path.join(root,'upstream'),src=path.join(root,'source');fs.mkdirSync(src,{recursive:true});
const pin='24c015e4d894ee44af6cf6a2cc9e300b1885b0d9';
function run(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout;}
run('git',['init',repo]);run('git',['-C',repo,'fetch','--depth=1','https://github.com/d3/d3-array.git',pin]);
const paths=['deviation.js','variance.js','mean.js','sum.js'];
for(const f of paths)fs.writeFileSync(path.join(src,f),run('git',['-C',repo,'show',pin+':src/'+f]));
const file=path.join(src,'app.ts');fs.writeFileSync(file,'import deviation from "./deviation.js";import mean from "./mean.js";import sum from "./sum.js";export function run(n:number):number{let s=0;for(let j=0;j<100;j++){const data=Array.from({length:1000},(_,i)=>(i%31)+n+j);s+=deviation(data)+mean(data)+sum(data);}return s;}');
const builds={};for(const level of ['O0','O2','O3'])builds[level]=await partitionProject(file,path.join(root,level),{level});
const driver=path.join(root,'driver.mjs');fs.writeFileSync(driver,'import {pathToFileURL} from "node:url";import {performance} from "node:perf_hooks";const m=await import(pathToFileURL(process.argv[2]));for(let i=0;i<20;i++){const t=performance.now(),v=m.run(Number(process.argv[3]));console.log(JSON.stringify([v,performance.now()-t]));}');
const rows=[];for(const n of [0,17,101]){const raw={O0:[],O2:[],O3:[]},keys=Object.keys(raw);let expected;
 for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length],a=run(process.execPath,[driver,builds[k].entry,String(n)]).trim().split('\n').map(JSON.parse);expected??=a[0][0];assert(a.every(x=>Object.is(x[0],expected)));raw[k].push(a.slice(8).map(x=>x[1]));}
 const stats=Object.fromEntries(keys.map(k=>[k,timing(raw[k])])),r={n,ms:Object.fromEntries(keys.map(k=>[k,stats[k].medianMs])),ratios:Object.fromEntries(keys.map(k=>[k,compare(stats.O0,stats[k]).ratio]))};rows.push(r);
}
const report={pin,paths,rows,builds:Object.fromEntries(Object.entries(builds).map(([k,v])=>[k,{modules:v.report.modules,nativeFunctions:v.report.nativeFunctions,fusedLoops:v.report.fusedLoops}])),limits:'Actual unchanged d3-array source modules, custom complete driver, not the full package or official benchmark; untyped functions may all remain residual.'};fs.writeFileSync(path.join(root,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G11_REAL '+JSON.stringify(report));
