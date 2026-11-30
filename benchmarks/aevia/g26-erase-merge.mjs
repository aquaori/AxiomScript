import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {compileReadOnlyGraph,linkReadOnlyGraph} from '../../src/readonly-graph.mjs';
const [manifestPath,root,out]=process.argv.slice(2);
if(!out)throw Error('manifest, pinned checkout and output required');
const manifest=JSON.parse(fs.readFileSync(manifestPath)),source=manifest.files.find(f=>f.path.endsWith('/eraseGeometry.ts'));
assert(source);assert.equal(execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),manifest.commit);
const file=path.join(root,source.path),bytes=fs.readFileSync(file);assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),source.blob);
fs.mkdirSync(out,{recursive:true});const js=path.resolve(out,'oracle.mjs');
fs.writeFileSync(js,ts.transpileModule(bytes.toString(),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);
const oracle=await import(pathToFileURL(js)),r=compileReadOnlyGraph(file,{projectRoot:root,projectConfig:path.join(root,'apps/frontend/tsconfig.app.json'),entries:['quantizeInterval','mergeQuantizedIntervals'],owned:true});
let seed=0x1293420;
function next(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
const q=[-Infinity,Infinity,NaN,-0,0,-1,1,0.5,0.5/65535,1.5/65535,0.49999999999999994,Number.MIN_VALUE,-Number.MIN_VALUE];
const cases=[[],[{start:0,end:0}],[{start:2,end:3},{start:0,end:1}],[{start:-100,end:Infinity}],[{start:NaN,end:1}],[{start:-0,end:0}]];
for(let i=0;i<384;i++){const a=[];for(let j=0,n=next()%48;j<n;j++){const start=(next()%72000)-3000+(next()%32)/32,end=start+(next()%2000)-100;a.push({start,end});}cases.push(a);}
const engines=[];
for(const opt of ['0','3'])for(const target of ['native','wasm']){
 const bin=linkReadOnlyGraph(r,path.join(out,target+opt+(target==='native'?'.node':'.wasm')),{target,opt}),api=await import(pathToFileURL(bin+'.mjs'));
 let checks=0;
 for(const a of q)for(const b of q){assert.deepEqual(api.quantizeInterval(a,b),oracle.quantizeInterval(a,b));checks++;}
 for(const a of cases){const before=structuredClone(a),v=api.mergeQuantizedIntervals(a);assert.deepEqual(v,oracle.mergeQuantizedIntervals(a));assert.deepEqual(a,before);for(const x of v)assert(!a.includes(x));checks++;}
 engines.push({target,opt,checks});
}
const report={commit:manifest.commit,source:source.blob,entries:r.exports.map(e=>e.name),engines,proof:r.proof};fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log('G26_ERASE_MERGE '+JSON.stringify(report));
