// Differential test on original Scene source + real dependency bundle.
// V8 uses esbuild solely for TS/module loading, AXS receives original files.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';import {spawnSync} from 'node:child_process';
import {compileIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});
const require=createRequire(path.join(root,'package.json')),esbuild=require('esbuild');
const git=args=>{const p=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);return p.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const opts={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true};
let seed=0x2617a2a9;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const m=()=>Array.from({length:6},()=>rand()*20-10),identity=[1,0,0,1,0,0],zero=[0,0,0,0,0,0],singular=[1,2,2,4,3,9],edges=[-0,0,NaN,Infinity,-Infinity,Number.MIN_VALUE,Number.MAX_VALUE,1e-12,.49999999999999994,-.5];
const matrices=[identity,zero,singular,...edges.map(x=>[x,0,0,1,x,x]),...Array.from({length:2048},m)];
const box=()=>{const minX=rand()*20,minY=rand()*20,width=rand()*10,height=rand()*10;return {minX,minY,maxX:minX+width,maxY:minY+height,width,height};};
const fixtures=[
 {file:'matrix.ts',name:'multiplyMatrices',cases:()=>matrices.map(x=>[x,m()])},
 {file:'matrix.ts',name:'transformPoint',cases:()=>matrices.map(x=>[x,rand()*10,rand()*10])},
 {file:'matrix.ts',name:'invertMatrix',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'isIdentityMatrix',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'matrixScale',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'transformBounds',cases:()=>matrices.map(x=>[x,box()]),alias:true},
 {file:'matrix.ts',name:'unionBounds',cases:()=>Array.from({length:2048},(_,i)=>[i%2?box():null,box()]),alias:true},
 {file:'eraseGeometry.ts',name:'quantizeInterval',cases:()=>[...edges.flatMap(x=>[[x,x],[x,0],[0,x]]),...Array.from({length:2048},()=>[rand()*2-0.5,rand()*2-0.5])]},
 {file:'dirtyRegionSet.ts',name:'merge',private:true,cases:()=>Array.from({length:2048},()=>[box(),box()])},
 {file:'spatialGridIndex.ts',name:'cellsForBounds',private:true,cases:()=>[[{minX:0,minY:0,maxX:1,maxY:1,width:1,height:1}],...Array.from({length:1024},()=>{const x=rand(),y=rand(),w=rand()*.2,h=rand()*.2;return [{minX:x,minY:y,maxX:x+w,maxY:y+h,width:w,height:h}];}),...edges.map(x=>[{minX:x,minY:x,maxX:x,maxY:x,width:0,height:0}])]}
];
const modules=new Map(),rows=[];
for(const fixture of fixtures){
 const rel=manifest.directory+'/'+fixture.file,entry=manifest.files.find(f=>f.path===rel);assert(entry);
 const file=path.join(root,rel),bytes=fs.readFileSync(file);
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
 if(!modules.has(fixture.file)){
  const privateExports=fixtures.filter(f=>f.file===fixture.file&&f.private).map(f=>f.name);
  const bundle=esbuild.buildSync({stdin:{contents:bytes.toString('utf8')+(privateExports.length?'\nexport {'+privateExports.join(',')+'};':''),resolveDir:path.dirname(file),sourcefile:file,loader:'ts'},bundle:true,write:false,platform:'node',format:'esm',tsconfig:opts.projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text;
  modules.set(fixture.file,await import('data:text/javascript;base64,'+Buffer.from(bundle).toString('base64')));
 }
 const js=modules.get(fixture.file)[fixture.name],cases=fixture.cases();assert.equal(typeof js,'function');
 const row={file:rel,name:fixture.name,cases:cases.length,correct:0,compiled:false,linked:false,validated:false};
 try{
  const c=compileIR(file,{...opts,entries:[fixture.name],valueEntries:[fixture.name]});row.compiled=true;
  const binary=linkAddon(c,path.join(out,fixture.name+'.node'),{opt:'3'});row.linked=true;
  const sdk=await import(pathToFileURL(binary+'.mjs').href),ax=sdk[fixture.name];
  const expected=cases.map(a=>js(...a));for(let i=0;i<cases.length;i++){const got=ax(...cases[i]);assert.deepEqual(got,expected[i],'case '+i);if(fixture.alias)assert.equal(got===cases[i][1],expected[i]===cases[i][1],'alias '+i);row.correct++;}
  row.validated=true;
  // Include all facade marshaling and result materialization costs.
  const run=fn=>{let checksum=0;for(const a of cases){const v=fn(...a);checksum+=v===null?0:typeof v==='object'?Object.values(v).reduce((n,x)=>n+Number(x),0):Number(v);}return checksum;};
  const want=run(js);for(let i=0;i<5;i++){assert(Object.is(run(ax),want));run(js);}
  const samples={v8:[],nativeFacade:[]};
  for(let i=0;i<9;i++)for(const [k,fn] of (i%2?[['nativeFacade',ax],['v8',js]]:[['v8',js],['nativeFacade',ax]])){const start=performance.now();assert(Object.is(run(fn),want));samples[k].push(performance.now()-start);}
  const med=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];row.timing={samples,ratio:med(samples.v8)/med(samples.nativeFacade)};
  const abi=c.hir.value_abi.find(x=>x.name===fixture.name),bulk=sdk[fixture.name+'_aggregate_batch'];
  if(bulk&&abi.output&&!abi.output.aliases?.length){
   const fields=abi.output.fields,arity=abi.params.reduce((s,p)=>s+(p.fields?.length??1),0),width=fields.length;
   row.batchAttempted=true;
   const pack=()=>{const dst=new Float64Array(cases.length*arity);let j=0;for(const a of cases)for(let i=0;i<a.length;i++){const f=abi.params[i].fields,v=a[i];if(f){for(const k of f)dst[j++]=Number(v[k.name]);}else dst[j++]=Number(v);}return dst;};
   const same=(a,b,label)=>{assert.equal(a.length,b.length);for(let i=0;i<a.length;i++)assert(Object.is(a[i],b[i]),label+' index '+i+': '+String(a[i])+' vs '+String(b[i]));};
   const input=pack(),nativeOut=new Float64Array(cases.length*width),nativeTags=new Float64Array(cases.length),oracleOut=new Float64Array(nativeOut.length),oracleTags=new Float64Array(nativeTags.length);
   const v8=()=>{for(let i=0;i<cases.length;i++){const v=js(...cases[i]);oracleTags[i]=v===null?0:1;for(let k=0;k<width;k++)oracleOut[i*width+k]=v===null?0:Number(v[fields[k].name]);}};
   const resident=()=>bulk(input,nativeOut,nativeTags),packRun=()=>bulk(pack(),nativeOut,nativeTags);
   v8();resident();same(nativeOut,oracleOut,'batch fields');same(nativeTags,oracleTags,'batch tags');
   const engines={v8,resident,pack:packRun},names=Object.keys(engines),times=Object.fromEntries(names.map(k=>[k,[]]));
   for(const f of Object.values(engines))for(let i=0;i<5;i++)f();
   for(let i=0;i<9;i++)for(let j=0;j<names.length;j++){const k=names[(i+j)%names.length],start=performance.now();engines[k]();times[k].push(performance.now()-start);}
   same(nativeOut,oracleOut,'batch fields');same(nativeTags,oracleTags,'batch tags');row.batchValidated=true;
   row.batch={rows:cases.length,arity,width,times,residentVsV8:med(times.v8)/med(times.resident),packVsV8:med(times.v8)/med(times.pack)};
  }
 }catch(e){row.error=String(e.message??e).slice(0,4000);}
 rows.push(row);console.log('SCENE_AGGREGATE '+JSON.stringify({...row,timing:row.timing&&{ratio:row.timing.ratio},batch:row.batch&&{rows:row.batch.rows,residentVsV8:row.batch.residentVsV8,packVsV8:row.batch.packVsV8}}));
}
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const summary={source:manifest.commit,total:rows.length,compiled:rows.filter(x=>x.compiled).length,linked:rows.filter(x=>x.linked).length,validated:rows.filter(x=>x.validated).length,cases:rows.reduce((n,x)=>n+x.cases,0),correct:rows.reduce((n,x)=>n+x.correct,0),batchAttempted:rows.filter(x=>x.batchAttempted).length,batchValidated:rows.filter(x=>x.batchValidated).length,scope:'unchanged source, ten original functions; facade cost included; not whole-engine restoration'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({summary,rows},null,2));console.log('SCENE_AGGREGATE_SUMMARY '+JSON.stringify(summary));
