// Prospective G3-E/F suite. Do not tune the compiler against this corpus
// before recording the frozen checkpoint. Every unsupported case is retained.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';
import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';
const manifest=JSON.parse(fs.readFileSync(new URL('./holdout-manifest.json',import.meta.url)));
const dir=path.resolve('build/generalization/holdout');fs.mkdirSync(dir,{recursive:true});
const rows=[],stress=[];const sha=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const msg=e=>String(e.message||e).slice(0,1200);
function run(bin,args,timeout=60000){const r=spawnSync(bin,args.map(v=>Object.is(v,-0)?'-0':String(v)),{encoding:'utf8',timeout,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
function write(name,data){const p=path.join(dir,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,data);return p;}
function parse(s){if(/^[+-]?nan$/i.test(s))return NaN;if(/^[+]?inf(inity)?$/i.test(s))return Infinity;if(/^-inf(inity)?$/i.test(s))return -Infinity;if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s))throw Error('invalid scalar output: '+s);return Number(s);}
function check(file){const p=ts.createProgram([file],{strict:true,noEmit:true,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,moduleResolution:ts.ModuleResolutionKind.Node10,types:[],skipLibCheck:true});return ts.getPreEmitDiagnostics(p).map(d=>({code:d.code,text:ts.flattenDiagnosticMessageText(d.messageText,' ')}));}
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
function attempt(row,file,backend,oracle,inputs){
 const r={backend,status:'compile-failed'};let phase='compile';
 try{const t=performance.now(),opts=oracle?{entries:['run']}:{};const c=backend==='cir'?compileIR(file,opts):compileRegionGraph(file,opts);r.compileMs=performance.now()-t;r.status='compiled';
 if(!oracle)return r;
 phase='link';const p=path.join(dir,'bin',row.id+'-'+backend);fs.mkdirSync(path.dirname(p),{recursive:true});
 const bin=backend==='cir'?linkIR(c,p,{entry:'run',opt:'3'}):linkRegionGraph(c,p,{entry:'run',opt:'3'});
 phase='differential';let checks=0;
 for(const n of inputs){const expected=oracle(n),actual=parse(run(bin,[n]));if(!Object.is(actual,expected))throw Error('mismatch: '+n+' expected '+String(expected)+' got '+String(actual));checks++;}
 r.status='validated';r.checks=checks;r.bin=bin;
 }catch(e){r.status=phase+'-failed';r.reason=msg(e);}
 return r;
}
const clones=new Map();
for(const [i,s] of manifest.sources.entries()){
 const row={id:'source-'+i,group:s.group,source:s,attempts:[]};rows.push(row);
 try{
  let file;
  if(s.group==='standard-js'){
   const response=await fetch('https://raw.githubusercontent.com/'+s.repository+'/'+s.ref+'/'+s.path,{signal:AbortSignal.timeout(30000)});
   if(!response.ok)throw Error('HTTP '+response.status);file=write('standard/'+i+'/'+path.basename(s.path),Buffer.from(await response.arrayBuffer()));
  }else{
   if(!clones.has(s.repository)){
    const root=path.join(dir,'repos',s.repository.replace('/','-'));try{
     fs.mkdirSync(root,{recursive:true});run('git',['-C',root,'init','-q']);run('git',['-C',root,'fetch','--depth=1','https://github.com/'+s.repository+'.git',s.ref],180000);run('git',['-C',root,'checkout','--detach','FETCH_HEAD']);assert.equal(run('git',['-C',root,'rev-parse','HEAD']),s.ref);clones.set(s.repository,{root});
    }catch(e){clones.set(s.repository,{error:msg(e)});}
   }
   const clone=clones.get(s.repository);if(clone.error)throw Error(clone.error);file=path.join(clone.root,s.path);
  }
  assert.equal(sha(fs.readFileSync(file)),s.blob);row.sourceVerified=true;
  if(s.group==='external-ts')row.diagnostics=check(file);
  row.attempts=['cir','graph'].map(b=>attempt(row,file,b,null,null));
 }catch(e){row.setupFailure=msg(e);row.attempts=['cir','graph'].map(backend=>({backend,status:'setup-failed',reason:row.setupFailure}));}
 console.log('G3_HOLDOUT_SOURCE '+JSON.stringify(row));
}
let seed=manifest.seed>>>0;const rng=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;};
const wrap=(body,pre='')=>pre+'export function run(n:number):number{'+body+'}';
const cases=[];
for(const family of manifest.generated.families)for(let j=0;j<manifest.generated.perFamily;j++){
 const a=rng(29)+2,b=rng(17)+2,c=rng(11)+2;let source;
 switch(family){
 case 'numeric-branch':source=wrap('let s=0;for(let i=0;i<n;i++){let x=i*'+a+'+'+b+';if(x%'+c+'===0){s+=(x>>>1)^'+b+';}else{s+=(x%'+b+')-'+a+';}}return s;');break;
 case 'alias-join':source=wrap('let s=0;for(let i=0;i<n;i++){const a={x:i+'+a+'};const b={x:i+'+b+'};const r=i%'+c+'===0?a:b;r.x+=1;if(r===a){s+=a.x;}else{s+=b.x;}}return s;');break;
 case 'mixed-shape':source=wrap('let h:A|null=null;let s=0;for(let i=0;i<n;i++){const a:A={x:i+'+a+',b:null};const b:B={y:i+'+b+',a:a};a.b=b;if(h!==null){s+=h.x;}h=a;if(b.a===a){s+=b.y;}}return s;','interface A{x:number;b:B|null} interface B{y:number;a:A|null} ');break;
 case 'nested-lifetime':source=wrap('const root={x:'+a+'};let s=0;for(let i=0;i<n;i++){const o={x:i};for(let j=0;j<'+c+';j++){const p={x:j+'+b+'};s+=p.x+o.x+root.x;}}return s;');break;
 case 'owned-array':source=wrap('let s=0;for(let i=0;i<n;i++){let l='+a+';if(i%'+c+'===0){l='+b+';}const x=new Float64Array(l);for(let j=0;j<l;j++){x[j]=i+j;}for(let j=l-1;j>=0;j--){s+=x[j]??0;}}return s;');break;
 case 'closure':source=wrap('let s=0;for(let i=0;i<n;i++){const f=(x:number)=>x+i+'+a+';s+=f('+b+');}return s;');break;
 case 'map':source=wrap('const m=new Map<number,number>();for(let i=0;i<n;i++){m.set(i%'+a+',i+'+b+');}return m.size;');break;
 case 'exception':source=wrap('let s=0;for(let i=0;i<n;i++){try{if(i%'+c+'===0){throw new Error("test");}s+=i+'+a+';}catch{ s+='+b+';}}return s;');break;
 default:throw Error('unknown family');
 }
 cases.push({id:'generated-'+family+'-'+j,group:'generated',family,source,stress:j===0&&['numeric-branch','alias-join','mixed-shape','nested-lifetime','owned-array','map'].includes(family)});
}
const inputs=[-1,-0,0,.5,1,3,17,71,257,NaN];
for(const c of cases){
 const row={id:c.id,group:c.group,family:c.family,sourceHash:sha(Buffer.from(c.source)),attempts:[]};rows.push(row);
 const file=write('generated/'+c.id+'.ts',c.source);row.diagnostics=check(file);
 if(row.diagnostics.length){row.attempts=['cir','graph'].map(backend=>({backend,status:'type-invalid'}));console.log('G3_HOLDOUT_CASE '+JSON.stringify(row));continue;}
 const oracle=(await import('data:text/javascript;base64,'+Buffer.from(transpile(c.source)).toString('base64'))).run;
 row.attempts=['cir','graph'].map(b=>attempt(row,file,b,oracle,inputs));
 console.log('G3_HOLDOUT_CASE '+JSON.stringify(row));
 if(!c.stress)continue;
 const app=write('stress/'+c.id+'.mjs',transpile(c.source+'\nconsole.log(run(Number(process.argv[2])));'));
 const tsApp=write('stress/'+c.id+'.ts',c.source+'\nconsole.log(run(Number(process.argv[2])));');
 const engines={v8:[process.execPath,app]},missing={};
 for(const a of row.attempts)if(a.status==='validated')engines[a.backend]=[a.bin];else missing[a.backend]=a.status;
 // This is a post-holdout follow-up ablation. The original corpus and
 // baseline remain frozen; only the optimization switch differs.
 if(c.family==='owned-array'&&engines.cir){
  for(const [label,opts] of [['cir-no-induction',{induction:false,zeroElision:false}],['cir-no-zero-elision',{zeroElision:false}]]){
   try{const result=compileIR(file,{entries:['run'],...opts});
    engines[label]=[linkIR(result,path.join(dir,'stress',c.id+'-'+label),{entry:'run',opt:'3'})];
   }catch(e){missing[label]=msg(e);}
  }
 }
 if(c.family==='mixed-shape'&&engines.graph){
  const label='graph-no-generation-ring';
  try{const result=compileRegionGraph(file,{entries:['run'],generationRing:false});
   engines[label]=[linkRegionGraph(result,path.join(dir,'stress',c.id+'-'+label),{entry:'run',opt:'3'})];
  }catch(e){missing[label]=msg(e);}
 }
 if(c.family==='nested-lifetime'&&engines.graph){
  const label='graph-no-readonly-marks';
  try{const result=compileRegionGraph(file,{entries:['run'],readOnlyMarks:false});
   engines[label]=[linkRegionGraph(result,path.join(dir,'stress',c.id+'-'+label),{entry:'run',opt:'3'})];
  }catch(e){missing[label]=msg(e);}
 }
 for(const [engine,build] of [['bun',()=>{const p=path.join(dir,'stress',c.id+'-bun');run('bun',['build','--compile','--aot',app,'--outfile',p],120000);return [p];}],['scriptc',()=>{const p=path.join(dir,'stress',c.id+'-scriptc');run('scriptc',['build',tsApp,'--optimization=speed','-o',p],120000);return [p];}]]){
  try{engines[engine]=build();}catch(e){missing[engine]=msg(e);}
 }
 for(const n of manifest.stressInputs){
  const out={id:c.id,n,results:{},missing:{...missing}},expected=oracle(n);stress.push(out);
  const order=Object.keys(engines),raw=Object.fromEntries(order.map(e=>[e,{wallMs:[],rssKiB:[]}]));
  for(let k=0;k<3;k++)for(let j=0;j<order.length;j++){
   const engine=order[(j+k)%order.length],[bin,...args]=engines[engine];if(out.missing[engine])continue;
   try{const stat=path.join(dir,'rss-'+process.pid+'.txt'),t=performance.now();const result=parse(run('/usr/bin/time',['-f','%M','-o',stat,bin,...args,n],120000));
    const elapsed=performance.now()-t,rss=Number(fs.readFileSync(stat,'utf8'));if(!Object.is(result,expected))throw Error('stress oracle mismatch');
    if(!Number.isFinite(rss)||rss<=0)throw Error('invalid peak RSS');
    raw[engine].wallMs.push(elapsed);raw[engine].rssKiB.push(rss);
   }catch(e){out.missing[engine]=msg(e);}
  }
  for(const engine of order){
   if(out.missing[engine]||raw[engine].wallMs.length!==3)continue;
   const [bin,...args]=engines[engine];out.results[engine]=raw[engine];
   if(engine==='cir'||engine.startsWith('cir-')||engine==='graph'||engine.startsWith('graph-')){
    try{const v=parse(run('prlimit',['--as=67108864','--',bin,...args,n],120000));assert(Object.is(v,expected));out.results[engine].native64MiB='validated';}
    catch(e){out.results[engine].native64MiB=msg(e);}
   }
  }
  console.log('G3_HOLDOUT_STRESS '+JSON.stringify(out));
 }
}
assert.equal(rows.length,manifest.sources.length+manifest.generated.families.length*manifest.generated.perFamily);
const groups={};for(const row of rows){const g=groups[row.group]||={cases:0,setupFailures:0,typeDiagnosticCases:0,acceptedAny:0,validatedAny:0,backend:{cir:{},graph:{}}};g.cases++;if(row.setupFailure)g.setupFailures++;if(row.diagnostics?.length)g.typeDiagnosticCases++;if(row.attempts.some(a=>['compiled','validated'].includes(a.status)))g.acceptedAny++;if(row.attempts.some(a=>a.status==='validated'))g.validatedAny++;for(const a of row.attempts)g.backend[a.backend][a.status]=(g.backend[a.backend][a.status]||0)+1;}
const compilerChanges=run('git',['diff','--name-only',manifest.compilerCheckpoint,'HEAD','--','src','crates','formal']);
const report={manifest,compilerUnchanged:compilerChanges==='',compilerChanges,actualCommit:run('git',['rev-parse','HEAD']),cpu:os.cpus()[0]?.model,node:process.version,groups,rows,stress,limits:'No official JetStream score; source-only compilation is not semantic validation. Frozen source selection is metadata-only but generated templates are authored and correlated; not a blind or representative population. Stress wall time includes spawn and RSS includes process runtime. No install scripts; missing external dependencies remain separately visible.'};write('report.json',JSON.stringify(report,null,2)+'\n');console.log('G3_HOLDOUT_SUMMARY '+JSON.stringify(groups));
