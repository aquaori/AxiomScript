import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {createHash} from 'node:crypto';
import {ownedTypeProgram,equivalentConstDefault} from './project-modules.mjs';
import {verifyClosedHierarchy} from './owned-hierarchy.mjs';

const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const fail=m=>{throw Error('AXS-OWNED-HIR '+m);};
const allocKinds=new Set(['array','object','map','set','u32','array_from','filter','map_array','flatmap']);

function typeNodeKind(n){
 if(!n)return 'unknown';
 if(n.kind===ts.SyntaxKind.NumberKeyword)return 'number';
 if(n.kind===ts.SyntaxKind.StringKeyword)return 'string';
 if(n.kind===ts.SyntaxKind.BooleanKeyword)return 'boolean';
 if(n.kind===ts.SyntaxKind.NullKeyword||ts.isLiteralTypeNode(n)&&n.literal.kind===ts.SyntaxKind.NullKeyword)return 'null';

 if(n.kind===ts.SyntaxKind.AnyKeyword)return 'any';
 if(n.kind===ts.SyntaxKind.UnknownKeyword)return 'unknown';
 if(ts.isArrayTypeNode(n))return 'array<'+typeNodeKind(n.elementType)+'>';
 if(ts.isFunctionTypeNode(n))return 'callback';
 if(ts.isTypeReferenceNode(n)&&ts.isIdentifier(n.typeName)){
  if(n.typeName.text==='Map')return 'map<'+(n.typeArguments??[]).map(typeNodeKind).join(',')+'>';
  if(n.typeName.text==='Set')return 'set<'+(n.typeArguments??[]).map(typeNodeKind).join(',')+'>';
  if(n.typeName.text==='Uint32Array')return 'u32';
  return 'record:'+n.typeName.text;
 }
 return 'unknown';
}

function exprTypeKind(n){
 while(ts.isParenthesizedExpression(n)||ts.isSatisfiesExpression(n))n=n.expression;
 if(ts.isAsExpression(n)||ts.isTypeAssertionExpression(n))return typeNodeKind(n.type);
 if(ts.isNumericLiteral(n)||n.kind===ts.SyntaxKind.PrefixUnaryExpression&&n.operator===ts.SyntaxKind.MinusToken&&ts.isNumericLiteral(n.operand))return 'number';
 if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))return 'string';
 if(n.kind===ts.SyntaxKind.NullKeyword)return 'null';
 if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return 'boolean';
 if(ts.isArrayLiteralExpression(n)){
  if(!n.elements.length)return 'array<unknown>';
  const xs=n.elements.map(exprTypeKind);return xs.every(x=>x===xs[0])?'array<'+xs[0]+'>':'array<any>';
 }
 if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)){
  if(n.expression.text==='Map')return 'map<'+(n.typeArguments??[]).map(typeNodeKind).join(',')+'>';
  if(n.expression.text==='Set')return 'set<'+(n.typeArguments??[]).map(typeNodeKind).join(',')+'>';
  if(n.expression.text==='Uint32Array')return 'u32';
 }
 if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Array'&&n.expression.name.text==='from'&&n.arguments[1]&&ts.isArrowFunction(n.arguments[1])){
  const row=ts.isBlock(n.arguments[1].body)?'unknown':exprTypeKind(n.arguments[1].body);return 'array<'+row+'>';
 }
 return 'unknown';
}
function fieldTypeKind(type,init){const declared=typeNodeKind(type);return declared==='unknown'&&init?exprTypeKind(init):declared;}
function splitTop(s){
 let depth=0;
 for(let i=0;i<s.length;i++){const c=s[i];if(c==='<')depth++;else if(c==='>')depth--;else if(c===','&&depth===0)return [s.slice(0,i),s.slice(i+1)];}
 return null;
}
function validType(t){
 if(['number','string','boolean','null','callback','u32','any','unknown'].includes(t))return true;
 if(t.startsWith('record:'))return ident(t.slice(7));
 if(t.startsWith('owner:'))return ident(t.slice(6));
 for(const p of ['array<','set<'])if(t.startsWith(p)&&t.endsWith('>'))return validType(t.slice(p.length,-1));
 if(t.startsWith('map<')&&t.endsWith('>')){const pair=splitTop(t.slice(4,-1));return !!pair&&validType(pair[0])&&validType(pair[1]);}
 return false;
}

function allocationKind(n){
 if(ts.isArrayLiteralExpression(n))return 'array';
 if(ts.isObjectLiteralExpression(n))return 'object';
 if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)){
  if(n.expression.text==='Map')return 'map';
  if(n.expression.text==='Set')return 'set';
  if(n.expression.text==='Uint32Array')return 'u32';
 }
 if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
  if(ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Array'&&n.expression.name.text==='from')return 'array_from';
  if(['filter','map','flatMap'].includes(n.expression.name.text))return n.expression.name.text==='map'?'map_array':n.expression.name.text.toLowerCase();
 }
 return null;
}

function rootThisField(n){
 while(ts.isParenthesizedExpression(n)||ts.isNonNullExpression(n)||ts.isElementAccessExpression(n))n=n.expression;
 return ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword?n.name.text:null;
}


// This capability is a closed, structurally verified host expression. It
// preserves the exact nullish fallback, receiver and argument semantics.
function hostIntrinsicKind(n,checker,program){
 if(!n||!ts.isBinaryExpression(n)||n.operatorToken.kind!==ts.SyntaxKind.QuestionQuestionToken||!ts.isCallExpression(n.left)||!n.left.questionDotToken||n.left.arguments.length||n.left.typeArguments?.length||!ts.isPropertyAccessExpression(n.left.expression)||!n.left.expression.questionDotToken)return null;
 const ru=n.left.expression,crypto=ru.expression;
 const builtin=(x,name)=>{if(!ts.isIdentifier(x)||x.text!==name)return false;const sym=checker.getSymbolAtLocation(x);return !!sym&&(name==='globalThis'?sym.name==='globalThis'&&!sym.declarations?.length:!!sym.declarations?.length&&sym.declarations.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile())));};
 if(ru.name.text!=='randomUUID'||!ts.isPropertyAccessExpression(crypto)||crypto.questionDotToken||!builtin(crypto.expression,'globalThis')||crypto.name.text!=='crypto')return null;
 const t=n.right;if(!ts.isTemplateExpression(t)||t.templateSpans.length!==2||t.head.text!==''||t.templateSpans[0].literal.text!=='-'||t.templateSpans[1].literal.text!=='')return null;
 const callName=(x,obj,name)=>ts.isCallExpression(x)&&!x.questionDotToken&&!x.typeArguments?.length&&x.arguments.length===0&&ts.isPropertyAccessExpression(x.expression)&&!x.expression.questionDotToken&&builtin(x.expression.expression,obj)&&x.expression.name.text===name;
 return callName(t.templateSpans[0].expression,'Date','now')&&callName(t.templateSpans[1].expression,'Math','random')?'uuid-or-time-random':null;
}

