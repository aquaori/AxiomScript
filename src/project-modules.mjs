// Explicit closed-world project scope. The caller owns the source/config;
// installed external code, declaration-only implementations and escaping
// paths are never treated as native runtime modules.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
export function projectScope(ts,file,root,config,entries){
 if(!root){if(config)throw Error('projectConfig needs projectRoot');return null;}
 if(!entries?.length)throw Error('project mode requires explicit selected entries');
 root=fs.realpathSync(root);
 const contains=p=>{
  try{const real=fs.realpathSync(p),relative=path.relative(root,real);
   return relative!==''&&!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!relative.split(path.sep).includes('node_modules');
  }catch{return false;}
 };
 if(!contains(file))throw Error('entry escapes project source scope');
 let options={};
 if(config){
  config=path.resolve(config);if(!contains(config))throw Error('config escapes project source scope');
  const source=ts.readConfigFile(config,ts.sys.readFile);
  if(source.error)throw Error(ts.flattenDiagnosticMessageText(source.error.messageText,'\n'));
  const parsed=ts.parseJsonConfigFileContent(source.config,ts.sys,path.dirname(config));
  if(parsed.errors.length)throw Error(parsed.errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,'\n')).join('\n'));
  options=parsed.options;
 }
 // Preserve module resolution and aliases, but never disable strict
 // source checks or emit files through a user's config.
 return {root,config,contains,options:{...options,strict:true,noImplicitAny:true,strictNullChecks:true,strictFunctionTypes:true,strictBindCallApply:true,strictPropertyInitialization:true,noImplicitThis:true,alwaysStrict:true,useUnknownInCatchVariables:true,strictBuiltinIteratorReturn:true,allowJs:true,checkJs:true,noEmit:true,incremental:false,composite:false,tsBuildInfoFile:undefined,emitDeclarationOnly:false,declaration:false,declarationMap:false,allowImportingTsExtensions:true,skipLibCheck:true}};
}
// Deliberately tiny, side-effect-free initializer evaluator. Values which
// are not representable at the native scalar ABI may be discarded ONLY if
// no selected executable body references them. No execution/eval of source.
export function staticInitializer(ts,n,resolve,known,builtin,depth=0){
 if(!n||depth>64)return null;
 const recur=x=>staticInitializer(ts,x,resolve,known,builtin,depth+1),scalar=value=>({kind:typeof value,value}),aggregate={kind:'aggregate'};
 if(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isSatisfiesExpression(n)||ts.isTypeAssertionExpression(n))return recur(n.expression);
 if(ts.isNumericLiteral(n)){const v=Number(n.text.replaceAll('_',''));return Number.isFinite(v)?scalar(v):null;}
 if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))return scalar(n.text);
 if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return scalar(n.kind===ts.SyntaxKind.TrueKeyword);
 if(n.kind===ts.SyntaxKind.NullKeyword)return {kind:'null',value:null};
 if(ts.isIdentifier(n)){const v=known.get(resolve(n));return v&&v.kind!=='mutable'?v:null;}
 if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&ts.isIdentifier(n.expression)&&n.expression.text==='Math'&&builtin(n.expression)){
  const k=n.name.text;if(['E','LN2','LN10','LOG2E','LOG10E','PI','SQRT1_2','SQRT2'].includes(k))return scalar(Math[k]);return null;
 }
 if(ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&builtin(n.expression.expression)){
  const k=n.expression.name.text,a=n.arguments.map(recur);if(a.some(x=>!x||x.kind!=='number'))return null;
  const v=a.map(x=>x.value);let r;
  if(k==='pow'&&v.length===2&&Number.isSafeInteger(v[0])&&Number.isInteger(v[1])&&v[1]>=0&&v[1]<=64){
   // Exact integer powers only; no target-specific libm approximation.
   const b=BigInt(v[0])**BigInt(v[1]);if(b>BigInt(Number.MAX_SAFE_INTEGER)||b< -BigInt(Number.MAX_SAFE_INTEGER))return null;r=Object.is(v[0],-0)&&v[1]%2===1?-0:Number(b);
  }else if(['abs','sqrt','floor','ceil','trunc','round'].includes(k)&&v.length===1)r=Math[k](v[0]);
  else if(['min','max'].includes(k)&&v.length>0)r=Math[k](...v);
  else return null;
  return Number.isFinite(r)?scalar(r):null;
 }
 // The registry cannot be enumerated; a constant-key Symbol.for call
 // may be discarded only when its result has no executable reference.
 // No symbolic identity is materialized by this scalar evaluator.
 if(ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Symbol'&&builtin(n.expression.expression)&&n.expression.name.text==='for'&&n.arguments.length===1){
  const a=recur(n.arguments[0]);if(a?.kind==='string')return {kind:'opaque_symbol'};return null;
 }
 if(ts.isPrefixUnaryExpression(n)){
  const a=recur(n.operand);if(!a)return null;
  if(n.operator===ts.SyntaxKind.ExclamationToken&&['number','boolean','string','null'].includes(a.kind))return scalar(!a.value);
  if(a.kind!=='number')return null;
  const v=n.operator===ts.SyntaxKind.MinusToken?-a.value:n.operator===ts.SyntaxKind.PlusToken?+a.value:n.operator===ts.SyntaxKind.TildeToken?~a.value:NaN;
  return Number.isFinite(v)?scalar(v):null;
 }
 if(ts.isBinaryExpression(n)){
  const a=recur(n.left),b=recur(n.right);if(!a||!b||a.kind!=='number'||b.kind!=='number')return null;
  const x=a.value,y=b.value;let v;
  switch(n.operatorToken.kind){
   case ts.SyntaxKind.PlusToken:v=x+y;break;case ts.SyntaxKind.MinusToken:v=x-y;break;
   case ts.SyntaxKind.AsteriskToken:v=x*y;break;case ts.SyntaxKind.SlashToken:v=x/y;break;case ts.SyntaxKind.PercentToken:v=x%y;break;
   case ts.SyntaxKind.AsteriskAsteriskToken:v=x**y;break;case ts.SyntaxKind.LessThanLessThanToken:v=x<<y;break;
   case ts.SyntaxKind.GreaterThanGreaterThanToken:v=x>>y;break;case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:v=x>>>y;break;
   case ts.SyntaxKind.AmpersandToken:v=x&y;break;case ts.SyntaxKind.BarToken:v=x|y;break;case ts.SyntaxKind.CaretToken:v=x^y;break;
   case ts.SyntaxKind.LessThanToken:v=x<y;break;case ts.SyntaxKind.GreaterThanToken:v=x>y;break;
   case ts.SyntaxKind.LessThanEqualsToken:v=x<=y;break;case ts.SyntaxKind.GreaterThanEqualsToken:v=x>=y;break;
   case ts.SyntaxKind.EqualsEqualsEqualsToken:v=x===y;break;case ts.SyntaxKind.ExclamationEqualsEqualsToken:v=x!==y;break;
   default:return null;
  }
  return typeof v==='boolean'||Number.isFinite(v)?scalar(v):null;
 }
 if(ts.isArrayLiteralExpression(n)&&n.elements.length<=4096&&n.elements.every(x=>!ts.isOmittedExpression(x)&&!ts.isSpreadElement(x)&&recur(x)))return aggregate;
 if(ts.isObjectLiteralExpression(n)&&n.properties.length<=256&&n.properties.every(p=>ts.isPropertyAssignment(p)&&(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name)||ts.isNumericLiteral(p.name))&&p.name.text!=='__proto__'&&recur(p.initializer)))return aggregate;
 // These allocations can be elided only when unreachable. Restrict Set
 // input to a dense primitive literal; no user iterator or coercion.
 if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&builtin(n.expression)){
  const args=n.arguments??[];
  if(['Set','Map'].includes(n.expression.text)&&args.length===0)return aggregate;
  if(n.expression.text==='Set'&&args.length===1&&ts.isArrayLiteralExpression(args[0])&&args[0].elements.length<=4096&&args[0].elements.every(e=>{const a=recur(e);return a&&a.kind!=='aggregate';}))return aggregate;
 }
 return null;
}

