// Supplemental validation only. Never changes the frozen native denominator.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {adapter} from './adapters.mjs';
import {compileIR,linkIR} from '../../src/axs.mjs';
import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';
const root=path.resolve(process.env.G4_ROOT||'build/g4');
const out=path.resolve(process.env.G4_WASM_OUT||'build/g25/milestone-b');
fs.mkdirSync(out,{recursive:true});
const rows=[];
const sha=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
for(const cohort of ['primary','holdout']){
 const m=JSON.parse(fs.readFileSync(new URL(cohort==='primary'?'./manifest.json':'./holdout-g9.json',import.meta.url)));
 const r=JSON.parse(fs.readFileSync(path.join(root,'external-correctness-'+cohort+'.json')));
 assert.equal(r.mode,'g20');assert.equal(r.externalCorrectness,true);assert.deepEqual(r.protocol,m.protocol);
 assert.deepEqual(r.rows.map(x=>x.id),m.sources.map(x=>x.id));
 for(const [i,s] of m.sources.entries()){
  const old=r.rows[i],row={id:s.id,cohort,nativeCorrect:old.correct,backend:old.selected,checks:0,correct:false};rows.push(row);
  if(!old.correct)continue;
  try{
   const base=path.join(root,'repos',s.repository.replaceAll('/','-'));
   assert.equal(execFileSync('git',['-C',base,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),s.ref);
   assert.equal(sha(fs.readFileSync(path.join(base,s.path))),s.blob);
   const file=path.join(base,'__g4_'+s.id+'.ts');
   assert.equal(fs.readFileSync(file,'utf8'),adapter(s,'./'+s.path).source);
   const cir=row.backend==='cir';
   assert(cir||row.backend==='graph');
   const c=cir?compileIR(file,{entries:['run'],boundedMaps:true,scalarInline:true,joint:true,narrowArrays:true,inferJS:true,target:'wasm'}):compileRegionGraph(file,{entries:['run'],integerStorage:true,guardedIntegers:true,referenceLoops:true,dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,nativeVectors:true,inferJS:true,denseArrays:true});
   for(const opt of ['0','3']){
    const bin=path.join(out,s.id+'-O'+opt+'.wasm');
    if(cir)linkIR(c,bin,{target:'wasm',opt});else linkRegionGraph(c,bin,{target:'wasm',opt});
    const mod=new WebAssembly.Module(fs.readFileSync(bin));assert.deepEqual(WebAssembly.Module.imports(mod),[]);
    const check=(w,n,expected)=>{assert(Object.is(w.run(n),Number(expected)),s.id+' O'+opt+' input '+n);if(!cir)assert.equal(w.__axs_graph_status(),0);row.checks++;};
    for(const [j,n] of m.protocol.inputs.entries())check(new WebAssembly.Instance(mod).exports,n,old.oracle[j]);
    const hot=new WebAssembly.Instance(mod).exports;
    for(let j=0;j<7;j++)check(hot,m.protocol.externalRepeats+j%7,old.hotOracle[j]);
   }
   row.correct=true;
  }catch(e){row.error=String(e.stack||e);}
  console.log('G25_FROZEN_WASM '+JSON.stringify(row));
 }
}
const report={version:1,scope:'supplemental O0/O3 WASM checks on native-selected successes; all original failures retained in denominator',date:new Date().toISOString(),node:process.version,rows,summary:{total:rows.length,nativeCorrect:rows.filter(x=>x.nativeCorrect).length,wasmCorrect:rows.filter(x=>x.correct).length,checks:rows.reduce((n,x)=>n+x.checks,0)}};
fs.writeFileSync(path.join(out,'frozen-wasm.json'),JSON.stringify(report,null,2)+'\n');
console.log('G25_FROZEN_WASM_SUMMARY '+JSON.stringify(report.summary));
assert.equal(report.summary.wasmCorrect,report.summary.nativeCorrect);
