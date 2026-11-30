// Immutable call-region graph HIR. Only direct checked calls, scalar return
// values and borrowed graph reads; no allocation, mutation, closure or escape.
const fail=m=>{throw Error('AXS read-only graph: '+m);};
const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const reserved=new Set(['__proto__','constructor','prototype','toString','toLocaleString','valueOf','hasOwnProperty','isPrototypeOf','propertyIsEnumerable','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__']);
const field=s=>typeof s==='string'&&s.length<=1024&&!reserved.has(s);
const scalar=k=>k==='num'||k==='bool';
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=x=>Number.isSafeInteger(x)&&x>=0&&x<=0x7fffffff;
const binary=new Set(['===','!==','<','<=','>','>=','+','-','*','/','&&','||','??']);
const numeric=new Set(['<','<=','>','>=','+','-','*','/']);
const kind=(ts,t)=>t.flags&ts.TypeFlags.NumberLike||t.isUnion()&&t.types.length&&t.types.every(x=>x.flags&ts.TypeFlags.NumberLike)?'num':t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)?'bool':null;
export function lowerReadOnlyGraph({ts,checker,rows,funcs,resolve,constants,staticValues,builtin,utf8Comparators=new Set(),fail:bad,owned=false,inout=false}){
 const functions=[];let seq=0;
 const numericSequence=x=>{const t=checker.getTypeAtLocation(x);if(checker.isTupleType(t))return checker.getTypeArguments(t).every(e=>!!(e.flags&ts.TypeFlags.NumberLike));if(checker.isArrayType(t)){const e=checker.getTypeArguments(t)[0];return !!e&&!!(e.flags&ts.TypeFlags.NumberLike);}return false;};
 const rowByName=new Map(rows.map(row=>[row.functionName,row]));
 const numericArrayParameter=p=>{
  if(!p.dotDotDotToken||!ts.isIdentifier(p.name))return false;
  const t=checker.getTypeAtLocation(p.name);
  if(!checker.isArrayType(t))return false;
  const e=checker.getTypeArguments(t)[0];
  return !!e&&!!(e.flags&ts.TypeFlags.NumberLike);
 };
 for(const row of rows){
  const {n,functionName,exported}=row;
  if(n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind)))bad(n,'read-only graph requires synchronous monomorphic code');
  const ret=kind(ts,checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(n)))||(owned?'value':null);
  if(!ret)bad(n,'read-only graph result must be scalar');
  let locals=new Map();const closures=new Map(),activeClosures=new Set(),hostClosures=new Map();
  const builtinMethod=x=>{const d=checker.getResolvedSignature(x)?.declaration;return !!d&&d.getSourceFile().hasNoDefaultLib===true;};
  function declare(p,mutable){
   if(!ts.isIdentifier(p.name)||p.dotDotDotToken||p.questionToken||p.modifiers?.length)bad(p,'read-only graph requires fixed lexical bindings');
   const s=resolve(p.name);if(!s||locals.has(s))bad(p,'duplicate lexical binding');
   const i=seq++;locals.set(s,{id:i,mutable});return i;
  }
  const paramPrelude=[];
  const params=n.parameters.map((p,slot)=>{
   if(p.initializer&&!owned)bad(p,'read-only graph default parameter unsupported');
   if(p.dotDotDotToken){
    if(slot!==n.parameters.length-1||p.initializer||p.questionToken||p.modifiers?.length||!numericArrayParameter(p))bad(p,'owned call graph rest parameter requires final number[]');
    const sym=resolve(p.name);if(!sym||locals.has(sym))bad(p,'duplicate rest binding');
    const i=seq++;locals.set(sym,{id:i,mutable:true});return i;
   }
   if(ts.isObjectBindingPattern(p.name)){
    if(p.initializer||p.questionToken||p.modifiers?.length)bad(p,'object parameter binding must be required and plain');
    const root=seq++;
    for(const e of p.name.elements){
     if(e.dotDotDotToken||e.initializer||!ts.isIdentifier(e.name)||e.propertyName&&!ts.isIdentifier(e.propertyName)&&!ts.isStringLiteral(e.propertyName))bad(e,'object parameter binding requires fixed identifier fields');
     const id=declare(e,true),key=e.propertyName?e.propertyName.text:e.name.text;
     paramPrelude.push({op:'let',id,mutable:true,value:{op:'get',object:{op:'var',id:root},field:key,optional:false}});
    }
    return root;
   }
   const i=declare(p,true);
   if(owned&&p.initializer&&ts.isArrowFunction(p.initializer)){
    const s=resolve(p.name),sig=checker.getSignaturesOfType(checker.getTypeAtLocation(p.name),ts.SignatureKind.Call);
    if(sig.length!==1||sig[0].parameters.length>4||sig[0].parameters.some(v=>kind(ts,checker.getTypeOfSymbolAtLocation(v,p))!=='num'))bad(p,'host closure requires fixed numeric arguments');
    const t=checker.getReturnTypeOfSignature(sig[0]),props=checker.getPropertiesOfType(t);
    if(!(t.flags&ts.TypeFlags.Object)||!props.length||props.length>16||props.some(v=>!field(v.getName())||kind(ts,checker.getTypeOfSymbolAtLocation(v,p))!=='num'))bad(p,'host closure requires fixed numeric record result');
    const schema={arity:sig[0].parameters.length,fields:props.map(v=>v.getName())};
    closures.set(s,p.initializer);hostClosures.set(s,{id:i,slot,schema});locals.delete(s);
   }
   return i;
  });
  function inlineClosure(c,args){
   if(activeClosures.has(c)||c.modifiers?.length||c.typeParameters?.length||c.parameters.length!==args.length||c.parameters.some(p=>p.initializer||p.questionToken||p.dotDotDotToken||p.modifiers?.length))bad(c,'nonrecursive synchronous fixed closure required');
   const saved=locals;locals=new Map(locals);activeClosures.add(c);
   try{
    const params=c.parameters.map(p=>{locals.delete(resolve(p.name));return declare(p,true);});
    const body=ts.isBlock(c.body)?c.body.statements.flatMap(stmts):[{op:'return',value:expr(c.body)}];
    return {op:'inline',params,args,body};
   }finally{locals=saved;activeClosures.delete(c);}
  }
  function expr(x){
   if(ts.isParenthesizedExpression(x)||ts.isAsExpression(x)||ts.isTypeAssertionExpression(x)||ts.isNonNullExpression(x)||ts.isSatisfiesExpression(x))return expr(x.expression);
   if(ts.isNumericLiteral(x)){const v=Number(x.text.replaceAll('_',''));if(!Number.isFinite(v))bad(x,'numeric literal out of range');const b=Buffer.alloc(8);b.writeDoubleBE(v);return {op:'num',bits:b.toString('hex')};}
   if(ts.isStringLiteral(x)||ts.isNoSubstitutionTemplateLiteral(x))return {op:'str',value:x.text};
   if(owned&&ts.isTemplateExpression(x)){
    const spans=x.templateSpans.map(span=>{
     const t=checker.getTypeAtLocation(span.expression);
     const mode=t.flags&ts.TypeFlags.StringLike||t.isUnion()&&t.types.length&&t.types.every(q=>q.flags&ts.TypeFlags.StringLike)?'string':
      kind(ts,t)==='num'?'safe_int':null;
     if(!mode)bad(span.expression,'template interpolation requires string or numeric value');
     return {mode,value:expr(span.expression),tail:span.literal.text};
    });
    return {op:'template',head:x.head.text,spans};
   }
   if(x.kind===ts.SyntaxKind.TrueKeyword||x.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:x.kind===ts.SyntaxKind.TrueKeyword};
   if(x.kind===ts.SyntaxKind.NullKeyword)return {op:'null'};
   if(ts.isIdentifier(x)){
    const s=resolve(x),l=locals.get(s);if(closures.has(s))bad(x,'closure value cannot escape');if(l)return {op:'var',id:l.id};
    const c=constants.get(s);if(c)return structuredClone(c);
    const v=staticValues.get(s);if(v?.kind==='string')return {op:'str',value:v.value};if(v?.kind==='null')return {op:'null'};
    if(x.text==='undefined'&&checker.getTypeAtLocation(x).flags===ts.TypeFlags.Undefined&&(!s?.declarations?.length||builtin(x)))return {op:'undef'};
    bad(x,'read-only graph unbound or mutable module value');
   }
   if(owned&&ts.isArrayLiteralExpression(x)){
    if(x.elements.some(ts.isOmittedExpression))bad(x,'dense array literal required');
    if(x.elements.some(ts.isSpreadElement)){
     if(x.elements.length===1&&ts.isSpreadElement(x.elements[0])&&numericSequence(x.elements[0].expression))return {op:'array_copy',value:expr(x.elements[0].expression)};
     bad(x,'array spread requires one proven numeric sequence');
    }
    return {op:'array',items:x.elements.map(expr)};
   }
   if(owned&&ts.isObjectLiteralExpression(x)){
    return {op:'record',fields:x.properties.map(p=>{
     if(ts.isSpreadAssignment(p))return {spread:expr(p.expression)};
     if(ts.isPropertyAssignment(p)&&(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name))&&field(p.name.text))return {key:p.name.text,value:expr(p.initializer)};
     if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer&&field(p.name.text)){
      const l=locals.get(checker.getShorthandAssignmentValueSymbol(p));if(!l)bad(p,'unbound shorthand');return {key:p.name.text,value:{op:'var',id:l.id}};
     }
     bad(p,'own data fields required');
    })};
   }
   if(owned&&ts.isNewExpression(x)&&ts.isIdentifier(x.expression)&&builtin(x.expression)&&['Map','Set'].includes(x.expression.text)&&(!x.arguments||x.arguments.length<=1)){
    return {op:x.expression.text==='Map'?'new_map':'new_set',items:x.arguments?.map(expr)??[]};
   }
   if(ts.isPropertyAccessExpression(x)){
    if(!field(x.name.text)||ts.isOptionalChain(x)&&!x.questionDotToken)bad(x,'unsupported property or multi-segment optional chain');
    return {op:'get',object:expr(x.expression),field:x.name.text,optional:!!x.questionDotToken};
   }
   if(ts.isElementAccessExpression(x)){
    if(x.questionDotToken||ts.isOptionalChain(x)||!kind(ts,checker.getTypeAtLocation(x.argumentExpression))||kind(ts,checker.getTypeAtLocation(x.argumentExpression))!=='num')bad(x,'read-only graph requires numeric index');
    return {op:'index',object:expr(x.expression),index:expr(x.argumentExpression)};
   }
   if(ts.isPrefixUnaryExpression(x)&&[ts.SyntaxKind.ExclamationToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.PlusToken].includes(x.operator)){
    const operator=ts.tokenToString(x.operator);if(operator!=='!'&&kind(ts,checker.getTypeAtLocation(x.operand))!=='num')bad(x,'numeric unary operand required');
    return {op:'unary',operator,value:expr(x.operand)};
   }
   if(ts.isBinaryExpression(x)){
    const operator=x.operatorToken.getText();if(owned&&operator==='**'&&ts.isNumericLiteral(x.right)&&Number(x.right.text)===2&&kind(ts,checker.getTypeAtLocation(x.left))==='num')return {op:'square',value:expr(x.left)};if(!binary.has(operator))bad(x,'unsupported read-only binary operation '+operator);
    if(numeric.has(operator)&&[x.left,x.right].some(y=>kind(ts,checker.getTypeAtLocation(y))!=='num'))bad(x,'numeric operands required');
    return {op:'bin',operator,left:expr(x.left),right:expr(x.right)};
   }
   if(ts.isConditionalExpression(x))return {op:'select',condition:expr(x.condition),yes:expr(x.whenTrue),no:expr(x.whenFalse)};
   if(owned&&ts.isCallExpression(x)&&!x.questionDotToken&&!x.typeArguments){
    const callee=x.expression;
    if(ts.isIdentifier(callee)&&closures.has(resolve(callee))&&!x.arguments.some(ts.isSpreadElement)){
     const sym=resolve(callee),inline=inlineClosure(closures.get(sym),x.arguments.map(expr)),host=hostClosures.get(sym);
     return host?{...inline,op:'host_inline',id:host.id,slot:host.slot}:inline;
    }
    if(ts.isIdentifier(callee)&&builtin(callee)&&callee.text==='structuredClone'&&x.arguments.length===1&&!ts.isSpreadElement(x.arguments[0]))return {op:'clone',value:expr(x.arguments[0])};
    if(ts.isPropertyAccessExpression(callee)&&!callee.questionDotToken){
     const receiver=callee.expression,key=callee.name.text;
     if(ts.isIdentifier(receiver)&&receiver.text==='Math'&&builtin(receiver)&&builtin(callee.name)){
      if(['min','max'].includes(key)&&x.arguments.length===1&&ts.isSpreadElement(x.arguments[0]))return {op:'minmax',mode:key,value:expr(x.arguments[0].expression)};
      if(['min','max','trunc','round','floor','ceil','abs','sqrt','hypot'].includes(key)&&!x.arguments.some(ts.isSpreadElement)&&x.arguments.length===(['min','max','hypot'].includes(key)?2:1))return {op:'math',mode:key,args:x.arguments.map(y=>expr(y))};
     }
     if(builtinMethod(x)&&['get','has'].includes(key)&&x.arguments.length===1&&!ts.isSpreadElement(x.arguments[0]))return {op:'lookup',mode:key,object:expr(receiver),key:expr(x.arguments[0])};
     if(builtinMethod(x)&&['map','filter','sort'].includes(key)&&x.arguments.length===1&&ts.isArrowFunction(x.arguments[0])){
      const cb=x.arguments[0];if(cb.modifiers?.length||cb.parameters.length!==(key==='sort'?2:1)||cb.parameters.some(p=>p.initializer))bad(cb,'one nonescaping synchronous callback parameter required');
      const array=expr(receiver),param=declare(cb.parameters[0],true);
      if(key==='sort'){
       if(ts.isBlock(cb.body))bad(cb,'sort comparator requires a pure scalar expression');
       const right=declare(cb.parameters[1],true);return {op:'sort_array',array,left:param,right,value:expr(cb.body)};
      }
      const body=ts.isBlock(cb.body)?cb.body.statements.flatMap(stmts):[{op:'return',value:expr(cb.body)}];
      return {op:key==='map'?'map_array':'filter_array',array,param,body};
     }
    }
   }
   if(ts.isCallExpression(x)&&ts.isIdentifier(x.expression)&&!x.questionDotToken&&!x.typeArguments){
    const name=funcs.get(resolve(x.expression));if(!name)bad(x,'unverified call target');
    const target=rowByName.get(name),ps=target?.n.parameters??[],rest=ps.length&&ps.at(-1).dotDotDotToken?ps.at(-1):null;
    if(rest){
     if(!numericArrayParameter(rest)||x.arguments.some(ts.isSpreadElement)||x.arguments.length<ps.length-1)bad(x,'invalid internal numeric rest call');
     const fixed=x.arguments.slice(0,ps.length-1).map(expr),tail=x.arguments.slice(ps.length-1).map(expr);
     return {op:'call',name,args:[...fixed,{op:'array',items:tail}]};
    }
    if(x.arguments.some(ts.isSpreadElement))bad(x,'spread call requires a verified rest target');
    return {op:'call',name,args:x.arguments.map(expr)};
   }
   bad(x,'unsupported read-only graph expression '+ts.SyntaxKind[x.kind]);
  }
  function defaultExpr(x){
   if(ts.isIdentifier(x)){
    const s=resolve(x),v=staticValues.get(s),d=s?.valueDeclaration;
    if(owned&&v?.kind==='aggregate'&&d&&ts.isVariableDeclaration(d)&&ts.isIdentifier(d.name)&&(d.parent.flags&ts.NodeFlags.Const)&&d.initializer){
     let e=d.initializer;while(ts.isParenthesizedExpression(e)||ts.isAsExpression(e)||ts.isSatisfiesExpression(e)||ts.isTypeAssertionExpression(e))e=e.expression;
     const t=checker.getTypeAtLocation(d.name);
     if(checker.isTupleType(t)&&t.target?.readonly===true&&checker.getTypeArguments(t).every(q=>!!(q.flags&ts.TypeFlags.NumberLike))&&ts.isArrayLiteralExpression(e)&&e.elements.length<=4096&&!e.elements.some(q=>ts.isOmittedExpression(q)||ts.isSpreadElement(q)))return {op:'array',items:e.elements.map(expr)};
    }
   }
   return expr(x);
  }
  function declarations(list){
   if(!(list.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))bad(list,'read-only graph requires let/const');
   return list.declarations.map(d=>{if(!d.initializer)bad(d,'initializer required');if(owned&&ts.isArrowFunction(d.initializer)&&list.flags&ts.NodeFlags.Const){if(!ts.isIdentifier(d.name))bad(d,'closure binding must be an identifier');closures.set(resolve(d.name),d.initializer);return null;}const value=expr(d.initializer),mutable=!(list.flags&ts.NodeFlags.Const),id=declare(d,mutable);return {op:'let',id,mutable,value};}).filter(Boolean);
  }
  function update(x){
   if(owned&&ts.isBinaryExpression(x)&&ts.isPropertyAccessExpression(x.left)&&!ts.isOptionalChain(x.left)&&field(x.left.name.text)){
    const op=x.operatorToken.getText();
    if(op==='=')return {op:'record_set',object:expr(x.left.expression),key:x.left.name.text,value:expr(x.right)};
    if(['+=','-=','*=','/='].includes(op)){
     if(kind(ts,checker.getTypeAtLocation(x.left))!=='num'||kind(ts,checker.getTypeAtLocation(x.right))!=='num')bad(x,'compound record assignment requires numeric operands');
     return {op:'record_set',object:expr(x.left.expression),key:x.left.name.text,value:{op:'bin',operator:op[0],left:expr(x.left),right:expr(x.right)}};
    }
   }

   if(owned&&ts.isCallExpression(x)&&ts.isPropertyAccessExpression(x.expression)&&ts.isIdentifier(x.expression.expression)&&!x.questionDotToken&&!x.expression.questionDotToken&&!x.typeArguments&&!x.arguments.some(ts.isSpreadElement)){
    const l=locals.get(resolve(x.expression.expression)),mode=x.expression.name.text;
    if(l&&builtinMethod(x)&&['push','set','add','delete'].includes(mode))return {op:'mut',id:l.id,mode,args:x.arguments.map(expr)};
   }
   if(ts.isBinaryExpression(x)&&ts.isIdentifier(x.left)){
    const l=locals.get(resolve(x.left)),operator=x.operatorToken.getText();if(!l?.mutable||!['=','+=','-=','*=','/='].includes(operator))bad(x,'only mutable local assignment allowed');
    const v=expr(x.right);if(operator!=='='&&[x.left,x.right].some(y=>kind(ts,checker.getTypeAtLocation(y))!=='num'))bad(x,'numeric assignment required');
    return {op:'set',id:l.id,value:operator==='='?v:{op:'bin',operator:operator[0],left:{op:'var',id:l.id},right:v}};
   }
   if((ts.isPrefixUnaryExpression(x)||ts.isPostfixUnaryExpression(x))&&ts.isIdentifier(x.operand)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(x.operator)){
    const l=locals.get(resolve(x.operand));if(!l?.mutable||kind(ts,checker.getTypeAtLocation(x.operand))!=='num')bad(x,'numeric local update required');
    return {op:'set',id:l.id,value:{op:'bin',operator:x.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',left:{op:'var',id:l.id},right:{op:'num',bits:'3ff0000000000000'}}};
   }
   bad(x,'read-only graph statement cannot mutate borrowed graph');
  }
  function stmts(x){
   if(ts.isBlock(x))return [{op:'block',body:x.statements.flatMap(stmts)}];
   if(ts.isVariableStatement(x))return declarations(x.declarationList);
   if(ts.isReturnStatement(x)&&x.expression)return [{op:'return',value:expr(x.expression)}];
   if(ts.isIfStatement(x))return [{op:'if',condition:expr(x.expression),yes:stmts(x.thenStatement),no:x.elseStatement?stmts(x.elseStatement):[]}];
   if(ts.isExpressionStatement(x))return [update(x.expression)];
   if(owned&&ts.isForOfStatement(x)&&!x.awaitModifier&&ts.isVariableDeclarationList(x.initializer)&&x.initializer.flags&ts.NodeFlags.Const&&x.initializer.declarations.length===1){
    const t=checker.getTypeAtLocation(x.expression);if(!checker.isArrayType(t)&&!checker.isTupleType(t))bad(x,'for-of requires an array or tuple');
    const array=expr(x.expression),param=declare(x.initializer.declarations[0],false);
    return [{op:'forof',array,param,body:stmts(x.statement)}];
   }
   if(owned&&ts.isThrowStatement(x)&&ts.isNewExpression(x.expression)&&ts.isIdentifier(x.expression.expression)&&x.expression.expression.text==='Error'&&builtin(x.expression.expression)&&x.expression.arguments?.length===1&&ts.isStringLiteral(x.expression.arguments[0]))return [{op:'throw',message:x.expression.arguments[0].text}];
   if(ts.isWhileStatement(x))return [{op:'while',condition:expr(x.expression),body:stmts(x.statement)}];
   if(ts.isForStatement(x)&&x.initializer&&ts.isVariableDeclarationList(x.initializer)&&x.condition&&x.incrementor)return [{op:'block',body:[...declarations(x.initializer),{op:'while',condition:expr(x.condition),body:[{op:'block',body:stmts(x.statement)},update(x.incrementor)]}]}];
   if(ts.isSwitchStatement(x)){
    const cases=x.caseBlock.clauses.map(c=>{
     if(!ts.isCaseClause(c))bad(c,'default clause unsupported in read-only graph');
     const test=expr(c.expression);if(!['num','str','bool','null'].includes(test.op))bad(c,'literal case required');
     return {test,body:c.statements.flatMap(stmts)};
    });
    return [{op:'switch',value:expr(x.expression),cases}];
   }
   bad(x,'unsupported read-only graph statement '+ts.SyntaxKind[x.kind]);
  }
  const sourceBody=utf8Comparators.has(functionName)?[{op:'return',value:{op:'utf8_compare',left:{op:'var',id:params[0]},right:{op:'var',id:params[1]}}}]:ts.isBlock(n.body)?n.body.statements.flatMap(stmts):[{op:'return',value:expr(n.body)}];
  const body=[...paramPrelude,...sourceBody];
  if(owned){
   let optional=false;const defaults=n.parameters.map(p=>{if(!p.initializer){if(optional)bad(p,'default parameters must form a suffix');return null;}optional=true;if(ts.isArrowFunction(p.initializer))return {op:'default_closure',...hostClosures.get(resolve(p.name)).schema};const v=defaultExpr(p.initializer);if(!['num','bool','str','null','undef','array'].includes(v.op))bad(p,'default must be a closed literal aggregate');return v;});
   functions.push({name:functionName,exported,params,defaults,ret,body});
  }else functions.push({name:functionName,exported,params,ret,body});
 }
 return {version:1,kind:owned?(inout?'owned-call-graph-inout':'owned-call-graph'):'readonly-graph',functions};
}
// Independent HIR verifier: lexical definite initialization, read-only heap,
// call arity and acyclic calls. All reference values are borrowed from one
// immutable invocation snapshot. Exported return tags are checked in C.
export function verifyReadOnlyHIR(hir){
 const owned=hir?.kind==='owned-call-graph'||hir?.kind==='owned-call-graph-inout',inout=hir?.kind==='owned-call-graph-inout';
 if(!exact(hir,['version','kind','functions'])||hir.version!==1||!['readonly-graph','owned-call-graph','owned-call-graph-inout'].includes(hir.kind)||!Array.isArray(hir.functions)||!hir.functions.length||hir.functions.length>1024)fail('invalid HIR header');
 const defs=new Map(),edges=new Map(),allIds=new Set();let nodes=0;
 for(const f of hir.functions){
  if(!exact(f,owned?['name','exported','params','defaults','ret','body']:['name','exported','params','ret','body'])||!ident(f.name)||defs.has(f.name)||typeof f.exported!=='boolean'||!(scalar(f.ret)||owned&&f.ret==='value')||!Array.isArray(f.params)||f.params.length>64||!Array.isArray(f.body))fail('invalid function signature');
  if(owned){
   if(!Array.isArray(f.defaults)||f.defaults.length!==f.params.length)fail('invalid defaults');
   let suffix=false;for(const d of f.defaults){if(d===null){if(suffix)fail('default parameter order');}else{suffix=true;if(!['num','bool','str','null','undef','array','default_closure'].includes(d?.op))fail('nonliteral default');}}
  }
  // A module tuple default is rematerialized per invocation. Its identity
  // must not be observable: only copying the tuple to a fresh array is
  // admitted. The same proof is checked on externally supplied HIR.
  if(owned)for(let i=0;i<f.defaults.length;i++){
   const d=f.defaults[i];if(d?.op!=='array')continue;
   if(!Array.isArray(d.items)||d.items.length>4096||d.items.some(x=>x?.op!=='num'))fail('aggregate default must be a numeric literal tuple');
   const param=f.params[i];
   const check=(x,parent=null,key=null)=>{
    if(!x||typeof x!=='object')return;
    if(x.op==='var'&&x.id===param&&!(parent?.op==='array_copy'&&key==='value'))fail('aggregate default identity may not escape');
    if((x.op==='set'||x.op==='mut')&&x.id===param)fail('aggregate default mutation');
    for(const [k,v] of Object.entries(x))if(Array.isArray(v))v.forEach(y=>check(y,x,k));else if(v&&typeof v==='object')check(v,x,k);
   };
   f.body.forEach(x=>check(x));
  }
  defs.set(f.name,f);edges.set(f.name,new Set());
 }
 if(!hir.functions.some(f=>f.exported))fail('no exported function');
 function bind(env,i,mutable){if(!id(i)||allIds.has(i)||env.has(i))fail('duplicate or invalid binding');allIds.add(i);env.set(i,mutable);}
 function expression(x,env,f,depth=0,hostResult=false){
  if(++nodes>100000||depth>128||!x||typeof x!=='object')fail('expression complexity');
  const sub=y=>expression(y,env,f,depth+1);
  if(owned)switch(x.op){
   case 'array':case 'new_map':case 'new_set':
    if(!exact(x,['op','items'])||!Array.isArray(x.items)||x.items.length>(x.op==='array'?65536:1))fail('collection allocation');x.items.forEach(sub);return;
   case 'square':if(!exact(x,['op','value']))fail('square schema');sub(x.value);return;
   case 'math':if(!exact(x,['op','mode','args'])||!['min','max','trunc','round','floor','ceil','abs','sqrt','hypot'].includes(x.mode)||!Array.isArray(x.args)||x.args.length!==(['min','max','hypot'].includes(x.mode)?2:1))fail('math schema');x.args.forEach(sub);return;
   case 'record':{
    if(!exact(x,['op','fields'])||!Array.isArray(x.fields)||x.fields.length>1024)fail('record allocation');const seen=new Set();
    for(const p of x.fields){if(exact(p,['spread'])){sub(p.spread);continue;}if(!exact(p,['key','value'])||!field(p.key)||seen.has(p.key))fail('record field');seen.add(p.key);sub(p.value);}return;
   }
   case 'clone':if(!exact(x,['op','value']))fail('clone schema');sub(x.value);return;
   case 'array_copy':if(!exact(x,['op','value']))fail('array copy schema');sub(x.value);return;
   case 'template':
    if(!exact(x,['op','head','spans'])||typeof x.head!=='string'||x.head.length>65536||!Array.isArray(x.spans)||x.spans.length>64)fail('template schema');
    for(const span of x.spans){if(!exact(span,['mode','value','tail'])||!['string','safe_int'].includes(span.mode)||typeof span.tail!=='string'||span.tail.length>65536)fail('template span');sub(span.value);}return;
   case 'minmax':if(!exact(x,['op','mode','value'])||!['min','max'].includes(x.mode))fail('minmax schema');sub(x.value);return;
   case 'utf8_compare':if(!exact(x,['op','left','right']))fail('utf8 comparator schema');sub(x.left);sub(x.right);return;
   case 'lookup':if(!exact(x,['op','mode','object','key'])||!['get','has'].includes(x.mode))fail('lookup schema');sub(x.object);sub(x.key);return;
   case 'host_inline':case 'inline':{
    const host=x.op==='host_inline';
    if(host){
     if(!hostResult)fail('host record must be a lexical read-only binding');
     const schema=f.defaults?.[x.slot];
     if(!Number.isInteger(x.slot)||f.params[x.slot]!==x.id||schema?.op!=='default_closure'||schema.arity!==x.args?.length||env.get(x.id)!=='host_callback')fail('host closure owner or signature');
    }
    if(!exact(x,host?['op','params','args','body','id','slot']:['op','params','args','body'])||!Array.isArray(x.params)||!Array.isArray(x.args)||x.params.length!==x.args.length||x.params.length>64)fail('inline closure signature');
    x.args.forEach(sub);const inner=new Map(env);for(const i of x.params)bind(inner,i,true);
    if(!block(x.body,inner,f,depth+1))fail('closure must return');return;
   }
   case 'sort_array':{
    if(!exact(x,['op','array','left','right','value']))fail('sort schema');sub(x.array);
    const inner=new Map(env);bind(inner,x.left,true);bind(inner,x.right,true);
    function pure(v){if(!v||!['num','bool','str','null','undef','var','get','index','unary','bin','select','math'].includes(v.op)||v.op==='var'&&v.id!==x.left&&v.id!==x.right)fail('sort comparator must be pure and capture-free');for(const y of Object.values(v)){if(Array.isArray(y))y.forEach(pure);else if(y&&typeof y==='object')pure(y);}}
    pure(x.value);expression(x.value,inner,f,depth+1);return;
   }
   case 'map_array':case 'filter_array':{
    if(!exact(x,['op','array','param','body']))fail('map schema');sub(x.array);const inner=new Map(env);bind(inner,x.param,true);
    if(!block(x.body,inner,f,depth+1))fail('callback must return');return;
   }
  }
  switch(x.op){
   case 'num':if(!exact(x,['op','bits'])||typeof x.bits!=='string'||!/^[a-f0-9]{16}$/.test(x.bits))fail('numeric literal');return;
   case 'bool':if(!exact(x,['op','value'])||typeof x.value!=='boolean')fail('boolean literal');return;
   case 'str':if(!exact(x,['op','value'])||typeof x.value!=='string'||x.value.length>65536)fail('string literal');return;
   case 'null':case 'undef':if(!exact(x,['op']))fail('nullish literal');return;
   case 'var':if(!exact(x,['op','id'])||!env.has(x.id)||env.get(x.id)==='host_callback'||env.get(x.id)?.hostFields)fail('unbound lexical read');return;
   case 'get':if(!exact(x,['op','object','field','optional'])||!field(x.field)||typeof x.optional!=='boolean')fail('property read');if(x.object?.op==='var'&&env.get(x.object.id)?.hostFields){if(!exact(x.object,['op','id'])||!env.get(x.object.id).hostFields.includes(x.field))fail('host record field read');}else sub(x.object);return;
   case 'index':if(!exact(x,['op','object','index']))fail('index read');sub(x.object);sub(x.index);return;
   case 'unary':if(!exact(x,['op','operator','value'])||!['!','-','+'].includes(x.operator))fail('unary operation');sub(x.value);return;
   case 'bin':if(!exact(x,['op','operator','left','right'])||!binary.has(x.operator))fail('binary operation');sub(x.left);sub(x.right);return;
   case 'select':if(!exact(x,['op','condition','yes','no']))fail('select operation');sub(x.condition);sub(x.yes);sub(x.no);return;
   case 'call':if(!exact(x,['op','name','args'])||!defs.has(x.name)||!Array.isArray(x.args)||(owned?(x.args.length>defs.get(x.name).params.length||x.args.length<defs.get(x.name).defaults.filter(d=>d===null).length):x.args.length!==defs.get(x.name).params.length))fail('call signature');if(owned&&defs.get(x.name).defaults.some((d,i)=>d?.op==='default_closure'&&i<x.args.length&&x.args[i]?.op!=='undef'))fail('callback value cannot cross internal call');edges.get(f.name).add(x.name);x.args.forEach(sub);return;
   default:fail('unknown expression '+x.op);
  }
 }
 function block(xs,env,f,depth=0){
  if(!Array.isArray(xs)||depth>128)fail('invalid statement block');let returned=false;
  for(const x of xs){
   if(++nodes>100000||!x||typeof x!=='object')fail('statement complexity');
   const expr=y=>expression(y,env,f),nested=y=>block(y,new Map(env),f,depth+1);
   let term=false;
   if(owned&&x.op==='forof'){
    if(!exact(x,['op','array','param','body']))fail('forof schema');expr(x.array);const inner=new Map(env);bind(inner,x.param,false);block(x.body,inner,f,depth+1);continue;
   }
   if(owned&&x.op==='record_set'){
    if(!exact(x,['op','object','key','value'])||!field(x.key))fail('record write schema');expr(x.object);expr(x.value);continue;
   }
   if(owned&&x.op==='mut'){
    if(!exact(x,['op','id','mode','args'])||!Array.isArray(x.args))fail('mutation schema');
    const k=env.get(x.id),allowed=k==='array'?{push:1}:k==='new_map'?{set:2,delete:1}:k==='new_set'?{add:1,delete:1}:{};
    if(!Object.hasOwn(allowed,x.mode)||x.args.length!==allowed[x.mode])fail('mutation requires directly allocated local owner');x.args.forEach(expr);continue;
   }
   if(owned&&x.op==='throw'){
    if(!exact(x,['op','message'])||typeof x.message!=='string'||x.message.length>1024)fail('throw schema');returned=true;continue;
   }
   switch(x.op){
    case 'let':if(!exact(x,['op','id','mutable','value'])||typeof x.mutable!=='boolean')fail('invalid binding');if(owned&&x.value?.op==='host_inline'){expression(x.value,env,f,0,true);bind(env,x.id,{hostFields:f.defaults[x.value.slot].fields});}else{expr(x.value);bind(env,x.id,owned&&x.value.op==='array_copy'?'array':owned&&['array','new_map','new_set'].includes(x.value.op)?x.value.op:x.mutable);}break;
    case 'set':if(!exact(x,['op','id','value'])||env.get(x.id)!==true)fail('write to immutable or unbound local');expr(x.value);break;
    case 'return':if(!exact(x,['op','value']))fail('return schema');expr(x.value);term=true;break;
    case 'block':if(!exact(x,['op','body']))fail('block schema');term=nested(x.body);break;
    case 'if':if(!exact(x,['op','condition','yes','no']))fail('if schema');expr(x.condition);{const a=nested(x.yes),b=nested(x.no);term=a&&b;}break;
    case 'while':if(!exact(x,['op','condition','body']))fail('loop schema');expr(x.condition);nested(x.body);break;
    case 'switch':
     if(!exact(x,['op','value','cases'])||!Array.isArray(x.cases)||!x.cases.length||x.cases.length>256)fail('switch schema');expr(x.value);
     for(const c of x.cases){if(!exact(c,['test','body'])||!['num','str','bool','null'].includes(c.test?.op))fail('nonliteral case');expr(c.test);if(!nested(c.body))fail('switch fallthrough unsupported');}break;
    default:fail('unknown statement '+x.op);
   }
   returned=returned||term;
  }
  return returned;
 }
 for(const f of hir.functions){const env=new Map();for(const [slot,i] of f.params.entries())bind(env,i,owned&&f.defaults[slot]?.op==='default_closure'?'host_callback':true);if(owned)for(const d of f.defaults)if(d!==null){if(d.op==='default_closure'){if(!exact(d,['op','arity','fields'])||!Number.isInteger(d.arity)||d.arity<0||d.arity>4||!Array.isArray(d.fields)||!d.fields.length||d.fields.length>16||d.fields.some(k=>!field(k))||new Set(d.fields).size!==d.fields.length)fail('default closure schema');}else expression(d,new Map(),f);}block(f.body,env,f);}
 const seen=new Set(),active=new Set();function visit(n){if(seen.has(n))return;if(active.has(n))fail('recursive call graph');active.add(n);for(const to of edges.get(n))visit(to);active.delete(n);seen.add(n);}
 for(const n of defs.keys())visit(n);
 return {functions:hir.functions.length,nodes,ownership:owned?(inout?'one bounded call region; explicit borrowed-record shadow/writeback plus owned local mutation; result materialization':'one bounded call region; mutation only of direct local collections or runtime-checked owned records; result materialization'):'one immutable call region; no heap writes or reference escapes'};
}

