// Full logical record-array boundary on the existing original eraser
// fixture; independent scalar baseline, prior checked facade, and new
// candidates. All original input objects are checked and packed each call.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';import {spawnSync} from 'node:child_process';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [mp,rp,op]=process.argv.slice(2),manifest=JSON.parse(fs.readFileSync(mp,'utf8')),root=fs.realpathSync(rp),out=path.resolve(op);fs.mkdirSync(out,{recursive:true});
const git=args=>{const p=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);return p.stdout.trim();};assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/eraseGeometry.ts',file=path.join(root,rel),bytes=fs.readFileSync(file),blob=manifest.files.find(x=>x.path===rel).blob;assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),blob);
const js=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(bytes.toString('utf8')+'\nexport {touchesEraser};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'))).touchesEraser;
const opts={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true,entries:['touchesEraser'],valueEntries:['touchesEraser']};
const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
const variants={baseline:{},priorStatic:{specializedFacade:true,reuseResultBuffer:true,lto:true},specialized:{specializedFacade:true,recordArray:true},lookup:{specializedFacade:true,recordArray:true,lookup:true}};
const funcs={v8:js};for(const [k,o] of Object.entries(variants)){const p=linkAddon(c,path.join(out,k+'.node'),{opt:'3',...o});funcs[k]=(await import(pathToFileURL(p+'.mjs').href)).touchesEraser;}
const wp=linkIR(w,path.join(out,'eraser.wasm'),{target:'wasm',opt:'3',wasmLookup:true});funcs.wasm=(await import(pathToFileURL(wp+'.mjs').href)).touchesEraser;funcs.wasmLookup=(await import(pathToFileURL(wp+'.lookup.mjs').href)).touchesEraser;
const archived={};if(process.env.AXS_RECORD_BASELINE){
 const dir=fs.realpathSync(process.env.AXS_RECORD_BASELINE),report=JSON.parse(fs.readFileSync(path.join(dir,'report.json'),'utf8'));assert.equal(report.summary.source,manifest.commit);assert.deepEqual(report.rows.map(r=>[r.scope,r.inputs]),[['frozen',2099],['long paths',256]]);
 for(const [k,f] of Object.entries({generic:'baseline.node.mjs',static:'priorStatic.node.mjs',special:'specialized.node.mjs',lookup:'lookup.node.mjs',wasm:'eraser.wasm.mjs',wasmLookup:'eraser.wasm.lookup.mjs'})){
  const file=path.join(dir,f),native=file.replace(/(?:[.]lookup)?[.]mjs$/,'');
  archived['prior_'+k]={facade:f,facadeHash:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),binaryHash:createHash('sha256').update(fs.readFileSync(native)).digest('hex')};funcs['prior_'+k]=(await import(pathToFileURL(file).href)).touchesEraser;
 }
}
let seed=0x67124a90;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const point=()=>({x:rand(),y:rand(),p:rand(),lamport:Math.floor(rand()*1000)}),nums=[-Infinity,-Number.MAX_VALUE,-1,-0,0,.5,1,0xfe00,0xfe0f,0xe0100,0xe01ef,0x1f3fb,0x1f3ff,0x1f1e6,0x1f1ff,Infinity,NaN];
// Same random draws as preceding private-kernel suite (distance fixture).
for(let i=0;i<2048*6;i++)rand();
const cases=[...Array.from({length:2048},(_,i)=>[rand(),rand(),Array.from({length:i%29},point),rand()*400,1920,1080]),...nums.flatMap(n=>[[],[point()],Array.from({length:7},point)].map(p=>[n,0,p,10,1920,1080]))];
const workloads=[['frozen',cases],['long paths',Array.from({length:256},(_,i)=>[rand(),rand(),Array.from({length:128+i%129},point),rand()*30,1920,1080])]];
const med=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];let checks=0;const rows=[];
for(const [scope,inputs] of workloads){
 const expected=inputs.map(a=>js(...a));for(const [k,f] of Object.entries(funcs))for(let i=0;i<inputs.length;i++){assert.equal(f(...inputs[i]),expected[i],k+' '+i);checks++;}
 const want=expected.reduce((s,x)=>s+Number(x),0),names=Object.keys(funcs),samples=Object.fromEntries(names.map(k=>[k,[]]));
 const run=f=>{let s=0;for(const a of inputs)s+=Number(f(...a));return s;};
 for(const k of names)for(let i=0;i<5;i++)assert.equal(run(funcs[k]),want);
 for(let i=0;i<15;i++)for(let j=0;j<names.length;j++){const k=names[(i+j)%names.length],start=performance.now();assert.equal(run(funcs[k]),want);samples[k].push(performance.now()-start);}
 const ratios=Object.fromEntries(names.filter(k=>k!=='v8').map(k=>[k,med(samples.v8)/med(samples[k])])),previous=['baseline','priorStatic'].sort((a,b)=>med(samples[a])-med(samples[b]))[0],speedup=Object.fromEntries(names.filter(k=>!['v8','baseline','priorStatic'].includes(k)).map(k=>[k,{ratio:med(samples[previous])/med(samples[k]),wins:samples[k].filter((v,i)=>v<samples[previous][i]).length}]));
 const priorNames=Object.keys(archived),strongestPrior=priorNames.sort((a,b)=>med(samples[a])-med(samples[b]))[0],archivedComparison=strongestPrior?Object.fromEntries(names.filter(k=>k!=='v8'&&!priorNames.includes(k)).map(k=>[k,{previous:strongestPrior,ratio:med(samples[strongestPrior])/med(samples[k]),wins:samples[k].filter((v,i)=>v<samples[strongestPrior][i]).length}])):null;
 const row={scope,inputs:inputs.length,previous,ratios,speedup,archivedComparison,samples};rows.push(row);console.log('RECORD_ARRAY_PERF '+JSON.stringify({...row,samples:undefined}));
}
const summary={checks,source:manifest.commit,archived,cpu:os.cpus()[0]?.model,scope:'complete checked ordinary record-array input interface; original function and prior ABI, no prepacked input'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({summary,rows},null,2));console.log('RECORD_ARRAY_SUMMARY '+JSON.stringify(summary));