// Resolve the actual source-owning configuration of a TS solution.
export function discoverOwnedProject(ts,file,fail=m=>{throw Error("AXS-OWNED-PROJECT "+m);}){
 let dir=path.dirname(file),projectConfig;
 while(true){const t=path.join(dir,'tsconfig.json');if(fs.existsSync(t)){projectConfig=t;break;}const next=path.dirname(dir);if(next===dir)break;dir=next;}
 let projectRoot=projectConfig?path.dirname(projectConfig):path.dirname(file);
 for(let d=projectRoot;;d=path.dirname(d)){if(fs.existsSync(path.join(d,'.git'))){projectRoot=d;break;}if(path.dirname(d)===d)break;}
 if(projectConfig){
  // A solution tsconfig often contains only project references. Choose the
  // unique referenced config that actually includes the containing source.
  const rootConfig=projectConfig,seen=new Set(),matches=[];
  const realFile=fs.realpathSync(file);
  function visit(config){
   config=fs.realpathSync(config);if(seen.has(config))return;seen.add(config);
   const rel=path.relative(projectRoot,config);
   if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||rel.split(path.sep).includes('node_modules'))fail('project reference outside closed source scope');
   const read=ts.readConfigFile(config,ts.sys.readFile);
   if(read.error)fail('invalid project config '+config);
   const parsed=ts.parseJsonConfigFileContent(read.config,ts.sys,path.dirname(config),undefined,config);
   if(parsed.errors.length)fail('invalid project config '+config+': '+parsed.errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')).join('; '));
   if(parsed.fileNames.some(f=>path.resolve(f)===realFile)||parsed.fileNames.some(f=>fs.existsSync(f)&&fs.realpathSync(f)===realFile))matches.push(config);
   for(const ref of parsed.projectReferences??[])visit(ts.resolveProjectReferencePath(ref));
  }
  visit(rootConfig);
  if(matches.length>1)fail('ambiguous project configuration for source '+file);
  if(matches.length===1)projectConfig=matches[0];
 }
 return {projectRoot,projectConfig};
}

