// Original project modules and real project declarations, no source rewrite in AXS.
// V8-only test instrumentation exports private names after transpilation.
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createHash} from 'node:crypto';import {createRequire} from 'node:module';
import {performance} from 'node:perf_hooks';import {spawnSync} from 'node:child_process';
import {ts} from '../../src/compiler.mjs';import {compileIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath),require=createRequire(import.meta.url);
fs.mkdirSync(out,{recursive:true});const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const options={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true};
let seed=0x67124a90;function rand(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;}
const point=()=>({x:rand(),y:rand(),p:rand(),lamport:Math.floor(rand()*1000)});
const box=()=>{const minX=rand()*20,minY=rand()*20,width=rand()*10,height=rand()*10;return {minX,minY,maxX:minX+width,maxY:minY+height,width,height};};
const nums=[-Infinity,-Number.MAX_VALUE,-1,-0,0,.5,1,0xfe00,0xfe0f,0xe0100,0xe01ef,0x1f3fb,0x1f3ff,0x1f1e6,0x1f1ff,Infinity,NaN];
const fixtures=[
 {file:'eraseGeometry.ts',name:'distanceToSegmentSquared',cases:()=>[[0,0,0,0,0,0],[0,0,0,0,1,1],...Array.from({length:2048},()=>Array.from({length:6},()=>rand()*200-100)),...nums.map(n=>[n,0,1,0,1,1])]},
 {file:'eraseGeometry.ts',name:'touchesEraser',record:true,cases:()=>[...Array.from({length:2048},(_,i)=>[rand(),rand(),Array.from({length:i%29},point),rand()*400,1920,1080]),...nums.flatMap(n=>[[],[point()],Array.from({length:7},point)].map(p=>[n,0,p,10,1920,1080]))]},
 ...['isVariationSelector','isEmojiModifier','isRegionalIndicator'].map(name=>({file:'graphemes.ts',name,cases:()=>[...nums.flatMap(n=>[n,n-1,n+1]),...Array.from({length:2048},()=>Math.floor(rand()*0x110000))].map(n=>[n])})),
 {file:'dirtyRegionSet.ts',name:'intersects',record:true,cases:()=>[[{minX:0,minY:0,maxX:1,maxY:1,width:1,height:1},{minX:1,minY:1,maxX:2,maxY:2,width:1,height:1}],...Array.from({length:2048},()=>[box(),box()])]}
];
const rows=[];
for(const f of fixtures){
 const rel=manifest.directory+'/'+f.file,entry=manifest.files.find(x=>x.path===rel);assert(entry);
 const file=path.join(root,rel),bytes=fs.readFileSync(file);
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
 const oracle=ts.transpileModule(bytes.toString('utf8')+'\nexport {'+f.name+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const js=(await import('data:text/javascript;base64,'+Buffer.from(oracle).toString('base64')))[f.name];
 assert.equal(typeof js,'function');
 const cases=f.cases(),row={file:rel,name:f.name,cases:cases.length,correct:0,compiled:false,linked:false,validated:false};
 try{
  const result=compileIR(file,{...options,entries:[f.name],...(f.record?{valueEntries:[f.name]}:{})});
  row.compiled=true;const ax=require(linkAddon(result,path.join(out,f.name+'.node'),{opt:'3'}))[f.name];row.linked=true;
  const schema=result.hir.value_abi.find(e=>e.name===f.name)?.params??result.exports[0].params.map(kind=>({kind}));
  row.schema=schema;
  const pack=args=>args.flatMap((v,i)=>{const p=schema[i];if(p.kind==='record')return p.fields.map(k=>v[k.name]);if(p.kind==='record_array')return [Float64Array.from(v.flatMap(x=>p.fields.map(k=>x[k.name])))];return [v];});
  const packed=cases.map(pack),expected=cases.map(a=>js(...a));
  for(let i=0;i<cases.length;i++){assert(Object.is(ax(...packed[i]),expected[i]),'case '+i);row.correct++;}
  row.validated=true;
  // Separate host-boundary and already-packed costs. Both include N-API.
  const samples={v8:[],nativeResident:[],nativePack:[]},engines={v8:()=>{let sum=0;for(const a of cases)sum+=Number(js(...a));return sum;},nativeResident:()=>{let sum=0;for(const a of packed)sum+=Number(ax(...a));return sum;},nativePack:()=>{let sum=0;for(const a of cases)sum+=Number(ax(...pack(a)));return sum;}};
  const want=expected.reduce((s,x)=>s+Number(x),0);
  for(const fn of Object.values(engines))for(let i=0;i<5;i++)assert(Object.is(fn(),want));
  const names=Object.keys(engines);
  for(let i=0;i<9;i++)for(let j=0;j<names.length;j++){const name=names[(i+j)%names.length],start=performance.now();assert(Object.is(engines[name](),want));samples[name].push(performance.now()-start);}
  const med=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
  row.timing={samples,medianMs:Object.fromEntries(names.map(k=>[k,med(samples[k])])),residentVsV8:med(samples.v8)/med(samples.nativeResident),packVsV8:med(samples.v8)/med(samples.nativePack)};
 }catch(e){row.error=String(e.message??e).slice(0,4000);}
 rows.push(row);console.log('SCENE_KERNEL '+JSON.stringify({...row,timing:row.timing&&{residentVsV8:row.timing.residentVsV8,packVsV8:row.timing.packVsV8}}));
}
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const summary={source:manifest.commit,sourceBlobsVerified:true,scope:'six preselected private callables; original source and types; not whole Scene behavior or project restoration',total:fixtures.length,compiled:rows.filter(x=>x.compiled).length,linked:rows.filter(x=>x.linked).length,validated:rows.filter(x=>x.validated).length,cases:rows.reduce((n,x)=>n+x.cases,0),correct:rows.reduce((n,x)=>n+x.correct,0),cpu:os.cpus()[0]?.model,node:process.version};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({summary,rows},null,2));console.log('SCENE_KERNEL_SUMMARY '+JSON.stringify(summary));
