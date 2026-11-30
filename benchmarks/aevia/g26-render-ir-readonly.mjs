import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {compileReadOnlyGraph,linkReadOnlyGraph} from '../../src/readonly-graph.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: g26-render-ir-readonly.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});
const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/renderIR.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild'),projectConfig=path.join(root,manifest.tsconfig);
const js=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const r=compileReadOnlyGraph(file,{projectRoot:root,projectConfig,entries:['renderIRItemsEqual']});
const engines=[];
for(const target of ['native','wasm'])for(const opt of ['0','3']){
 const p=linkReadOnlyGraph(r,path.join(out,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
 if(target==='wasm')assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(p))),[]);
 engines.push({target,opt,run:(await import(pathToFileURL(p+'.mjs'))).renderIRItemsEqual,correct:0});
}
const box=()=>({minX:0,minY:0,maxX:1,maxY:2,width:1,height:2});
const matrix=()=>[1,0,0,1,0,0];
const variants={
 dot:{x:1,y:2,width:3,dashOffset:0},
 quadratic:{fromX:1,fromY:2,viaX:3,viaY:4,toX:5,toY:6,width:2,dashOffset:0},
 shape:{shapeKind:'rect',shapeStart:{x:0,y:0},shapeEnd:{x:1,y:2},box:box()},
 glyph:{grapheme:'a\u0301',x:1,y:2,maxWidth:4,referenceWidth:3},
 bitmap:{value:'data:image/png;base64,AA==',box:box()},
 image:{asset:{packageDigest:'p',path:'image.png',contentHash:'h'},box:box()}
};
function item(primitive){
 return {component:{componentId:'c',schemaVersion:1,packageDigest:'p'},id:'a',handle:{id:'a',generation:1,epoch:'e'},atom:{ref:1,generation:1,atomId:'a',elementId:'e',elementRevision:1,pageId:1,recipeId:primitive==='dot'||primitive==='quadratic'?'stroke':primitive,toolId:'pen',primitive,style:{color:'#123456',fillColor:'#fff',size:2,opacity:0.5,strokePattern:'solid',fontFamily:'serif',fontSize:12,fontWeight:400,textAlign:'left'},bounds:box(),order:{lamport:1,opId:'o',sourceIndex:0,subIndex:1},...structuredClone(variants[primitive])},matrix:matrix(),erasedIntervals:[{start:0,end:1},{start:2,end:3}],eraseMasks:[{size:2,width:1,height:3,points:[{x:0,y:1,p:0.5,lamport:1},{x:2,y:3,p:1,lamport:2}],inverseMatrix:matrix()}],opacity:0.5};
}
function leaves(v,at=[]){return v!==null&&typeof v==='object'?Object.keys(v).flatMap(k=>leaves(v[k],[...at,k])):[at];}
function modify(v,at,f){let p=v;for(const k of at.slice(0,-1))p=p[k];p[at.at(-1)]=f(p[at.at(-1)]);}
let cases=0,aliasCases=0;
function check(a,b,label){
 const expected=js.renderIRItemsEqual(a,b);
 for(const e of engines){assert.equal(e.run(a,b),expected,e.target+e.opt+' '+label);e.correct++;}
 cases++;if(a===b)aliasCases++;
}
for(const primitive of Object.keys(variants)){
 const a=item(primitive);
 check(a,a,primitive+' self');check(a,structuredClone(a),primitive+' clone');
 for(const other of Object.keys(variants))check(a,item(other),primitive+' '+other);
 for(const at of leaves(a)){
  if(at.join(".")==="atom.primitive")continue;
  const b=structuredClone(a);modify(b,at,x=>typeof x==='number'?x+1:String(x)+'!');check(a,b,at.join('.'));
  const c=structuredClone(a);modify(c,at,x=>typeof x==='number'?NaN:'\ud800');check(a,c,at.join('.')+' edge');check(c,c,'self edge');check(c,structuredClone(c),'clone edge');
 }
 for(const [key,value] of [['component',undefined],['opacity',undefined],['erasedIntervals',[]],['eraseMasks',[]]]){
  const b=structuredClone(a);b[key]=value;check(a,b,key);check(b,structuredClone(b),key+' copy');
 }
 const n=structuredClone(a);n.atom.bounds.minX=NaN;const b=structuredClone(n);b.atom.bounds=n.atom.bounds;check(n,b,'shared NaN bounds');check(n,structuredClone(n),'separate NaN bounds');
 const z=structuredClone(a);z.matrix[4]=-0;check(a,z,'negative zero');
 const u=structuredClone(a);u.atom.style.fontFamily='\ud800';const w=structuredClone(u);w.atom.style.fontFamily='\ud801';check(u,w,'distinct lone surrogates');
}
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,entries:r.exports.map(x=>x.name),proof:r.proof,variants:Object.keys(variants),cases,aliasCases,engines:engines.map(({run,...e})=>e),scope:'unchanged production renderIRItemsEqual plus all four reachable helpers; correctness only; not whole scene'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G26_RENDER_IR '+JSON.stringify(report));
