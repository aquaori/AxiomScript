import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {performance} from 'node:perf_hooks';import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {ts} from '../../src/compiler.mjs';
import {compileIR,linkIR} from '../../src/axs.mjs';
import {linkAddon,wrapper} from '../../src/addon.mjs';
import {interpret} from '../../src/interpret.mjs';
const root=path.resolve('benchmarks/aevia'),outDir=path.resolve('build/aevia');fs.mkdirSync(outDir,{recursive:true});
const provenance=JSON.parse(fs.readFileSync(path.join(root,'upstream/provenance.json'),'utf8'));
const source=fs.readFileSync(path.join(root,'upstream/eraseGeometry.ts'),'utf8');
assert.equal(createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0').update(source).digest('hex'),provenance.blob);
const clang=process.env.CLANG||'clang',require=createRequire(import.meta.url),symbol='distanceToSegmentSquared';
const run=(cmd,args)=>{const p=spawnSync(cmd,args,{encoding:'utf8',timeout:120000});if(p.error||p.status!==0)throw Error(p.error?.message||p.stderr||'command failed');return p.stdout.trim();};
const sf=ts.createSourceFile('eraseGeometry.ts',source,ts.ScriptTarget.ES2022,true);
let arrow;
for(const statement of sf.statements)if(ts.isVariableStatement(statement))for(const d of statement.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.name.text===symbol)arrow=d.initializer;
assert(arrow&&ts.isArrowFunction(arrow)&&ts.isBlock(arrow.body));
const adapter='export function '+symbol+'('+arrow.parameters.map(p=>p.getText(sf)).join(', ')+'): number '+arrow.body.getText(sf)+'\n';
const adapted=path.join(outDir,'kernel.ts');fs.writeFileSync(adapted,adapter);
const transpile=s=>ts.transpileModule(s,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const importText=s=>import('data:text/javascript;base64,'+Buffer.from(s).toString('base64'));
const js=await importText(transpile(source+'\nexport {distanceToSegmentSquared,quadraticPoint};')),fn=js[symbol];
let t=performance.now();const native=compileIR(adapted,{batch:true}),compileMs=performance.now()-t;
const wasmIR=compileIR(adapted,{target:'wasm',batch:true});
assert.deepEqual(native.cir,wasmIR.cir);
const ax=require(linkAddon(native,path.join(outDir,'axs.node'),{opt:'3'}));
const wpath=linkIR(wasmIR,path.join(outDir,'axs.wasm'),{target:'wasm',opt:'3'});
const {instance}=await WebAssembly.instantiate(fs.readFileSync(wpath)),w=instance.exports;
const wrapPath=path.join(outDir,'reference-wrapper.c');fs.writeFileSync(wrapPath,wrapper(native.exports,native.batch_exports));
const headers=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(x=>fs.existsSync(path.join(x,'node_api.h')));
assert(headers);
const flags=['-O3','-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',headers];
const cpath=path.join(outDir,'c.node'),rpath=path.join(outDir,'rust.node'),robj=path.join(outDir,'reference.o');
run(clang,[...flags,wrapPath,path.join(root,'reference.c'),'-o',cpath]);
run('rustc',['--edition=2021','--crate-type=lib','--emit=obj','-C','opt-level=3','-C','panic=abort','-C','relocation-model=pic',path.join(root,'reference.rs'),'-o',robj]);
run(clang,[...flags,wrapPath,robj,'-o',rpath]);
const c=require(cpath),r=require(rpath);
let seed=0x41585327;
function rand(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;}
function stroke(i){const x=rand(),y=rand();return {primitive:'quadratic',fromX:x,fromY:y,viaX:x+(rand()-.5)*.1,viaY:y+(rand()-.5)*.1,toX:x+(rand()-.5)*.2,toY:y+(rand()-.5)*.2,width:1+i%10};}
function dataset(n){const a=new Float64Array(n*6);for(let i=0;i<n;){const atom=stroke(i),x=rand(),y=rand();const eraser=Array.from({length:12},(_,j)=>({x:x+j*.008,y:y+Math.sin(j*.6+i)*.02}));for(let j=0;j<32&&i<n;j++){const p=js.quadraticPoint(atom,j/31),k=j%11,u=eraser[k],v=i%127===0?u:eraser[k+1];a.set([p.x*1920,p.y*1080,u.x*1920,u.y*1080,v.x*1920,v.y*1080],i*6);i++;}}return a;}
function jsBulk(a,out){for(let i=0,j=0;i<out.length;i++,j+=6)out[i]=fn(a[j],a[j+1],a[j+2],a[j+3],a[j+4],a[j+5]);}
function compare(a,b,label){assert.equal(a.length,b.length);for(let i=0;i<a.length;i++)if(!Object.is(a[i],b[i]))throw Error(label+' mismatch at '+i);}
function stats(xs){const a=[...xs].sort((a,b)=>a-b);return {medianMs:a[Math.floor(a.length/2)],minMs:a[0],maxMs:a.at(-1),samplesMs:xs};}
function timed(engines,reps){const samples=Object.fromEntries(Object.keys(engines).map(k=>[k,[]]));for(const f of Object.values(engines))for(let i=0;i<4;i++)f();const names=Object.keys(engines);for(let sample=0;sample<9;sample++)for(let k=0;k<names.length;k++){const name=names[(k+sample)%names.length],f=engines[name],t=performance.now();for(let i=0;i<reps;i++)f();samples[name].push((performance.now()-t)/reps);}return Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,stats(v)]));}
const rows=[];
for(const n of [4096,65536,524288]){
 const input=dataset(n),expected=new Float64Array(n),output=new Float64Array(n);jsBulk(input,expected);
 const base=Number(w.__heap_base.value),offset=base+input.byteLength,end=offset+output.byteLength;
 if(end>w.memory.buffer.byteLength)w.memory.grow(Math.ceil((end-w.memory.buffer.byteLength)/65536));
 const wi=new Float64Array(w.memory.buffer,base,input.length),wo=new Float64Array(w.memory.buffer,offset,n);wi.set(input);
 const resident=()=>{if(w[symbol+'_batch'](base,offset,n)!==0)throw Error('wasm failure');};
 const engines={v8:()=>jsBulk(input,output),axsNative:()=>ax[symbol+'_batch'](input,output),clangC:()=>c[symbol+'_batch'](input,output),rustNative:()=>r[symbol+'_batch'](input,output),axsWasmResident:resident,axsWasmCopy:()=>{wi.set(input);resident();output.set(wo);}};
 for(const [name,f] of Object.entries(engines)){f();compare(name==='axsWasmResident'?wo:output,expected,name);}
 const results=timed(engines,Math.max(2,Math.ceil(1000000/n)));
 for(const [name,f] of Object.entries(engines)){f();compare(name==='axsWasmResident'?wo:output,expected,name);}
 rows.push({rows:n,bytesIn:input.byteLength,bytesOut:output.byteLength,allOutputsExact:true,results});
}
let edgeCases=0;
for(const args of [[0,-0,0,0,0,0],[NaN,0,0,0,1,2],[1,2,0,0,3,4],[Infinity,0,0,0,1,0],[1,0,1,1,1,1],[-0,0,-0,-0,0,0],[1e308,0,1e308,1,-1e308,2],[Number.MIN_VALUE,0,0,0,1,1]]){
 const expected=fn(...args);
 for(const [name,f] of [['AXS',ax[symbol]],['C',c[symbol]],['Rust',r[symbol]],['WASM',w[symbol]],['CIR',(...a)=>interpret(native.cir,symbol,a).value]])assert(Object.is(f(...args),expected),name+' edge');
 edgeCases++;
}
const modified=source.slice(0,arrow.getStart(sf))+'globalThis.__axsBenchDistance'+source.slice(arrow.end);
globalThis.__axsBenchDistance=ax[symbol];const appNative=await importText(transpile(modified+'\n// native'));
globalThis.__axsBenchDistance=w[symbol];const appWasm=await importText(transpile(modified+'\n// wasm'));delete globalThis.__axsBenchDistance;
const scene=[];
for(let i=0;i<240;i++){const atom=stroke(i),eraser=Array.from({length:12},(_,j)=>({x:atom.fromX+(j-5)*.008,y:atom.fromY+Math.sin(j*.6)*.02}));scene.push([atom,eraser,12+i%9,1920,1080]);}
function full(mod){return scene.map(args=>mod.cutIntervalsForStrokeAtom(...args));}
const expected=full(js);assert.deepEqual(full(appNative),expected);assert.deepEqual(full(appWasm),expected);
const fullResults=timed({originalV8:()=>full(js),axsNativeScalarFFI:()=>full(appNative),axsWasmScalarFFI:()=>full(appWasm)},3);
const report={version:1,provenance,sourceBlobVerified:true,adapter:'Arrow-to-function declaration only; identical body and parameters.',environment:{cpu:os.cpus()[0]?.model,arch:process.arch,platform:process.platform,node:process.version,clang:run(clang,['--version']).split('\n')[0],rust:run('rustc',['--version'])},method:'9 rotating wall-clock samples; 4 warmups; same native wrapper; O3; deterministic synthetic eraser and stroke inputs, not browser.',compileMs,edgeCases,rows,fullGeometry:{atoms:scene.length,intervals:expected.reduce((n,x)=>n+x.length,0),allIntervalsExact:true,results:fullResults}};
fs.writeFileSync(path.join(outDir,'report.json'),JSON.stringify(report,null,2)+'\n');console.log('AEVIA_REPORT '+JSON.stringify(report));