// Reset reclamation is allowed only for a complete, unconditional sequence.
// No nested branch, return, arbitrary expression, or post-reset mutation.
function collectResetEffects(fn,sf,children=new Map()){
 const effects=[];
 const field=n=>n&&ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword?n.name.text:null;
 const zero=n=>n&&ts.isNumericLiteral(n)&&Number(n.text)===0;
 const expr=st=>st&&ts.isExpressionStatement(st)?st.expression:null;
 const assign=n=>n&&ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken;
 for(const st of fn.body?.statements??[]){
  const n=expr(st);
  if(assign(n)&&ts.isPropertyAccessExpression(n.left)){
   if(n.left.name.text==='length'&&field(n.left.expression)&&zero(n.right)){effects.push({field:field(n.left.expression),kind:'truncate'});continue;}
   if(field(n.left)&&(ts.isNumericLiteral(n.right)||ts.isStringLiteral(n.right)||n.right.kind===ts.SyntaxKind.TrueKeyword||n.right.kind===ts.SyntaxKind.FalseKeyword)){effects.push({field:field(n.left),kind:'scalar_init',value:n.right.getText(sf)});continue;}
  }
  if(n&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&field(n.expression.expression)){
   const f=field(n.expression.expression),m=n.expression.name.text;
   const child=children.get(f);
   if(child&&n.arguments.length===0&&child.methods.some(x=>x.name===m&&x.reset&&x.arity===0)){effects.push({field:f,kind:'child_reset',method:m});continue;}
   if(m==='clear'&&n.arguments.length===0){effects.push({field:f,kind:'clear'});continue;}
   if(m==='fill'&&n.arguments.length===1&&zero(n.arguments[0])){effects.push({field:f,kind:'fill_zero'});continue;}
  }
  if(ts.isForOfStatement(st)&&!st.awaitModifier&&field(st.expression)&&ts.isVariableDeclarationList(st.initializer)&&st.initializer.declarations.length===1){
   const d=st.initializer.declarations[0],body=ts.isBlock(st.statement)&&st.statement.statements.length===1?st.statement.statements[0]:st.statement,e=expr(body);
   if(ts.isIdentifier(d.name)&&!d.initializer&&assign(e)&&ts.isPropertyAccessExpression(e.left)&&e.left.name.text==='length'&&ts.isIdentifier(e.left.expression)&&e.left.expression.text===d.name.text&&zero(e.right)){effects.push({field:field(st.expression),kind:'rows_truncate'});continue;}
  }
  return [];
 }
 return effects;
}

// A region barrier may preserve scalar metadata rather than restoring it to
// constructor values. All aggregate roots must still be unconditionally
// cleared, and the barrier is restricted to a closed, non-derived owner.
function collectRegionBarrier(fn,cls,sf,children,checker,program){
 if(!ts.isMethodDeclaration(fn)||!fn.body||fn.asteriskToken||cls.heritageClauses?.some(h=>h.token===ts.SyntaxKind.ExtendsKeyword))return null;
 if(cls.members.some(m=>ts.isPropertyDeclaration(m)&&!ts.isIdentifier(m.name)||ts.isSetAccessorDeclaration(m)))return null;
 const fields=new Map(),roots=new Map(),params=new Map();
 const scalarType=n=>{
  const t=checker.getTypeAtLocation(n);
  return !!(t.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.StringLike|ts.TypeFlags.BooleanLike|ts.TypeFlags.Null|ts.TypeFlags.Undefined))&&!(t.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown));
 };
 const field=n=>n&&ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&n.expression.kind===ts.SyntaxKind.ThisKeyword?n.name.text:null;
 const literal=n=>!!n&&(ts.isNumericLiteral(n)||ts.isStringLiteral(n)||[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind));
 const undefinedValue=n=>ts.isIdentifier(n)&&n.text==='undefined'&&checker.getSymbolAtLocation(n)?.name==='undefined'&&!checker.getSymbolAtLocation(n)?.declarations?.length;
 for(const m of cls.members){
  if(!ts.isPropertyDeclaration(m))continue;
  if(m.modifiers?.some(x=>x.kind===ts.SyntaxKind.StaticKeyword))return null;
  const name=m.name.text,kind=allocationKind(m.initializer??m);
  if(fields.has(name))return null;
  fields.set(name,m);
  if(children.has(name)){roots.set(name,'child_reset');continue;}
  if(kind==='array'||kind==='array_from'||kind==='map'||kind==='set'||kind==='u32'){
   roots.set(name,kind==='array'?'truncate':kind==='array_from'?'rows_truncate':kind==='u32'?'fill_zero':'clear');continue;
  }
  // Constructor callback fields have already been proved unread in the
  // selected slice; they are represented as undefined, not host handles.
  if(!m.initializer&&typeNodeKind(m.type)==='callback')continue;
  if(!scalarType(m.name)&&!hostIntrinsicKind(m.initializer,checker,program))return null;
 }
 if(!roots.size)return null;
 for(const p of fn.parameters){
  if(!ts.isIdentifier(p.name)||p.dotDotDotToken||!scalarType(p.name))return null;
  if(p.initializer&&!literal(p.initializer)&&!fields.has(field(p.initializer)))return null;
  params.set(p.name.text,p);
 }
 const scalarField=n=>{const f=field(n),m=fields.get(f);return !!m&&!roots.has(f)&&scalarType(m.name);};
 const scalarExpr=n=>literal(n)||scalarField(n)||ts.isIdentifier(n)&&params.has(n.text)&&checker.getSymbolAtLocation(n)===checker.getSymbolAtLocation(params.get(n.text).name);
 const cleared=new Set();
 for(const st of fn.body.statements){
  const effects=collectResetEffects({body:{statements:[st]}},sf,children);
  if(effects.length===1&&roots.get(effects[0].field)===effects[0].kind){
   if(cleared.has(effects[0].field))return null;
   cleared.add(effects[0].field);continue;
  }
  if(!ts.isExpressionStatement(st))return null;
  const n=st.expression;
  if(ts.isBinaryExpression(n)&&scalarField(n.left)&&scalarExpr(n.right)){
   if(n.operatorToken.kind===ts.SyntaxKind.EqualsToken)continue;
   if(n.operatorToken.kind===ts.SyntaxKind.PlusEqualsToken&&checker.getTypeAtLocation(n.left).flags&ts.TypeFlags.NumberLike&&ts.isNumericLiteral(n.right))continue;
  }
  // An empty direct hook can be ignored only when there is no dynamic
  // inheritance, no parameter initializer and no effectful argument.
  if(ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments?.length&&field(n.expression)&&n.arguments.every(a=>literal(a)||undefinedValue(a))){
   const hook=cls.members.find(m=>ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.name.text===field(n.expression));
   if(hook?.body?.statements.length===0&&!hook.asteriskToken&&!hook.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword||m.kind===ts.SyntaxKind.StaticKeyword)&&hook.parameters.every(p=>ts.isIdentifier(p.name)&&(!p.initializer||literal(p.initializer))&&!p.dotDotDotToken))continue;
  }
  return null;
 }
 if(cleared.size!==roots.size)return null;
 return [...roots].map(([field,kind])=>({field,kind}));
}
function collectionKind(node,checker,program){
  const type=checker.getTypeAtLocation(node);
  const classify=t=>{
   if(checker.isArrayType(t)||checker.isTupleType(t))return 'array';
   const sym=t.getSymbol();
   if(!sym||!sym.declarations?.some(d=>program.isSourceFileDefaultLibrary(d.getSourceFile())))return null;
   if(sym.name==='ReadonlyArray')return 'array';
   if(['Set','ReadonlySet','Map','ReadonlyMap'].includes(sym.name)){
    const args=checker.getTypeArguments(t),key=args[0];
    if(!key)return null;
    const primitive=k=>Boolean(k.flags&(ts.TypeFlags.StringLike|ts.TypeFlags.NumberLike))&&!(k.flags&ts.TypeFlags.Any);
    if(!(key.isUnion()?key.types.every(primitive):primitive(key)))return null;
    return sym.name.endsWith('Set')?'set':'map';
   }
   return null;
  };
  if(type.isUnion()){
   const kinds=type.types.map(classify);return kinds.every(k=>k&&k===kinds[0])?kinds[0]:null;
  }
  return classify(type);
 }

