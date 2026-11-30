// Fixed G3 development corpus. All failures remain in the denominator.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {compileIR,linkIR} from '../../src/axs.mjs';
import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';
const manifest=JSON.parse(fs.readFileSync(new URL('./manifest.json',import.meta.url)));
const dir=path.resolve('build/generalization');fs.mkdirSync(dir,{recursive:true});
const rows=[],clang=process.env.CLANG||'clang';
function cmd(bin,args){const r=spawnSync(bin,args.map(v=>Object.is(v,-0)?'-0':String(v)),{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
function write(name,s){const p=path.join(dir,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p;}
function msg(e){return String(e.message||e).replace(/\x1b\[[0-9;]*m/g,'').slice(0,1200);}
function check(file){const p=ts.createProgram([file],{strict:true,noEmit:true,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,moduleResolution:ts.ModuleResolutionKind.Node10,types:[],skipLibCheck:true});return ts.getPreEmitDiagnostics(p).map(d=>({code:d.code,text:ts.flattenDiagnosticMessageText(d.messageText,' ')}));}
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const importJS=s=>import('data:text/javascript;base64,'+Buffer.from(transpile(s)).toString('base64'));
function same(a,b){return Object.is(a,b)||typeof a==='boolean'&&Number(a)===b;}
function parseScalar(s){if(/^[+-]?nan$/i.test(s))return NaN;if(/^[+]?inf(inity)?$/i.test(s))return Infinity;if(/^-inf(inity)?$/i.test(s))return -Infinity;if(!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s))throw Error('invalid scalar output: '+s);return Number(s);}
function attempt(file,entry,backend,oracle,inputs){
 const row={backend,status:'compile-failed'};let phase='compile';
 try{
  const t=performance.now(),opt=entry?{entries:[entry]}:{};
  const r=backend==='cir'?compileIR(file,opt):compileRegionGraph(file,opt);row.compileMs=performance.now()-t;
  row.status='compiled';row.exports=(backend==='cir'?r.exports:r.functions.filter(f=>f.exported)).map(f=>f.name);
  if(!oracle||!inputs)return row;
  phase='link';const out=path.join(dir,'bin',path.basename(file,'.ts')+'-'+(entry||'run')+'-'+backend);fs.mkdirSync(path.dirname(out),{recursive:true});
  const bin=backend==='cir'?linkIR(r,out,{entry,opt:'3'}):linkRegionGraph(r,out,{entry,opt:'3'});
  phase='differential';let matched=0;
  for(const args of inputs){const expected=oracle(...args),output=cmd(bin,args),actual=parseScalar(output);if(!same(expected,actual))throw Error('oracle mismatch '+JSON.stringify(args)+' expected '+String(expected)+' got '+String(actual));matched++;}
  row.status='validated';row.checks=matched;
 }catch(e){row.status=phase+'-failed';row.reason=msg(e);}
 return row;
}
const numericInputs={
 nextPow2:[[0],[1],[2],[3],[17],[65535],[2147483647],[-1],[1.5],[NaN],[Infinity]],
 isPow2:[[0],[1],[2],[3],[17],[65536],[-2147483648],[1.5],[NaN],[Infinity]],
 log2:[[0],[1],[2],[3],[17],[65535],[-1],[NaN],[Infinity]],
 squaredDistanceToLineSegment:[[0,0,0,0,0,0],[1,2,0,0,4,0],[9,2,0,0,4,0],[-1,3,0,0,4,0],[1.25,4.5,-3,2,9,5]],
};
for(const s of manifest.sources){
 const row={id:s.id,group:s.id.startsWith('sunspider-')?'standard-js':s.path.endsWith('.js')?'external-js':'external-ts',source:s,attempts:[]};
 rows.push(row);
 try{
  // The Git blob hash is the authority, even when the upstream ref is mutable.
  const url='https://raw.githubusercontent.com/'+s.repo+'/'+s.ref+'/'+s.path;
  const response=await fetch(url,{signal:AbortSignal.timeout(20000)});if(!response.ok)throw Error('HTTP '+response.status);
  const data=Buffer.from(await response.arrayBuffer());const hash=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');assert.equal(hash,s.blob,'source hash mismatch');
  const file=write('source/'+s.id+'/'+path.basename(s.path),data);row.sourceVerified=true;
  if(s.id==='turf-helpers'){
   const dependency=await fetch('https://raw.githubusercontent.com/Turfjs/turf/v7.2.0/packages/turf-helpers/lib/geojson.ts',{signal:AbortSignal.timeout(20000)});
   if(!dependency.ok)throw Error('dependency HTTP '+dependency.status);
   const bytes=Buffer.from(await dependency.arrayBuffer());assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),'b5f01ca73297a19b1904a420c8057b3496bcbd49');
   write('source/'+s.id+'/lib/geojson.ts',bytes);row.dependencyVerified=true;
  }
  if(row.group==='external-ts')row.diagnostics=check(file).slice(0,12);
  row.attempts.push({entry:'whole-module',results:['cir','graph'].map(b=>attempt(file,null,b))});
  let mod=null;
  if(s.entries.some(e=>numericInputs[e])){try{mod=await importJS(data.toString('utf8'));}catch(e){row.oracleSetup=msg(e);}}
  for(const e of s.entries)row.attempts.push({entry:e,results:['cir','graph'].map(b=>attempt(file,e,b,mod?.[e],numericInputs[e]))});
  }catch(e){row.setupFailure=msg(e);}
 // Setup failures are still planned module/entry attempts, not missing denominator.
 for(const entry of ['whole-module',...s.entries])if(!row.attempts.some(a=>a.entry===entry))row.attempts.push({entry,results:['cir','graph'].map(backend=>({backend,status:'setup-failed',reason:row.setupFailure||'entry not attempted'}))});
 console.log('G3_SOURCE '+JSON.stringify({id:row.id,group:row.group,sourceVerified:row.sourceVerified||false,diagnostics:row.diagnostics?.map(d=>d.code),setupFailure:row.setupFailure,attempts:row.attempts}));
}
let seed=manifest.seed>>>0;function rnd(n){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;}
const flat='interface R{x:number;y:number} ';
const linked='interface R{x:number;next:R|null} ';
const wrap=(body,pre='')=>pre+'export function run(n:number):number{'+body+'}';
function rolling(k,retain=false,conditional=false){
 const names=Array.from({length:k},(_,i)=>'r'+i);
 const init=names.map(n=>'let '+n+':R|null=null;').join('');
 const shift=names.slice(1).reverse().map((v,i)=>v+'='+names[k-2-i]+';').join('');
 const read=names.map(v=>'if('+v+'!==null){s+='+v+'.x;}').join('');
 return wrap(init+'let s=0;for(let i=0;i<n;i++){'+shift+(conditional?'if(i>3){r0={x:i,y:1};}':'r0={x:i,y:1};')+(retain?'if(keep===null){keep=r0;}':'')+read+'}return s'+(retain?'+(keep===null?0:keep.x)':'')+';',flat).replace('let s=0;',retain?'let keep:R|null=null;let s=0;':'let s=0;');
}
const adversarial={
 'rolling-two':rolling(2),'rolling-three':rolling(3),'retained-root':rolling(2,true),'conditional-overwrite':rolling(2,false,true),
 'cross-field':wrap('let h:R|null=null;for(let i=0;i<n;i++){h={x:i,next:h};}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;',linked),
 'random-graph':wrap('let h:R|null=null;let q:R|null=null;let s=0;for(let i=0;i<n;i++){const a:R={x:i,next:h};if(q!==null){q.next=a;}q=a;h=a;s+=a.x;}if(h!==null){h.next=h;if(h.next===h){s+=1;}}return s;',linked),
 'numeric-edge':wrap('let s=0;for(let i=0;i<n;i++){s+=(i+1)/(i+2);}return s;'),
 'exception':wrap('try{if(n<0){throw new Error("negative");}return n;}catch(e){return -1;}'),
 'dynamic-property':wrap('const a:Record<string,number>={x:n};a[String(n)]=n+1;return a.x;'),
 'closure':wrap('const f=(x:number)=>x+n;return f(2);'),
 'async':'export async function run(n:number):Promise<number>{return n+1;}',
 'collection':wrap('const m=new Map<number,number>();for(let i=0;i<n;i++){m.set(i,i+1);}return m.size;')
};
const gen=[];
for(let i=0;i<manifest.generatedCases;i++){
 const k=2+rnd(5),a=rnd(20)+1,b=rnd(20)+1;
 const kind=i%4;let source;
 if(kind===0)source=rolling(k);
 else if(kind===1)source=wrap('let s=0;for(let i=0;i<n;i++){const a:R={x:i*'+a+',next:null};const b:R={x:i+'+b+',next:a};a.next=b;s+=a.next.x+b.next.x;}return s;',linked);
 else if(kind===2)source=wrap('let s=0;for(let i=0;i<n;i++){let len='+a+';if(i>'+b+'){len='+ (a+b)+';}const x=new Float64Array(len);for(let j=0;j<x.length;j++){x[j]=i+j;}for(let j=x.length-1;j>=0;j--){s+=x[j]??0;}}return s;');
 else source=wrap('let s=0;for(let i=0;i<n;i++){if(i>'+a+'){s+=i*'+b+';}else{s-=i;}}return s;');
 gen.push({id:'seed-'+String(i).padStart(2,'0'),source});
}
const cases=[...manifest.adversarial.map(id=>({id,source:adversarial[id],group:'adversarial'})),...gen.map(x=>({...x,group:'generated'}))];
const inputs=[[0],[1],[2],[3],[17],[33],[101]];
for(const c of cases){
 assert(c.source,c.id);const file=write('generated/'+c.id+'.ts',c.source);let oracle=null;
 if(c.id!=='async'){try{oracle=(await importJS(c.source)).run;}catch{}}
 const row={id:c.id,group:c.group,diagnostics:check(file).slice(0,12),attempts:[{entry:'run',results:['cir','graph'].map(b=>attempt(file,'run',b,oracle,oracle?inputs:null))}]};rows.push(row);
 console.log('G3_CASE '+JSON.stringify(row));
}
const groups={};
for(const row of rows){
 const g=groups[row.group]||={cases:0,sourceSetupFailures:0,diagnosticCases:0,attempts:0,compiledAny:0,validatedAny:0,backend:{cir:{},graph:{}}};g.cases++;
 if(row.setupFailure)g.sourceSetupFailures++;if(row.diagnostics?.length)g.diagnosticCases++;
 for(const a of row.attempts){g.attempts++;if(a.results.some(r=>['compiled','validated'].includes(r.status)))g.compiledAny++;if(a.results.some(r=>r.status==='validated'))g.validatedAny++;for(const r of a.results){g.backend[r.backend][r.status]=(g.backend[r.backend][r.status]||0)+1;}}
}
const report={manifest,compilerCommit:cmd('git',['rev-parse','HEAD']),cpu:os.cpus()[0]?.model,node:process.version,groups,rows,limits:'Selected files, not representative population; dependency diagnostics separate; source-only compilation is not correctness; JS compatibility not official SunSpider score; generated cases correlated by template; no blind holdout.'};
write('report.json',JSON.stringify(report,null,2)+'\n');console.log('G3_SUMMARY '+JSON.stringify(groups));
assert.equal(rows.length,manifest.sources.length+manifest.generatedCases+manifest.adversarial.length);
