// Original-source binary kernel acceptance. The full logical path
// includes checked ordinary typed-array snapshots, never resident substitution.
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: project-binary.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/renderIRCodec.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const oracle=ts.transpileModule(bytes.toString('utf8')+'\nexport {checksum};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const js=(await import('data:text/javascript;base64,'+Buffer.from(oracle).toString('base64'))).checksum;
const opts={projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),entries:['checksum'],valueEntries:['checksum'],narrowArrays:true,nativeBitwise:true,semanticAudit:true,joint:true,scalarInline:true};
const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});assert.deepEqual(c.cir,w.cir);
const load=async p=>(await import(pathToFileURL(p+'.mjs').href)).checksum;
const generic=await load(linkAddon(c,path.join(out,'generic.node'),{opt:'3'})),native=await load(linkAddon(c,path.join(out,'static.node'),{opt:'3',specializedFacade:true}));
const wasm=await load(linkIR(w,path.join(out,'checksum.wasm'),{target:'wasm',opt:'3'}));
let seed=0x9192d27f;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;};
const data=n=>Uint8Array.from({length:n},()=>rand()&255);
const cases=[new Uint8Array(),new Uint8Array(1),new Uint8Array(256).fill(255),Uint8Array.from({length:256},(_,i)=>i),...Array.from({length:512},(_,i)=>data(i)),...Array.from({length:64},(_,i)=>data(1024+i*13).subarray(3)),data(65536),data(262144)];
const engines={v8:js,nativeGeneric:generic,nativeSpecialized:native,wasm},expected=cases.map(a=>js(a));let correct=0;
for(const [name,fn] of Object.entries(engines)){for(const [i,a] of cases.entries()){const before=a.slice();assert.equal(fn(a),expected[i],name+' '+i);assert.deepEqual(a,before);if(name!=='v8')correct++;}}
const bad=[new Proxy(new Uint8Array(1),{}),new Uint16Array(1),new Uint8Array(new SharedArrayBuffer(1)),Object.assign(new Uint8Array(1),{[Symbol.iterator]:()=>{throw Error('iterator called');}})];
for(const fn of [generic,native,wasm])for(const v of bad)assert.throws(()=>fn(v),TypeError);
const sum=expected.reduce((a,b)=>a+b,0),names=Object.keys(engines),samples=Object.fromEntries(names.map(n=>[n,[]]));
const batch=fn=>{let total=0;for(const a of cases)total+=fn(a);return total;};
for(const fn of Object.values(engines))for(let i=0;i<5;i++)assert.equal(batch(fn),sum);
for(let i=0;i<15;i++)for(let j=0;j<names.length;j++){const n=names[(i+j)%names.length],start=performance.now();assert.equal(batch(engines[n]),sum);samples[n].push(performance.now()-start);}
const med=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)],medianMs=Object.fromEntries(names.map(n=>[n,med(samples[n])])),ratios=Object.fromEntries(names.slice(1).map(n=>[n,medianMs.v8/medianMs[n]]));
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,name:'checksum',sourceBlobsVerified:true,cases:cases.length,correct,negative:12,logical:true,scope:'single original binary checksum, fixed plain Uint8Array; snapshot copy included; not transport codec or full Scene restoration',cpu:os.cpus()[0]?.model,node:process.version,medianMs,ratios,samples};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('SCENE_BINARY '+JSON.stringify({...report,samples:undefined}));
