// Frozen first native-kernel shard. No fallback counts as native success.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';import {analyzeSemanticHIR} from '../../src/semantic.mjs';
import {measureKernel} from './performance.mjs';
const manifest=JSON.parse(fs.readFileSync(new URL('./shard-01.json',import.meta.url))),root=path.resolve('build/native-kernel-shard-01');fs.mkdirSync(root,{recursive:true});
const run=(bin,args,cwd)=>{const r=spawnSync(bin,args.map(String),{cwd,encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();};
const message=e=>String(e?.message||e).slice(0,900),decode=s=>/^[+-]?nan$/i.test(s)?NaN:/^-inf$/i.test(s)?-Infinity:/^\+?inf$/i.test(s)?Infinity:Number(s);
const rows=[];
for(const c of [...manifest.fixtures,...manifest.real]){
 const dir=path.join(root,c.id);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'package.json'),'{"type":"module"}');const file=path.join(dir,'driver.ts');
 const row={id:c.id,family:c.family,real:!!c.repo,oracleReady:false,correct:false,attempts:[]};rows.push(row);
 try{
  if(c.repo){const up=path.join(dir,'upstream');if(!fs.existsSync(up))run('git',['init',up]);run('git',['-C',up,'fetch','--depth=1','https://github.com/'+c.repo+'.git',c.commit]);run('git',['-C',up,'checkout','--detach',c.commit]);if(run('git',['-C',up,'rev-parse','HEAD'])!==c.commit)throw Error('source pin mismatch');if(c.prepare==='upstream-macro-build'){fs.mkdirSync(path.join(up,'esm'),{recursive:true});run(process.execPath,['compile.js'],up);}else if(c.prepare)throw Error('unknown preparation');}
  const source=c.source??c.driver;fs.writeFileSync(file,source);
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText,oracleFile=path.join(dir,'oracle.mjs');fs.writeFileSync(oracleFile,js);
  const ref=(await import(pathToFileURL(oracleFile).href)).run,expected=manifest.inputs.map(n=>ref(n));if(expected.some(x=>typeof x!=='number'))throw Error('non-numeric oracle result');row.oracleReady=true;
  for(const backend of ['cir','graph']){
   const attempt={backend,compiled:false,correct:false};row.attempts.push(attempt);
   try{
    const r=backend==='cir'?compileIR(file,{entries:['run'],boundedMaps:true,narrowArrays:true,inferJS:true,scalarInline:true,joint:true}):compileRegionGraph(file,{entries:['run'],dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,nativeVectors:true,inferJS:true,denseArrays:true,referenceLoops:true,integerStorage:true,guardedIntegers:true});
    attempt.compiled=true;try{const a=analyzeSemanticHIR(r.hir);attempt.semantic={functions:a.functions.length,rounds:a.fixedPointRounds};}catch(e){attempt.semanticError=message(e);}
    const exe=path.join(dir,backend),link=backend==='cir'?linkIR:linkRegionGraph;link(r,exe,{entry:'run',opt:'3'});
    for(let i=0;i<expected.length;i++){const actual=decode(run(exe,[manifest.inputs[i]]));if(!Object.is(actual,expected[i]))throw Error('output mismatch input '+manifest.inputs[i]);}
    attempt.correct=true;row.correct=true;row.backend=backend;try{row.performance=measureKernel({dir,backend,result:r,inputs:manifest.inputs,expected});}catch(e){row.performanceError=message(e);}break;
   }catch(e){attempt.error=message(e);}
  }
 }catch(e){row.oracleError=message(e);}
 console.log('G18_CORPUS_CASE '+JSON.stringify({...row,...(row.performance?{performance:{comparison:row.performance.comparison,v8Ms:row.performance.v8.medianMs,axsMs:row.performance.axs.medianMs}}:{})}));
}
const summarize=rs=>({total:rs.length,oracleReady:rs.filter(r=>r.oracleReady).length,nativeCorrect:rs.filter(r=>r.correct).length,strictCorrect:rs.filter(r=>r.correct).length,timed:rs.filter(r=>r.performance).length,p60:rs.filter(r=>r.correct&&r.performance?.comparison.ratio>=.6).length,p80:rs.filter(r=>r.correct&&r.performance?.comparison.ratio>=.8).length,geomean:rs.some(r=>r.performance)?Math.exp(rs.filter(r=>r.performance).reduce((s,r)=>s+Math.log(r.performance.comparison.ratio),0)/rs.filter(r=>r.performance).length):null});
const summary={all:summarize(rows),authored:summarize(rows.filter(r=>!r.real)),real:summarize(rows.filter(r=>r.real)),families:Object.fromEntries([...new Set(rows.map(r=>r.family))].map(f=>[f,summarize(rows.filter(r=>r.family===f))]))};
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({manifest,summary,rows},null,2)+'\n');console.log('G18_CORPUS_SUMMARY '+JSON.stringify(summary));
if(rows.some(r=>!r.oracleReady))process.exitCode=1; // infrastructure/oracle errors must be visible, still retained in denominator.
