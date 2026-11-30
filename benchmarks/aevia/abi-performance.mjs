// Match the previous project aggregate + persistent workloads, using the
// exact same source, HIR/CIR, validation, input packer and output semantics
// for every candidate. No native-only shortcut in the facade measurement.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';import {spawnSync} from 'node:child_process';import os from 'node:os';
import {compileIR,linkIR} from '../../src/axs.mjs';import {compilePersistentClass} from '../../src/persistent-class.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2),manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);fs.mkdirSync(out,{recursive:true});
const require=createRequire(path.join(root,'package.json')),esbuild=require('esbuild');
const git=args=>{const p=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);return p.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const opts={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true};
const variants={baseline:{},static:{specializedFacade:true},lto:{lto:true},combined:{lto:true,specializedFacade:true},scratch:{specializedFacade:true,reuseResultBuffer:true},scratchLto:{specializedFacade:true,reuseResultBuffer:true,lto:true},dynamic:{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true},lookup:{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true,lookup:true,fastReserve:true}};
const modules=new Map(),rows=[];
async function oracle(name,privateNames=[]){
 if(modules.has(name))return modules.get(name);
 const rel=manifest.directory+'/'+name,file=path.join(root,rel),bytes=fs.readFileSync(file),entry=manifest.files.find(x=>x.path===rel);assert(entry);
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
 const code=esbuild.buildSync({stdin:{contents:bytes.toString('utf8')+(privateNames.length?'\nexport {'+privateNames.join(',')+'};':''),resolveDir:path.dirname(file),sourcefile:file,loader:'ts'},bundle:true,write:false,platform:'node',format:'esm',tsconfig:opts.projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text;
 const js=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));modules.set(name,js);return js;
}
async function build(c,name,classMode=false){
 const result={};for(const [k,v] of Object.entries(variants)){const f=linkAddon(c,path.join(out,name+'-'+k+'.node'),{opt:'3',...v});result[k]=await import(pathToFileURL(f+(classMode?'.class.mjs':'.mjs')).href);}
 return result;
}
const med=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
function measure(name,scope,engines,verify,repeat=8){
 const keys=Object.keys(engines),samples=Object.fromEntries(keys.map(k=>[k,[]]));for(const k of keys){verify(k);for(let j=0;j<5;j++)for(let n=0;n<repeat;n++)engines[k]();}
 // 15 Latin-square rotated rounds; same repeat count for all candidates.
 for(let i=0;i<15;i++)for(let j=0;j<keys.length;j++){const k=keys[(i+j)%keys.length],start=performance.now();for(let n=0;n<repeat;n++)engines[k]();samples[k].push((performance.now()-start)/repeat);}
 for(const k of keys)verify(k);
 const ratios=Object.fromEntries(keys.filter(k=>k!=='v8').map(k=>[k,med(samples.v8)/med(samples[k])]));
 const paired=Object.fromEntries(keys.filter(k=>!['v8','baseline'].includes(k)).map(k=>[k,{delta:ratios[k]-ratios.baseline,medianPairedDelta:med(samples.v8.map((v,i)=>v/samples[k][i]-v/samples.baseline[i])),wins:samples[k].filter((v,i)=>v<samples.baseline[i]).length}]));
 const previous=keys.filter(k=>['baseline','static','lto','combined','scratch','scratchLto','row','rowCombined'].includes(k)).sort((a,b)=>med(samples[a])-med(samples[b]))[0];const wasmVsPrevious=keys.includes('wasm')?{previous,ratio:med(samples[previous])/med(samples.wasm),wins:samples.wasm.filter((v,i)=>v<samples[previous][i]).length}:null;
 const dynamicVsPrevious=keys.includes('dynamic')?{previous,ratio:med(samples[previous])/med(samples.dynamic),wins:samples.dynamic.filter((v,i)=>v<samples[previous][i]).length}:null;
 const candidates=Object.fromEntries(keys.filter(k=>!['v8','baseline','static','lto','combined','scratch','scratchLto','row','rowCombined'].includes(k)).map(k=>[k,{previous,ratio:med(samples[previous])/med(samples[k]),wins:samples[k].filter((v,i)=>v<samples[previous][i]).length}]));
 const row={name,scope,repeat,samples,ratios,paired,wasmVsPrevious,dynamicVsPrevious,candidates,previous};rows.push(row);console.log('ABI_PERF '+JSON.stringify({...row,samples:undefined}));return row;
}
let seed=0x2617a2a9;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const m=()=>Array.from({length:6},()=>rand()*20-10),identity=[1,0,0,1,0,0],zero=[0,0,0,0,0,0],singular=[1,2,2,4,3,9],edges=[-0,0,NaN,Infinity,-Infinity,Number.MIN_VALUE,Number.MAX_VALUE,1e-12,.49999999999999994,-.5];
const matrices=[identity,zero,singular,...edges.map(x=>[x,0,0,1,x,x]),...Array.from({length:2048},m)];
// Preserve prior fixtures and exact random draw order.
const originalBox=()=>{const minX=rand()*20,minY=rand()*20,width=rand()*10,height=rand()*10;return {minX,minY,maxX:minX+width,maxY:minY+height,width,height};};
const fixtures=[
 {file:'matrix.ts',name:'multiplyMatrices',cases:()=>matrices.map(x=>[x,m()])},
 {file:'matrix.ts',name:'transformPoint',cases:()=>matrices.map(x=>[x,rand()*10,rand()*10])},
 {file:'matrix.ts',name:'invertMatrix',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'isIdentityMatrix',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'matrixScale',cases:()=>matrices.map(x=>[x])},
 {file:'matrix.ts',name:'transformBounds',cases:()=>matrices.map(x=>[x,originalBox()]),alias:true},
 {file:'matrix.ts',name:'unionBounds',cases:()=>Array.from({length:2048},(_,i)=>[i%2?originalBox():null,originalBox()]),alias:true},
 {file:'eraseGeometry.ts',name:'quantizeInterval',cases:()=>[...edges.flatMap(x=>[[x,x],[x,0],[0,x]]),...Array.from({length:2048},()=>[rand()*2-0.5,rand()*2-0.5])]},
 {file:'dirtyRegionSet.ts',name:'merge',private:true,cases:()=>Array.from({length:2048},()=>[originalBox(),originalBox()])},
 {file:'spatialGridIndex.ts',name:'cellsForBounds',private:true,cases:()=>[[{minX:0,minY:0,maxX:1,maxY:1,width:1,height:1}],...Array.from({length:1024},()=>{const x=rand(),y=rand(),w=rand()*.2,h=rand()*.2;return [{minX:x,minY:y,maxX:x+w,maxY:y+h,width:w,height:h}];}),...edges.map(x=>[{minX:x,minY:x,maxX:x,maxY:x,width:0,height:0}])]}
];
let checks=0;
const same=(a,b)=>{assert.equal(a.length,b.length);for(let i=0;i<a.length;i++)assert(Object.is(a[i],b[i]),'lane '+i);};
for(const f of fixtures){
 const file=path.join(root,manifest.directory,f.file),js=(await oracle(f.file,fixtures.filter(x=>x.file===f.file&&x.private).map(x=>x.name)))[f.name],cases=f.cases(),expected=cases.map(a=>js(...a));
 const c=compileIR(file,{...opts,entries:[f.name],valueEntries:[f.name]}),sdks=await build(c,f.name),funcs={v8:js,...Object.fromEntries(Object.entries(sdks).map(([k,v])=>[k,v[f.name]]))};
 const w=compileIR(file,{...opts,entries:[f.name],valueEntries:[f.name],target:'wasm'});assert.deepEqual(w.cir,c.cir);
 const wp=linkIR(w,path.join(out,f.name+'.wasm'),{target:'wasm',opt:'3',wasmLookup:true});
 if(fs.existsSync(wp+'.mjs')){const sdk=await import(pathToFileURL(wp+'.mjs').href);if(sdk[f.name])funcs.wasm=sdk[f.name];const l=await import(pathToFileURL(wp+'.lookup.mjs').href);if(l[f.name])funcs.wasmLookup=l[f.name];const shape=await import(pathToFileURL(wp+'.shape.mjs').href);if(shape[f.name])funcs.wasmShape=shape[f.name];}
 for(const [k,fn] of Object.entries(funcs))for(let i=0;i<cases.length;i++){const a=cases[i],got=fn(...a);assert.deepEqual(got,expected[i],k+' '+f.name+' '+i);if(f.alias)assert.equal(got===a[1],expected[i]===a[1]);checks++;}
 const run=fn=>{let checksum=0;for(const a of cases){const v=fn(...a);checksum+=v===null?0:typeof v==='object'?Object.values(v).reduce((n,x)=>n+Number(x),0):Number(v);}return checksum;};
 const want=run(js),engines=Object.fromEntries(Object.entries(funcs).map(([k,fn])=>[k,()=>run(fn)]));
 measure(f.name,'ordinary logical facade incl materialized result',engines,k=>assert(Object.is(engines[k](),want)),4);
 const abi=c.hir.value_abi.find(x=>x.name===f.name),bulkName=f.name+'_aggregate_batch';
 if(!sdks.baseline[bulkName]||abi.output.aliases?.length)continue;
 const fields=abi.output.fields,arity=abi.params.reduce((s,p)=>s+(p.fields?.length??1),0),width=fields.length;
 const pack=()=>{const dst=new Float64Array(cases.length*arity);let j=0;for(const a of cases)for(let i=0;i<a.length;i++){const f=abi.params[i].fields,v=a[i];if(f){for(const k of f)dst[j++]=Number(v[k.name]);}else dst[j++]=Number(v);}return dst;};
 const input=pack(),outputs=Object.fromEntries(Object.keys(funcs).map(k=>[k,{data:new Float64Array(cases.length*width),tags:new Float64Array(cases.length)}]));
 const v8=()=>{const {data,tags}=outputs.v8;for(let i=0;i<cases.length;i++){const v=js(...cases[i]);tags[i]=v===null?0:1;for(let k=0;k<width;k++)data[i*width+k]=v===null?0:Number(v[fields[k].name]);}};
 v8();for(const scope of ['resident','pack']){
 const engines={v8,...Object.fromEntries(Object.entries(sdks).map(([k,sdk])=>[k,()=>sdk[bulkName](scope==='pack'?pack():input,outputs[k].data,outputs[k].tags)]))};
 measure(f.name,'batch '+scope,engines,k=>{engines[k]();same(outputs[k].data,outputs.v8.data);same(outputs[k].tags,outputs.v8.tags);checks+=outputs[k].data.length+outputs[k].tags.length;},8);
 }
}
const name='DirtyRegionSet',file=path.join(root,manifest.directory,'dirtyRegionSet.ts'),JS=(await oracle('dirtyRegionSet.ts',['merge']))[name],c=compilePersistentClass(file,{...opts,className:name,methods:['add','clear','toArray','shouldRenderFull']}),sdks=await build(c,name,true);
seed=0x3f2e9c71;const ops=Array.from({length:4096},(_,i)=>{const minX=rand()*2000,minY=rand()*1000,width=rand()*80,height=rand()*80;return {clear:i%97===0,box:{minX,minY,maxX:minX+width,maxY:minY+height,width,height},candidates:Math.floor(rand()*100),visible:Math.floor(rand()*100)};});
const coalesced=compilePersistentClass(file,{...opts,className:name,methods:['add','clear','toArray','shouldRenderFull'],persistentRowCoalesce:true});
for(const [k,v] of Object.entries({row:{},rowCombined:{lto:true,specializedFacade:true}})){const f=linkAddon(coalesced,path.join(out,name+'-'+k+'.node'),{opt:'3',...v});sdks[k]=await import(pathToFileURL(f+'.class.mjs').href);}
const cached=compilePersistentClass(file,{...opts,className:name,methods:['add','clear','toArray','shouldRenderFull'],persistentRowCoalesce:true,persistentHeaderCache:true});
const cp=linkAddon(cached,path.join(out,name+'-header.node'),{opt:'3',specializedFacade:true,lookup:true,fastReserve:true,lto:true});sdks.header=await import(pathToFileURL(cp+'.class.mjs').href);
const hp=linkAddon(cached,path.join(out,name+'-handle.node'),{opt:'3',specializedFacade:true,nativeStateHandle:true,lto:true});sdks.nativeHandle=await import(pathToFileURL(hp+'.class.mjs').href);
const pw=compilePersistentClass(file,{...opts,className:name,methods:['add','clear','toArray','shouldRenderFull'],persistentRowCoalesce:true,target:'wasm'}),pwp=linkIR(pw,path.join(out,name+'.wasm'),{target:'wasm',opt:'3',wasmLookup:true});
sdks.wasm=await import(pathToFileURL(pwp+'.class.mjs').href);sdks.wasmLookup=await import(pathToFileURL(pwp+'.lookup.class.mjs').href);
const cw=compilePersistentClass(file,{...opts,className:name,methods:['add','clear','toArray','shouldRenderFull'],persistentRowCoalesce:true,persistentHeaderCache:true,target:'wasm'}),cwp=linkIR(cw,path.join(out,name+'-header.wasm'),{target:'wasm',opt:'3',wasmLookup:true});sdks.headerWasm=await import(pathToFileURL(cwp+'.lookup.class.mjs').href);
const classes={v8:JS,...Object.fromEntries(Object.entries(sdks).map(([k,v])=>[k,v[name]]))};
for(const [k,C] of Object.entries(classes)){const ax=new C(),js=new JS();for(const x of ops){if(x.clear){ax.clear();js.clear();}else{ax.add(x.box);js.add(x.box);}assert.deepEqual(ax.toArray(),js.toArray(),k);assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible),js.shouldRenderFull(1920,1080,x.candidates,x.visible));assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible,true),js.shouldRenderFull(1920,1080,x.candidates,x.visible,true));checks+=3;}ax.dispose?.();}
function workload(C){const x=new C();let s=0;for(const op of ops){if(op.clear)x.clear();else x.add(op.box);s+=Number(x.shouldRenderFull(1920,1080,op.candidates,op.visible));}const rows=x.toArray();x.dispose?.();return [s,rows];}
const expected=workload(JS),engines=Object.fromEntries(Object.entries(classes).map(([k,C])=>[k,()=>assert.deepEqual(workload(C),expected)]));
measure(name,'previous full stateful logical API workload',engines,k=>engines[k](),4);
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const matrixNames=['multiplyMatrices','transformPoint','invertMatrix','isIdentityMatrix','matrixScale','transformBounds','unionBounds'];
const matrix=rows.filter(r=>r.scope.startsWith('ordinary')&&matrixNames.includes(r.name));assert.equal(matrix.length,matrixNames.length);
const gm=xs=>Math.exp(xs.reduce((s,x)=>s+Math.log(x),0)/xs.length),sum=(xs,f)=>xs.reduce((s,x)=>s+f(x),0);
const chosen=()=> 'wasmShape'; // uniform generated policy: descriptor reads for records, getter-safe direct reads for tuples.
const matrixSummary={functions:matrixNames,scope:'all seven previously compiled original matrix.ts functions; cloneMatrix default parameter still unsupported, excluded before timing',before:gm(matrix.map(r=>r.ratios[r.previous])),after:gm(matrix.map(r=>r.ratios[chosen(r)])),geomeanSpeedup:gm(matrix.map(r=>r.ratios[chosen(r)]/r.ratios[r.previous])),totalWorkloadSpeedup:sum(matrix,r=>med(r.samples[r.previous]))/sum(matrix,r=>med(r.samples[chosen(r)])),pairedTotalWins:Array.from({length:15},(_,i)=>sum(matrix,r=>r.samples[r.previous][i])>sum(matrix,r=>r.samples[chosen(r)][i])).filter(Boolean).length};
console.log('MATRIX_MODULE_PERF '+JSON.stringify(matrixSummary));
const summary={commit:manifest.commit,cpu:os.cpus()[0]?.model,checks,rows:rows.length,variants,matrixSummary,scope:'same original source, previous fixed inputs and boundary accounting; paired candidate measurements; not full Scene restoration'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({summary,rows},null,2));console.log('ABI_PERF_SUMMARY '+JSON.stringify(summary));
