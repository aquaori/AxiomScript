// Persistent class state-machine differential on unchanged Aevia class.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';import {performance} from 'node:perf_hooks';
import {compilePersistentClass} from '../../src/persistent-class.mjs';import {linkAddon} from '../../src/addon.mjs';
const [manifestPath,rootPath,outPath]=process.argv.slice(2),manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),root=fs.realpathSync(rootPath),out=path.resolve(outPath);
fs.mkdirSync(out,{recursive:true});
const file=path.join(root,manifest.directory,'dirtyRegionSet.ts'),bytes=fs.readFileSync(file),blob=manifest.files.find(f=>f.path===manifest.directory+'/dirtyRegionSet.ts').blob;assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),blob);
const esbuild=createRequire(path.join(root,'package.json'))('esbuild'),jsSource=esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.join(root,manifest.tsconfig),target:'node22',logLevel:'silent'}).outputFiles[0].text;
const {DirtyRegionSet:JS}=await import('data:text/javascript;base64,'+Buffer.from(jsSource).toString('base64'));
const report={source:manifest.commit,className:'DirtyRegionSet',methods:['add','clear','toArray','shouldRenderFull'],compiled:false,linked:false,checks:0,validated:false};
try{
 const r=compilePersistentClass(file,{className:report.className,methods:report.methods,projectRoot:root,projectConfig:path.join(root,manifest.tsconfig),scalarInline:true,joint:true});report.compiled=true;
 const binary=linkAddon(r,path.join(out,'dirty.node'),{opt:'3'}),{DirtyRegionSet:Native}=await import(pathToFileURL(binary+'.class.mjs').href);report.linked=true;
 let seed=0x3f2e9c71;const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
 const operations=Array.from({length:4096},(_,i)=>{const minX=rand()*2000,minY=rand()*1000,width=rand()*80,height=rand()*80;return {clear:i%97===0,box:{minX,minY,maxX:minX+width,maxY:minY+height,width,height},candidates:Math.floor(rand()*100),visible:Math.floor(rand()*100)};});
 const ax=new Native(),js=new JS();for(const x of operations){if(x.clear){ax.clear();js.clear();}else{ax.add(x.box);js.add(x.box);}assert.deepEqual(ax.toArray(),js.toArray());assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible),js.shouldRenderFull(1920,1080,x.candidates,x.visible));assert.equal(ax.shouldRenderFull(1920,1080,x.candidates,x.visible,true),js.shouldRenderFull(1920,1080,x.candidates,x.visible,true));report.checks+=3;}
 report.validated=true;ax.dispose();
 function workload(C){const x=new C();let s=0;for(const op of operations){if(op.clear)x.clear();else x.add(op.box);s+=Number(x.shouldRenderFull(1920,1080,op.candidates,op.visible));}const rows=x.toArray();x.dispose?.();return [s,rows];}
 const expected=workload(JS);assert.deepEqual(workload(Native),expected);
 const samples={v8:[],axs:[]};for(let i=0;i<5;i++){workload(JS);workload(Native);}
 for(let i=0;i<9;i++)for(const [k,C] of i%2?[['axs',Native],['v8',JS]]:[['v8',JS],['axs',Native]]){const t=performance.now();assert.deepEqual(workload(C),expected);samples[k].push(performance.now()-t);}
 const med=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];report.timing={samples,ratio:med(samples.v8)/med(samples.axs)};
}catch(e){report.error=String(e.message??e).slice(0,6000);}
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log('SCENE_PERSISTENT '+JSON.stringify(report));
