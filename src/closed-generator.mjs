// Closed scalar generator regions. A generator is fused with its sole
// synchronous consumer, never materialized or executed by a JS interpreter.
// Boolean arrays admit indexed truth tests only (holes and false are
// observationally equivalent in that subset). All allocations are owned by
// the generator region, with checked non-escaping helper borrows.
const fail=m=>{throw Error('AXS closed generator: '+m);};
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const scalar=k=>k==='num'||k==='bool';
const numOps=new Set(['+','-','*','/','%','|']);
const cmpOps=new Set(['<','<=','>','>=']);
const bit=n=>{const b=Buffer.alloc(8);b.writeDoubleBE(n);return b.toString('hex');};
export function lowerClosedGenerator({ts,checker,rows,funcs,resolve,builtin,fail:bad}){
 let seq=0;
 const k=t=>t.flags&ts.TypeFlags.NumberLike?'num':t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(t=>t.flags&ts.TypeFlags.BooleanLike)?'bool':checker.isArrayType(t)&&checker.getTypeArguments(t)[0]?.flags&ts.TypeFlags.BooleanLike?'bits':null;
 const signatures=new Map(rows.map(r=>[r.functionName,{gen:!!r.n.asteriskToken,ret:r.n.asteriskToken?'gen':k(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(r.n)))??(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(r.n)).flags&ts.TypeFlags.Void?'void':null)}]));
 const functions=[];
 for(const {n,functionName:name,exported} of rows){
  const {ret,gen}=signatures.get(name),env=new Map();
  if(!ret||n.typeParameters?.length||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind))||!ts.isBlock(n.body))bad(n,'closed generator requires concrete synchronous block body');
  function declare(p,kind,mutable){
   if(!ts.isIdentifier(p.name)||p.initializer&&ts.isParameter(p)||p.questionToken||p.dotDotDotToken||p.modifiers?.length||!kind)bad(p,'fixed scalar or array binding required');
   const s=resolve(p.name);if(!s||env.has(s))bad(p,'duplicate binding');
   const id=seq++;env.set(s,{id,kind,mutable});return id;
  }
  const params=n.parameters.map(p=>{const kind=k(checker.getTypeAtLocation(p));return {id:declare(p,kind,kind!=='bits'),kind};});
  function call(x){
   if(!ts.isIdentifier(x.expression)||x.questionDotToken||x.typeArguments?.length||x.arguments.some(ts.isSpreadElement))bad(x,'direct monomorphic call required');
   const name=funcs.get(resolve(x.expression));if(!signatures.has(name))bad(x,'unverified callee');
   return {name,args:x.arguments.map(expr)};
  }
  function expr(x,truthOnly=false){
   if(ts.isParenthesizedExpression(x))return expr(x.expression,truthOnly);
   if(ts.isNumericLiteral(x)){const n=Number(x.text.replaceAll('_',''));if(!Number.isFinite(n))bad(x,'invalid number');return {op:'num',bits:bit(n)};}
   if(x.kind===ts.SyntaxKind.TrueKeyword||x.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:x.kind===ts.SyntaxKind.TrueKeyword};
   if(ts.isIdentifier(x)){const v=env.get(resolve(x));if(!v)bad(x,'unbound identifier');return {op:'var',id:v.id};}
   if(ts.isElementAccessExpression(x)&&!x.questionDotToken&&ts.isIdentifier(x.expression)&&truthOnly){
    const a=env.get(resolve(x.expression));if(a?.kind!=='bits')bad(x,'truth-array read required');return {op:'truth_at',id:a.id,index:expr(x.argumentExpression)};
   }
   if(ts.isPrefixUnaryExpression(x)&&[ts.SyntaxKind.ExclamationToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.PlusToken].includes(x.operator))return {op:'unary',operator:ts.tokenToString(x.operator),value:expr(x.operand,x.operator===ts.SyntaxKind.ExclamationToken)};
   if(ts.isBinaryExpression(x)){const operator=x.operatorToken.getText();if(!numOps.has(operator)&&!cmpOps.has(operator)&&!['===','!==','&&','||'].includes(operator))bad(x,'unsupported scalar binary');return {op:'bin',operator,left:expr(x.left),right:expr(x.right)};}
   if(ts.isConditionalExpression(x))return {op:'select',condition:expr(x.condition,true),yes:expr(x.whenTrue),no:expr(x.whenFalse)};
   if(ts.isCallExpression(x)&&!x.questionDotToken&&!x.typeArguments?.length){
    const f=x.expression;
    if(ts.isPropertyAccessExpression(f)&&ts.isIdentifier(f.expression)&&f.expression.text==='Math'&&f.name.text==='sqrt'&&builtin(f.expression)&&builtin(f.name)&&x.arguments.length===1&&!ts.isSpreadElement(x.arguments[0]))return {op:'sqrt',value:expr(x.arguments[0])};
    return {op:'call',...call(x)};
   }
   bad(x,'unsupported generator scalar expression '+ts.SyntaxKind[x.kind]);
  }
  function declarations(list,top=false){
   if(!(list.flags&(ts.NodeFlags.Const|ts.NodeFlags.Let)))bad(list,'let/const required');
   return list.declarations.map(d=>{
    const kind=k(checker.getTypeAtLocation(d)),mutable=!(list.flags&ts.NodeFlags.Const);
    if(!d.initializer)bad(d,'initializer required');
    if(kind==='bits'){if(!gen||!top||!ts.isArrayLiteralExpression(d.initializer)||d.initializer.elements.length)bad(d,'only empty generator-local array owners');return {op:'owner',id:declare(d,kind,false)};}
    const value=expr(d.initializer),id=declare(d,kind,mutable);return {op:'let',id,kind,mutable,value};
   });
  }
  function update(x){
   if(ts.isYieldExpression(x)){if(!gen||x.asteriskToken||!x.expression)bad(x,'only direct scalar yield');return {op:'yield',value:expr(x.expression)};}
   if(ts.isCallExpression(x))return {op:'invoke',...call(x)};
   if(ts.isBinaryExpression(x)){
    const operator=x.operatorToken.getText();
    if(ts.isElementAccessExpression(x.left)&&!x.left.questionDotToken&&ts.isIdentifier(x.left.expression)&&operator==='='){
     const a=env.get(resolve(x.left.expression));if(a?.kind!=='bits')bad(x,'array owner or helper borrow required');return {op:'write',id:a.id,index:expr(x.left.argumentExpression),value:expr(x.right)};
    }
    if(ts.isIdentifier(x.left)&&['=','+=','-=','*=','/=','%='].includes(operator)){
     const a=env.get(resolve(x.left));if(!a?.mutable)bad(x,'mutable scalar required');const v=expr(x.right);return {op:'set',id:a.id,value:operator==='='?v:{op:'bin',operator:operator[0],left:{op:'var',id:a.id},right:v}};
    }
   }
   if((ts.isPrefixUnaryExpression(x)||ts.isPostfixUnaryExpression(x))&&ts.isIdentifier(x.operand)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(x.operator)){
    const a=env.get(resolve(x.operand));if(!a?.mutable)bad(x,'mutable scalar required');return {op:'set',id:a.id,value:{op:'bin',operator:x.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',left:{op:'var',id:a.id},right:{op:'num',bits:bit(1)}}};
   }
   bad(x,'unsupported generator effect');
  }
  function stmt(x,top=false){
   if(ts.isBlock(x))return [{op:'block',body:x.statements.flatMap(s=>stmt(s))}];
   if(ts.isVariableStatement(x))return declarations(x.declarationList,top);
   if(ts.isExpressionStatement(x))return [update(x.expression)];
   if(ts.isReturnStatement(x))return [{op:'return',value:x.expression?expr(x.expression):null}];
   if(ts.isIfStatement(x))return [{op:'if',condition:expr(x.expression,true),yes:stmt(x.thenStatement),no:x.elseStatement?stmt(x.elseStatement):[]}];
   if(ts.isWhileStatement(x))return [{op:'while',condition:expr(x.expression,true),body:stmt(x.statement)}];
   if(ts.isForStatement(x)&&x.initializer&&ts.isVariableDeclarationList(x.initializer)&&x.condition&&x.incrementor)return [{op:'block',body:[...declarations(x.initializer),{op:'while',condition:expr(x.condition,true),body:[{op:'block',body:stmt(x.statement)},update(x.incrementor)]}]}];
   if(ts.isForOfStatement(x)&&!x.awaitModifier&&ts.isVariableDeclarationList(x.initializer)&&x.initializer.flags&ts.NodeFlags.Const&&x.initializer.declarations.length===1&&ts.isCallExpression(x.expression)){
    const d=x.initializer.declarations[0],c=call(x.expression);
    if(!signatures.get(c.name)?.gen)bad(x,'closed generator call required');return [{op:'consume',...c,param:declare(d,k(checker.getTypeAtLocation(d)),false),body:stmt(x.statement)}];
   }
   bad(x,'unsupported generator statement '+ts.SyntaxKind[x.kind]);
  }
  functions.push({name,exported,ret,params,body:n.body.statements.flatMap(s=>stmt(s,true))});
 }
 return {version:1,kind:'closed-generator',functions};
}

