// Explicit closed-world project scope. The caller owns the source/config;
// installed external code, declaration-only implementations and escaping
// paths are never treated as native runtime modules.
import fs from 'node:fs';import path from 'node:path';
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
 if(ts.isIdentifier(n))return known.get(resolve(n))??null;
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
