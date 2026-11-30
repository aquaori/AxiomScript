// Direct compilation of an unchanged, selected Aevia module subgraph.
// The only input adaptation is an explicit value-ABI packing contract.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {performance} from 'node:perf_hooks';import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {ts} from '../../src/compiler.mjs';
import {compileIR,linkIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';
const root=path.resolve('benchmarks/aevia'),outDir=path.resolve('build/aevia-hit');
fs.mkdirSync(outDir,{recursive:true});
const provenance=JSON.parse(fs.readFileSync(path.join(root,'upstream/provenance.json'),'utf8'));
const bytes=fs.readFileSync(path.join(root,'upstream/eraseGeometry.ts')),source=bytes.toString('utf8');
assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),provenance.blob);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-aevia-hit-'));
const name='touchesEraser',require=createRequire(import.meta.url);
const transpile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const importText=s=>import('data:text/javascript;base64,'+Buffer.from(s).toString('base64'));
const js=await importText(transpile(source+'\nexport {touchesEraser,distanceToSegmentSquared,quadraticPoint};'));
try{
 const file=path.join(dir,'eraseGeometry.ts');fs.writeFileSync(file,bytes);
 // Type-only fixture declarations describe the fields used by the pinned
 // source. They contain no executable implementation or compiler overrides.
 const shared=path.join(dir,'node_modules/@collaborative-whiteboard/shared');
 fs.mkdirSync(shared,{recursive:true});
 fs.writeFileSync(path.join(shared,'index.d.ts'),'export interface Point{x:number;y:number} export interface QuantizedInterval{start:number;end:number}');
 fs.writeFileSync(path.join(dir,'sceneTypes.ts'),'export interface DotAtom{primitive:"dot";x:number;y:number;width:number} export interface QuadraticAtom{primitive:"quadratic";fromX:number;fromY:number;viaX:number;viaY:number;toX:number;toY:number;width:number}');
 const options={entries:[name],valueEntries:[name],batch:true};
 const start=performance.now(),native=compileIR(file,options),compileMs=performance.now()-start;
 const wasm=compileIR(file,{...options,target:'wasm'});assert.deepEqual(native.cir,wasm.cir);
 assert.equal(native.exports.length,1);assert.equal(native.batch_exports[0].buffers,1);assert.equal(native.batch_exports[0].arity,5);
 const layout=native.hir.value_abi[0].params.find(p=>p.kind==='record_array').fields.map(f=>f.name);
 assert.deepEqual(new Set(layout),new Set(['x','y']));
 const ax=require(linkAddon(native,path.join(outDir,'hit.node'),{opt:'3'}));
 const noInduction=compileIR(file,{...options,induction:false});const axNoInduction=require(linkAddon(noInduction,path.join(outDir,'hit-no-induction.node'),{opt:'3'}));
 const w=(await WebAssembly.instantiate(fs.readFileSync(linkIR(wasm,path.join(outDir,'hit.wasm'),{target:'wasm',opt:'3'})))).instance.exports;
 const pack=points=>Float64Array.from(points.flatMap(p=>layout.map(k=>p[k])));
 let seed=0x41585327;
 function rand(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;}
 function stroke(i){const x=rand(),y=rand();return {primitive:'quadratic',fromX:x,fromY:y,viaX:x+(rand()-.5)*.1,viaY:y+(rand()-.5)*.1,toX:x+(rand()-.5)*.2,toY:y+(rand()-.5)*.2,width:1+i%10};}
 const eraser=Array.from({length:12},(_,j)=>({x:.4+j*.008,y:.5+Math.sin(j*.6)*.02}));
 const packed=pack(eraser),rows=[];
 const base=Number(w.__heap_base.value);
 function stats(xs){const s=[...xs].sort((a,b)=>a-b);return {medianMs:s[Math.floor(s.length/2)],minMs:s[0],maxMs:s.at(-1),samplesMs:xs};}
 function timed(engines,reps){
  const samples=Object.fromEntries(Object.keys(engines).map(k=>[k,[]]));
  for(const f of Object.values(engines))for(let i=0;i<4;i++)f();
  const names=Object.keys(engines);
  for(let sample=0;sample<9;sample++)for(let k=0;k<names.length;k++){const name=names[(sample+k)%names.length],t=performance.now();for(let j=0;j<reps;j++)engines[name]();samples[name].push((performance.now()-t)/reps);}
  return Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,stats(v)]));
 }
 for(const n of [4096,65536,524288]){
  const input=new Float64Array(n*5),expected=new Float64Array(n),output=new Float64Array(n);
  for(let i=0;i<n;i++){
    const p=i%2===0?{x:.39+rand()*.12,y:.47+rand()*.06}:{x:rand(),y:rand()};
    input.set([p.x,p.y,7+i%8,1920,1080],i*5);
  }
  function v8(out){for(let i=0,j=0;i<n;i++,j+=5)out[i]=Number(js.touchesEraser(input[j],input[j+1],eraser,input[j+2],input[j+3],input[j+4]));}
  v8(expected);
  const outAt=base+input.byteLength,sharedAt=outAt+output.byteLength,end=sharedAt+packed.byteLength;
  if(end>w.memory.buffer.byteLength)w.memory.grow(Math.ceil((end-w.memory.buffer.byteLength)/65536));
  const wi=new Float64Array(w.memory.buffer,base,input.length),wo=new Float64Array(w.memory.buffer,outAt,n),ws=new Float64Array(w.memory.buffer,sharedAt,packed.length);
  wi.set(input);ws.set(packed);
  const resident=()=>{if(w.touchesEraser_batch(base,outAt,n,sharedAt,packed.length)!==0)throw Error('WASM batch failure');};
  const engines={v8:()=>v8(output),axsNativeBatch:()=>ax.touchesEraser_batch(input,output,packed),axsNativeNoInduction:()=>axNoInduction.touchesEraser_batch(input,output,packed),axsNativePackAndBatch:()=>ax.touchesEraser_batch(input,output,pack(eraser)),axsWasmResident:resident,axsWasmCopy:()=>{wi.set(input);ws.set(packed);resident();output.set(wo);}};
  if(n<=65536)engines.axsNativeScalar=()=>{for(let i=0,j=0;i<n;i++,j+=5)output[i]=Number(ax.touchesEraser(input[j],input[j+1],packed,input[j+2],input[j+3],input[j+4]));};
  for(const [k,f] of Object.entries(engines)){f();assert.deepEqual(k==='axsWasmResident'?wo:output,expected,k);}
  const results=timed(engines,Math.max(1,Math.ceil(131072/n)));
  for(const [k,f] of Object.entries(engines)){f();assert.deepEqual(k==='axsWasmResident'?wo:output,expected,k);}
  rows.push({rows:n,hits:expected.reduce((a,b)=>a+b,0),exact:true,results});
 }
 for(const e of [[],[{x:0,y:0}],eraser])for(const [x,y] of [[0,0],[.4,.5],[NaN,0],[Infinity,0],[-0,-0]]){
  assert.equal(ax.touchesEraser(x,y,pack(e),10,1920,1080),js.touchesEraser(x,y,e,10,1920,1080));
 }
 // Compare the original interval module with only the entire traversal
 // function substituted. A snapshot is prepared once per immutable input.
 const sf=ts.createSourceFile('eraseGeometry.ts',source,ts.ScriptTarget.ES2022,true);
 let arrow,distanceArrow;
 for(const statement of sf.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name)){if(d.name.text===name)arrow=d.initializer;if(d.name.text==='distanceToSegmentSquared')distanceArrow=d.initializer;}
 assert(arrow&&ts.isArrowFunction(arrow));
 const modified=source.slice(0,arrow.getStart(sf))+'globalThis.__axsBenchTouch'+source.slice(arrow.end);
 const scene=Array.from({length:240},(_,i)=>{const atom=stroke(i),e=Array.from({length:12},(_,j)=>({x:atom.fromX+(j-5)*.008,y:atom.fromY+Math.sin(j*.6)*.02}));return [atom,e,12+i%9,1920,1080];});
 const snapshots=new Map(scene.map(a=>[a[1],pack(a[1])]));
 globalThis.__axsBenchTouch=(x,y,e,r,w,h)=>ax.touchesEraser(x,y,snapshots.get(e),r,w,h);
 const app=await importText(transpile(modified));delete globalThis.__axsBenchTouch;
 assert(distanceArrow&&ts.isArrowFunction(distanceArrow));
 const scalar=require(linkAddon(compileIR(file,{entries:['distanceToSegmentSquared']}),path.join(outDir,'scalar.node'),{opt:'3'}));
 const distanceModified=source.slice(0,distanceArrow.getStart(sf))+'globalThis.__axsBenchDistance'+source.slice(distanceArrow.end);
 globalThis.__axsBenchDistance=scalar.distanceToSegmentSquared;
 const scalarApp=await importText(transpile(distanceModified));delete globalThis.__axsBenchDistance;
 const full=mod=>scene.map(a=>mod.cutIntervalsForStrokeAtom(...a));
 const expected=full(js);assert.deepEqual(full(app),expected);assert.deepEqual(full(scalarApp),expected);
 const fullResults=timed({originalV8:()=>full(js),axsNativeScalarFFI:()=>full(scalarApp),axsNativeTraversal:()=>full(app)},3);
 const report={version:1,provenance,sourceBlobVerified:true,selected:name,compiledFunctions:native.cir.functions.map(f=>f.name),sourceBodyUnchanged:true,typeFixture:'type-only minimal declarations; no executable code',layout,compileMs,environment:{cpu:os.cpus()[0]?.model,node:process.version,platform:process.platform},method:'9 rotating wall-clock samples; 4 warmups; O3; synthetic points; shared eraser per batch. Native snapshot packing separately timed.',rows,fullGeometry:{atoms:scene.length,intervals:expected.reduce((n,x)=>n+x.length,0),exact:true,snapshot:'prepacked once per immutable eraser, not timed in full geometry',results:fullResults}};
 fs.writeFileSync(path.join(outDir,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('AEVIA_HIT_REPORT '+JSON.stringify(report));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