// Independent, typed instruction verifier. No reference-valued returns,
// aliases, external arrays, recursion, or owner transfer. Consumer blocks
// can only access their lexical scalar variables; a yield never carries an
// owner. Helpers borrow the owner's exact local array identity synchronously.
export function verifyClosedGenerator(h){
 if(!exact(h,['version','kind','functions'])||h.version!==1||h.kind!=='closed-generator'||!Array.isArray(h.functions)||!h.functions.length||h.functions.length>256)fail('module schema');
 const defs=new Map(),edges=new Map(),ids=new Set();let count=0,consumes=0;
 for(const f of h.functions){
  if(!exact(f,['name','exported','ret','params','body'])||typeof f.name!=='string'||!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(f.name)||defs.has(f.name)||typeof f.exported!=='boolean'||!['num','bool','void','gen'].includes(f.ret)||!Array.isArray(f.params)||f.params.length>64||f.exported&&(!scalar(f.ret)||f.params.some(p=>!scalar(p?.kind)))||f.ret==='gen'&&f.params.some(p=>!scalar(p?.kind)))fail('signature');
  defs.set(f.name,f);edges.set(f.name,new Set());
 }
 function step(d){if(++count>50000||d>96)fail('HIR complexity');}
 function bind(env,id,kind,mutable){if(!Number.isSafeInteger(id)||id<0||id>0x7fffffff||ids.has(id)||!['num','bool','bits'].includes(kind)||typeof mutable!=='boolean')fail('binding');ids.add(id);env.set(id,{kind,mutable});}
 function requireKind(got,want){if(got!==want)fail('type mismatch '+got+' / '+want);}
 function checkCall(x,env,f,d,expected,consumer){
  const target=defs.get(x.name);if(!target||!Array.isArray(x.args)||target.params.length!==x.args.length||expected==='scalar'&&!scalar(target.ret)||expected!=='scalar'&&target.ret!==expected||consumer)fail('call boundary');
  edges.get(f.name).add(x.name);
  for(const [i,p] of target.params.entries()){
   if(p.kind==='bits'&&(x.args[i]?.op!=='var'||env.get(x.args[i].id)?.kind!=='bits'))fail('borrow requires direct owner or borrow');
   requireKind(expr(x.args[i],env,f,d+1,consumer),p.kind);
  }
  return target.ret;
 }
 function expr(x,env,f,d=0,consumer=false){
  step(d);const sub=y=>expr(y,env,f,d+1,consumer);
  if(!x||typeof x!=='object')fail('expression');
  switch(x.op){
   case 'num':if(!exact(x,['op','bits'])||typeof x.bits!=='string'||!/^[a-f0-9]{16}$/.test(x.bits))fail('number');return 'num';
   case 'bool':if(!exact(x,['op','value'])||typeof x.value!=='boolean')fail('boolean');return 'bool';
   case 'var':if(!exact(x,['op','id'])||!env.has(x.id)||consumer&&!scalar(env.get(x.id).kind))fail('lexical read');return env.get(x.id).kind;
   case 'truth_at':if(!exact(x,['op','id','index'])||consumer||env.get(x.id)?.kind!=='bits')fail('array read');requireKind(sub(x.index),'num');return 'bool';
   case 'sqrt':if(!exact(x,['op','value']))fail('sqrt');requireKind(sub(x.value),'num');return 'num';
   case 'unary':if(!exact(x,['op','operator','value'])||!['!','+','-'].includes(x.operator))fail('unary');{const k=sub(x.value);if(x.operator==='!'){if(!scalar(k))fail('truth operand');return 'bool';}requireKind(k,'num');return 'num';}
   case 'bin':{
    if(!exact(x,['op','operator','left','right']))fail('binary');
    const a=sub(x.left),b=sub(x.right);
    if(numOps.has(x.operator)||cmpOps.has(x.operator)){requireKind(a,'num');requireKind(b,'num');return numOps.has(x.operator)?'num':'bool';}
    if(['===','!=='].includes(x.operator)){if(!scalar(a)||a!==b)fail('equality kinds');return 'bool';}
    if(['&&','||'].includes(x.operator)){requireKind(a,'bool');requireKind(b,'bool');return 'bool';}
    fail('operator');break;
   }
   case 'select':if(!exact(x,['op','condition','yes','no'])||!scalar(sub(x.condition)))fail('select');{const a=sub(x.yes),b=sub(x.no);if(!scalar(a)||a!==b)fail('select kinds');return a;}
   case 'call':if(!exact(x,['op','name','args']))fail('call');return checkCall(x,env,f,d,'scalar',consumer);
   default:fail('expression '+x.op);
  }
 }
 function block(xs,env,f,d=0,consumer=false,top=false){
  if(!Array.isArray(xs))fail('block');let returns=false;
  for(const x of xs){
   step(d);const e=y=>expr(y,env,f,d+1,consumer),b=y=>block(y,new Map(env),f,d+1,consumer);
   if(!x||typeof x!=='object')fail('statement');
   switch(x.op){
    case 'owner':if(!exact(x,['op','id'])||!top||consumer||f.ret!=='gen')fail('owner scope');bind(env,x.id,'bits',false);break;
    case 'let':if(!exact(x,['op','id','kind','mutable','value'])||!scalar(x.kind))fail('scalar declaration');requireKind(e(x.value),x.kind);bind(env,x.id,x.kind,x.mutable);break;
    case 'set':if(!exact(x,['op','id','value'])||!env.get(x.id)?.mutable||!scalar(env.get(x.id).kind))fail('scalar write');requireKind(e(x.value),env.get(x.id).kind);break;
    case 'write':if(!exact(x,['op','id','index','value'])||consumer||env.get(x.id)?.kind!=='bits')fail('owner write');requireKind(e(x.index),'num');requireKind(e(x.value),'bool');break;
    case 'invoke':if(!exact(x,['op','name','args']))fail('invoke');checkCall(x,env,f,d,'void',consumer);break;
    case 'yield':if(!exact(x,['op','value'])||consumer||f.ret!=='gen')fail('yield scope');requireKind(e(x.value),'num');break;
    case 'consume':{
     if(!exact(x,['op','name','args','param','body'])||consumer||f.ret==='gen')fail('consume scope');
     checkCall(x,env,f,d,'gen',false);const inner=new Map(env);bind(inner,x.param,'num',false);
     block(x.body,inner,f,d+1,true);consumes++;break;
    }
    case 'return':if(!exact(x,['op','value'])||consumer)fail('return scope');if(scalar(f.ret))requireKind(e(x.value),f.ret);else if(x.value!==null)fail('void return');returns=true;break;
    case 'block':if(!exact(x,['op','body']))fail('block');returns=b(x.body)||returns;break;
    case 'if':if(!exact(x,['op','condition','yes','no'])||!scalar(e(x.condition)))fail('condition');{const a=b(x.yes),z=b(x.no);returns=returns||(a&&z);}break;
    case 'while':if(!exact(x,['op','condition','body'])||!scalar(e(x.condition)))fail('loop');b(x.body);break;
    default:fail('statement '+x.op);
   }
  }
  return returns;
 }
 for(const f of h.functions){const env=new Map();for(const p of f.params){if(!exact(p,['id','kind']))fail('parameter');bind(env,p.id,p.kind,p.kind!=='bits');}if(scalar(f.ret)&&!block(f.body,env,f,0,false,true))fail('missing scalar return');else if(!scalar(f.ret))block(f.body,env,f,0,false,true);}
 const seen=new Set(),active=new Set();function visit(n){if(seen.has(n))return;if(active.has(n))fail('recursive calls');active.add(n);for(const m of edges.get(n))visit(m);active.delete(n);seen.add(n);}for(const n of defs.keys())visit(n);
 if(!consumes||!h.functions.some(f=>f.exported))fail('requires a closed generator consumer');
 return {functions:h.functions.length,instructions:count,consumers:consumes,ownership:'direct nonescaping array borrows; scalar yields; generator exit releases all local owners'};
}

