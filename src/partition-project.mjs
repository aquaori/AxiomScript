// Static relative ESM graph partitioning. Every source module keeps its own
// exports/live bindings and evaluation order; no bundling or flattening.
// Cross-module calls currently remain in residual JS and can enter a
// native wrapper at the callee. Dynamic literal imports are mapped.
import fs from 'node:fs';import path from 'node:path';
import {ts} from './compiler.mjs';import {partitionBuild} from './partition.mjs';
function relative(source,k){
 if(!k.startsWith('.'))throw Error('only relative and node: imports are supported: '+k);
 const base=path.resolve(path.dirname(source),k);
 const candidates=[base,...(/\.m?js$/.test(base)?[base.replace(/\.m?js$/,'.ts')]:[]),base+'.ts',base+'.js',base+'.mjs',path.join(base,'index.ts'),path.join(base,'index.js')];
 const f=candidates.find(f=>/\.(ts|js|mjs)$/.test(f)&&fs.existsSync(f)&&fs.statSync(f).isFile());if(!f)throw Error('cannot resolve '+k+' from '+source);return fs.realpathSync(f);
}
export async function partitionProject(entry,out,{level='O2'}={}){
 if(level==='O4')throw Error('project active training not implemented; use partition O4 for a single module');
 entry=fs.realpathSync(entry);out=path.resolve(out);if(fs.existsSync(out)&&fs.readdirSync(out).length)throw Error('project output directory must be empty');fs.mkdirSync(out,{recursive:true});
 const modules=new Map();
 function visit(file){
  if(modules.has(file))return modules.get(file);if(modules.size>=128)throw Error('project module limit 128');
  const row={id:modules.size,file,links:new Map()};modules.set(file,row);
  const sf=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
  function spec(n){if(!ts.isStringLiteral(n))throw Error('computed module specifier not supported');if(n.text.startsWith('node:'))return;row.links.set(n.text,visit(relative(file,n.text)).id);}
  function walk(n){
   if(ts.isImportDeclaration(n)){if(!n.importClause?.isTypeOnly&&!(n.importClause?.namedBindings&&ts.isNamedImports(n.importClause.namedBindings)&&!n.importClause.name&&n.importClause.namedBindings.elements.every(x=>x.isTypeOnly)))spec(n.moduleSpecifier);return;}
   if(ts.isExportDeclaration(n)&&n.moduleSpecifier&&!n.isTypeOnly){spec(n.moduleSpecifier);return;}
   if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){if(n.arguments.length!==1)throw Error('dynamic import options unsupported');spec(n.arguments[0]);}
   ts.forEachChild(n,walk);
  }
  walk(sf);return row;
 }
 visit(entry);
 const results=[];
 for(const row of modules.values()){
  const map=new Map([...row.links].map(([k,id])=>[k,'../m'+id+'/app.mjs']));
  const result=await partitionBuild(row.file,path.join(out,'m'+row.id),{level,moduleMap:map,externalStats:true});results.push({id:row.id,source:row.file,...result.report});
 }
 const report={version:1,level,modules:results.length,nativeFunctions:results.reduce((s,r)=>s+r.nativeFunctions,0),fusedLoops:results.reduce((s,r)=>s+r.fusedLoops,0),results,limits:'relative static ESM graph, literal dynamic imports, node builtins; no package resolution, CommonJS, automatic cross-module active training or native reference ABI'};
 fs.writeFileSync(path.join(out,'project.json'),JSON.stringify(report,null,2)+'\n');return {entry:path.join(out,'m0','app.mjs'),report};
}