// Lexically fused generator consumers never allocate a suspended iterator.
function lexicalGeneratorPlans(cls,allFns,sf,checker,program,kindOf){
 const generators=new Map(cls.members.filter(m=>ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.asteriskToken).map(m=>[m.name.text,m]));
 const plans=[],builtins=[],ctors=[];
 const builtin=(n,name)=>{const sym=ts.isIdentifier(n)&&checker.getSymbolAtLocation(n);return !!sym&&n.text===name&&sym.name===name&&!!sym.declarations?.length&&sym.declarations.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile()));};
 const used=new Set();
 const scan=(owner,fn)=>{
  const walk=n=>{
   if(ts.isYieldExpression(n)&&(!fn.asteriskToken||n.asteriskToken||!n.expression||!ts.isExpressionStatement(n.parent)))fail('unsupported generator yield');
   if(fn.asteriskToken&&ts.isReturnStatement(n)&&n.expression)fail('generator return value unsupported');
   if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='structuredClone'){
    if(!builtin(n.expression,'structuredClone')||n.questionDotToken||n.typeArguments?.length||n.arguments.length!==1)fail('structuredClone builtin proof');
    builtins.push({owner,site:n.getStart(sf),kind:'structuredClone'});
   }
   if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&['Set','Map'].includes(n.expression.text)&&ts.isParameter(n.parent)){
    if(!builtin(n.expression,n.expression.text)||n.arguments?.length)fail('collection default proof');
    builtins.push({owner,site:n.getStart(sf),kind:'empty'+n.expression.text});
   }
   if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='Set'&&n.arguments?.length===1){
    const arg=n.arguments[0],kind=kindOf(arg);
    if(!builtin(n.expression,'Set')||!['array','set'].includes(kind))fail('Set iterable constructor proof');
    ctors.push({owner,site:n.getStart(sf),target:'set',source:arg.getStart(sf),sourceKind:kind});
   }
   if(ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword&&generators.has(n.name.text)){
    const call=n.parent,p=call.parent;
    if(!ts.isCallExpression(call)||call.expression!==n||call.questionDotToken||call.arguments.some(ts.isSpreadElement))fail('generator escape unsupported');
    let consume;
    if(ts.isCallExpression(p)&&p.arguments.length===1&&p.arguments[0]===call&&ts.isPropertyAccessExpression(p.expression)&&p.expression.name.text==='from'&&builtin(p.expression.expression,'Array'))consume='array_from';
    else if(ts.isForOfStatement(p)&&p.expression===call&&!p.awaitModifier){
     let safe=true;
     const check=x=>{if(ts.isBreakStatement(x)||ts.isContinueStatement(x)||ts.isReturnStatement(x)||ts.isYieldExpression(x))safe=false;else if(!ts.isFunctionLike(x))ts.forEachChild(x,check);};
     check(p.statement);if(!safe)fail('generator visitor abrupt exit unsupported');
     consume='for_of_visitor';
    }else if(ts.isPropertyAccessExpression(p)&&p.expression===call&&p.name.text==='next'&&!p.questionDotToken&&ts.isCallExpression(p.parent)&&p.parent.expression===p&&p.parent.arguments.length===0&&!p.parent.questionDotToken&&ts.isPropertyAccessExpression(p.parent.parent)&&p.parent.parent.expression===p.parent&&p.parent.parent.name.text==='value'&&!p.parent.parent.questionDotToken)consume='first_value';
    else fail('generator must be consumed lexically');
    plans.push({owner,site:call.getStart(sf),generator:n.name.text,consume});used.add(n.name.text);
   }
   ts.forEachChild(n,walk);
  };for(const p of fn.parameters)if(p.initializer)walk(p.initializer);walk(fn.body);
 };
 for(const [name,fn] of allFns)scan(name,fn);
 for(const [name,fn] of allFns)if(fn.asteriskToken&&!used.has(name))fail('unconsumed generator');
 return {generators:plans,builtins,iterableCtors:ctors};
}

