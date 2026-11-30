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
function fieldTypeKind(type,init){const declared=typeNodeKind(type);return declared==='unknown'?exprTypeKind(init):declared;}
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
export function lowerOwnedHIR(file,{className,methods,children=[],childUses=[]}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length)fail('invalid selection');
 const source=fs.readFileSync(file,'utf8');
 const absolute=path.resolve(file);
 const program=ts.createProgram([absolute],{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,noResolve:true,noEmit:true,skipLibCheck:true,strictNullChecks:true});
 const sf=program.getSourceFile(absolute),checker=program.getTypeChecker();
 if(!sf||sf.text!==source)fail('source identity');
 const loopPlans=[];
 function collectionKind(node){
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

 const childMap=new Map(children.map(c=>[c.field,c])),childUseMap=new Map(childUses.map(u=>[u.site,u]));
 const allFns=[...helpers,...methodMap];
 for(const [name,fn] of allFns){
  params.set(name,fn.parameters.map(p=>({name:ts.isIdentifier(p.name)?p.name.text:'?',type:typeNodeKind(p.type),optional:Boolean(p.initializer||p.questionToken)})));
  const rs=[];returns.set(name,rs);
  function walk(n){
   const ak=allocationKind(n);if(ak)sites.push({id:n.getStart(sf),kind:ak,owner:name,region:'scratch'});
   if(ts.isForOfStatement(n)){
    let receiver=n.expression,mode='direct';
    if(ts.isCallExpression(receiver)&&ts.isPropertyAccessExpression(receiver.expression)&&['keys','values'].includes(receiver.expression.name.text)&&receiver.arguments.length===0){mode=receiver.expression.name.text;receiver=receiver.expression.expression;}
    const use=childUseMap.get(receiver.getStart(sf)),child=childMap.get(use?.field),method=child?.methods.find(m=>m.name===use.method);
    const graphCursor=method?.projection==='grid_iterator'&&use.consume==='for_of';
    const kind=graphCursor?'graph':collectionKind(receiver);
    if(n.awaitModifier||!kind)fail('unsupported typed collection iteration at '+n.getStart(sf));
    loopPlans.push({owner:name,site:n.getStart(sf),receiver:receiver.getStart(sf),kind,mode,scope:'lexical',cursor:graphCursor?'stable_child':'monotonic'});
   }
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
  fields:fieldInitializers.map(([name,init,type])=>childMap.has(name)?{name,type:'owner:'+childMap.get(name).className,initializerKind:'child',site:init.getStart(sf),resetKind:'child_reset',scalarInit:null}:({name,type,initializerKind:allocationKind(init)??'scalar',site:init.getStart(sf),resetKind:(allocationKind(init)==='array_from'?'rows_truncate':allocationKind(init)==='array'?'truncate':['map','set'].includes(allocationKind(init))?'clear':allocationKind(init)==='u32'?'fill_zero':'scalar_init'),scalarInit:(allocationKind(init)?null:init.getText(sf))})),
  functions:allFns.map(([name,fn])=>({name,params:params.get(name),returnCount:(returns.get(name)??[]).length,resets:collectResetEffects(fn,sf,childMap)})),
  sites:sites.sort((a,b)=>a.id-b.id),callbacks:callbackCalls,callbackEscapes,
  children,childUses,loops:loopPlans,publicMethods:[...methods]
 };
 return {hir,sf,source,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id))};
}

export function verifyOwnedHIR(hir){
 if(!hir||hir.version!==1||!ident(hir.className)||!Array.isArray(hir.fields)||!Array.isArray(hir.functions)||!Array.isArray(hir.sites)||!Array.isArray(hir.callbacks)||!Array.isArray(hir.callbackEscapes))fail('malformed HIR');
 if(!Array.isArray(hir.children)||!Array.isArray(hir.childUses))fail('missing child owner graph');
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
 const fnNames=new Set(hir.functions.map(f=>f.name));if(fnNames.size!==hir.functions.length)fail('duplicate function');
 const siteIds=new Set();
 for(const s of hir.sites){
  if(!Number.isSafeInteger(s.id)||s.id<0||siteIds.has(s.id)||!allocKinds.has(s.kind)||!['scratch','persistent'].includes(s.region)||typeof s.owner!=='string')fail('invalid allocation site');
  siteIds.add(s.id);
 }
 for(const f of hir.fields){
  if(!ident(f.name)||!validType(f.type)||!Number.isSafeInteger(f.site))fail('invalid field');
  if(f.initializerKind==='child'){
   const c=childMap.get(f.name);if(!c||f.type!=='owner:'+c.className||f.site!==c.site||f.resetKind!=='child_reset')fail('child field binding');
  }else if(childMap.has(f.name)||f.type.startsWith('owner:'))fail('child field mismatch');
  if(allocKinds.has(f.initializerKind)){
   const s=hir.sites.find(x=>x.id===f.site);if(!s||s.region!=='persistent')fail('owned field initializer must be persistent');
   if((['array','array_from'].includes(f.initializerKind)&&!f.type.startsWith('array<'))||(f.initializerKind==='map'&&!f.type.startsWith('map<'))||(f.initializerKind==='set'&&!f.type.startsWith('set<'))||(f.initializerKind==='u32'&&f.type!=='u32'))fail('field type/initializer mismatch');
  }
 }
 if(!Array.isArray(hir.loops))fail('missing typed collection loops');
 const loopIds=new Set(),loopModes={array:['direct'],map:['keys','values'],set:['direct','keys','values'],graph:['direct']};
 for(const l of hir.loops){
  if(!fnNames.has(l.owner)||!Number.isSafeInteger(l.site)||l.site<0||loopIds.has(l.site)||!Number.isSafeInteger(l.receiver)||l.receiver<=l.site||!Object.hasOwn(loopModes,l.kind)||!loopModes[l.kind].includes(l.mode)||l.scope!=='lexical'||l.cursor!==(l.kind==='graph'?'stable_child':'monotonic')||l.kind==='graph'&&!hir.childUses.some(u=>u.site===l.receiver&&u.consume==='for_of'))fail('invalid typed collection cursor');
  loopIds.add(l.site);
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
  if(ok)resetMethods.add(f.name);
 }
 const digest=createHash('sha256').update(JSON.stringify(hir)).digest('hex');
 return {digest,persistentSites:new Set(hir.sites.filter(s=>s.region==='persistent').map(s=>s.id)),callbacks:hir.callbacks.length,resetMethods,loops:new Map(hir.loops.map(l=>[l.site,l])),children:childMap,childUses:new Map(hir.childUses.map(u=>[u.site,u]))};
}
