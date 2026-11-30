// Closed single-inheritance composition. The source program, not names or
// a generated surrogate class, determines the virtual and super call targets.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {ownedTypeProgram,discoverOwnedProject,projectScope} from './project-modules.mjs';
const fail=m=>{throw Error('AXS-OWNED-HIERARCHY '+m);};
const hash=sf=>createHash('sha256').update(sf.text).digest('hex');
const isFlag=(n,k)=>n.modifiers?.some(m=>m.kind===k);
const minArity=ps=>ps.reduce((n,p,i)=>p.initializer||p.questionToken?n:i+1,0);
const signature=m=>({arity:m.parameters.length,min:minArity(m.parameters)});
const scalarLiteral=n=>ts.isNumericLiteral(n)||ts.isStringLiteral(n)||[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind);
const extendsClause=cls=>cls.heritageClauses?.find(h=>h.token===ts.SyntaxKind.ExtendsKeyword);
const unwrap=n=>{while(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isSatisfiesExpression(n)||ts.isNonNullExpression(n))n=n.expression;return n;};
function methodTable(cls){
 const out=new Map();
 for(const m of cls.members){
  if(!ts.isMethodDeclaration(m)||!m.body)continue;
  if(!ts.isIdentifier(m.name)||isFlag(m,ts.SyntaxKind.StaticKeyword))continue;
  if(out.has(m.name.text))fail('duplicate method implementation');
  out.set(m.name.text,m);
 }
 return out;
}
function ctor(cls){const cs=cls.members.filter(ts.isConstructorDeclaration);if(cs.length>1)fail('constructor overloads unsupported');return cs[0];}
export function discoverClosedHierarchy(file,className,publicMethods){
 file=fs.realpathSync(file);
 // Avoid creating a second project program for the ordinary non-derived path.
 const quick=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.ESNext,true);
 const q=quick.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===className);
 if(!q||!extendsClause(q))return null;
 const program=ownedTypeProgram(ts,file),sf=program.getSourceFile(file),checker=program.getTypeChecker();
 const derived=sf.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===className);
 const ext=extendsClause(derived);
 if(derived.typeParameters?.length||ext.types.length!==1||ext.types[0].typeArguments?.length||!ts.isIdentifier(ext.types[0].expression))fail('single closed base class required');
 const resolve=n=>{let sym=checker.getSymbolAtLocation(n);if(sym?.flags&ts.SymbolFlags.Alias)sym=checker.getAliasedSymbol(sym);return sym;};
 const base=resolve(ext.types[0].expression)?.valueDeclaration;
 if(!base||!ts.isClassDeclaration(base)||!base.name||base.typeParameters?.length||extendsClause(base)||base.getSourceFile().isDeclarationFile)fail('closed concrete base source required');
 const bs=base.getSourceFile(),baseFile=fs.realpathSync(bs.fileName);
 const {projectRoot,projectConfig}=discoverOwnedProject(ts,file);
 if(!projectConfig||!projectScope(ts,file,projectRoot,projectConfig,['__hierarchy_proof']).contains(baseFile))fail('base outside closed project scope');
 if(baseFile!==file&&!isFlag(base,ts.SyntaxKind.ExportKeyword))fail('base class is not exported');
 const fields=new Set();
 for(const cls of [base,derived])for(const m of cls.members)if(ts.isPropertyDeclaration(m)){
  if(!ts.isIdentifier(m.name)||isFlag(m,ts.SyntaxKind.StaticKeyword)||fields.has(m.name.text))fail('overlapping or unsupported inherited field');
  fields.add(m.name.text);
 }
 const bm=methodTable(base),dm=methodTable(derived),bCtor=ctor(base),dCtor=ctor(derived);
 if(!dCtor||dCtor.parameters.length||dCtor.body?.statements.length!==1)fail('derived constructor must be a closed super invocation');
 const st=dCtor.body.statements[0],superCall=ts.isExpressionStatement(st)?st.expression:null;
 if(!superCall||!ts.isCallExpression(superCall)||superCall.expression.kind!==ts.SyntaxKind.SuperKeyword||superCall.typeArguments?.length||superCall.questionDotToken||superCall.arguments.some(ts.isSpreadElement))fail('derived super constructor shape');
 const bp=bCtor?.parameters??[];
 if(bp.some(p=>!ts.isIdentifier(p.name)||p.dotDotDotToken||p.initializer)||superCall.arguments.length<minArity(bp)||superCall.arguments.length>bp.length)fail('super constructor signature');
 // Elide only an unused optional callback whose factory performs no effect
 // other than allocating its closure/lexical storage. The base owner must
 // independently reject any reachable read of its retained callback field.
 function inertFactory(arg){
  if(!ts.isCallExpression(arg)||!ts.isIdentifier(arg.expression)||arg.arguments.length||arg.questionDotToken||arg.typeArguments?.length)return null;
  const decl=resolve(arg.expression)?.valueDeclaration;
  if(!decl||!ts.isVariableDeclaration(decl)||!(decl.parent.flags&ts.NodeFlags.Const)||!decl.initializer)return null;
  const fn=unwrap(decl.initializer);
  if(!ts.isArrowFunction(fn)||fn.parameters.length||fn.modifiers?.length||fn.getSourceFile()!==sf)return null;
  let returned=fn.body;
  if(ts.isBlock(fn.body)){
   const xs=fn.body.statements;
   if(!xs.length||!ts.isReturnStatement(xs.at(-1))||!xs.at(-1).expression)return null;
   if(xs.slice(0,-1).some(s=>!ts.isVariableStatement(s)||!(s.declarationList.flags&ts.NodeFlags.Let)||s.declarationList.declarations.some(d=>!ts.isIdentifier(d.name)||d.initializer)))return null;
   returned=xs.at(-1).expression;
  }
  returned=unwrap(returned);
  if(!ts.isArrowFunction(returned)||returned.modifiers?.length)return null;
  return {factorySite:decl.getStart(sf),factorySha256:hash(sf)};
 }
 const superArgs=bp.map((p,i)=>{
  const a=superCall.arguments[i];if(!a)return {slot:i,kind:'undefined'};
  if(ts.isFunctionTypeNode(p.type)&&p.questionToken){
   const proof=inertFactory(a);if(!proof)fail('super callback requires inert closure factory');
   return {slot:i,kind:'unobserved-callback',site:a.getStart(sf),...proof};
  }
  if(!scalarLiteral(a))fail('super scalar literal required');
  const t=p.type?.kind;
  if(t===ts.SyntaxKind.NumberKeyword&&!ts.isNumericLiteral(a)||t===ts.SyntaxKind.StringKeyword&&!ts.isStringLiteral(a)||t===ts.SyntaxKind.BooleanKeyword&&![ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(a.kind)||![ts.SyntaxKind.NumberKeyword,ts.SyntaxKind.StringKeyword,ts.SyntaxKind.BooleanKeyword].includes(t))fail('super constructor literal type');
  return {slot:i,kind:'literal',site:a.getStart(sf)};
 });
 const virtual=new Map();
 for(const [name,m] of dm){
  const b=bm.get(name);if(!b)continue;
  if(isFlag(b,ts.SyntaxKind.PrivateKeyword)||JSON.stringify(signature(m))!==JSON.stringify(signature(b)))fail('incompatible override '+name);
  virtual.set(name,signature(m));
 }
 const selectedB=new Set(),selectedD=new Set(),queue=[];
 const add=(where,name)=>{
  const table=where==='base'?bm:dm,set=where==='base'?selectedB:selectedD;
  if(!table.has(name))fail('missing method '+name);
  if(!set.has(name)){set.add(name);queue.push([where,table.get(name)]);}
 };
 const dispatch=name=>dm.has(name)?'derived':bm.has(name)?'base':null;
 for(const name of publicMethods){const where=dispatch(name);if(!where)fail('missing public method '+name);const m=(where==='base'?bm:dm).get(name);if(isFlag(m,ts.SyntaxKind.PrivateKeyword)||isFlag(m,ts.SyntaxKind.ProtectedKeyword))fail('nonpublic hierarchy entry '+name);add(where,name);}
 for(let i=0;i<queue.length;i++){
  const [where,method]=queue[i];
  function walk(n){
   if(ts.isPropertyAccessExpression(n)&&(n.expression.kind===ts.SyntaxKind.ThisKeyword||n.expression.kind===ts.SyntaxKind.SuperKeyword)){
    const name=n.name.text,superRef=n.expression.kind===ts.SyntaxKind.SuperKeyword;
    if(superRef||bm.has(name)||dm.has(name)){
     if(!ts.isCallExpression(n.parent)||n.parent.expression!==n||n.questionDotToken||n.parent.questionDotToken||n.parent.arguments.some(ts.isSpreadElement))fail('hierarchy method cannot escape '+name);
     if(superRef){if(where!=='derived')fail('invalid super receiver');add('base',name);}
     else{add(dispatch(name),name);if(where==='base'&&bm.has(name))add('base',name);}
    }
   }
   ts.forEachChild(n,walk);
  }
  walk(method.body);
 }
 if(!selectedB.size||!selectedD.size)fail('hierarchy selection must include both implementations');

 // A base barrier may be reused by the whole hierarchy only if all
 // derived fields are scalar/null throughout the closed selected slice and
 // every virtual hook executed by that barrier has a proven scalar effect.
 // This is intentionally separate from the base's aggregate-clear proof.
 const scalarFields=new Set();
 let scalarState=true;
 for(const m of derived.members){
  if(!ts.isPropertyDeclaration(m))continue;
  if(!m.initializer||!scalarLiteral(m.initializer)){scalarState=false;break;}
  scalarFields.add(m.name.text);
 }
 const derivedField=n=>ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword&&scalarFields.has(n.name.text);
 const primitiveType=n=>{
  const t=checker.getTypeAtLocation(n);
  const test=x=>!!(x.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.StringLike|ts.TypeFlags.BooleanLike|ts.TypeFlags.Null|ts.TypeFlags.Undefined))&&!(x.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown));
  return t.isUnion()?t.types.every(test):test(t);
 };
 const scalarValue=n=>scalarLiteral(n)||ts.isIdentifier(n)&&primitiveType(n)||derivedField(n)&&primitiveType(n);
 const assignmentOps=new Set([ts.SyntaxKind.EqualsToken,ts.SyntaxKind.PlusEqualsToken,ts.SyntaxKind.MinusEqualsToken]);
 for(const name of selectedD){
  function scan(n){
   if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment&&derivedField(n.left)&&(!assignmentOps.has(n.operatorToken.kind)||!scalarValue(n.right)))scalarState=false;
   if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&derivedField(n.operand)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&!primitiveType(n.operand))scalarState=false;
   if(ts.isElementAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword)scalarState=false;
   ts.forEachChild(n,scan);
  }
  scan(dm.get(name).body);
 }
 const UNKNOWN=Symbol('unknown');
 const scalar=n=>{
  if(!n)return undefined;
  if(ts.isNumericLiteral(n))return Number(n.text);
  if(ts.isStringLiteral(n))return n.text;
  if(n.kind===ts.SyntaxKind.TrueKeyword)return true;
  if(n.kind===ts.SyntaxKind.FalseKeyword)return false;
  if(n.kind===ts.SyntaxKind.NullKeyword)return null;
  if(ts.isIdentifier(n)&&n.text==='undefined'&&checker.getSymbolAtLocation(n)?.name==='undefined'&&!checker.getSymbolAtLocation(n)?.declarations?.length)return undefined;
  return UNKNOWN;
 };
 function inertHook(call,method){
  const env=new Map();
  for(let i=0;i<method.parameters.length;i++){
   const p=method.parameters[i];if(!ts.isIdentifier(p.name)||p.dotDotDotToken)return false;
   let v=scalar(call.arguments[i]);if(v===undefined&&p.initializer)v=scalar(p.initializer);
   if(v===UNKNOWN)return false;env.set(checker.getSymbolAtLocation(p.name),v);
  }
  function expr(n){
   n=unwrap(n);const lit=scalar(n);if(lit!==UNKNOWN)return lit;
   if(ts.isIdentifier(n)){const sym=checker.getSymbolAtLocation(n);return env.has(sym)?env.get(sym):UNKNOWN;}
   if(ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken){const x=expr(n.operand);return x===UNKNOWN?UNKNOWN:!x;}
   if(ts.isBinaryExpression(n)){
    const a=expr(n.left);if(a===UNKNOWN)return UNKNOWN;
    if(n.operatorToken.kind===ts.SyntaxKind.BarBarToken)return a||expr(n.right);
    if(n.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken)return a&&expr(n.right);
   }
   return UNKNOWN;
  }
  function body(st){
   if(ts.isBlock(st)){for(const x of st.statements){const r=body(x);if(r!==0)return r;}return 0;}
   if(ts.isReturnStatement(st))return st.expression?-1:1;
   if(ts.isIfStatement(st)){
    const c=expr(st.expression);if(c===UNKNOWN)return -1;
    return c?body(st.thenStatement):st.elseStatement?body(st.elseStatement):0;
   }
   if(ts.isExpressionStatement(st)&&ts.isBinaryExpression(st.expression)&&derivedField(st.expression.left)&&assignmentOps.has(st.expression.operatorToken.kind)&&expr(st.expression.right)!==UNKNOWN)return 0;
   return -1;
  }
  return body(method.body)>=0;
 }
 const barriers=[];
 if(scalarState)for(const name of selectedB){
  if(dm.has(name))continue;
  const m=bm.get(name);let admitted=true;
  function scan(n){
   if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&virtual.has(n.expression.name.text)){
    if(!inertHook(n,dm.get(n.expression.name.text)))admitted=false;
   }
   ts.forEachChild(n,scan);
  }
  scan(m.body);if(admitted)barriers.push(name);
 }

 const info=(cls,source,methods)=>({file:fs.realpathSync(source.fileName),className:cls.name.text,sourceSha256:hash(source),methods:[...methods]});
 return {version:1,base:info(base,bs,selectedB),derived:info(derived,sf,selectedD),publicMethods:[...publicMethods],superArgs,barriers,virtual:[...virtual].filter(([name])=>selectedD.has(name)).map(([name,s])=>({name,...s})),baseCalls:[...selectedB].map(name=>({name,...signature(bm.get(name))})),derivedCalls:[...selectedD].map(name=>({name,...signature(dm.get(name))}))};
}
export function verifyClosedHierarchy(plan){
 if(!plan||plan.version!==1||!Array.isArray(plan.publicMethods)||!plan.derived?.file||!plan.derived?.className)fail('invalid hierarchy proof');
 const actual=discoverClosedHierarchy(plan.derived.file,plan.derived.className,plan.publicMethods);
 if(!actual||JSON.stringify(actual)!==JSON.stringify(plan))fail('hierarchy source proof mismatch');
 return actual;
}