function sortPlansFor(allFns,sf,checker,program,callUses,callChildren){
 const plans=[];
 const project=(n,param)=>{
  while(ts.isNonNullExpression(n)||ts.isParenthesizedExpression(n))n=n.expression;
  if(ts.isIdentifier(n)&&checker.getSymbolAtLocation(n)===checker.getSymbolAtLocation(param))return ['param'];
  if(n.kind===ts.SyntaxKind.ThisKeyword)return ['this'];
  if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken){const p=project(n.expression,param);return p&&[...p,'field:'+n.name.text];}
  if(ts.isElementAccessExpression(n)&&!n.questionDotToken&&ts.isIdentifier(n.argumentExpression)&&checker.getSymbolAtLocation(n.argumentExpression)===checker.getSymbolAtLocation(param)){const p=project(n.expression,param);return p&&[...p,'index:param'];}
  return null;
 };
 for(const [,fn] of allFns){
  const walk=n=>{
   if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='sort'){
    const cb=n.arguments[0],sym=checker.getSymbolAtLocation(n.expression.name);
    if(!sym?.declarations?.length||!sym.declarations.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile()))||collectionKind(n.expression.expression,checker,program)!=='array'||n.questionDotToken||n.arguments.length!==1||!ts.isArrowFunction(cb)||cb.modifiers?.length||cb.parameters.length!==2||cb.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.dotDotDotToken)||!ts.isCallExpression(cb.body)||cb.body.arguments.length!==2)fail('sort requires verified comparator');
    const u=callUses.find(u=>u.site===cb.body.getStart(sf)),e=callChildren.find(c=>c.unit===u?.unit)?.exports.find(e=>e.name===u?.name);
    if(!e?.orderFields?.length||e.inout)fail('sort requires verified lexicographic comparator');
    let reverse=false,a=project(cb.body.arguments[0],cb.parameters[0].name),b=project(cb.body.arguments[1],cb.parameters[1].name);
    if(!a||!b){reverse=true;a=project(cb.body.arguments[1],cb.parameters[0].name);b=project(cb.body.arguments[0],cb.parameters[1].name);}
    if(!a||!b||JSON.stringify(a)!==JSON.stringify(b)||!(a[0]==='param'||a.includes('index:param')))fail('sort comparator projection');
    plans.push({site:n.getStart(sf),unit:u.unit,name:u.name,reverse,projection:a,fields:e.orderFields.map(f=>({...f}))});
   }
   ts.forEachChild(n,walk);
  };walk(fn.body);
 }
 return plans;
}
const collectionModes={generator:['direct'],array:['direct'],map:['direct','keys','values'],set:['direct','keys','values'],graph:['direct']};
function iterationReceiver(n){
 if(ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments?.length&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&['keys','values'].includes(n.expression.name.text)&&n.arguments.length===0)return {receiver:n.expression.expression,mode:n.expression.name.text};
 return {receiver:n,mode:'direct'};
}
export function lowerOwnedHIR(file,{className,methods,children=[],childUses=[],callChildren=[],callUses=[],hierarchy=null}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length)fail('invalid selection');
 const source=fs.readFileSync(file,'utf8');
 const absolute=fs.realpathSync(file);
 const program=ownedTypeProgram(ts,absolute);
 const sf=program.getSourceFile(absolute),checker=program.getTypeChecker();
 if(!sf||sf.text!==source)fail('source identity');
 const loopPlans=[];
 const spreadPlans=[];
 const kindOf=n=>collectionKind(n,checker,program);
 function recordSpread(n,owner){
  if(!ts.isSpreadElement(n))return;
  const context=ts.isArrayLiteralExpression(n.parent)?'array':ts.isCallExpression(n.parent)&&n.parent.arguments.includes(n)?'call':null;
  if(!context)return;
  const {receiver,mode}=iterationReceiver(n.expression),kind=kindOf(receiver);
  if(!kind||!collectionModes[kind].includes(mode))fail('unsupported typed '+context+' spread at '+n.getStart(sf));
  spreadPlans.push({owner,site:n.getStart(sf),receiver:receiver.getStart(sf),kind,mode,context});
 }
 let cls=null,ctor=null;const helpers=new Map(),methodMap=new Map(),sites=[],vars=new Map(),returns=new Map(),params=new Map(),fieldInitializers=[];
 for(const st of sf.statements){
  if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.initializer&&ts.isArrowFunction(d.initializer))helpers.set(d.name.text,d.initializer);
  if(ts.isClassDeclaration(st)&&st.name?.text===className)cls=st;
 }
 if(!cls)fail('class not found');
 if(hierarchy){verifyClosedHierarchy(hierarchy);if(hierarchy.derived.file!==absolute||hierarchy.derived.className!==className||JSON.stringify(hierarchy.derived.methods)!==JSON.stringify(methods))fail('invalid derived hierarchy binding');}
 for(const m of cls.members){
  if(ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name))fieldInitializers.push([m.name.text,m.initializer??null,fieldTypeKind(m.type,m.initializer),m.getStart(sf)]);
  if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.body)methodMap.set(m.name.text,m);
  if(ts.isConstructorDeclaration(m)){if(ctor)fail('duplicate constructor');ctor=m;}
 }
 const ctorProof={params:[],assignments:[]};
 if(ctor){
  const names=new Map();
  for(let i=0;i<ctor.parameters.length;i++){const p=ctor.parameters[i];if(!ts.isIdentifier(p.name)||p.dotDotDotToken||p.initializer)fail('constructor parameter shape');const type=typeNodeKind(p.type);ctorProof.params.push({name:p.name.text,type,optional:Boolean(p.questionToken)});names.set(p.name.text,i);}
  for(const st of ctor.body?.statements??[]){const e=ts.isExpressionStatement(st)?st.expression:null;if(hierarchy&&ts.isCallExpression(e)&&e.expression.kind===ts.SyntaxKind.SuperKeyword)continue;if(!e||!ts.isBinaryExpression(e)||e.operatorToken.kind!==ts.SyntaxKind.EqualsToken||!ts.isPropertyAccessExpression(e.left)||e.left.expression.kind!==ts.SyntaxKind.ThisKeyword||!ts.isIdentifier(e.right)||!names.has(e.right.text))fail('constructor assignment shape');ctorProof.assignments.push({field:e.left.name.text,param:e.right.text});}
 }
 for(const name of methods)if(!methodMap.has(name))fail('missing method '+name);

 // Analyze only selected public methods and file/class functions they can reach.
 // Direct helper/this-calls are added transitively to the verified slice.
 const reachableMethods=new Set(methods),reachableHelpers=new Set(),queue=methods.map(name=>['method',name]);
 while(queue.length){
  const [kind,name]=queue.shift(),fn=kind==='method'?methodMap.get(name):helpers.get(name);
  if(!fn)continue;
  function refs(n){
   if(ts.isCallExpression(n)){
    if(ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&methodMap.has(n.expression.name.text)&&!reachableMethods.has(n.expression.name.text)){
     reachableMethods.add(n.expression.name.text);queue.push(['method',n.expression.name.text]);
    }
    if(ts.isIdentifier(n.expression)&&helpers.has(n.expression.text)&&!reachableHelpers.has(n.expression.text)){
     reachableHelpers.add(n.expression.text);queue.push(['helper',n.expression.text]);
    }
   }
   ts.forEachChild(n,refs);
  }
  refs(fn.body);
 }
 const ctorCallbacks=new Set(ctorProof.assignments.filter(a=>ctorProof.params.find(p=>p.name===a.param)?.type==='callback').map(a=>a.field));
 for(const [name,fn] of [...helpers].filter(([n])=>reachableHelpers.has(n)).concat([...methodMap].filter(([n])=>reachableMethods.has(n)))){
  function noCallback(n){if(ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword&&ctorCallbacks.has(n.name.text))fail('constructor callback field not admitted by selected slice');ts.forEachChild(n,noCallback);}
  noCallback(fn);
 }
 const childMap=new Map(children.map(c=>[c.field,c])),childUseMap=new Map(childUses.map(u=>[u.site,u]));
 const allFns=[...helpers].filter(([name])=>reachableHelpers.has(name)).concat([...methodMap].filter(([name])=>reachableMethods.has(name)));
 const semanticPlans=lexicalGeneratorPlans(cls,allFns,sf,checker,program,kindOf);
 const sorts=sortPlansFor(allFns,sf,checker,program,callUses,callChildren);
 for(const [name,fn] of allFns){
  params.set(name,fn.parameters.map(p=>({name:ts.isIdentifier(p.name)?p.name.text:'?',type:typeNodeKind(p.type),optional:Boolean(p.initializer||p.questionToken)})));
  const rs=[];returns.set(name,rs);
  function walk(n){
   recordSpread(n,name);
   const ak=allocationKind(n);if(ak)sites.push({id:n.getStart(sf),kind:ak,owner:name,region:'scratch'});
   if(ts.isForOfStatement(n)){
    const {receiver,mode}=iterationReceiver(n.expression);
    const use=childUseMap.get(receiver.getStart(sf)),child=childMap.get(use?.field),method=child?.methods.find(m=>m.name===use.method);
    const graphCursor=method?.projection==='grid_iterator'&&use.consume==='for_of';
    const kind=graphCursor?'graph':semanticPlans.generators.some(g=>g.site===receiver.getStart(sf)&&g.consume==='for_of_visitor')?'generator':kindOf(receiver);
    const binder=ts.isVariableDeclarationList(n.initializer)&&n.initializer.declarations.length===1?n.initializer.declarations[0].name:null;
    if(!binder||!ts.isIdentifier(binder)&&!(kind==='map'&&mode==='direct'&&ts.isArrayBindingPattern(binder)))fail('unsupported typed collection binder');
    if(n.awaitModifier||!kind||!collectionModes[kind].includes(mode))fail('unsupported typed collection iteration at '+n.getStart(sf));
    loopPlans.push({owner:name,site:n.getStart(sf),receiver:receiver.getStart(sf),kind,receiverKind:kind,mode,scope:'lexical',cursor:graphCursor?'stable_child':kind==='generator'?'lexical_generator':'monotonic'});
   }
   if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer)vars.set(name+':'+n.name.text,n.initializer);
   if(ts.isReturnStatement(n))rs.push(n.expression??null);
   ts.forEachChild(n,walk);
  } walk(fn.body);
 }
 for(const [name,init] of fieldInitializers){
  if(!init)continue;
  function scanField(n){recordSpread(n,'<field:'+name+'>');const ak=allocationKind(n);if(ak)sites.push({id:n.getStart(sf),kind:ak,owner:'<field:'+name+'>',region:'persistent'});ts.forEachChild(n,scanField);}
  scanField(init);
 }

 const persistent=new Set(sites.filter(s=>s.owner.startsWith('<field:')).map(s=>s.id));
 const seen=new Set();
 function markValue(n,owner){
  if(!n)return;
  while(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isNonNullExpression(n)||ts.isSatisfiesExpression(n))n=n.expression;
  const key=owner+':'+n.getStart(sf);if(seen.has(key))return;seen.add(key);
  const ak=allocationKind(n);if(ak){
   persistent.add(n.getStart(sf));
   if(ts.isObjectLiteralExpression(n))for(const p of n.properties)if(ts.isPropertyAssignment(p))markValue(p.initializer,owner);
   if(ts.isArrayLiteralExpression(n))for(const e of n.elements)markValue(e,owner);
   return;
  }
  if(ts.isIdentifier(n)){
   const d=vars.get(owner+':'+n.text);if(d)markValue(d,owner);
   return;
  }
  if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken){markValue(n.left,owner);markValue(n.right,owner);return;}
  if(ts.isConditionalExpression(n)){markValue(n.whenTrue,owner);markValue(n.whenFalse,owner);return;}
  if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword){
   const callee=n.expression.name.text;for(const r of returns.get(callee)??[])markValue(r,callee);
  }
 }
 for(const [owner,fn] of allFns){
  function scan(n){
   if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&rootThisField(n.left))markValue(n.right,owner);
   if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
    const field=rootThisField(n.expression.expression),m=n.expression.name.text;
    if(field&&m==='push')for(const a of n.arguments)markValue(a,owner);
    if(field&&m==='set'&&n.arguments[1])markValue(n.arguments[1],owner);
   }
   ts.forEachChild(n,scan);
  }scan(fn.body);
 }
 for(const s of sites)if(persistent.has(s.id))s.region='persistent';

 const callbackCalls=[],callbackEscapes=[];
 for(const [owner,fn] of allFns){
  const ps=new Set((params.get(owner)??[]).filter(p=>p.type==='callback').map(p=>p.name)),tainted=new Set(ps);
  const contains=n=>{let yes=false;function q(x){
   if(ts.isCallExpression(x)&&ts.isIdentifier(x.expression)&&tainted.has(x.expression.text)){for(const a of x.arguments)q(a);return;}
   if(ts.isIdentifier(x)&&tainted.has(x.text))yes=true;ts.forEachChild(x,q);
  }q(n);return yes;};
  let changed=true;while(changed){changed=false;function seed(n){
   if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&contains(n.initializer)&&!tainted.has(n.name.text)){tainted.add(n.name.text);changed=true;}
   if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isIdentifier(n.left)&&contains(n.right)&&!tainted.has(n.left.text)){tainted.add(n.left.text);changed=true;}
   ts.forEachChild(n,seed);
  }seed(fn.body);}
  function scan(n){
   if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&ps.has(n.expression.text))callbackCalls.push({owner,param:n.expression.text,at:n.getStart(sf),sync:true});
   if(ts.isReturnStatement(n)&&n.expression&&contains(n.expression))callbackEscapes.push({owner,at:n.getStart(sf),kind:'return'});
   if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&rootThisField(n.left)&&contains(n.right))callbackEscapes.push({owner,at:n.getStart(sf),kind:'field'});
   if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
    const field=rootThisField(n.expression.expression),m=n.expression.name.text;
    if(field&&m==='push'&&n.arguments.some(contains))callbackEscapes.push({owner,at:n.getStart(sf),kind:'push'});
    if(field&&m==='set'&&n.arguments[1]&&contains(n.arguments[1]))callbackEscapes.push({owner,at:n.getStart(sf),kind:'map-set'});
   }
   ts.forEachChild(n,scan);
  }scan(fn.body);
 }
 const hir={
  version:1,className,source:path.resolve(file),sourceSha256:createHash('sha256').update(source).digest('hex'),
  fields:fieldInitializers.map(([name,init,type,site])=>childMap.has(name)?{name,type:'owner:'+childMap.get(name).className,initializerKind:'child',site:init.getStart(sf),resetKind:'child_reset',scalarInit:null,hostBoundary:null}:({name,type,initializerKind:init?(allocationKind(init)??(hostIntrinsicKind(init,checker,program)?'host_intrinsic':'scalar')):'uninitialized',site:init?init.getStart(sf):site,resetKind:(init&&allocationKind(init)==='array_from'?'rows_truncate':init&&allocationKind(init)==='array'?'truncate':init&&['map','set'].includes(allocationKind(init))?'clear':init&&allocationKind(init)==='u32'?'fill_zero':'scalar_init'),scalarInit:(!init?'undefined':allocationKind(init)||hostIntrinsicKind(init,checker,program)?null:init.getText(sf)),hostBoundary:init?hostIntrinsicKind(init,checker,program):null})),
  constructor:ctorProof,
  functions:allFns.map(([name,fn])=>({name,params:params.get(name),returnCount:(returns.get(name)??[]).length,resets:collectResetEffects(fn,sf,childMap),regionBarrier:collectResetEffects(fn,sf,childMap).length===0?collectRegionBarrier(fn,cls,sf,childMap,checker,program):null})),
  sites:sites.sort((a,b)=>a.id-b.id),callbacks:callbackCalls,callbackEscapes,
  children,childUses,callChildren,callUses,loops:loopPlans,spreads:spreadPlans,...semanticPlans,sorts,publicMethods:[...methods],...(hierarchy?{hierarchy}:{})
 };
 return {hir,sf,source,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id))};
}

