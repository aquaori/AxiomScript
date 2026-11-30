// Same original DirtyRegionSet workload as abi-performance.mjs, including
// creation, all original object checks, every mutation/query, materialized
// final output and disposal. Rebuild the strongest previous configurations
// from the unchanged G25 source tree using its exact Rust compiler revision.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';import {spawnSync} from 'node:child_process';
import {compilePersistentClass} from '../../src/persistent-class.mjs';
import {linkV8State} from '../../src/v8-state-addon.mjs';
import {linkAddon} from '../../src/addon.mjs';import {linkIR} from '../../src/axs.mjs';
const root=fs.realpathSync(process.argv[2]??'build/aevia-project'),out=path.resolve(process.argv[3]??'build/g26/owner-perf'),prior=fs.realpathSync(process.env.AXS_PRIOR_WORKTREE??'build/g26/perf-prior-worktree');
fs.mkdirSync(out,{recursive:true});
const git=(dir,args)=>{const r=spawnSync('git',['-C',dir,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(prior,['rev-parse','HEAD']),'e21ef15823c97a58e616c4c06327c3b432430d2b');
assert.equal(git(prior,['status','--porcelain','--untracked-files=no']),'');
const main=path.resolve(path.dirname(new URL(import.meta.url).pathname),'../..');
assert.equal(git(main,['diff','e21ef15','--','crates','Cargo.toml','Cargo.lock']),'');
process.env.AXS_COMPILER=path.join(main,'target/release/axs-compile');
const {compilePersistentClass:priorCompile}=await import(pathToFileURL(path.join(prior,'src/persistent-class.mjs')));
const {linkAddon:priorAddon}=await import(pathToFileURL(path.join(prior,'src/addon.mjs')));
const {linkIR:priorIR}=await import(pathToFileURL(path.join(prior,'src/axs.mjs')));
const manifest=JSON.parse(fs.readFileSync(new URL('./scene-manifest.json',import.meta.url)));
assert.equal(git(root,['rev-parse','HEAD']),manifest.commit);assert.equal(git(root,['status','--porcelain','--untracked-files=no']),'');
const file=path.join(root,manifest.directory,'dirtyRegionSet.ts'),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),manifest.files.find(x=>x.path===manifest.directory+'/dirtyRegionSet.ts').blob);
const opts={className:'DirtyRegionSet',methods:['add','clear','toArray','shouldRenderFull'],projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true};
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const js=esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:opts.projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text;
const {DirtyRegionSet:JS}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const classes={v8:JS},artifacts={};
const hash=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex');
async function add(name,bin,suffix='.class.mjs',actual=bin){const f=bin+suffix;classes[name]=(await import(pathToFileURL(f).href)).DirtyRegionSet;artifacts[name]={binary:path.basename(actual),binarySha256:hash(actual),facade:path.basename(f),facadeSha256:hash(f)};}
const a=priorCompile(file,opts),b=priorCompile(file,{...opts,persistentRowCoalesce:true}),c=priorCompile(file,{...opts,persistentRowCoalesce:true,persistentHeaderCache:true});
const variants={baseline:{},static:{specializedFacade:true},lto:{lto:true},combined:{lto:true,specializedFacade:true},scratch:{specializedFacade:true,reuseResultBuffer:true},scratchLto:{specializedFacade:true,reuseResultBuffer:true,lto:true},dynamic:{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true},lookup:{specializedFacade:true,reuseResultBuffer:true,dynamicResult:true,lookup:true,fastReserve:true}};
for(const [k,v] of Object.entries(variants))await add('prior_'+k,priorAddon(a,path.join(out,'prior-'+k+'.node'),{opt:'3',...v}));
for(const [k,v] of Object.entries({row:{},rowCombined:{lto:true,specializedFacade:true}}))await add('prior_'+k,priorAddon(b,path.join(out,'prior-'+k+'.node'),{opt:'3',...v}));
await add('prior_header',priorAddon(c,path.join(out,'prior-header.node'),{opt:'3',specializedFacade:true,lookup:true,fastReserve:true,lto:true}));
await add('prior_handle',priorAddon(c,path.join(out,'prior-handle.node'),{opt:'3',specializedFacade:true,nativeStateHandle:true,lto:true}));
await add('prior_handleLookup',priorAddon(c,path.join(out,'prior-handle-lookup.node'),{opt:'3',specializedFacade:true,nativeStateHandle:true,lto:true,lookup:true}));
for(const [k,flags] of Object.entries({wasm:{persistentRowCoalesce:true},headerWasm:{persistentRowCoalesce:true,persistentHeaderCache:true}})){
 const w=priorCompile(file,{...opts,...flags,target:'wasm'}),bin=priorIR(w,path.join(out,'prior-'+k+'.wasm'),{target:'wasm',opt:'3',wasmLookup:true});if(k==='wasm')await add('prior_wasm',bin);await add('prior_'+k+'Lookup',bin,'.lookup.class.mjs');
}
const r=compilePersistentClass(file,{...opts,persistentRowCoalesce:true,persistentHeaderCache:true});
await add('new_handle',linkAddon(r,path.join(out,'new-handle.node'),{opt:'3',specializedFacade:true,nativeStateHandle:true,lto:true}));
await add('new_v8Direct',linkV8State(r,path.join(out,'new-v8-direct.node'),{opt:'3'}));
await add('new_v8Lookup',linkV8State(r,path.join(out,'new-v8-lookup.node'),{opt:'3',lookup:true}));
if(process.env.AXS_FAST_HEADER){await add('new_v8Fast',linkV8State(r,path.join(out,'new-v8-fast.node'),{opt:'3',fastHeader:process.env.AXS_FAST_HEADER}));await add('new_v8FastLookup',linkV8State(r,path.join(out,'new-v8-fast-lookup.node'),{opt:'3',lookup:true,fastHeader:process.env.AXS_FAST_HEADER}));}
const w=compilePersistentClass(file,{...opts,persistentRowCoalesce:true,persistentHeaderCache:true,target:'wasm'}),wb=linkIR(w,path.join(out,'new.wasm'),{target:'wasm',opt:'3',wasmLookup:true,wasmPersistentOwner:true});
await add('new_owner',wb,'.owner.class.mjs',wb+'.owner.wasm');
let seed=0x3f2e9c71;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const ops=Array.from({length:4096},(_,i)=>{const minX=rand()*2000,minY=rand()*1000,width=rand()*80,height=rand()*80;return {clear:i%97===0,box:{minX,minY,maxX:minX+width,maxY:minY+height,width,height},candidates:Math.floor(rand()*100),visible:Math.floor(rand()*100)};});
let checks=0;
for(const [k,C] of Object.entries(classes)){const ax=new C(),js=new JS();for(const x of ops){if(x.clear){ax.clear();js.clear();}else{ax.add(x.box);js.add(x.box);}assert.deepEqual(ax.toArray(),js.toArray(),k);assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible),js.shouldRenderFull(1920,1080,x.candidates,x.visible));assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible,true),js.shouldRenderFull(1920,1080,x.candidates,x.visible,true));checks+=3;}ax.dispose?.();}
function workload(C){const x=new C();let s=0;for(const op of ops){if(op.clear)x.clear();else x.add(op.box);s+=Number(x.shouldRenderFull(1920,1080,op.candidates,op.visible));}const rows=x.toArray();x.dispose?.();return [s,rows];}
const expected=workload(JS),keys=Object.keys(classes),samples=Object.fromEntries(keys.map(k=>[k,[]])),repeat=4,rounds=15;
const run=k=>assert.deepEqual(workload(classes[k]),expected);
for(const k of keys){run(k);for(let j=0;j<5;j++)for(let n=0;n<repeat;n++)run(k);}
for(let i=0;i<rounds;i++)for(let j=0;j<keys.length;j++){const k=keys[(i+j)%keys.length],t=performance.now();for(let n=0;n<repeat;n++)run(k);samples[k].push((performance.now()-t)/repeat);}
for(const k of keys)run(k);
const med=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)],medianMs=Object.fromEntries(keys.map(k=>[k,med(samples[k])]));
const bestPrior=keys.filter(k=>k.startsWith('prior_')).sort((a,b)=>medianMs[a]-medianMs[b])[0],ratios=Object.fromEntries(keys.map(k=>[k,medianMs.v8/medianMs[k]]));
const candidate=Object.fromEntries(keys.filter(k=>k.startsWith('new_')).map(k=>[k,{speedup:medianMs[bestPrior]/medianMs[k],wins:samples[k].filter((v,i)=>v<samples[bestPrior][i]).length}]));
const report={source:manifest.commit,prior:git(prior,['rev-parse','HEAD']),checks,workloadSha256:createHash('sha256').update(JSON.stringify(ops)).digest('hex'),rounds,repeat,scope:'full original logical class workload; no packed or prevalidated input',artifacts,medianMs,samples,bestPrior,ratios,candidate};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({checks,bestPrior,ratios,candidate}));
