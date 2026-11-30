// Independent new source cohort, without altering earlier fixtures.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {compileIR,linkIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: project-identity.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);fs.mkdirSync(out,{recursive:true});
const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/renderIR.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild'),projectConfig=path.join(root,manifest.tsconfig);
const names=['boxesEqual','matricesEqual'];
const js=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({stdin:{contents:bytes.toString('utf8')+'\nexport {'+names.join(',')+'};',resolveDir:path.dirname(file),sourcefile:file,loader:'ts'},bundle:true,write:false,platform:'node',format:'esm',tsconfig:projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const opts={projectRoot:root,projectConfig,entries:names,valueEntries:names,semanticAudit:true,joint:true,scalarInline:true};
const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
assert(c.hir.value_abi.every(f=>f.identityPairs?.length===1));
const load=async p=>import(pathToFileURL(p+'.mjs').href),engines=[await load(linkAddon(c,path.join(out,'generic.node'),{opt:'3'})),await load(linkAddon(c,path.join(out,'special.node'),{opt:'3',specializedFacade:true})),await load(linkIR(w,path.join(out,'identity.wasm'),{target:'wasm',opt:'3'}))];
const edges=[-0,0,1,-1,Infinity,-Infinity,NaN,Number.MIN_VALUE,Number.MAX_VALUE];
let seed=0x421679a1;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
const base=[1,0,0,1,0,0],matrices=[base,...edges.flatMap(x=>base.map((_,i)=>base.map((v,j)=>i===j?x:v))),...Array.from({length:1024},()=>Array.from({length:6},rand))];
const box=a=>Object.fromEntries(['minX','minY','maxX','maxY','width','height'].map((k,i)=>[k,a[i]]));
const rows=[];
for(const [name,inputs,copy] of [['boxesEqual',matrices.map(box),x=>({...x})],['matricesEqual',matrices,x=>[...x]]]){
 let cases=0,correct=0;
 for(let i=0;i<inputs.length;i++){
  const a=inputs[i],b=inputs[(i+1)%inputs.length];
  for(const pair of [[a,a],[a,copy(a)],[a,b],[b,a]]){cases++;const expected=js[name](...pair);for(const e of engines){assert.equal(e[name](...pair),expected,name+' '+i);correct++;}}
 }
 rows.push({name,cases,correct});
}
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,rows,scope:'immutable flat record and tuple equality including aliased NaN inputs; no persistent identity'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('SCENE_IDENTITY '+JSON.stringify(report));
