#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {extractHIR} from './frontend.mjs';
import {analyzeSemanticHIR,analyzeSemanticFile} from './semantic.mjs';
import {writeMetadata} from './metadata.mjs';
import {wasmPersistentOwnerC,writeWasmPersistentOwner} from './wasm-persistent-owner.mjs';
import {linkNative} from './pgo.mjs';
import {inlineScalarHIR} from './scalar-inline.mjs';
import {strengthenResidues} from './residue-strength.mjs';
export const compiler=()=>process.env.AXS_COMPILER||fileURLToPath(new URL('../target/release/axs-compile'+(process.platform==='win32'?'.exe':''),import.meta.url));
export function invoke(args,input){
  const r=spawnSync(compiler(),args,{input,encoding:'utf8',maxBuffer:64*1024*1024,timeout:120000});
  if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'AXS compiler failed');
  return r.stdout;
}
export function compileIR(file,{entries,valueEntries,boundedMaps=false,narrowArrays=false,inferJS=false,projectRoot,projectConfig,persistentClass,persistentRowCoalesce=false,persistentHeaderCache=false,nativeBitwise=false,byteBuffers=false,...options}={}){return compileHIR(extractHIR(file,{entries,valueEntries,boundedMaps,narrowArrays,inferJS,projectRoot,projectConfig,persistentClass,persistentRowCoalesce,persistentHeaderCache,nativeBitwise,byteBuffers}),options);}
export function compileHIR(hir,{target='native',budget=256,cache,memory='auto',frameBudget=65536,plan,batch=false,joint=false,induction=true,zeroElision=true,remSpecialization='proven',scalarInline=false,semanticAudit=false,residueStrength=false}={}){
  if(hir.functions.some(f=>f.params.some(p=>p.kind==='byte_buffer')&&(batch||f.params.some(p=>p.kind==='buffer'))))throw Error('byte buffers require non-batch read-only scalar-result ABI');
  if(batch&&hir.persistent_abi)throw Error('persistent state methods do not support independent row batching');
  if(batch&&hir.value_abi?.some(f=>f.identityPairs?.length))throw Error('identity witness ABI does not support raw row batching');
  if(batch&&hir.value_abi?.some(f=>f.output))throw Error('aggregate output ABI does not support batch');
  const semantic=semanticAudit?analyzeSemanticHIR(hir):null;
  const inlined=scalarInline?inlineScalarHIR(hir):{hir,inlined:0};
  if(![true,false,'all'].includes(residueStrength))throw Error('invalid residue strength reduction mode');
  const residue=residueStrength?strengthenResidues(inlined.hir,{recurrenceOnly:residueStrength!=='all'}):{hir:inlined.hir,count:0,recurrences:0,loops:0};
  if(residueStrength)analyzeSemanticHIR(residue.hir);
  const optimized={hir:residue.hir,inlined:inlined.inlined};
  if(!['native','wasm'].includes(target)||!Number.isSafeInteger(budget)||budget<1||budget>4096)throw Error('invalid target or budget');
  const args=['--target',target,'--budget',String(budget)];
  if(cache)args.push('--proof-cache',path.resolve(cache));
  args.push('--memory',memory,'--frame-budget',String(frameBudget));
  if(plan)args.push('--memory-plan',path.resolve(plan));
  if(batch)args.push('--batch');
  if(joint)args.push('--joint');
  if(!induction)args.push('--no-induction');
  if(!zeroElision)args.push('--no-zero-elision');
  if(![true,false,'proven'].includes(remSpecialization))throw Error('invalid remainder specialization mode');
  if(remSpecialization===true)args.push('--rem-specialization');else if(remSpecialization===false)args.push('--no-rem-specialization');else args.push('--rem-proven-only');
  const result=JSON.parse(invoke(args,JSON.stringify(optimized.hir)));
  if(result.version!==1)throw Error('unexpected compiler protocol version');
  return {...result,hir:optimized.hir,scalarInlined:optimized.inlined,residueStrength:{count:residue.count,recurrences:residue.recurrences,loops:residue.loops},...(semantic?{semantic}:{})};
}
const ctype=k=>k==='num'?'double':'int';
export function nativeDispatch(exports,entry,checked=false){
  const candidates=entry?exports.filter(f=>f.name===entry):exports;
  if(!candidates.length)throw Error('unknown entry');
  if(candidates.some(f=>f.params.some(k=>k==='buffer'||k==='byte_buffer')))throw Error('buffer arguments require addon or WASM target, not native CLI');
  const symbol=checked?'axs_checked_':'axs_fn_';
  const prototypes=candidates.map(f=>'extern '+ctype(f.ret)+' '+symbol+f.name+'('+ ([...(checked?['int32_t*']:[]),...f.params.map(ctype)].join(', ')||'void')+');');
  const cases=candidates.map(f=>{
    const start=entry?1:2;
    const pars=f.params.map((k,i)=>k==='bool'?'(strtod(argv['+(i+start)+'],0)!=0.0)':'strtod(argv['+(i+start)+'],0)');
    const call=symbol+f.name+'('+[...(checked?['&status']:[]),...pars].join(', ')+')';
    const code=checked?'int32_t status=0; double value=(double)'+call+'; if(status){fprintf(stderr,"AXS native error %d\\n",(int)status);return 3;} printf("%.17g\\n",value);':'printf("%.17g\\n",(double)'+call+');';
    return 'if ('+(entry?'':'!strcmp(argv[1], "'+f.name+'") && ')+'argc == '+(f.params.length+start)+') { '+code+' return 0; }';
  });
  return '#include <stdio.h>\n#include <stdint.h>\n#include <stdlib.h>\n#include <string.h>\n'+prototypes.join('\n')+'\nint main(int argc,char **argv){if(argc<'+(entry?1:2)+')return 2;\n'+cases.join('\n')+'\nreturn 2;}\n';
}
export function linkIR(result,out,{target='native',entry,opt='2',dispatch=false,pgoTrain,wasmLookup=false,wasmPersistentOwner=false}={}){
  if(!/^[0-3]$/.test(String(opt)))throw Error('invalid optimization level');
  if(wasmPersistentOwner&&target!=='wasm')throw Error('WASM owner requires WASM target');
  if(pgoTrain&&target!=='native')throw Error('PGO currently requires native standalone');
  if(target==='native'&&!['x64','arm64'].includes(process.arch))throw Error('native backend requires a 64-bit host');
  out=path.resolve(out);fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.writeFileSync(out+'.plan.json',JSON.stringify(result.memory_plan,null,2));
  if(result.joint)fs.writeFileSync(out+'.joint.json',JSON.stringify(result.joint,null,2));
  fs.writeFileSync(out+'.ll',result.llvm);fs.writeFileSync(out+'.cir.json',JSON.stringify(result.cir,null,2));
  const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off'];
  if(target==='wasm'){flags.push('--target=wasm32','-nostdlib','-Wl,--no-entry',out+'.ll');if(result.batch_exports?.length||result.exports.some(f=>f.params.some(k=>k==='buffer'||k==='byte_buffer')))flags.push('-Wl,--export=__heap_base');}
  else{
    const wrapper=out+'.wrapper.c';
    fs.writeFileSync(wrapper,nativeDispatch(result.exports,dispatch?null:entry||result.exports[0].name,result.checked_native));
    flags.push(out+'.ll',wrapper);
  }
  const ownerSource=wasmPersistentOwner?wasmPersistentOwnerC(result):null;
  linkNative(flags,out,{pgoTrain});
  if(ownerSource){const c=out+'.owner.c',b=out+'.owner.wasm';fs.writeFileSync(c,ownerSource);linkNative([...flags,'-flto','-mbulk-memory','-ffreestanding','-Wl,--max-memory=268435456',c],b);writeWasmPersistentOwner(result,out,b);}
  writeMetadata(result,out,target,{wasmLookup,wasmPersistentOwner});
  return out;
}
async function main(){
  const [command,file,...args]=process.argv.slice(2);
  if(!file||!['build','dev','check','emit','analyze','hir','verify','explore','repair','graph','feedback','hybrid','feedback-build','partition','partition-project','quickjs-build','sdk','semantic'].includes(command))throw Error('usage: axs build|dev|check|emit|analyze|hir|verify|explore|repair|graph|feedback|hybrid|feedback-build|partition|partition-project|quickjs-build|sdk|semantic FILE [--target native|wasm|addon] [--out PATH] [--entry NAME] [--budget N] [--opt 0..3] [--level O0..O4] [--partition-profile JSON] [--partition-train JSON] [--optimization conservative|balanced|aggressive] [--pgo-train JSON] [--profile-train JSON] [--semantic-profile JSON] [--local-gc on|off] [--cache PATH] [--memory auto|stack|scalar|heap] [--frame-budget N] [--plan PATH] [--agent on|off] [--batch on|off] [--joint on|off] [--agent-lock PATH] [--replay on|off] [--select NAME[,NAME]] [--value-entries NAME[,NAME]] [--induction on|off] [--zero-elision on|off] [--layout auto|aos|soa] [--addon-lto on|off] [--specialized-facade on|off] [--residue-strength on|off] [--native-bitwise on|off] [--wasm-lookup on|off]');
  const opts={};
  for(let i=0;i<args.length;i+=2){if(!['--target','--out','--entry','--budget','--opt','--cache','--memory','--frame-budget','--plan','--agent','--batch','--joint','--agent-lock','--replay','--select','--value-entries','--induction','--zero-elision','--layout','--optimization','--pgo-train','--profile-train','--semantic-profile','--local-gc','--level','--partition-profile','--partition-train','--backend','--triple','--simd','--wasm','--dynamic-maps','--reference-loops','--optional-records','--native-classes','--finite-string-keys','--native-vectors','--dense-arrays','--narrow-arrays','--project-root','--project-config','--addon-lto','--specialized-facade','--residue-strength','--native-bitwise','--wasm-lookup'].includes(args[i])||!args[i+1])throw Error('invalid option '+args[i]);opts[args[i].slice(2)]=args[i+1];}
  for(const k of ['addon-lto','specialized-facade'])if(opts[k]&&(!['on','off'].includes(opts[k])||opts.target!=='addon'||!['build','dev','explore'].includes(command)))throw Error(k+' requires addon build/dev/explore and on/off');
  for(const k of ['residue-strength','native-bitwise'])if(opts[k]&&(!['on','off'].includes(opts[k])||!['build','dev','check','emit','analyze'].includes(command)))throw Error(k+' requires CIR build/dev/check/emit/analyze and on/off');
  if(opts['wasm-lookup']&&(!['on','off'].includes(opts['wasm-lookup'])||opts.target!=='wasm'||!['build','dev'].includes(command)))throw Error('wasm-lookup requires WASM build/dev and on/off');
  if((opts['project-root']||opts['project-config'])&&!['semantic','sdk','hir','build','dev','check','emit','analyze'].includes(command))throw Error('project mode unsupported for '+command);
  const projectOptions={projectRoot:opts['project-root'],projectConfig:opts['project-config']};
  if(command==='semantic'){
    if(Object.keys(opts).some(k=>!['out','backend','select','value-entries','dynamic-maps','optional-records','native-classes','finite-string-keys','native-vectors','narrow-arrays','project-root','project-config'].includes(k)))throw Error('unsupported semantic option');
    if(opts.backend&&!['cir','graph'].includes(opts.backend))throw Error('invalid semantic backend');
    for(const k of ['dynamic-maps','optional-records','native-classes','finite-string-keys','native-vectors','narrow-arrays'])if(opts[k]&&!['on','off'].includes(opts[k]))throw Error('invalid '+k);
    const graph=opts.backend==='graph';if(graph&&opts['narrow-arrays']==='on')throw Error('narrow arrays require CIR');if(!graph&&(opts['dynamic-maps']==='on'||opts['optional-records']==='on'||opts['native-classes']==='on'||opts['finite-string-keys']==='on'||opts['native-vectors']==='on'))throw Error('graph semantic features require --backend graph');
    const report=analyzeSemanticFile(file,{...projectOptions,entries:opts.select?.split(','),valueEntries:opts['value-entries']?.split(','),graphNumeric:graph,dynamicMaps:opts['dynamic-maps']==='on',optionalRecords:opts['optional-records']==='on',nativeClasses:opts['native-classes']==='on',finiteStringKeys:opts['finite-string-keys']==='on',nativeVectors:opts['native-vectors']==='on',narrowArrays:opts['narrow-arrays']==='on'});
    const output=JSON.stringify(report,null,2)+'\n';if(opts.out){fs.mkdirSync(path.dirname(path.resolve(opts.out)),{recursive:true});fs.writeFileSync(opts.out,output);}else process.stdout.write(output);return;
  }
  if(command==='sdk'){
    if(Object.keys(opts).some(k=>!['out','backend','select','value-entries','opt','triple','simd','wasm','dynamic-maps','reference-loops','optional-records','native-classes','finite-string-keys','native-vectors','narrow-arrays','project-root','project-config'].includes(k)))throw Error('unsupported sdk option');
    for(const k of ['simd','wasm','dynamic-maps','reference-loops','optional-records','native-classes','finite-string-keys','native-vectors','narrow-arrays'])if(opts[k]&&!['on','off'].includes(opts[k]))throw Error('invalid '+k);
    const {buildSDK}=await import('./sdk.mjs');console.log(JSON.stringify(buildSDK(file,opts.out||'build/sdk',{...projectOptions,backend:opts.backend||'cir',entries:opts.select?.split(','),valueEntries:opts['value-entries']?.split(','),opt:opts.opt||'3',triple:opts.triple,simd:opts.simd==='on',wasm:opts.wasm==='on',dynamicMaps:opts['dynamic-maps']==='on',referenceLoops:opts['reference-loops']==='on',optionalRecords:opts['optional-records']==='on',nativeClasses:opts['native-classes']==='on',finiteStringKeys:opts['finite-string-keys']==='on',nativeVectors:opts['native-vectors']==='on',narrowArrays:opts['narrow-arrays']==='on'}),null,2));return;
  }
  if(command==='quickjs-build'){
    if(Object.keys(opts).some(k=>!['out','level','entry'].includes(k)))throw Error('quickjs-build accepts out, level and entry');const {quickjsBuild}=await import('./quickjs-partition.mjs');const r=quickjsBuild(file,opts.out||'build/quickjs-app',{level:opts.level||'O2',entry:opts.entry||'run'});console.log(JSON.stringify({entry:r.entry,nativeFunctions:r.report.nativeFunctions}));return;
  }
  if(command==='partition-project'){
    if(Object.keys(opts).some(k=>!['out','level'].includes(k)))throw Error('partition-project accepts out and level');const {partitionProject}=await import('./partition-project.mjs');const r=await partitionProject(file,opts.out||'build/partition-project',{level:opts.level||'O2'});console.log(JSON.stringify({entry:r.entry,modules:r.report.modules,nativeFunctions:r.report.nativeFunctions,fusedLoops:r.report.fusedLoops}));return;
  }
  if(command==='partition'){
    if(Object.keys(opts).some(k=>!['out','level','partition-profile','partition-train'].includes(k)))throw Error('partition accepts out, level, partition-profile and partition-train');
    const {partitionBuild}=await import('./partition.mjs');const training=opts['partition-train']?JSON.parse(fs.readFileSync(opts['partition-train'],'utf8')):undefined;
    const r=await partitionBuild(file,opts.out||'build/partition',{level:opts.level||'O2',profilePath:opts['partition-profile'],training});console.log(JSON.stringify({entry:r.entry,nativeFunctions:r.report.nativeFunctions,fusedLoops:r.report.fusedLoops}));return;
  }
  if(opts['native-vectors']&&command!=='graph')throw Error('native vectors require graph command or graph SDK/semantic');
  if(opts['native-vectors']&&!['on','off'].includes(opts['native-vectors']))throw Error('invalid native-vectors');
  if(opts.level||opts['partition-profile']||opts['partition-train'])throw Error('partition options require partition command');
  if(command==='verify'){process.stdout.write(invoke(['--verify-cir'],fs.readFileSync(file,'utf8')));return;}
  const entries=opts.select?.split(','),valueEntries=opts['value-entries']?.split(',');
  if(opts['narrow-arrays']&&!['on','off'].includes(opts['narrow-arrays']))throw Error('invalid narrow-arrays');
  if(opts.optimization&&!['conservative','balanced','aggressive'].includes(opts.optimization))throw Error('invalid optimization profile');
  const profile=opts.optimization||'balanced',aggressive=profile==='aggressive';
  const opt=opts.opt||(opts.optimization?({conservative:'1',balanced:'2',aggressive:'3'}[profile]):command==='graph'?'3':command==='dev'?'0':'2');
  if(opts['pgo-train']&&(!['build','dev','graph','feedback-build'].includes(command)||opts.target&&opts.target!=='native'))throw Error('PGO requires native build/dev/graph');
  if(command==='feedback-build'){
    if(!opts['profile-train']||Object.keys(opts).some(k=>!['target','profile-train','pgo-train','entry','out','opt','optimization'].includes(k)))throw Error('feedback-build requires --profile-train JSON and native scalar entry');
    if(opts.target&&opts.target!=='native')throw Error('feedback-build currently requires native');
    const {readTraining}=await import('./feedback.mjs');const {feedbackBuild}=await import('./feedback-build.mjs');
    const r=feedbackBuild(file,opts.out||'out',{entry:opts.entry||'run',training:readTraining(opts['profile-train']),opt,pgoTrain:opts['pgo-train']});console.log(JSON.stringify({out:r.out,selected:r.report.selected,trainingSpeedup:r.report.trainingSpeedup}));return;
  }
  if(command==='hybrid'){
    if(Object.keys(opts).some(k=>!['entry','out','opt','optimization'].includes(k)))throw Error('hybrid accepts only entry/out/optimization/opt');
    const {buildHybridKernel}=await import('./hybrid.mjs');const out=buildHybridKernel(file,opts.out||'out.node',{entry:opts.entry||'run',scalarInline:profile!=='conservative',opt});console.log('AXS hybrid scalar kernel: '+out);return;
  }
  if(command==='feedback'){
    if(!opts['profile-train']||Object.keys(opts).some(k=>!['profile-train','entry','out'].includes(k)))throw Error('feedback requires --profile-train JSON [--entry NAME] [--out JSON]');
    const {collectFeedback,readTraining}=await import('./feedback.mjs');const r=collectFeedback(file,{entry:opts.entry||'run',training:readTraining(opts['profile-train'])});const out=opts.out||'axs-profile.json';fs.writeFileSync(out,JSON.stringify(r,null,2)+'\n');console.log(out);return;
  }
  if(opts['profile-train']||(opts['semantic-profile']||opts['local-gc'])&&command!=='graph')throw Error('profile options require feedback/graph');
  if(command==='graph'){
    if(opts['dense-arrays']&&!['on','off'].includes(opts['dense-arrays']))throw Error('invalid dense-arrays');
    if(opts.target&&!['native','wasm'].includes(opts.target))throw Error('graph supports native or wasm');
    if(Object.keys(opts).some(k=>!['target','out','entry','opt','select','layout','optimization','pgo-train','semantic-profile','local-gc','dynamic-maps','reference-loops','optional-records','native-classes','finite-string-keys','native-vectors','dense-arrays'].includes(k)))throw Error('unsupported graph option');
    const {compileRegionGraph,linkRegionGraph}=await import('./region-graph.mjs');
    const semanticProfile=opts['semantic-profile']?(await import('./feedback.mjs')).loadFeedback(opts['semantic-profile']):null;
    if(opts['local-gc']&&!['on','off'].includes(opts['local-gc']))throw Error('invalid local GC option');
    const localGC=opts['local-gc']==='on';
    if(localGC&&(semanticProfile||aggressive))throw Error('local GC currently requires generic graph mode');
    if(semanticProfile&&profile==='conservative')throw Error('semantic profile requires balanced or aggressive');
    const r=compileRegionGraph(file,{entries:entries|| (semanticProfile?[semanticProfile.entry]:undefined),semanticProfile,localGC,dynamicMaps:opts['dynamic-maps']==='on',referenceLoops:opts['reference-loops']==='on',optionalRecords:opts['optional-records']==='on',nativeClasses:opts['native-classes']==='on',finiteStringKeys:opts['finite-string-keys']==='on',nativeVectors:opts['native-vectors']==='on',denseArrays:opts['dense-arrays']==='on',layout:opts.layout||'auto',integerStorage:aggressive||!!semanticProfile,guardedIntegers:aggressive||!!semanticProfile,...(profile==='conservative'?{prune:false,ringReuse:false,readOnlyMarks:false,provenanceMarks:false,integerFacts:false}:{})});
    const out=linkRegionGraph(r,opts.out||(opts.target==='wasm'?'out.wasm':process.platform==='win32'?'out.exe':'out'),{entry:opts.entry,opt,pgoTrain:opts['pgo-train'],target:opts.target||'native'});
    console.log('AXS graph '+(opts.target||'native')+': '+out);return;
  }
  if(opts.layout)throw Error('layout option requires graph command');
  if(command==='hir'){console.log(JSON.stringify(extractHIR(file,{entries,valueEntries,...projectOptions}),null,2));return;}
  const addon=opts.target==='addon';
  if(addon&&!['build','dev','explore'].includes(command))throw Error('addon is a build target');
  const target=addon?'native':opts.target||'native';
  const buildTarget=async result=>addon?(await import('./addon.mjs')).linkAddon(result,opts.out||'out.node',{opt,lto:opts['addon-lto']==='on',specializedFacade:opts['specialized-facade']?opts['specialized-facade']==='on':aggressive}):linkIR(result,opts.out||(target==='wasm'?'out.wasm':process.platform==='win32'?'out.exe':'out'),{target,entry:opts.entry,opt,pgoTrain:opts['pgo-train'],wasmLookup:opts['wasm-lookup']==='on'});
  if(opts.induction&&!['on','off'].includes(opts.induction))throw Error('invalid induction option');
  if(opts['zero-elision']&&!['on','off'].includes(opts['zero-elision']))throw Error('invalid zero-elision option');
  if((opts.induction||opts['zero-elision'])&&command==='explore')throw Error('induction ablation must be run separately');
  if(opts.joint&&!['on','off'].includes(opts.joint))throw Error('invalid joint option');
  if(opts.joint==='on'&&command==='explore')throw Error('joint explore must be run separately');
  if(opts.batch&&!['on','off'].includes(opts.batch))throw Error('invalid batch option');
  if(opts.batch==='on'&&command==='explore')throw Error('batch explore not supported yet');
  if(opts.agent&&!['on','off'].includes(opts.agent))throw Error('invalid agent option');
  if(command==='repair'){
    if(opts.agent!=='on')throw Error('repair requires explicit --agent on; source and diagnostics are sent to configured endpoint');
    const {repair}=await import('./repair.mjs');console.log(JSON.stringify(await repair(file,{out:opts.out,target}),null,2));return;
  }
  if(opts.replay&&!['on','off'].includes(opts.replay))throw Error('invalid replay option');
  if((opts.replay||opts['agent-lock'])&&command!=='explore')throw Error('agent lock and replay require explore');
  if(command==='explore'){
    const {explore}=await import('./explore.mjs');
    const {result,report}=await explore(file,{target,entries,valueEntries,budget:Number(opts.budget||256),frameBudget:Number(opts['frame-budget']||65536),cache:opts.cache,agent:opts.agent==='on',lock:opts['agent-lock'],replay:opts.replay==='on'});
    const out=await buildTarget(result);
    fs.writeFileSync(out+'.explore.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));return;
  }
  const result=compileIR(file,{...projectOptions,target,entries,valueEntries,residueStrength:opts['residue-strength']==='on',nativeBitwise:opts['native-bitwise']==='on',budget:Number(opts.budget||256),cache:opts.cache||(command==='dev'?'.axs/proofs.json':undefined),memory:opts.memory||'auto',boundedMaps:aggressive,narrowArrays:opts['narrow-arrays']==='on',scalarInline:aggressive,frameBudget:Number(opts['frame-budget']||65536),plan:opts.plan,batch:opts.batch==='on',joint:opts.joint==='on',induction:opts.induction?opts.induction!=='off':profile!=='conservative',zeroElision:opts['zero-elision']?opts['zero-elision']!=='off':profile!=='conservative'});
  if(command==='emit')process.stdout.write(result.llvm);
  else if(command==='analyze')console.log(JSON.stringify(result.cir,null,2));
  else if(command==='check')console.log('AXS verified CIR for '+result.exports.length+' exports');
  else{
    const out=await buildTarget(result);
    console.log('AXS '+(addon?'addon':target)+': '+out+' · proof cache '+result.pac.hits+' hits / '+result.pac.misses+' misses');
  }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
}