// Both the owner HIR lowerer and its independent verifier create their own
// checked program from the actual containing project. Without a config,
// preserve the original closed-file type boundary; unresolved imports must
// not silently become a trusted collection type.
export function ownedTypeProgram(ts,file){
 const absolute=fs.realpathSync(file),{projectRoot,projectConfig}=discoverOwnedProject(ts,absolute);
 const defaults={target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,noEmit:true,skipLibCheck:true,strictNullChecks:true};
 if(!projectConfig)return ts.createProgram([absolute],{...defaults,noResolve:true});
 const project=projectScope(ts,absolute,projectRoot,projectConfig,['__owned_type_proof']);
 const options={...defaults,moduleResolution:ts.ModuleResolutionKind.Bundler,types:[],...project.options,noResolve:false};
 const host=ts.createCompilerHost(options);
 host.getCurrentDirectory=()=>path.dirname(project.config);
 const program=ts.createProgram([absolute],options,host);
 const source=program.getSourceFile(absolute);
 if(!source)throw Error('AXS-OWNED-PROJECT missing source');
 const errors=[...program.getOptionsDiagnostics(),...program.getSyntacticDiagnostics(),...program.getSemanticDiagnostics()];
 if(errors.length)throw Error('AXS-OWNED-PROJECT '+ts.formatDiagnosticsWithColorAndContext(errors,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>project.root,getNewLine:()=> '\\n'}));
 return program;
}

// A supplied imported const can use the callee's default slot only when the
// source checker resolves BOTH reads to the very same immutable binding.
// This avoids reifying a module aggregate in the resident caller. It does
// not authorize arbitrary module state, identity substitution or callbacks.
export function equivalentConstDefault(ts,checker,call,slot){
 if(!ts.isCallExpression(call)||!ts.isIdentifier(call.expression)||call.questionDotToken||call.typeArguments?.length)return null;
 const arg=call.arguments[slot];if(!arg||!ts.isIdentifier(arg))return null;
 const alias=checker.getSymbolAtLocation(arg);
 if(!alias||!(alias.flags&ts.SymbolFlags.Alias)||!alias.declarations?.some(ts.isImportSpecifier)||checker.getTypeOnlyAliasDeclaration?.(alias))return null;
 const signature=checker.getResolvedSignature(call),fn=signature?.declaration;
 if(!fn||!fn.body||!fn.parameters||!ts.isIdentifier(fn.parameters[slot]?.initializer??fn))return null;
 const init=fn.parameters[slot].initializer;
 const other=checker.getSymbolAtLocation(init),resolve=x=>x&&(x.flags&ts.SymbolFlags.Alias?checker.getAliasedSymbol(x):x);
 const sym=resolve(alias);if(!sym||resolve(other)!==sym)return null;
 const d=sym.valueDeclaration;
 if(!d||!ts.isVariableDeclaration(d)||!d.initializer||!(d.parent.flags&ts.NodeFlags.Const)||d.getSourceFile().isDeclarationFile)return null;
 // Only closed primitive/flat literal-array initializers are admitted. The
 // child frontend separately proves its default and module initialization.
 let value=d.initializer;
 while(ts.isAsExpression(value)||ts.isSatisfiesExpression(value)||ts.isParenthesizedExpression(value)||ts.isTypeAssertionExpression(value))value=value.expression;
 const scalar=n=>{const v=staticInitializer(ts,n,x=>checker.getSymbolAtLocation(x),new Map(),()=>false);return v&&['number','string','boolean','null'].includes(v.kind);};
 if(!scalar(value)&&!(ts.isArrayLiteralExpression(value)&&value.elements.length<=4096&&value.elements.every(scalar)))return null;
 const bind=d.getSourceFile(),def=init.getSourceFile(),src=arg.getSourceFile();
 const {projectRoot,projectConfig}=discoverOwnedProject(ts,src.fileName);
 if(!projectConfig)return null;
 const p=projectScope(ts,src.fileName,projectRoot,projectConfig,['__default_binding_proof']);
 if(!p.contains(bind.fileName)||!p.contains(def.fileName))return null;
 const sha=x=>createHash('sha256').update(x.text).digest('hex');
 return {slot,argumentSite:arg.getStart(src),bindingFile:fs.realpathSync(bind.fileName),bindingSite:d.getStart(bind),bindingSha256:sha(bind),defaultFile:fs.realpathSync(def.fileName),defaultSite:init.getStart(def),defaultSha256:sha(def)};
}