// Derive a total-preorder comparator certificate from independently checked IR,
// not a function name. Numeric fields are validated finite at the call site.
export function lexicographicComparator(hir,name){
 const f=hir.functions.find(f=>f.name===name);
 if(!f||f.ret!=='num'||f.params.length!==2||f.defaults?.some(d=>d!==null))return null;
 const [l,r]=f.params,fields=[];
 const varIs=(x,id)=>x?.op==='var'&&x.id===id;
 const pair=(a,b)=>a?.op==='get'&&b?.op==='get'&&!a.optional&&!b.optional&&a.field===b.field&&varIs(a.object,l)&&varIs(b.object,r)?a.field:null;
 const diff=x=>x?.op==='bin'&&x.operator==='-'?pair(x.left,x.right):null;
 const ret=x=>x?.op==='return'?x.value:null;
 for(let i=0;i<f.body.length;i++){
  const x=f.body[i];
  if(x.op==='if'&&x.no.length===0&&x.yes.length===1&&x.condition.op==='bin'&&x.condition.operator==='!=='){
   const k=pair(x.condition.left,x.condition.right);
   if(k&&diff(ret(x.yes[0]))===k){fields.push({field:k,kind:'number'});continue;}
  }
  if(x.op==='let'&&!x.mutable&&x.value.op==='call'&&x.value.args.length===2){
   const k=pair(...x.value.args),g=hir.functions.find(g=>g.name===x.value.name),y=f.body[i+1],v=g?.body?.length===1&&ret(g.body[0]);
   if(k&&g?.params.length===2&&g.ret==='num'&&!g.defaults?.some(d=>d!==null)&&v?.op==='utf8_compare'&&varIs(v.left,g.params[0])&&varIs(v.right,g.params[1])&&y?.op==='if'&&y.no.length===0&&y.yes.length===1&&y.condition.op==='bin'&&y.condition.operator==='!=='&&varIs(y.condition.left,x.id)&&y.condition.right.op==='num'&&y.condition.right.bits==='0000000000000000'&&varIs(ret(y.yes[0]),x.id)){fields.push({field:k,kind:'string'});i++;continue;}
  }
  if(i===f.body.length-1&&diff(ret(x))){fields.push({field:diff(ret(x)),kind:'number'});return new Set(fields.map(f=>f.field)).size===fields.length?fields:null;}
  return null;
 }
 return null;
}
