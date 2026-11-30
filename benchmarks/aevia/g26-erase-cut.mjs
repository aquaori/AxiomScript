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

const oracle=await import(pathToFileURL(js)),r=compileReadOnlyGraph(file,{projectRoot:root,projectConfig:path.join(root,'apps/frontend/tsconfig.app.json'),entries:['cutIntervalsForStrokeAtom'],owned:true});
let seed=0x2a239f31;
function next(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
const rand=()=>next()/4294967296;
const cases=[];
for(let i=0;i<96;i++){
 const x=rand(),y=rand(),atom=i%3===0?{primitive:'dot',x,y,width:1+rand()*20}:{primitive:'quadratic',fromX:x,fromY:y,viaX:rand(),viaY:rand(),toX:rand(),toY:rand(),width:1+rand()*20};
 const eraser=Array.from({length:i%5},(_,j)=>({x:j===0?x:rand(),y:j===0?y:rand(),p:1,lamport:j}));
 cases.push({atom,eraser,size:4+rand()*64,w:200+rand()*400,h:200+rand()*400,scale:0.5+rand()*2,matrix:[0.8+rand()*0.4,0.05,-0.03,0.9+rand()*0.2,rand()*0.1,rand()*0.1]});
}
cases.push({atom:{primitive:'quadratic',fromX:0,fromY:0,viaX:0.5,viaY:0.5,toX:1,toY:1,width:1},eraser:[{x:0.5,y:0.5}],size:20,w:200,h:200,scale:1,matrix:[1,0,0,1,0,0]});
const engines=[];
for(const opt of ['0','3'])for(const target of ['native','wasm']){
 const bin=linkReadOnlyGraph(r,path.join(out,target+opt+(target==='native'?'.node':'.wasm')),{target,opt}),api=await import(pathToFileURL(bin+'.mjs'));
 let checks=0,calls=0;
 if(target==='wasm')assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(bin))).map(x=>x.name).sort(),['axs_region_host_call','axs_region_host_get']);
 for(const c of cases){
  const {atom,eraser,size,w,h,scale,matrix:m}=c;
  const before=structuredClone(c);
  assert.deepEqual(api.cutIntervalsForStrokeAtom(atom,eraser,size,w,h,undefined,scale),oracle.cutIntervalsForStrokeAtom(atom,eraser,size,w,h,undefined,scale));checks++;
  const transform=(x,y)=>({x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5]});
  const ref=[],actual=[];
  const expected=oracle.cutIntervalsForStrokeAtom(atom,eraser,size,w,h,(x,y)=>{ref.push([x,y]);return transform(x,y);},scale);
  const got=api.cutIntervalsForStrokeAtom(atom,eraser,size,w,h,(x,y)=>{actual.push([x,y]);return transform(x,y);},scale);
  assert.deepEqual(got,expected);assert.deepEqual(actual,ref);assert.deepEqual(c,before);checks+=3;calls+=actual.length;
 }
 const atom={primitive:'quadratic',fromX:0,fromY:0,viaX:0.5,viaY:0.5,toX:1,toY:1,width:1},eraser=[{x:0.5,y:0.5}],args=[atom,eraser,20,200,200];
 assert.throws(()=>api.cutIntervalsForStrokeAtom(...args,()=>{throw Error('host error');}),/host error/);
 assert.throws(()=>api.cutIntervalsForStrokeAtom(...args,(x,y)=>{atom.width=99;return {x,y};}),/mutated borrowed/);atom.width=1;
 const reusable={x:0,y:0};assert.throws(()=>api.cutIntervalsForStrokeAtom(...args,(x,y)=>{reusable.x=x;reusable.y=y;return reusable;}),/identity or mutation/);
 assert.throws(()=>api.cutIntervalsForStrokeAtom(...args,()=>api.cutIntervalsForStrokeAtom(...args)),/reentrant/);
 assert.deepEqual(api.cutIntervalsForStrokeAtom(...args),oracle.cutIntervalsForStrokeAtom(...args));checks+=5;
 engines.push({target,opt,checks,calls});
}
const report={commit:manifest.commit,source:source.blob,cases:cases.length,entries:r.exports.map(e=>e.name),engines,proof:r.proof,scope:'original cutIntervalsForStrokeAtom, default and actual synchronous fresh-record transform callback, no input mutation; correctness only'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log('G26_ERASE_CUT '+JSON.stringify(report));
