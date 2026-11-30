// G11: automatic closed-function partitioning, residual ESM and cost policy.
// Explicitly restricted observational contract: no source-text reflection,
// mutation of JS intrinsics, hostile loader or concurrent shared buffers.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {pathToFileURL,fileURLToPath} from 'node:url';import {spawnSync} from 'node:child_process';import {performance} from 'node:perf_hooks';
import {ts} from './compiler.mjs';import {compileIR} from './axs.mjs';import {compileRegionGraph} from './region-graph.mjs';import {linkAddon,wrapper} from './addon.mjs';
import {collectFeedback} from './feedback.mjs';
import {profileAddon} from './addon-pgo.mjs';
import {levelConfig,choosePartition,median} from './partition-cost.mjs';
const require=createRequire(import.meta.url),sha=x=>createHash('sha256').update(x).digest('hex');
export const transpile=(s,file)=>{const r=ts.transpileModule(s,{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});if(r.diagnostics?.some(x=>x.category===ts.DiagnosticCategory.Error))throw Error('residual source syntax error');return r.outputText;};
const kind=t=>t?.kind===ts.SyntaxKind.NumberKeyword?'num':t?.kind===ts.SyntaxKind.BooleanKeyword?'bool':null;
const typeName=k=>k==='num'?'number':'boolean';
const encode=x=>typeof x==='boolean'?x:Object.is(x,-0)?'-0':String(x);
const decode=(x,k)=>k==='bool'?x:Number(x);
const exact=(a,b)=>Object.is(a,b);
function processRun(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout;}
export function analysis(file,moduleMap,{allowDependencies=true}={}){
 const p=ts.createProgram([file],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,allowJs:true,checkJs:false,strict:true,types:[],skipLibCheck:true});
 const sf=p.getSourceFile(file),checker=p.getTypeChecker();if(!sf||!ts.isExternalModule(sf))throw Error('partition requires an explicit ESM source module');
 const moduleEdits=[];
 function spec(n){
  if(!ts.isStringLiteral(n))throw Error('computed module specifier not supported');
  const k=n.text;if(k.startsWith('node:'))return;
  if(!moduleMap?.has(k))throw Error('unmapped module specifier '+k+'; use partition-project for relative modules');
  moduleEdits.push({at:n.getStart(sf),end:n.end,code:JSON.stringify(moduleMap.get(k))});
 }
 function imports(n){
  if(ts.isImportEqualsDeclaration(n))throw Error('CommonJS import= not supported');
  if(ts.isImportDeclaration(n)){if(!n.importClause?.isTypeOnly&&!(n.importClause?.namedBindings&&ts.isNamedImports(n.importClause.namedBindings)&&!n.importClause.name&&n.importClause.namedBindings.elements.every(x=>x.isTypeOnly)))spec(n.moduleSpecifier);return;}
  if(ts.isExportDeclaration(n)&&n.moduleSpecifier&&!n.isTypeOnly){spec(n.moduleSpecifier);return;}
  if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){if(n.arguments.length!==1)throw Error('dynamic import options unsupported');spec(n.arguments[0]);}
  ts.forEachChild(n,imports);
 }
 imports(sf);
 const topFns=new Map(sf.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&n.body).map(n=>[checker.getSymbolAtLocation(n.name),n.name.text]));
 const names=new Set(),rows=[],types=sf.statements.filter(n=>ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n)).map(n=>n.getText(sf)).join('\n');
 for(const n of sf.statements)if(ts.isFunctionDeclaration(n)&&n.name&&n.body){
  const name=n.name.text;if(names.has(name))throw Error('overloads/duplicate declarations require residual-only module');names.add(name);
  const params=n.parameters.map(p=>({name:ts.isIdentifier(p.name)?p.name.text:null,kind:kind(p.type||ts.getJSDocType(p))}));
  const ret=kind(n.type||ts.getJSDocReturnType(n)),row={name,n,params,ret,nodes:0,loops:0,deps:[],reason:null};rows.push(row);
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||n.asteriskToken||n.typeParameters||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind))||!ret||params.length>16||params.some(x=>!x.name||!x.kind)||n.parameters.some(x=>x.initializer||x.dotDotDotToken||x.questionToken)){row.reason='requires explicit scalar, synchronous, fixed-arity signature';continue;}
  const within=d=>d.getSourceFile()===sf&&d.pos>=n.pos&&d.end<=n.end;
  function visit(x){
   if(row.reason||ts.isTypeNode(x))return;row.nodes++;
   if(ts.isForStatement(x)||ts.isWhileStatement(x))row.loops++;
   if(x.kind===ts.SyntaxKind.ThisKeyword||x.kind===ts.SyntaxKind.SuperKeyword||ts.isMetaProperty(x)||ts.isAwaitExpression(x)||ts.isYieldExpression(x)||ts.isNewExpression(x)||ts.isThrowStatement(x)||ts.isTryStatement(x)||ts.isWithStatement(x)||ts.isTaggedTemplateExpression(x)||ts.isClassLike(x)){row.reason='dynamic/effectful syntax';return;}
   if(ts.isIdentifier(x)){
    const par=x.parent;
    if((ts.isPropertyAccessExpression(par)&&par.name===x)||(ts.isPropertyAssignment(par)&&par.name===x&&!ts.isComputedPropertyName(par.name))||(ts.isBindingElement(par)&&par.propertyName===x))return;
    const sym=ts.isShorthandPropertyAssignment(par)?checker.getShorthandAssignmentValueSymbol(par):checker.getSymbolAtLocation(x);
    if(sym?.declarations?.length&&sym.declarations.every(within)&&x.text!==name){}else if(allowDependencies&&topFns.has(sym)&&topFns.get(sym)!==name&&ts.isCallExpression(par)&&par.expression===x){const dep=topFns.get(sym);if(!row.deps.includes(dep))row.deps.push(dep);}else{row.reason='external binding or recursion: '+x.text;return;}
   }
   ts.forEachChild(x,visit);
  }
  visit(n.body);
  row.decl='export function '+name+'('+params.map(p=>p.name+':'+typeName(p.kind)).join(',')+'):'+typeName(ret)+' '+n.body.getText(sf);
 }
 const byName=new Map(rows.map(r=>[r.name,r]));
 const unsafeNames=new Set(['Object','Array','Float64Array','globalThis','undefined']);
 const shadows=sf.statements.some(n=>{let hit=false;function scan(x){if(ts.isIdentifier(x)&&unsafeNames.has(x.text))hit=true;else if((ts.isObjectBindingPattern(x)||ts.isArrayBindingPattern(x)))ts.forEachChild(x,scan);}if(ts.isVariableStatement(n))for(const d of n.declarationList.declarations)scan(d.name);else if((ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&n.name)scan(n.name);return hit;});
 if(shadows)for(const r of rows)r.reason??='module shadows runtime intrinsics';
 for(const row of rows){if(row.reason)continue;const visited=new Set(),stack=new Set();function walk(r){if(!r||r.reason||stack.has(r.name))throw Error('unverified or recursive call dependency '+(r?.name||'?'));if(visited.has(r.name))return;stack.add(r.name);for(const d of r.deps)walk(byName.get(d));stack.delete(r.name);visited.add(r.name);}
  try{walk(row);row.group=[...visited];row.dependencies=row.group.filter(n=>n!==row.name);row.source=types+'\n'+row.group.map(n=>byName.get(n).decl).join('\n');}catch(e){row.reason=e.message;}}
 return {sf,rows,moduleEdits};
}
function graphAddon(result,out,opt){
 const exports=result.functions.filter(x=>x.exported).map(x=>({name:x.name,params:x.params,ret:x.ret}));
 const f=exports[0],batches=f.params.length&&f.params.every(k=>k==='num')?[{name:f.name,arity:f.params.length,buffers:0,max_rows:10000000}]:[];
 let c=result.c+'\n';
 for(const b of batches)c+='int axs_batch_'+b.name+'(const double*in,double*out,uint32_t n){for(uint32_t i=0;i<n;i++){int st=0;out[i]=axs_graph_checked_'+b.name+'(&st,'+Array.from({length:b.arity},(_,j)=>'in[(size_t)i*'+b.arity+'+'+j+']').join(',')+');if(st)return 3;}return 0;}\n';
 c+=wrapper(exports,batches,true).replaceAll('axs_checked_','axs_graph_checked_');
 const src=out+'.c';fs.writeFileSync(src,c);
 const headers=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(d=>fs.existsSync(path.join(d,'node_api.h')));if(!headers)throw Error('Node headers missing');
 processRun(process.env.CLANG||'clang',['-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',headers,src,'-lm',...(process.platform==='darwin'?['-undefined','dynamic_lookup']:[]),'-o',out]);return out;
}
function validProfile(p,digest){return p?.version===1&&p.sourceDigest===digest&&p.functions&&typeof p.functions==='object'&&!Array.isArray(p.functions);}
function functionProfile(p,row){const x=p?.functions?.[row.name];if(!x||!Number.isSafeInteger(x.calls)||!Number.isSafeInteger(x.eligible)||x.calls<0||x.eligible<0||x.eligible>x.calls||!Array.isArray(x.samples)||x.samples.length>32||x.samples.length>x.eligible||x.samples.some(a=>!Array.isArray(a)||a.length!==row.params.length||a.some((v,i)=>row.params[i].kind==='bool'?typeof v!=='boolean':typeof v!=='string'||v.length>128||!/^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|NaN|[+-]?Infinity)$/i.test(v))))return null;return x;}
function sampleProfile(p){const a=p?.samples??[];return a.length<=8?a:Array.from({length:8},(_,i)=>a[Math.floor(i*(a.length-1)/7)]);}
function measureCandidate(bin,row,profile,js,request,batch){const req={bin,name:row.name,kinds:row.params.map(x=>x.kind),ret:row.ret,samples:sampleProfile(profile),js,batch};fs.writeFileSync(request,JSON.stringify(req));try{const r=spawnSync(process.execPath,[fileURLToPath(new URL('./partition-measure.mjs',import.meta.url)),request],{encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'training worker failed');return JSON.parse(r.stdout);}finally{fs.rmSync(request,{force:true});}}
function profileSource(source,rows,prefix){
 const edits=rows.filter(r=>!r.reason).map(r=>({at:r.n.body.getStart()+1,code:prefix+'record('+JSON.stringify(r.name)+',arguments);'}));
 return insert(source,edits)+ '\nexport const '+prefix+'profile='+prefix+'data;\n';
}
export function insert(source,edits){for(const e of [...edits].sort((a,b)=>b.at-a.at))source=source.slice(0,e.at)+e.code+source.slice(e.end??e.at);return source;}
function collect(file,source,rows,prefix,out,training,digest){
 if(!training||typeof training.entry!=='string'||!Array.isArray(training.args)||training.args.length<4||training.args.length>128||training.args.some(x=>!Array.isArray(x)))throw Error('O4 training requires {entry,args:[...]} with 4..128 argument arrays');
 const signatures=Object.fromEntries(rows.filter(r=>!r.reason).map(r=>[r.name,r.params.map(p=>typeName(p.kind))]));
 const pre='const '+prefix+'data=Object.create(null),'+prefix+'sig='+JSON.stringify(signatures)+';\nfunction '+prefix+'record(name,args){const p='+prefix+'data[name]??= {calls:0,eligible:0,samples:[]};p.calls++;const sig='+prefix+'sig[name];if(args.length!==sig.length||sig.some((k,i)=>typeof args[i]!==k))return;p.eligible++;const a=Array.from(args,x=>typeof x==="boolean"?x:Object.is(x,-0)?"-0":String(x));if(p.samples.length<32)p.samples.push(a);else{let s=p.seed??2654435769;s^=s<<13;s^=s>>>17;s^=s<<5;p.seed=s>>>0;const i=p.seed%p.eligible;if(i<32)p.samples[i]=a;}}\n';
 const module=path.join(out,prefix+'training.mjs'),manifest=path.join(out,prefix+'training.json'),profile=path.join(out,'profile.json');
 fs.writeFileSync(module,pre+transpile(profileSource(source,rows,prefix),file));fs.writeFileSync(manifest,JSON.stringify(training));
 const runner='import fs from "node:fs";const m=await import('+JSON.stringify(pathToFileURL(module).href)+');const t=JSON.parse(fs.readFileSync('+JSON.stringify(manifest)+'));if(typeof m[t.entry]!=="function")throw Error("training export missing");for(const a of t.args)await m[t.entry](...a);fs.writeFileSync('+JSON.stringify(profile)+',JSON.stringify({version:1,sourceDigest:'+JSON.stringify(digest)+',functions:m['+JSON.stringify(prefix+'profile')+']},null,2));';
 try{processRun(process.execPath,['--input-type=module','-e',runner]);return JSON.parse(fs.readFileSync(profile));}finally{fs.rmSync(module,{force:true});fs.rmSync(manifest,{force:true});}
}
function matchBatch(r,chosen,sf){
 // Exact canonical fresh output map: no observable intermediate output,
 // scalar function identity checked at dispatch and intrinsic typed arrays.
 const n=r.n,b=n.body.statements;if(n.parameters.length!==1||!ts.isIdentifier(n.parameters[0].name)||n.parameters[0].type?.getText(sf)!=='Float64Array'||b.length!==3)return null;
 const input=n.parameters[0].name.text;
 if(!ts.isVariableStatement(b[0])||!(b[0].declarationList.flags&ts.NodeFlags.Const)||b[0].declarationList.declarations.length!==1)return null;
 const d=b[0].declarationList.declarations[0];if(!ts.isIdentifier(d.name)||!d.initializer||!ts.isNewExpression(d.initializer)||d.initializer.expression.getText(sf)!=='Float64Array'||d.initializer.arguments?.length!==1||d.initializer.arguments[0].getText(sf)!==input+'.length')return null;
 const output=d.name.text,loop=b[1],ret=b[2];if(!ts.isForStatement(loop)||!ts.isReturnStatement(ret)||ret.expression?.getText(sf)!==output)return null;
 const st=ts.isBlock(loop.statement)&&loop.statement.statements.length===1?loop.statement.statements[0]:loop.statement;
 if(!ts.isExpressionStatement(st)||!ts.isBinaryExpression(st.expression)||st.expression.operatorToken.kind!==ts.SyntaxKind.EqualsToken)return null;
 const {left,right}=st.expression;if(!ts.isElementAccessExpression(left)||left.expression.getText(sf)!==output||!ts.isIdentifier(left.argumentExpression)||!ts.isCallExpression(right)||!ts.isIdentifier(right.expression)||right.arguments.length!==1)return null;
 const i=left.argumentExpression.text,k=right.expression.text,target=chosen.get(k);
 if(!target?.batch||target.params.length!==1||target.params[0].kind!=='num'||target.ret!=='num'||!ts.isVariableDeclarationList(loop.initializer)||!(loop.initializer.flags&ts.NodeFlags.Let)||loop.initializer.declarations.length!==1)return null;
 const init=loop.initializer.declarations[0],a=right.arguments[0];if(init.name.getText(sf)!==i||init.initializer?.getText(sf)!=='0'||loop.condition?.getText(sf).replace(/\s/g,'')!==i+'<'+input+'.length'||!['++'+i,i+'++'].includes(loop.incrementor?.getText(sf).replace(/\s/g,''))||!ts.isElementAccessExpression(a)||a.expression.getText(sf)!==input||a.argumentExpression.getText(sf)!==i)return null;
 return {at:loop.getStart(sf),end:loop.end,input,output,k};
}
export async function partitionBuild(file,out,{level='O2',profilePath,training,force=false,moduleMap,externalStats=false}={}){
 const cfg=levelConfig(level);file=path.resolve(file);out=path.resolve(out);
 if(fs.existsSync(out)&&fs.readdirSync(out).length)throw Error('partition output directory must be empty');
 fs.mkdirSync(out,{recursive:true});const start=performance.now(),source=fs.readFileSync(file,'utf8'),digest=sha(source),{sf,rows,moduleEdits}=analysis(file,moduleMap);
 let prefix='__axs_'+digest.slice(0,10)+'_';while(source.includes(prefix))prefix+='_';
 let profile=null;
 if(profilePath&&cfg.profile){profile=JSON.parse(fs.readFileSync(profilePath,'utf8'));if(!validProfile(profile,digest))throw Error('partition profile source mismatch');}
 else if(cfg.profile){const sidecar=file+'.axs-profile.json';try{if(fs.statSync(sidecar).size<=8*1024*1024){const p=JSON.parse(fs.readFileSync(sidecar,'utf8'));if(validProfile(p,digest))profile=p;}}catch{}}
 if(cfg.train&&training&&moduleEdits.length)throw Error('O4 active training of multi-module graph is not supported; use O0-O3');
 if(cfg.train&&training)profile=collect(file,source,rows,prefix,out,training,digest);
 if(cfg.train&&!profile)throw Error('O4 requires explicit training or existing profile');
 if(!externalStats&&/\b__axs_stats\b/.test(source))throw Error('reserved __axs_stats name');
 const decisions=[],chosen=new Map(),edits=[...moduleEdits],imports=[],originals=new Map(rows.map((r,i)=>[r.name,prefix+'orig'+i])),captured=new Set(),dir=path.join(out,'native');fs.mkdirSync(dir,{recursive:true});
 for(const [idx,r] of rows.entries()){
  const decision={name:r.name,sourceBytes:r.n.getWidth(sf),status:'host',reason:r.reason,dependencies:r.dependencies??[],candidates:[],calls:profile?.functions?.[r.name]?.calls??null};decisions.push(decision);
  if(r.reason||!cfg.partition){decision.reason=r.reason||'O0 host-only';continue;}
  const work=path.join(dir,'kernel-'+idx+'.ts');fs.writeFileSync(work,r.source);
  const pf=functionProfile(profile,r);let semantic=null;
  if(cfg.search&&pf?.samples?.length>=4&&r.ret==='num'&&r.params.every(x=>x.kind==='num'))try{semantic=collectFeedback(work,{entry:r.name,training:sampleProfile(pf).map(xs=>xs.map(Number))});}catch(e){decision.profileReason=String(e.message||e).slice(0,400);}
  const variants=[['cir','cir',{}],...(cfg.search?[['cir-joint','cir',{joint:true,scalarInline:true}],['graph-int','graph',{integerStorage:true,guardedIntegers:true}],...(semantic?[['graph-profile','graph',{integerStorage:true,guardedIntegers:true,semanticProfile:semantic}]]:[]),['graph','graph',{}],['graph-gc','graph',{localGC:true}]]:[['graph','graph',{}]])];
  const p=pf;const batchSite=cfg.batch&&rows.some(y=>matchBatch(y,new Map([[r.name,{...r,batch:true}]]),sf));let js=null;
  if(p?.samples?.length){try{js=transpile(r.source,work);}catch{}}
  const built=[];
  for(const [label,backend,opts] of variants){
   const c={label,backend,available:false};decision.candidates.push(c);const started=performance.now();
   try{
    const bin=path.join(dir,'k'+idx+'-'+label+'.node');let result;
    if(backend==='cir'){result=compileIR(work,{entries:[r.name],batch:r.params.length>0&&r.params.every(p=>p.kind==='num'),scalarInline:cfg.search,...opts});linkAddon(result,bin,{opt:cfg.llvm});}
    else{result=compileRegionGraph(work,{entries:[r.name],...opts});graphAddon(result,bin,cfg.llvm);}
    const native=require(bin),fn=native[r.name];if(typeof fn!=='function')throw Error('native export missing');
    c.available=true;c.bytes=fs.statSync(bin).size;c.buildMs=performance.now()-started;c.batch=typeof native[r.name+'_batch']==='function';
    if(js&&p.samples.length)try{Object.assign(c,measureCandidate(bin,r,p,js,bin+'.train.json',c.batch&&batchSite));}catch(e){c.trainingError=String(e.message||e).slice(0,500);}
    built.push({c,bin});
   }catch(e){c.reason=String(e.message||e).slice(0,600);}
   if(!cfg.search&&c.available)break;
  }
  if(cfg.train&&js&&p?.samples?.length>=4){
   // Only profile the best training candidate; keep its non-PGO version
   // as a control, and never adopt PGO just because training succeeded.
   const ranked=built.filter(x=>x.c.training?.every(t=>t.correct)).sort((a,b)=>median(a.c.training.map(t=>t.nativeNs))-median(b.c.training.map(t=>t.nativeNs)));
   const base=ranked[0];if(base){
    const c={label:base.c.label+'-llvm-pgo',backend:base.c.backend,available:false};decision.candidates.push(c);const started=performance.now();
    try{const bin=base.bin.replace(/\.node$/,'-pgo.node');c.pgo=profileAddon(base.bin,bin,{backend:c.backend,opt:cfg.llvm,entry:r.name,samples:sampleProfile(p),kinds:r.params.map(x=>x.kind)});
     const native=require(bin),fn=native[r.name];c.available=true;c.bytes=fs.statSync(bin).size;c.batch=typeof native[r.name+'_batch']==='function';c.buildMs=performance.now()-started;Object.assign(c,measureCandidate(bin,r,p,js,bin+'.train.json',c.batch&&batchSite));built.push({c,bin});
    }catch(e){c.reason=String(e.message||e).slice(0,600);}
   }
  }
  // O2 with no CIR candidate can still use Graph's generic backend.
  const choice=force&&built.length?{selected:built[0].c.label,reason:'explicit forced ablation'}:choosePartition(decision.candidates,profile?p||{calls:0,eligible:0}:null,cfg,{loops:r.loops,nodes:r.nodes});
  Object.assign(decision,choice);let selected=built.find(x=>x.c.label===choice.selected),batchOnly=false;
  if(!selected&&cfg.batch){const options=built.filter(x=>x.c.batch&&rows.some(y=>matchBatch(y,new Map([[r.name,{...r,batch:true}]]),sf)));const ok=options.filter(x=>!profile||x.c.batchTraining?.length&&x.c.batchTraining.every(t=>t.correct&&t.hostNs/t.nativeNs>=1.1));if(ok.length){selected=ok[0];batchOnly=true;decision.selected=selected.c.label;decision.reason=profile?'verified batch training gain':'static canonical batch loop (unmeasured)';}}
  if(!selected){decision.reason=choice.reason;continue;}
  decision.status=batchOnly?'batch-only':'native';decision.backend=selected.c.backend;decision.batch=selected.c.batch;
  const id=prefix+'k'+idx,orig=originals.get(r.name);
  imports.push('const '+id+'='+prefix+'require('+JSON.stringify('./native/'+path.basename(selected.bin))+');');
  for(const name of [r.name,...r.dependencies])if(!captured.has(name)){captured.add(name);imports.push('const '+originals.get(name)+'='+name+';');}
  const identity=r.dependencies.map(name=>name+'==='+originals.get(name)).join('&&')||'true';
  const valid=r.params.map(p=>'typeof '+p.name+'==='+JSON.stringify(typeName(p.kind))).join('&&')||'true';
  if(!batchOnly)edits.push({at:r.n.body.getStart(sf)+1,code:'if(new.target===undefined&&arguments.length==='+r.params.length+'&&'+valid+'&&'+identity+'){try{const '+prefix+'v='+id+'['+JSON.stringify(r.name)+']('+r.params.map(p=>p.name).join(',')+');'+prefix+'stats.native++;return '+prefix+'v;}catch{} }'+prefix+'stats.host++;'});
  chosen.set(r.name,{...r,id,orig,identity,batch:selected.c.batch});
 }
 // One safe loop-fusion pattern; preserve source loop exactly as fallback.
 let fused=0;
 if(cfg.batch)for(const r of rows){const b=matchBatch(r,chosen,sf);if(!b)continue;const target=chosen.get(b.k);const guard=b.k+'==='+target.orig+'&&'+target.identity+'&&'+prefix+'safe('+b.input+')&&'+prefix+'safe('+b.output+')&&'+b.input+'.length==='+b.output+'.length&&'+b.input+'.length<=10000000';
  const call='if('+guard+'){try{'+target.id+'['+JSON.stringify(b.k+'_batch')+']('+b.input+','+b.output+');'+prefix+'stats.batchCalls++;'+prefix+'stats.batchRows+='+b.output+'.length;return '+b.output+';}catch{}}';
  edits.push({at:b.at,code:call});fused++;
 }
 let pre=!chosen.size?'const '+prefix+'stats={native:0,host:0,batchCalls:0,batchRows:0};\n':'import {createRequire as '+prefix+'makeRequire} from "node:module";import {types as '+prefix+'types} from "node:util";const '+prefix+'require='+prefix+'makeRequire(import.meta.url);const '+prefix+'stats={native:0,host:0,batchCalls:0,batchRows:0};\n'+
 'const '+prefix+'proto=Float64Array.prototype,'+prefix+'base=Object.getPrototypeOf('+prefix+'proto),'+prefix+'length=Object.getOwnPropertyDescriptor('+prefix+'base,"length").get;function '+prefix+'safe(x){return '+prefix+'types.isFloat64Array(x)&&Object.getPrototypeOf(x)==='+prefix+'proto&&!Object.hasOwn(x,"length")&&!Object.hasOwn(x,"buffer")&&!Object.hasOwn('+prefix+'proto,"length")&&Object.getOwnPropertyDescriptor('+prefix+'base,"length")?.get==='+prefix+'length&&'+prefix+'types.isArrayBuffer(x.buffer)&&!x.buffer.resizable;}\n'+imports.join('\n')+'\n';
 const selectedFiles=new Set(imports.flatMap(s=>[...s.matchAll(/\.\/native\/([^"']+\.node)/g)].map(m=>m[1])));for(const f of fs.readdirSync(dir))if(f.endsWith('.node')&&!selectedFiles.has(f))fs.rmSync(path.join(dir,f),{force:true});
 if(externalStats){fs.writeFileSync(path.join(out,'stats.mjs'),'export const stats={native:0,host:0,batchCalls:0,batchRows:0};\n');pre=pre.replace('const '+prefix+'stats={native:0,host:0,batchCalls:0,batchRows:0};','import {stats as '+prefix+'stats} from "./stats.mjs";');}
 const entry=path.join(out,'app.mjs');fs.writeFileSync(entry,pre+transpile(insert(source,edits),file)+(externalStats?'':'\nexport { '+prefix+'stats as __axs_stats };\n'));
 if(profile)fs.writeFileSync(path.join(out,'profile.json'),JSON.stringify(profile,null,2)+'\n');
 const report={version:1,sourceDigest:digest,level,buildMs:performance.now()-start,functions:rows.length,nativeFunctions:decisions.filter(d=>d.status==='native').length,batchOnlyFunctions:decisions.filter(d=>d.status==='batch-only').length,fusedLoops:fused,decisions,scope:'ESM module; closed scalar ABI functions; original residual source; no automatic cross-module or escaping-reference ABI; no source reflection or intrinsic mutation equivalence claim'};
 fs.writeFileSync(path.join(out,'partition.json'),JSON.stringify(report,null,2)+'\n');return {entry,report};
}
