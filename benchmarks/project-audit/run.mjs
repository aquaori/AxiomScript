// Read-only source census and strict native compile/link probes.
// Compile acceptance is NOT behavioral coverage. No body extraction or source edits.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {ts} from '../../src/compiler.mjs';
import {compileIR,linkIR} from '../../src/axs.mjs';
import {linkAddon} from '../../src/addon.mjs';
import {compileRegionGraph,linkRegionGraph} from '../../src/region-graph.mjs';
const graph={dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,nativeVectors:true,inferJS:true,denseArrays:true,referenceLoops:true,integerStorage:true,guardedIntegers:true,semanticAudit:true};
const cir={boundedMaps:true,narrowArrays:true,nativeBitwise:true,inferJS:true,scalarInline:true,joint:true,semanticAudit:true};
if(process.argv[2]==='--worker'){
 const [backend,file,entry,abi,out,projectRoot,projectConfig]=process.argv.slice(3);
 let compiled=false;
 try{
  const options={entries:[entry],projectRoot,projectConfig};
  const c=backend==='graph'?compileRegionGraph(file,{...graph,...options}):compileIR(file,{...cir,...options,...(abi==='record'?{valueEntries:[entry]}:{})});
  compiled=true;
  const needsAddon=backend==='cir'&&c.hir?.value_abi?.some(f=>f.output||f.params?.some(p=>p.kind==='record_array'||p.kind==='typed_snapshot'||p.kind==='buffer'));
  const exe=backend==='graph'?linkRegionGraph(c,out,{entry}):needsAddon?linkAddon(c,out+'.node',{opt:'3'}):linkIR(c,out,{entry});
  console.log('PROJECT_WORKER '+JSON.stringify({ok:true,compiled,backend,abi,exe,functions:(c.hir?.functions??[]).map(f=>f.name),dependencies:c.hir?.dependencies??null}));
 }catch(e){console.log('PROJECT_WORKER '+JSON.stringify({ok:false,compiled,backend,abi,error:String(e.message??e).slice(0,6000)}));}
}else{
 const [manifestArg,rootArg,outArg]=process.argv.slice(2);
 if(!manifestArg||!rootArg||!outArg)throw Error('usage: run.mjs manifest.json checkout output');
 const manifest=JSON.parse(fs.readFileSync(manifestArg,'utf8')),root=fs.realpathSync(rootArg),out=path.resolve(outArg);
 fs.mkdirSync(out,{recursive:true});
 const git=args=>{const p=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);return p.stdout.trim();};
 assert.equal(git(['rev-parse','HEAD']),manifest.commit);
 assert.equal(git(['status','--porcelain','--untracked-files=no']),'','upstream tracked files changed');
 const rel=p=>path.relative(root,p).split(path.sep).join('/');
 const all=git(['ls-files',manifest.directory]).split('\n').filter(p=>p.endsWith('.ts')&&!p.endsWith('.spec.ts')&&!p.endsWith('.d.ts')).sort();
 assert.deepEqual(all,manifest.files.map(x=>x.path).sort(),'frozen production file inventory');
 for(const f of [...manifest.files,...manifest.tests]){
  const b=fs.readFileSync(path.join(root,f.path));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),f.blob,'source blob '+f.path);
 }
 const config=ts.readConfigFile(path.join(root,manifest.tsconfig),ts.sys.readFile);
 if(config.error)throw Error(ts.flattenDiagnosticMessageText(config.error.messageText,'\n'));
 const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,path.dirname(path.join(root,manifest.tsconfig)));
 const program=ts.createProgram(manifest.files.map(x=>path.join(root,x.path)),{...parsed.options,noEmit:true});
 const checker=program.getTypeChecker(),seen=new Map(),units=[],edges=[],syntax={},entries=[];
 const primaryPaths=new Set(manifest.files.map(x=>x.path));
 const isRuntimeFile=f=>!f.isDeclarationFile&&!program.isSourceFileDefaultLibrary(f)&&!program.isSourceFileFromExternalLibrary(f)&&!f.fileName.includes('/node_modules/');
 const fnName=n=>n.name?.getText(n.getSourceFile())??(ts.isVariableDeclaration(n.parent)&&ts.isIdentifier(n.parent.name)?n.parent.name.text:ts.isConstructorDeclaration(n)?'constructor':'<anonymous>');
 function scanFile(file,primary){
  const sf=program.getSourceFile(file);if(!sf)throw Error('missing inventory file '+file);
  const id=rel(sf.fileName);if(seen.has(id))return;const row={path:id,primary,callables:0,runtimeStatements:0,imports:[],exports:[],typeOnly:false};seen.set(id,row);
  const moduleSymbol=checker.getSymbolAtLocation(sf),exported=moduleSymbol?checker.getExportsOfModule(moduleSymbol):[];
  const exportSymbols=new Set(exported.map(s=>s.flags&ts.SymbolFlags.Alias?checker.getAliasedSymbol(s):s));
  function walk(n,owner){
   const kind=ts.SyntaxKind[n.kind];if(primary)syntax[kind]=(syntax[kind]??0)+1;
   if(ts.isFunctionLike(n)&&n.body){
    const start=n.getStart(sf),pos=sf.getLineAndCharacterOfPosition(start),unit={id:id+':'+start,path:id,name:fnName(n),kind,line:pos.line+1,column:pos.character+1,start,end:n.end,parent:owner?.id??null,primary,probe:'unprobed'};
    row.callables++;units.push(unit);owner=unit;
    if(primary&&!unit.parent&&(ts.isFunctionDeclaration(n)&&n.name&&n.parent===sf||ts.isArrowFunction(n)&&ts.isVariableDeclaration(n.parent)&&ts.isIdentifier(n.parent.name)&&ts.isVariableStatement(n.parent.parent.parent)&&n.parent.parent.parent.parent===sf)){
     const name=ts.isFunctionDeclaration(n)?n.name:n.parent.name;
     if(name&&ts.isIdentifier(name)){unit.exported=exportSymbols.has(checker.getSymbolAtLocation(name));unit.probe='pending';entries.push(unit);}
    }
   }
   if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)&&n.moduleSpecifier){
    const spec=n.moduleSpecifier;if(spec&&ts.isStringLiteral(spec)){
     const target=checker.getSymbolAtLocation(spec)?.declarations?.find(ts.isSourceFile);
     const typeOnly=!!(n.isTypeOnly||n.importClause?.isTypeOnly);
     const edge={from:id,specifier:spec.text,to:target?rel(target.fileName):null,typeOnly,resolved:!!target};
     row.imports.push(edge);edges.push(edge);
     if(target&&isRuntimeFile(target))scanFile(target.fileName,primaryPaths.has(rel(target.fileName)));
    }
   }
   ts.forEachChild(n,c=>walk(c,owner));
  }
  for(const n of sf.statements)if(!ts.isImportDeclaration(n)&&!ts.isInterfaceDeclaration(n)&&!ts.isTypeAliasDeclaration(n)&&!ts.isExportDeclaration(n))row.runtimeStatements++;
  row.exports=exported.filter(s=>{const x=s.flags&ts.SymbolFlags.Alias?checker.getAliasedSymbol(s):s;return !!(x.flags&ts.SymbolFlags.Value);}).map(s=>s.getName());
  row.typeOnly=row.runtimeStatements===0&&row.exports.length===0;
  walk(sf,null);
 }
 for(const f of manifest.files)scanFile(path.join(root,f.path),true);
 const moduleRows=[...seen.values()].sort((a,b)=>a.path.localeCompare(b.path));
 const inventory={version:1,checkpoint:manifest.commit,sourceBlobsVerified:true,primaryModules:manifest.files.length,primaryCallables:units.filter(x=>x.primary).length,dependencyModules:moduleRows.filter(x=>!x.primary).length,modules:moduleRows,units,edges,syntax,configDiagnostics:parsed.errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n'))};
 fs.writeFileSync(path.join(out,'inventory.json'),JSON.stringify(inventory,null,2)+'\n');
 console.log('PROJECT_INVENTORY '+JSON.stringify({checkpoint:manifest.commit,primaryModules:inventory.primaryModules,primaryCallables:inventory.primaryCallables,dependencyModules:inventory.dependencyModules,entryProbes:entries.length,modules:moduleRows.filter(x=>x.primary).map(x=>({path:x.path,callables:x.callables,runtimeStatements:x.runtimeStatements,typeOnly:x.typeOnly,exports:x.exports.length}))}));
 const results=[];
 function probe(u,backend,abi){
  const dest=path.join(out,'bin',createHash('sha256').update(u.id+backend+abi).digest('hex').slice(0,20));fs.mkdirSync(path.dirname(dest),{recursive:true});
  const p=spawnSync(process.execPath,[process.argv[1],'--worker',backend,path.join(root,u.path),u.name,abi,dest,root,path.join(root,manifest.tsconfig)],{encoding:'utf8',timeout:60000,maxBuffer:16*1024*1024});
  const line=p.stdout?.split('\n').find(l=>l.startsWith('PROJECT_WORKER '));
  if(!line)return {ok:false,backend,abi,error:p.error?.message??p.stderr?.slice(0,6000)??'worker terminated'};
  return JSON.parse(line.slice('PROJECT_WORKER '.length));
 }
 for(const u of entries){
  const attempts=[probe(u,'cir','scalar')];
  if(!attempts[0].ok)attempts.push(probe(u,'cir','record'));
  if(!attempts.some(x=>x.ok))attempts.push(probe(u,'graph','scalar'));
  const result={id:u.id,path:u.path,name:u.name,exported:u.exported??false,compiled:attempts.some(x=>x.compiled),linked:attempts.some(x=>x.ok),validated:false,attempts};
  results.push(result);console.log('PROJECT_ENTRY '+JSON.stringify({...result,attempts:attempts.map(({backend,abi,ok,compiled,error})=>({backend,abi,ok,compiled,error:error?.slice(0,400)}))}));
 }
 const summary={checkpoint:manifest.commit,modules:manifest.files.length,primaryCallables:inventory.primaryCallables,entryProbes:entries.length,compiled:results.filter(x=>x.compiled).length,linked:results.filter(x=>x.linked).length,unprobedCallables:inventory.primaryCallables-entries.length,validated:0,restoration:null,performance:null,scope:'compile/link only; methods, nested callables, module initialization, object ABI, host and native behavior not validated'};
 fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({summary,results},null,2)+'\n');
 assert.equal(git(['status','--porcelain','--untracked-files=no']),'','upstream tracked files changed during audit');
 console.log('PROJECT_SUMMARY '+JSON.stringify(summary));
}
