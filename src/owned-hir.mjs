import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {createHash} from 'node:crypto';

const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const fail=m=>{throw Error('AXS-OWNED-HIR '+m);};
const allocKinds=new Set(['array','object','map','set','u32','array_from','filter','map_array','flatmap']);

function typeNodeKind(n){
 if(!n)return 'unknown';
 if(n.kind===ts.SyntaxKind.NumberKeyword)return 'number';
 if(n.kind===ts.SyntaxKind.StringKeyword)return 'string';
 if(n.kind===ts.SyntaxKind.BooleanKeyword)return 'boolean';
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
function fieldTypeKind(type,init){const declared=typeNodeKind(type);return declared==='unknown'?exprTypeKind(init):declared;}
function splitTop(s){
 let depth=0;
 for(let i=0;i<s.length;i++){const c=s[i];if(c==='<')depth++;else if(c==='>')depth--;else if(c===','&&depth===0)return [s.slice(0,i),s.slice(i+1)];}
 return null;
}
function validType(t){
 if(['number','string','boolean','callback','u32','any','unknown'].includes(t))return true;
 if(t.startsWith('record:'))return ident(t.slice(7));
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


// Reset reclamation is allowed only for a complete, unconditional sequence.
// No nested branch, return, arbitrary expression, or post-reset mutation.
function collectResetEffects(fn,sf){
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
export function lowerOwnedHIR(file,{className,methods}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length)fail('invalid selection');
 const source=fs.readFileSync(file,'utf8');
 const sf=ts.createSourceFile(path.resolve(file),source,ts.ScriptTarget.ESNext,true,ts.ScriptKind.TS);
 let cls=null;const helpers=new Map(),methodMap=new Map(),sites=[],vars=new Map(),returns=new Map(),params=new Map(),fieldInitializers=[];
 for(const st of sf.statements){
  if(ts.isVariableStatement(st))for(const d of st.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.initializer&&ts.isArrowFunction(d.initializer))helpers.set(d.name.text,d.initializer);
  if(ts.isClassDeclaration(st)&&st.name?.text===className)cls=st;
 }
 if(!cls)fail('class not found');
 for(const m of cls.members){
  if(ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name)&&m.initializer)fieldInitializers.push([m.name.text,m.initializer,fieldTypeKind(m.type,m.initializer)]);
  if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.body)methodMap.set(m.name.text,m);
 }
 for(const name of methods)if(!methodMap.has(name))fail('missing method '+name);

 const allFns=[...helpers,...methodMap];
 for(const [name,fn] of allFns){
  params.set(name,fn.parameters.map(p=>({name:ts.isIdentifier(p.name)?p.name.text:'?',type:typeNodeKind(p.type)})));
  const rs=[];returns.set(name,rs);
  function walk(n){
   const ak=allocationKind(n);if(ak)sites.push({id:n.getStart(sf),kind:ak,owner:name,region:'scratch'});
   if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer)vars.set(name+':'+n.name.text,n.initializer);
   if(ts.isReturnStatement(n))rs.push(n.expression??null);
   ts.forEachChild(n,walk);
  } walk(fn.body);
 }
 for(const [name,init] of fieldInitializers){
  function scanField(n){const ak=allocationKind(n);if(ak)sites.push({id:n.getStart(sf),kind:ak,owner:'<field:'+name+'>',region:'persistent'});ts.forEachChild(n,scanField);}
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
  fields:fieldInitializers.map(([name,init,type])=>({name,type,initializerKind:allocationKind(init)??'scalar',site:init.getStart(sf),resetKind:(allocationKind(init)==='array_from'?'rows_truncate':allocationKind(init)==='array'?'truncate':allocationKind(init)==='map'?'clear':allocationKind(init)==='u32'?'fill_zero':'scalar_init'),scalarInit:(allocationKind(init)?null:init.getText(sf))})),
  functions:allFns.map(([name,fn])=>({name,params:params.get(name),returnCount:(returns.get(name)??[]).length,resets:collectResetEffects(fn,sf)})),
  sites:sites.sort((a,b)=>a.id-b.id),callbacks:callbackCalls,callbackEscapes,
  publicMethods:[...methods]
 };
 return {hir,sf,source,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id))};
}

export function verifyOwnedHIR(hir){
 if(!hir||hir.version!==1||!ident(hir.className)||!Array.isArray(hir.fields)||!Array.isArray(hir.functions)||!Array.isArray(hir.sites)||!Array.isArray(hir.callbacks)||!Array.isArray(hir.callbackEscapes))fail('malformed HIR');
 const fnNames=new Set(hir.functions.map(f=>f.name));if(fnNames.size!==hir.functions.length)fail('duplicate function');
 const siteIds=new Set();
 for(const s of hir.sites){
  if(!Number.isSafeInteger(s.id)||s.id<0||siteIds.has(s.id)||!allocKinds.has(s.kind)||!['scratch','persistent'].includes(s.region)||typeof s.owner!=='string')fail('invalid allocation site');
  siteIds.add(s.id);
 }
 for(const f of hir.fields){
  if(!ident(f.name)||!validType(f.type)||!Number.isSafeInteger(f.site))fail('invalid field');
  if(allocKinds.has(f.initializerKind)){
   const s=hir.sites.find(x=>x.id===f.site);if(!s||s.region!=='persistent')fail('owned field initializer must be persistent');
   if((['array','array_from'].includes(f.initializerKind)&&!f.type.startsWith('array<'))||(f.initializerKind==='map'&&!f.type.startsWith('map<'))||(f.initializerKind==='set'&&!f.type.startsWith('set<'))||(f.initializerKind==='u32'&&f.type!=='u32'))fail('field type/initializer mismatch');
  }
 }
 const callbackParams=new Set();
 for(const f of hir.functions){
  if(!ident(f.name)||!Array.isArray(f.params)||!Number.isSafeInteger(f.returnCount)||f.returnCount<0||!Array.isArray(f.resets))fail('invalid function');
  for(const p of f.params){if(!ident(p.name)||!validType(p.type))fail('invalid parameter');if(p.type==='callback')callbackParams.add(f.name+':'+p.name);}
  for(const e of f.resets)if(!e||!ident(e.field)||!['truncate','rows_truncate','clear','fill_zero','scalar_init'].includes(e.kind))fail('invalid reset effect');
 }
 for(const c of hir.callbacks)if(!fnNames.has(c.owner)||!callbackParams.has(c.owner+':'+c.param)||c.sync!==true||!Number.isSafeInteger(c.at))fail('invalid callback effect');
 if(hir.callbackEscapes.length)fail('callback escape forbidden');
 // Host callback handles are stack-only by construction: HIR records synchronous
 // call effects and rejects every tainted persistent/return escape.
 if(hir.sites.some(s=>/callback/i.test(s.kind)))fail('callback storage forbidden');
 if(!Array.isArray(hir.publicMethods)||hir.publicMethods.some(x=>!ident(x)||!fnNames.has(x)))fail('invalid public methods');
 const resetMethods=new Set();
 for(const f of hir.functions){
  const ok=f.returnCount===0&&f.resets.length===hir.fields.length&&new Set(f.resets.map(e=>e.field)).size===hir.fields.length&&hir.fields.every(field=>f.resets.some(e=>e.field===field.name&&e.kind===field.resetKind&&(field.resetKind!=='scalar_init'||e.value===field.scalarInit)));
  if(ok)resetMethods.add(f.name);
 }
 const digest=createHash('sha256').update(JSON.stringify(hir)).digest('hex');
 return {digest,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id)),callbacks:hir.callbacks.length,resetMethods};
}