export function verifyOwnedHIR(hir){
 if(!hir||hir.version!==1||!ident(hir.className)||!Array.isArray(hir.fields)||!Array.isArray(hir.functions)||!Array.isArray(hir.sites)||!Array.isArray(hir.callbacks)||!Array.isArray(hir.callbackEscapes))fail('malformed HIR');
 if(!Array.isArray(hir.children)||!Array.isArray(hir.childUses)||!Array.isArray(hir.callChildren)||!Array.isArray(hir.callUses))fail('missing child owner graph');
 if(!hir.constructor||!Array.isArray(hir.constructor.params)||!Array.isArray(hir.constructor.assignments))fail('missing constructor proof');
 if(hir.hierarchy){const h=verifyClosedHierarchy(hir.hierarchy);if(h.derived.file!==fs.realpathSync(hir.source)||h.derived.className!==hir.className||h.derived.sourceSha256!==hir.sourceSha256||JSON.stringify(h.derived.methods)!==JSON.stringify(hir.publicMethods)||hir.constructor.params.length||hir.constructor.assignments.length)fail('invalid derived hierarchy HIR');}
 const ctorParams=new Map();for(const p of hir.constructor.params){if(!ident(p.name)||ctorParams.has(p.name)||!['number','boolean','string','callback'].includes(p.type)||typeof p.optional!=='boolean')fail('invalid constructor parameter');ctorParams.set(p.name,p);}
 const assigned=new Set();for(const a of hir.constructor.assignments){const f=hir.fields.find(f=>f.name===a.field),param=ctorParams.get(a.param);if(!ident(a.field)||!param||!f||assigned.has(a.field)||f.initializerKind!=='uninitialized'||f.type!==param.type)fail('invalid constructor assignment');assigned.add(a.field);}
 const childMap=new Map(),childUnits=new Set();
 for(const c of hir.children){
  if(!ident(c.field)||childMap.has(c.field)||!Number.isSafeInteger(c.site)||c.site<0||!Number.isSafeInteger(c.unit)||c.unit<1||childUnits.has(c.unit)||!ident(c.className)||!/^[a-f0-9]{64}$/.test(c.sourceSha256)||!Array.isArray(c.methods)||!c.methods.length)fail('invalid child owner');
  const names=new Set();
  for(const m of c.methods){if(!ident(m.name)||names.has(m.name)||!Number.isSafeInteger(m.arity)||m.arity<0||!Number.isSafeInteger(m.min)||m.min<0||m.min>m.arity||typeof m.reset!=='boolean')fail('invalid child signature');names.add(m.name);}
  if(c.graph){
   if(!Array.isArray(c.ctor)||c.ctor.filter(p=>p.kind==='callback').length!==1||c.methods.some(m=>m.reset!==(m.resetSlots!==null)||m.reset&&(!Array.isArray(m.resetSlots)||!m.resetSlots.length||m.resetSlots.some((x,i)=>!Number.isSafeInteger(x)||x<0||i>0&&x<=m.resetSlots[i-1])||m.arity!==0||m.projection!==null)||typeof m.accessor!=='boolean'||m.projection!==null&&!['grid_flatten','grid_last_optional','grid_size','grid_iterator','grid_for_each'].includes(m.projection)))fail('invalid graph child boundary');
   for(const p of c.ctor){
    if(p.kind==='callback'){
     if(!Array.isArray(p.steps)||p.steps.length<2||p.steps[0].kind!=='field'||p.steps[1].kind!=='index'||!hir.fields.some(f=>f.name===p.steps[0].name&&f.initializerKind==='array'&&f.type.startsWith('array<'))||p.steps.filter(s=>s.kind==='index').length!==1||p.steps.some(s=>s.kind!=='index'&&(s.kind!=='field'||!ident(s.name)))||!Array.isArray(p.fields)||!p.fields.length||p.fields.length>32||p.fields.some(f=>!ident(f.name)||!['num','bool','string'].includes(f.kind)))fail('invalid graph child read recipe');
    }else if(!['num','bool'].includes(p.kind)||(Object.hasOwn(p,'value')?typeof p.value!==(p.kind==='num'?'number':'boolean'):p.kind==='num'?!/^[a-f0-9]{16}$/.test(p.bits):typeof p.bits!=='boolean'))fail('invalid graph child scalar');
   }
  }
  childMap.set(c.field,c);childUnits.add(c.unit);
 }
 const childUseIds=new Set();
 for(const u of hir.childUses){
  const c=childMap.get(u.field),m=c?.methods.find(m=>m.name===u.method);
  if(!Number.isSafeInteger(u.site)||u.site<0||childUseIds.has(u.site)||!m||!Number.isSafeInteger(u.argc)||u.argc<m.min||u.argc>m.arity||!!u.accessor!==!!m.accessor||u.consume!==(m.projection==='grid_iterator'?'for_of':m.projection==='grid_for_each'?'visitor':undefined))fail('invalid child call proof');
  childUseIds.add(u.site);
 }
 const callChildMap=new Map();
 for(const c of hir.callChildren){
  if(!c||c.kind!=='owned-call-graph-inout'||!Number.isSafeInteger(c.unit)||c.unit<1||childUnits.has(c.unit)||callChildMap.has(c.unit)||!/^[a-f0-9]{64}$/.test(c.sourceSha256)||!/^[a-f0-9]{64}$/.test(c.hirDigest)||!Array.isArray(c.exports)||!c.exports.length)fail('invalid call child');
  const names=new Set();
  for(const e of c.exports){if(!ident(e.name)||names.has(e.name)||!Number.isSafeInteger(e.arity)||e.arity<0||!Number.isSafeInteger(e.min)||e.min<0||e.min>e.arity||typeof e.inout!=='boolean')fail('invalid call child export');names.add(e.name);}
  callChildMap.set(c.unit,c);childUnits.add(c.unit);
 }
 const callUseIds=new Set();
 for(const u of hir.callUses){
  const c=callChildMap.get(u.unit),e=c?.exports.find(e=>e.name===u.name);
  if(!c||!e||!Number.isSafeInteger(u.site)||u.site<0||callUseIds.has(u.site)||childUseIds.has(u.site)||!Number.isSafeInteger(u.argc)||u.argc<e.min||u.argc>e.arity)fail('invalid call child use');
  if(Object.hasOwn(u,'implicitDefaults')){
   if(!Array.isArray(u.implicitDefaults)||!u.implicitDefaults.length||new Set(u.implicitDefaults.map(p=>p.slot)).size!==u.implicitDefaults.length||u.implicitDefaults.some(p=>!Number.isSafeInteger(p.slot)||p.slot<e.min||p.slot>=u.argc))fail('invalid imported constant default slot');
  }
  callUseIds.add(u.site);
 }
 for(const c of hir.callChildren)if(!hir.callUses.some(u=>u.unit===c.unit))fail('unused call child');
 // Host capabilities are checked independently against the pinned source and
 // the exact initializer AST, not merely a forgeable capability label.
 if(!Array.isArray(hir.loops)||!Array.isArray(hir.spreads)||!Array.isArray(hir.generators)||!Array.isArray(hir.builtins)||!Array.isArray(hir.iterableCtors)||!Array.isArray(hir.sorts))fail('missing typed collection proof');
 if(hir.fields.some(f=>f.hostBoundary!==null)||hir.loops.some(l=>l.kind!=='graph')||hir.spreads.length||hir.generators.length||hir.builtins.length||hir.iterableCtors.length||hir.sorts.length||hir.callUses.some(u=>u.implicitDefaults?.length)||hir.functions.some(f=>f.regionBarrier!==undefined&&f.regionBarrier!==null)){
  const absolute=fs.realpathSync(hir.source),source=fs.readFileSync(absolute,'utf8');
  if(createHash('sha256').update(source).digest('hex')!==hir.sourceSha256)fail('host capability source identity');
  const program=ownedTypeProgram(ts,absolute);
  const sf=program.getSourceFile(absolute),checker=program.getTypeChecker();
  const cls=sf?.statements.find(st=>ts.isClassDeclaration(st)&&st.name?.text===hir.className);
  if(!cls)fail('typed collection source class');
  const nodes=new Map(),calls=new Map();
  function scan(n){if(ts.isForOfStatement(n)||ts.isSpreadElement(n)&&(ts.isArrayLiteralExpression(n.parent)||ts.isCallExpression(n.parent)&&n.parent.arguments.includes(n)))nodes.set(n.getStart(sf),n);if(ts.isCallExpression(n))calls.set(n.getStart(sf),n);ts.forEachChild(n,scan);}
  scan(sf);
  const selected=new Set(hir.functions.map(f=>f.name));
  const fns=[];
  for(const st of sf.statements)if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(ts.isIdentifier(d.name)&&selected.has(d.name.text)&&d.initializer&&ts.isArrowFunction(d.initializer))fns.push([d.name.text,d.initializer]);
  for(const m of cls.members)if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&selected.has(m.name.text)&&m.body)fns.push([m.name.text,m]);
  if(JSON.stringify(sortPlansFor(fns,sf,checker,program,hir.callUses,hir.callChildren))!==JSON.stringify(hir.sorts))fail('invalid sort source proof');
  const actualPlans=lexicalGeneratorPlans(cls,fns,sf,checker,program,n=>collectionKind(n,checker,program));
  for(const key of ['generators','builtins','iterableCtors'])if(JSON.stringify(actualPlans[key])!==JSON.stringify(hir[key]))fail('invalid lexical '+key+' proof');
  for(const u of hir.callUses.filter(x=>x.implicitDefaults?.length)){
   const call=calls.get(u.site);
   if(!call||call.arguments.length!==u.argc||u.implicitDefaults.some(p=>JSON.stringify(equivalentConstDefault(ts,checker,call,p.slot))!==JSON.stringify(p)))fail('invalid imported constant default source proof');
  }
  for(const l of [...hir.loops.filter(l=>l.kind!=='graph'),...hir.spreads]){
   const n=nodes.get(l.site);
   if(!n||hir.loops.includes(l)!==ts.isForOfStatement(n))fail('invalid typed collection source site');
   const {receiver,mode}=iterationReceiver(n.expression);
   if(receiver.getStart(sf)!==l.receiver||mode!==l.mode||(hir.generators.some(g=>g.site===receiver.getStart(sf)&&g.consume==='for_of_visitor')?'generator':collectionKind(receiver,checker,program))!==l.kind)fail('invalid typed collection cursor source proof');
   if(ts.isSpreadElement(n)){
    const context=ts.isArrayLiteralExpression(n.parent)?'array':ts.isCallExpression(n.parent)&&n.parent.arguments.includes(n)?'call':null;
    if(context!==l.context)fail('invalid typed spread source context');
   }
   if(ts.isForOfStatement(n)){
    const binder=ts.isVariableDeclarationList(n.initializer)&&n.initializer.declarations.length===1?n.initializer.declarations[0].name:null;
    if(!binder||!ts.isIdentifier(binder)&&!(l.kind==='map'&&l.mode==='direct'&&ts.isArrayBindingPattern(binder)))fail('invalid typed collection binder');
   }
  }
  for(const f of hir.functions.filter(f=>f.regionBarrier!==undefined&&f.regionBarrier!==null)){
   const member=cls.members.find(m=>ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.name.text===f.name);
   const actual=member&&collectRegionBarrier(member,cls,sf,childMap,checker,program);
   if(!actual||collectResetEffects(member,sf,childMap).length!==0||f.resets.length!==0||JSON.stringify(actual)!==JSON.stringify(f.regionBarrier)||f.returnCount!==0||
      cls.members.filter(ts.isPropertyDeclaration).length!==hir.fields.length||
      cls.members.filter(ts.isPropertyDeclaration).some(m=>!ts.isIdentifier(m.name)||!hir.fields.some(h=>h.name===m.name.text)))fail('invalid region barrier proof');
  }
  for(const f of hir.fields.filter(f=>f.hostBoundary!==null)){
   const member=cls?.members.find(m=>ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name)&&m.name.text===f.name);
   if(!member?.initializer||member.initializer.getStart(sf)!==f.site||hostIntrinsicKind(member.initializer,checker,program)!==f.hostBoundary||!['string','unknown'].includes(f.type)||f.scalarInit!==null||f.resetKind!=='scalar_init')fail('invalid host capability proof');
  }
 }
 const fnNames=new Set(hir.functions.map(f=>f.name));if(fnNames.size!==hir.functions.length)fail('duplicate function');
 const siteIds=new Set(),siteRegions=new Map();
 for(const s of hir.sites){
  const siteKey=s.id+':'+s.kind;
  if(!Number.isSafeInteger(s.id)||s.id<0||siteIds.has(siteKey)||!allocKinds.has(s.kind)||!['scratch','persistent'].includes(s.region)||typeof s.owner!=='string')fail('invalid allocation site');
  if(siteRegions.has(s.id)&&siteRegions.get(s.id)!==s.region)fail('inconsistent allocation site region');
  siteRegions.set(s.id,s.region);siteIds.add(siteKey);
 }
 for(const f of hir.fields){
  if(!ident(f.name)||!validType(f.type)||!Number.isSafeInteger(f.site)||!(f.hostBoundary===null||f.hostBoundary==='uuid-or-time-random')||(f.initializerKind==='host_intrinsic')!==(f.hostBoundary!==null))fail('invalid field');
  if(f.initializerKind==='child'){
   const c=childMap.get(f.name);if(!c||f.type!=='owner:'+c.className||f.site!==c.site||f.resetKind!=='child_reset')fail('child field binding');
  }else if(childMap.has(f.name)||f.type.startsWith('owner:'))fail('child field mismatch');
  if(allocKinds.has(f.initializerKind)){
   const s=hir.sites.find(x=>x.id===f.site&&x.kind===f.initializerKind);if(!s||s.region!=='persistent')fail('owned field initializer must be persistent');
   if((['array','array_from'].includes(f.initializerKind)&&!f.type.startsWith('array<'))||(f.initializerKind==='map'&&!f.type.startsWith('map<'))||(f.initializerKind==='set'&&!f.type.startsWith('set<'))||(f.initializerKind==='u32'&&f.type!=='u32'))fail('field type/initializer mismatch');
  }
 }
 if(!Array.isArray(hir.loops))fail('missing typed collection loops');
 const loopIds=new Set(),loopModes=collectionModes;
 for(const l of hir.loops){
  if(!fnNames.has(l.owner)||!Number.isSafeInteger(l.site)||l.site<0||loopIds.has(l.site)||!Number.isSafeInteger(l.receiver)||l.receiver<=l.site||l.receiverKind!==l.kind||!Object.hasOwn(loopModes,l.kind)||!loopModes[l.kind].includes(l.mode)||l.scope!=='lexical'||l.cursor!==(l.kind==='graph'?'stable_child':l.kind==='generator'?'lexical_generator':'monotonic')||l.kind==='graph'&&!hir.childUses.some(u=>u.site===l.receiver&&u.consume==='for_of'))fail('invalid typed collection cursor');
  loopIds.add(l.site);
 }
 const spreadIds=new Set();
 for(const sp of hir.spreads){
  if(!fnNames.has(sp.owner)&&!hir.fields.some(f=>sp.owner==='<field:'+f.name+'>')||!Number.isSafeInteger(sp.site)||sp.site<0||spreadIds.has(sp.site)||!Number.isSafeInteger(sp.receiver)||sp.receiver<=sp.site||!['array','map','set'].includes(sp.kind)||!collectionModes[sp.kind].includes(sp.mode)||!['array','call'].includes(sp.context))fail('invalid typed spread proof');
  spreadIds.add(sp.site);
 }
 if(hir.children.some(c=>!hir.fields.some(f=>f.name===c.field&&f.initializerKind==='child')))fail('unbound child owner');
 const callbackParams=new Set();
 for(const f of hir.functions){
  if(!ident(f.name)||!Array.isArray(f.params)||!Number.isSafeInteger(f.returnCount)||f.returnCount<0||!Array.isArray(f.resets))fail('invalid function');
  for(const p of f.params){if(!ident(p.name)||!validType(p.type)||typeof p.optional!=='boolean')fail('invalid parameter');if(p.type==='callback')callbackParams.add(f.name+':'+p.name);}
  for(const e of f.resets)if(!e||!ident(e.field)||!['truncate','rows_truncate','clear','fill_zero','scalar_init','child_reset'].includes(e.kind))fail('invalid reset effect');
 }
 for(const c of hir.callbacks)if(!fnNames.has(c.owner)||!callbackParams.has(c.owner+':'+c.param)||c.sync!==true||!Number.isSafeInteger(c.at))fail('invalid callback effect');
 if(hir.callbackEscapes.length)fail('callback escape forbidden');
 // Host callback handles are stack-only by construction: HIR records synchronous
 // call effects and rejects every tainted persistent/return escape.
 if(hir.sites.some(s=>/callback/i.test(s.kind)))fail('callback storage forbidden');
 if(!Array.isArray(hir.publicMethods)||hir.publicMethods.some(x=>!ident(x)||!fnNames.has(x)))fail('invalid public methods');
 const resetMethods=new Set();
 for(const f of hir.functions){
  const ok=f.returnCount===0&&f.resets.length===hir.fields.length&&new Set(f.resets.map(e=>e.field)).size===hir.fields.length&&hir.fields.every(field=>f.resets.some(e=>e.field===field.name&&e.kind===field.resetKind&&(field.resetKind!=='scalar_init'||e.value===field.scalarInit)&&(field.resetKind!=='child_reset'||childMap.get(field.name)?.methods.some(m=>m.name===e.method&&m.reset&&m.arity===0))));
  if(ok||f.regionBarrier!==undefined&&f.regionBarrier!==null)resetMethods.add(f.name);
 }
 const digest=createHash('sha256').update(JSON.stringify(hir)).digest('hex');
 return {digest,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id)),callbacks:hir.callbacks.length,resetMethods,loops:new Map(hir.loops.map(l=>[l.site,l])),spreads:new Map(hir.spreads.map(l=>[l.site,l])),generators:new Map(hir.generators.map(g=>[g.site,g])),builtins:new Map(hir.builtins.map(b=>[b.site,b])),iterableCtors:new Map(hir.iterableCtors.map(c=>[c.site,c])),sorts:new Map(hir.sorts.map(p=>[p.site,p])),children:childMap,childUses:new Map(hir.childUses.map(u=>[u.site,u])),callChildren:callChildMap,callUses:new Map(hir.callUses.map(u=>[u.site,u]))};
}
