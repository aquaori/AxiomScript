// Frozen production body; export appended only to the V8 oracle bundle.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';
import {compileIR,linkIR,invoke} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: project-closures.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);fs.mkdirSync(out,{recursive:true});
const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/sceneCore.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild'),projectConfig=path.join(root,manifest.tsconfig),name='segmentIntersectsBox';
const js=(await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({stdin:{contents:bytes.toString('utf8')+'\nexport {'+name+'};',resolveDir:path.dirname(file),sourcefile:file,loader:'ts'},bundle:true,write:false,platform:'node',format:'esm',tsconfig:projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64')))[name];
const opts={projectRoot:root,projectConfig,entries:[name],valueEntries:[name],semanticAudit:true,joint:true,scalarInline:true};
const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});invoke(['--verify-cir'],JSON.stringify(c.cir));assert.deepEqual(c.cir,w.cir);
const load=async p=>(await import(pathToFileURL(p+'.mjs').href))[name];
const engines={v8:js,generic:await load(linkAddon(c,path.join(out,'generic.node'),{opt:'3'})),native:await load(linkAddon(c,path.join(out,'special.node'),{opt:'3',specializedFacade:true})),wasm:await load(linkIR(w,path.join(out,'segment.wasm'),{target:'wasm',opt:'3'}))};
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY});
const points=[{x:0,y:0},{x:-1,y:0},{x:1,y:0},{x:0,y:-1},{x:0,y:1},{x:-1,y:-1},{x:1,y:1},{x:-3,y:2},{x:3,y:-2}];
const cases=[];for(const a of points)for(const b of points)for(const r of [box(-1,-1,1,1),box(0,0,0,0),box(2,2,4,4),box(-.5,-.5,.5,.5)])cases.push([a,b,r]);
let seed=0x721f26ad;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296*8-4;};
for(let i=0;i<4096;i++){const a={x:rand(),y:rand()},b={x:rand(),y:rand()},x=rand(),y=rand();cases.push([a,b,box(x,y,x+Math.abs(rand()),y+Math.abs(rand()))]);}
for(const x of [-0,0,NaN,Infinity,-Infinity,Number.MAX_VALUE,Number.MIN_VALUE])for(const k of ['x','y'])for(const a of points)cases.push([{...a,[k]:x},a,box(-1,-1,1,1)]);
const expected=cases.map(a=>js(...a));let checks=0;
for(const [k,f] of Object.entries(engines))if(k!=='v8')for(let i=0;i<cases.length;i++){assert.equal(f(...cases[i]),expected[i],k+' case '+i);checks++;}
const run=f=>{let count=0;for(const a of cases)count+=Number(f(...a));return count;},want=run(js),names=Object.keys(engines),samples=Object.fromEntries(names.map(k=>[k,[]]));
for(const f of Object.values(engines))for(let i=0;i<5;i++)assert.equal(run(f),want);
for(let i=0;i<15;i++)for(let j=0;j<names.length;j++){const k=names[(i+j)%names.length],t=performance.now();assert.equal(run(engines[k]),want);samples[k].push(performance.now()-t);}
const med=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)],medianMs=Object.fromEntries(names.map(k=>[k,med(samples[k])])),ratios=Object.fromEntries(names.slice(1).map(k=>[k,medianMs.v8/medianMs[k]]));
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,name,cases:cases.length,checks,medianMs,ratios,samples,scope:'original scalar-capture segment clipping, full logical record inputs; not whole geometry or Scene restoration'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('SCENE_CLOSURES '+JSON.stringify({...report,samples:undefined}));
