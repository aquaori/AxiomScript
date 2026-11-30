// New real-source fixture; does not alter the frozen aggregate cohort.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: project-projected.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});
const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/eraseGeometry.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const oracle=ts.transpileModule(bytes.toString('utf8')+'\nexport {quadraticPoint};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const js=(await import('data:text/javascript;base64,'+Buffer.from(oracle).toString('base64'))).quadraticPoint;
const opts={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),entries:['quadraticPoint'],valueEntries:['quadraticPoint'],semanticAudit:true,joint:true,scalarInline:true};
const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
const abi=c.hir.value_abi[0].params[0];assert(abi.projected);assert.equal(abi.fields.length,6);
const load=async p=>(await import(pathToFileURL(p+'.mjs').href)).quadraticPoint;
const engines={v8:js,nativeGeneric:await load(linkAddon(c,path.join(out,'generic.node'),{opt:'3'})),nativeSpecialized:await load(linkAddon(c,path.join(out,'static.node'),{opt:'3',specializedFacade:true})),wasm:await load(linkIR(w,path.join(out,'quadratic.wasm'),{target:'wasm',opt:'3'}))};
let seed=0x7192abcd;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const atom=()=>({ref:1,atomId:'a',elementId:'e',elementRevision:1,pageId:1,order:{},recipeId:'stroke',primitive:'quadratic',toolId:'pen',style:{},bounds:{minX:0,minY:0,maxX:1,maxY:1,width:1,height:1},fromX:rand(),fromY:rand(),viaX:rand(),viaY:rand(),toX:rand(),toY:rand(),width:1,dashOffset:0});
const cases=Array.from({length:2048},()=>[atom(),rand()]);
for(const x of [-0,0,NaN,Infinity,-Infinity,Number.MIN_VALUE,Number.MAX_VALUE,-1,1])for(const f of abi.fields)cases.push([{...atom(),[f.name]:x},x],[{...atom(),[f.name]:x},0.5]);
let correct=0;const expected=cases.map(a=>js(...a));
for(const [name,fn] of Object.entries(engines))if(name!=='v8')for(let i=0;i<cases.length;i++){assert.deepEqual(fn(...cases[i]),expected[i],name+' case '+i);correct++;}
const run=fn=>{let s=0;for(const a of cases){const v=fn(...a);s+=v.x+v.y;}return s;},want=run(js),names=Object.keys(engines),samples=Object.fromEntries(names.map(k=>[k,[]]));
for(const f of Object.values(engines))for(let i=0;i<5;i++)assert(Object.is(run(f),want));
for(let i=0;i<15;i++)for(let j=0;j<names.length;j++){const k=names[(i+j)%names.length],t=performance.now();assert(Object.is(run(engines[k]),want));samples[k].push(performance.now()-t);}
const med=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)],medianMs=Object.fromEntries(names.map(k=>[k,med(samples[k])])),ratios=Object.fromEntries(names.slice(1).map(k=>[k,medianMs.v8/medianMs[k]]));
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,name:'quadraticPoint',cases:cases.length,correct,projectedFields:abi.fields,medianMs,ratios,samples,scope:'one newly accepted original function, full logical input/output costs'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('SCENE_PROJECTED '+JSON.stringify({...report,samples:undefined}));
