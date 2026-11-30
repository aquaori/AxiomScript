import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {compileReadOnlyGraph,linkReadOnlyGraph} from '../../src/readonly-graph.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2);
if(!outPath)throw Error('usage: g26-render-ir-delta.mjs manifest checkout output');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});
const git=args=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git(['rev-parse','HEAD']),manifest.commit);assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const rel=manifest.directory+'/renderIR.ts',entry=manifest.files.find(f=>f.path===rel),file=path.join(root,rel),bytes=fs.readFileSync(file);
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),entry.blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild'),projectConfig=path.join(root,manifest.tsconfig);
const js=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:projectConfig,target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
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
const r=compileReadOnlyGraph(file,{projectRoot:root,projectConfig,entries:['diffRenderIR','applyRenderIRDelta'],owned:true});
const engines=[];
for(const target of ['native','wasm'])for(const opt of ['0','3']){
 const p=linkReadOnlyGraph(r,path.join(out,target+opt+(target==='native'?'.node':'.wasm')),{target,opt});
 if(target==='wasm')assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(p))),[]);
 engines.push({target,opt,api:await import(pathToFileURL(p+'.mjs')),checks:0});
}
function aliases(input,result){
 const originals=new Map(),seen=new Map();let seq=0;
 function collect(x){if(!x||typeof x!=='object'||originals.has(x))return;originals.set(x,seq++);for(const k of Object.keys(x))collect(x[k]);}
 for(const x of input)collect(x);
 function walk(x){
  if(!x||typeof x!=='object')return null;
  if(originals.has(x))return ['input',originals.get(x)];
  if(seen.has(x))return ['backref',seen.get(x)];
  const id=seen.size;seen.set(x,id);
  return ['new',id,Object.keys(x).map(k=>[k,walk(x[k])])];
 }
 return walk(result);
}
function compare(a,b,inputs,label){assert.deepEqual(a,b,label);assert.deepEqual(aliases(inputs,a),aliases(inputs,b),label+' identity');}
function resultOf(f){try{return {result:f()};}catch(e){return {error:e.name,message:e.message};}}
let seed=0x6f26a192;function next(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
const types=Object.keys(variants);let id=0;
function make(){const a=item(types[next()%types.length]);a.id='id-'+id++;a.handle.id=a.id;a.atom.atomId=a.id;return a;}
let frame={version:1,revision:0,items:[]};
let transitions=0,errors=0;
for(let i=1;i<=512;i++){
 const items=frame.items.slice(),op=next()%7;
 if(op===0||!items.length){if(items.length<24)items.splice(next()%(items.length+1),0,make());}
 else if(op===1)items.splice(next()%items.length,1);
 else if(op===2){const a=next()%items.length,b=next()%items.length;[items[a],items[b]]=[items[b],items[a]];}
 else if(op===3){const j=next()%items.length,x=structuredClone(items[j]);x.opacity=(next()%101)/100;items[j]=x;}
 else if(op===4){const j=next()%items.length,x=structuredClone(items[j]);x.matrix=[2,0,0,-1,next()%20,next()%20];items[j]=x;}
 else if(op===5){const j=next()%items.length,x=structuredClone(items[j]);x.eraseMasks[0].points[0].x=next()%100;items[j]=x;}
 else {const j=next()%items.length,x=structuredClone(items[j]);x.atom.style.fontFamily='\ud800'+i;x.atom.bounds.minX=-0;items[j]=x;}
 // Some cycles/aliases in extra data exercise structuredClone's identity,
 // without affecting the production equality predicate.
 if(i%71===0&&items.length){const x=structuredClone(items[0]);x.extra={shared:x.atom.bounds};x.extra.self=x.extra;items[0]=x;}
 const newFrame={version:1,revision:i,items};
 const oldCopy=structuredClone(frame),newCopy=structuredClone(newFrame);
 const d=js.diffRenderIR(frame,newFrame);
 for(const e of engines){
  const actual=e.api.diffRenderIR(frame,newFrame);
  compare(actual,d,[frame,newFrame],e.target+e.opt+' diff '+i);e.checks++;
  for(const clone of [true,false,undefined]){
   const args=clone===undefined?[frame,d]:[frame,d,clone];
   compare(e.api.applyRenderIRDelta(...args),js.applyRenderIRDelta(...args),[frame,d],e.target+e.opt+' apply '+i);e.checks++;
   const round=e.api.applyRenderIRDelta(frame,actual,clone);
   assert.deepEqual(round,js.applyRenderIRDelta(frame,actual,clone));e.checks++;
  }
 }
 assert.deepEqual(frame,oldCopy);assert.deepEqual(newFrame,newCopy);
 if(i%32===0){
  for(const bad of [{...d,baseRevision:-1},{...d,version:2},{...d,order:['missing']},{...d,order:[...d.order,...d.order,'missing']}])for(const e of engines){
   assert.deepEqual(resultOf(()=>e.api.applyRenderIRDelta(frame,bad)),resultOf(()=>js.applyRenderIRDelta(frame,bad)));e.checks++;errors++;
  }
 }
 frame=newFrame;transitions++;
}
// Explicit invalid-order rather than missing-item error, including duplicate ids.
const a=make(),b=make(),base={version:1,revision:1,items:[a,b]},bad={version:1,baseRevision:1,revision:2,removed:[],upserted:[],order:[a.id,a.id],dirtyBounds:[]};
for(const e of engines){assert.deepEqual(resultOf(()=>e.api.applyRenderIRDelta(base,bad)),resultOf(()=>js.applyRenderIRDelta(base,bad)));e.checks++;errors++;}
assert.equal(git(['status','--porcelain','--untracked-files=no']),'');
const report={source:manifest.commit,blob:entry.blob,file:rel,entries:r.exports.map(x=>x.name),proof:r.proof,transitions,errorChecks:errors,engines:engines.map(({api,...e})=>e),scope:'original Render IR diff/apply, add/remove/reorder/update, nested aggregate and identity differential; correctness only'};
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('G26_RENDER_IR_DELTA '+JSON.stringify(report));