const runtime='\
#include <stdint.h>\n#include <stdlib.h>\n#include <string.h>\n#include <math.h>\n\
typedef struct {unsigned char *p;uint32_t cap;} AXSGenBits;\n\
static double gbits(uint64_t u){double d;memcpy(&d,&u,8);return d;}\n\
static int gtruth(double x){return x!=0.0&&!isnan(x);}\n\
static int gread(AXSGenBits*a,double x){if(!(x>=0&&x<(double)a->cap)||trunc(x)!=x)return 0;return a->p[(uint32_t)x]!=0;}\n\
static void gwrite(int*s,AXSGenBits*a,double x,int v){if(!(x>=0&&x<262144.0)||trunc(x)!=x){*s=2;return;}uint32_t i=(uint32_t)x;if(i>=a->cap){uint32_t n=a->cap?a->cap:16;while(n<=i)n*=2;unsigned char*p=realloc(a->p,n);if(!p){*s=3;return;}memset(p+a->cap,0,n-a->cap);a->p=p;a->cap=n;}a->p[i]=(unsigned char)(v!=0);}\n\
static uint32_t gu32(double x){if(!isfinite(x)||x==0)return 0;double m=fmod(trunc(x),4294967296.0);if(m<0)m+=4294967296.0;return (uint32_t)m;}\n\
static double gor(double a,double b){uint32_t u=gu32(a)|gu32(b);return u>=2147483648u?(double)u-4294967296.0:(double)u;}\n';
const ctype=k=>k==='num'?'double':k==='bool'?'int':k==='bits'?'AXSGenBits*':'void';
export function emitClosedGenerator(h){
 const proof=verifyClosedGenerator(h),defs=new Map(h.functions.map((f,i)=>[f.name,{...f,i}]));
 const names=f=>'gfn'+f.i,sign=f=>ctype(f.ret)+' '+names(f)+'(int *status'+f.params.map(p=>','+ctype(p.kind)+' v'+p.id).join('')+')';
 const code=[runtime,...[...defs.values()].filter(f=>f.ret!=='gen').map(f=>'static '+sign(f)+';')];
 for(const f of defs.values()){
  if(f.ret==='gen')continue;
  let seq=0,indent=1,gen=null;
  const lines=['static '+sign(f)+'{'],types=new Map(f.params.map(p=>[p.id,p.kind]));
  const line=s=>lines.push(' '.repeat(indent)+s),open=s=>{line(s+'{');indent++;},close=()=>{indent--;line('}');};
  const fallback=f.ret==='void'?'return;':'return 0;';
  const fault=()=>line('if(*status)'+(gen?'goto '+gen.cleanup+';':fallback));
  function temp(k,e){const t='t'+seq++;line(ctype(k)+' '+t+'='+e+';');return {k,t};}
  const truth=a=>a.k==='num'?'gtruth('+a.t+')':a.t;
  function call(x){const d=defs.get(x.name),args=x.args.map(expr);return {d,c:names(d)+'(status'+args.map(a=>','+a.t).join('')+')'};}
  function expr(x){
   switch(x.op){
    case 'num':return temp('num','gbits(UINT64_C(0x'+x.bits+'))');
    case 'bool':return temp('bool',Number(x.value));
    case 'var':return temp(types.get(x.id),'v'+x.id);
    case 'truth_at':{const i=expr(x.index);return temp('bool','gread(v'+x.id+','+i.t+')');}
    case 'sqrt':{const a=expr(x.value);return temp('num','sqrt('+a.t+')');}
    case 'unary':{const a=expr(x.value);return x.operator==='!'?temp('bool','!'+truth(a)):temp('num',x.operator+a.t);}
    case 'bin':{
     const a=expr(x.left),op=x.operator;
     if(op==='&&'||op==='||'){const t=temp('bool',a.t);open('if('+ (op==='&&'?t.t:'!'+t.t)+')');const b=expr(x.right);line(t.t+'='+b.t+';');close();return t;}
     const b=expr(x.right);
     return temp(numOps.has(op)?'num':'bool',op==='%'?'fmod('+a.t+','+b.t+')':op==='|'?'gor('+a.t+','+b.t+')':'('+a.t+(op==='==='?'==':op==='!=='?'!=':op)+b.t+')');
    }
    case 'select':{const a=expr(x.condition);const k=exprKind(x.yes),t=temp(k,'0');open('if('+truth(a)+')');line(t.t+'='+expr(x.yes).t+';');close();open('else');line(t.t+'='+expr(x.no).t+';');close();return t;}
    case 'call':{const {d,c}=call(x),v=temp(d.ret,c);fault();return v;}
    default:fail('emitter expression');
   }
  }
  function exprKind(x){switch(x.op){case 'num':case 'sqrt':return 'num';case 'bool':case 'truth_at':return 'bool';case 'var':return types.get(x.id);case 'unary':return x.operator==='!'?'bool':'num';case 'bin':return numOps.has(x.operator)?'num':'bool';case 'select':return exprKind(x.yes);case 'call':return defs.get(x.name).ret;default:fail('kind');}}
  function block(xs){for(const x of xs)switch(x.op){
   case 'owner':break; // zero-initialized before any possible generator exit
   case 'let':{const v=expr(x.value);types.set(x.id,x.kind);line(ctype(x.kind)+' v'+x.id+'='+v.t+';');break;}
   case 'set':line('v'+x.id+'='+expr(x.value).t+';');break;
   case 'write':{const i=expr(x.index),v=expr(x.value);line('gwrite(status,v'+x.id+','+i.t+','+v.t+');');fault();break;}
   case 'invoke':{line(call(x).c+';');fault();break;}
   case 'yield':{const value=expr(x.value);open('');types.set(gen.param,'num');line('double v'+gen.param+'='+value.t+';');block(gen.body);close();break;}
   case 'consume':{
    const d=defs.get(x.name),args=x.args.map(expr),cleanup='gc'+seq++,owners=d.body.filter(s=>s.op==='owner').map(s=>s.id),old=gen;
    open('');d.params.forEach((p,i)=>{types.set(p.id,p.kind);line(ctype(p.kind)+' v'+p.id+'='+args[i].t+';');});
    for(const id of owners){types.set(id,'bits');line('AXSGenBits o'+id+'={0};AXSGenBits*v'+id+'=&o'+id+';');}
    gen={cleanup,param:x.param,body:x.body};block(d.body);line(cleanup+':;');
    for(const id of owners)line('free(o'+id+'.p);');gen=old;fault();close();break;
   }
   case 'return':if(gen){line('goto '+gen.cleanup+';');}else line(x.value?'return '+expr(x.value).t+';':'return;');break;
   case 'block':open('');block(x.body);close();break;
   case 'if':{const v=expr(x.condition);open('if('+truth(v)+')');block(x.yes);close();if(x.no.length){open('else');block(x.no);close();}break;}
   case 'while':{open('for(;;)');const v=expr(x.condition);line('if(!'+truth(v)+')break;');block(x.body);close();break;}
   default:fail('emitter statement');
  }}
  block(f.body);line(f.ret==='void'?'return;':'*status=4;return 0;');lines.push('}');code.push(lines.join('\n'));
 }
 const functions=[...defs.values()].filter(f=>f.exported).map(f=>({name:f.name,params:f.params.map(p=>p.kind),ret:f.ret,exported:true}));
 for(const f of defs.values())if(f.exported){if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name))fail('C entry name');code.push(ctype(f.ret)+' axs_graph_checked_'+f.name+'(int*status'+f.params.map(p=>','+ctype(p.kind)+' a'+p.id).join('')+'){*status=0;return '+names(f)+'(status'+f.params.map(p=>',a'+p.id).join('')+');}');}
 return {backend:'closed-generator-c',functions,c:code.join('\n'),proofBoundary:proof.ownership,proof};
}
