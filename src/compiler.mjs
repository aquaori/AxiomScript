import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {synthesizeCertificate} from './certificate.mjs';
import {verifyRust} from './rust-proof.mjs';
const require = createRequire(import.meta.url);
let ts; try { ts=require('typescript'); } catch { ts=require(path.join(execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim(),'typescript')); }
export {ts};
const clone = s=>({vars:new Map(s.vars), heap:new Map([...s.heap].map(([id,f])=>[id,new Map(f)])), path:[...s.path]});
const scalar = (kind,code)=>({kind,code});
const ref = id=>({kind:'ref',id,code:`o${id}`});
const ctype = k=>k==='num'?'double':k==='bool'?'_Bool':'Obj *';
export function compile(file, {target='native',budget=256}={}) {
  if(!['native','wasm'].includes(target)) throw Error('invalid target');
  if(!Number.isSafeInteger(budget)||budget<1||budget>4096) throw Error('invalid path budget');
  const program=ts.createProgram([file],{strict:true,noEmit:true,target:ts.ScriptTarget.ES2022,types:[],skipLibCheck:true});
  const checker=program.getTypeChecker(), sf=program.getSourceFile(file);
  const diagnostics=ts.getPreEmitDiagnostics(program); if(diagnostics.length) throw Error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>process.cwd(),getNewLine:()=> '\n'}));
  const loc=n=>{const p=sf.getLineAndCharacterOfPosition(n.getStart(sf));return `${p.line+1}:${p.character+1}`;};
  const fail=(n,msg)=>{throw Error(`AXS100 ${file}:${loc(n)}: ${msg}`);};
  const symbol=n=>checker.getSymbolAtLocation(n);
  const fieldNames=new Map(); let nextField=0, nextTemp=0, nextObj=0, paths=1;
  const certificates=[], functions=[], exports=[], stats={allocations:0,releases:0,paths:0};
  const field=(name,kind)=>{const key=JSON.stringify([name,kind==='null'?'ref':kind]); if(!fieldNames.has(key)) fieldNames.set(key,{name:`f${nextField++}`,kind:kind==='null'?'ref':kind}); return fieldNames.get(key).name;};
  const temp=(out,k,code)=>{const n=`v${nextTemp++}`;out.push(`${ctype(k)} ${n} = ${code};`);return scalar(k,n);};
  const objectFields=(v,s,n)=>{if(v.kind!=='ref'||!s.heap.has(v.id))fail(n,'property access requires a known live object');return s.heap.get(v.id);};
  const getName=n=>{if(ts.isIdentifier(n)||ts.isStringLiteral(n))return n.text;fail(n,'only fixed property names are supported');};
  function expr(n,s,out) {
    if(ts.isParenthesizedExpression(n))return expr(n.expression,s,out);
    if(ts.isNumericLiteral(n)){const x=Number(n.text.replaceAll('_',''));if(!Number.isFinite(x))fail(n,'non-finite numeric literal');return scalar('num',Number.isInteger(x)?`${x.toExponential(17)}`:x.toString());}
    if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return scalar('bool',n.kind===ts.SyntaxKind.TrueKeyword?'1':'0');
    if(n.kind===ts.SyntaxKind.NullKeyword)return scalar('null','((Obj *)0)');
    if(ts.isIdentifier(n)){const v=s.vars.get(symbol(n));if(!v)fail(n,'unknown or unsupported binding');return v;}
    if(ts.isObjectLiteralExpression(n)){
      const id=nextObj++, f=new Map();stats.allocations++;
      const v=ref(id);out.push(target==='native'?`Obj *${v.code} = axs_alloc();`:`Obj storage${id}; Obj *${v.code} = &storage${id};`);s.heap.set(id,f);
      for(const p of n.properties){let name,value;if(ts.isPropertyAssignment(p)){name=getName(p.name);value=expr(p.initializer,s,out);}else if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer){name=p.name.text;value=s.vars.get(checker.getShorthandAssignmentValueSymbol(p));if(!value)fail(p,'unknown shorthand binding');}else fail(p,'unsupported object member');if(name==='__proto__'||f.has(name))fail(p,'prototype or duplicate property');f.set(name,value);out.push(`${v.code}->${field(name,value.kind)} = ${value.code};`);}
      return v;
    }
    if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken){const v=expr(n.expression,s,out), name=n.name.text, f=objectFields(v,s,n), value=f.get(name);if(!value)fail(n,'property absent in fixed shape');if(value.kind==='ref'||value.kind==='null')return value;return temp(out,value.kind,`${v.code}->${field(name,value.kind)}`);}
    if(ts.isPrefixUnaryExpression(n)){const v=expr(n.operand,s,out);if(n.operator===ts.SyntaxKind.MinusToken&&v.kind==='num')return temp(out,'num',`-${v.code}`);if(n.operator===ts.SyntaxKind.ExclamationToken&&v.kind==='bool')return temp(out,'bool',`!${v.code}`);fail(n,'unsupported unary expression');}
    if(ts.isBinaryExpression(n)){
      const a=expr(n.left,s,out), b=expr(n.right,s,out), op=n.operatorToken.getText(sf);
      if(['+','-','*','/'].includes(op)&&a.kind==='num'&&b.kind==='num')return temp(out,'num',`(${a.code} ${op} ${b.code})`);
      if(['<','>','<=','>='].includes(op)&&a.kind==='num'&&b.kind==='num')return temp(out,'bool',`(${a.code} ${op} ${b.code})`);
      if(['===','!=='].includes(op)){if(['ref','null'].includes(a.kind)&&['ref','null'].includes(b.kind)){const eq=a.kind===b.kind&&(a.kind==='null'||a.id===b.id);return scalar('bool',(op==='==='?eq:!eq)?'1':'0');}const same=a.kind===b.kind||(['ref','null'].includes(a.kind)&&['ref','null'].includes(b.kind));return temp(out,'bool',same?`(${a.code} ${op==='==='?'==':'!='} ${b.code})`:op==='==='?'0':'1');}
      fail(n,'unsupported binary operation');
    }
    fail(n,`unsupported expression ${ts.SyntaxKind[n.kind]}`);
  }
  function reclaim(s,rest,out,n,all=false){
    const needed=new Set(); if(!all)for(const stmt of rest){const walk=x=>{if(ts.isIdentifier(x))needed.add(symbol(x));if(ts.isShorthandPropertyAssignment(x))needed.add(checker.getShorthandAssignmentValueSymbol(x));ts.forEachChild(x,walk);};walk(stmt);}
    const roots=new Set();for(const [sym,v] of s.vars)if(needed.has(sym)&&v.kind==='ref')roots.add(v.id);
    const cert=synthesizeCertificate(s.heap,roots,{at:loc(n),path:s.path.join('/')});
    if(cert.drop.length){certificates.push(cert);for(const id of cert.drop){out.push(target==='native'?`free(o${id});`:`/* retire stack object o${id} (no heap GC) */`);s.heap.delete(id);stats.releases++;}}
    for(const sym of s.vars.keys())if(!needed.has(sym))s.vars.delete(sym);
  }
  function lower(stmts,s,out,retKind){
    if(!stmts.length)throw Error('AXS101: reachable function exit without explicit return');
    const [n,...rest]=stmts;
    if(ts.isBlock(n))return lower([...n.statements,...rest],s,out,retKind);
    if(ts.isIfStatement(n)){
      const c=expr(n.expression,s,out);if(c.kind!=='bool')fail(n,'if requires boolean');if(c.code==='1'||c.code==='0'){const branch=c.code==='1'?n.thenStatement:n.elseStatement;s.path.push(`${loc(n)}:${c.code==='1'?'T':'F'}`);return lower([...(branch?[branch]:[]),...rest],s,out,retKind);}if(++paths>budget)fail(n,'path specialization budget exceeded');
      const then=clone(s), other=clone(s);then.path.push(`${loc(n)}:T`);other.path.push(`${loc(n)}:F`);
      const a=[],b=[];lower([n.thenStatement,...rest],then,a,retKind);lower([...(n.elseStatement?[n.elseStatement]:[]),...rest],other,b,retKind);
      out.push(`if (${c.code}) {`,...a.map(x=>'  '+x),'} else {',...b.map(x=>'  '+x),'}');return;
    }
    if(ts.isVariableStatement(n)){
      if(!(n.declarationList.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))fail(n,'var is unsupported');
      for(const d of n.declarationList.declarations){if(!ts.isIdentifier(d.name)||!d.initializer)fail(d,'only initialized local variables');const v=expr(d.initializer,s,out);s.vars.set(symbol(d.name),v);}
    }else if(ts.isExpressionStatement(n)&&ts.isBinaryExpression(n.expression)&&n.expression.operatorToken.kind===ts.SyntaxKind.EqualsToken){
      const {left,right}=n.expression;
      if(ts.isIdentifier(left)){const sym=symbol(left);if(!s.vars.has(sym))fail(left,'assignment to unknown binding');s.vars.set(sym,expr(right,s,out));}
      else if(ts.isPropertyAccessExpression(left)&&!left.questionDotToken){const obj=expr(left.expression,s,out), f=objectFields(obj,s,left), name=left.name.text;if(!f.has(name))fail(left,'dynamic property addition unsupported');const v=expr(right,s,out);f.set(name,v);out.push(`${obj.code}->${field(name,v.kind)} = ${v.code};`);}
      else fail(left,'unsupported assignment target');
    }else if(ts.isReturnStatement(n)&&n.expression){const v=expr(n.expression,s,out);if(v.kind!==retKind)fail(n,'return type mismatch');const result=temp(out,v.kind,v.code);reclaim(s,[],out,n,true);out.push(`return ${result.code};`);stats.paths++;return;}
    else fail(n,`unsupported statement ${ts.SyntaxKind[n.kind]}`);
    reclaim(s,rest,out,n);return lower(rest,s,out,retKind);
  }
  const typeKind=(n)=>{if(n?.kind===ts.SyntaxKind.NumberKeyword)return 'num';if(n?.kind===ts.SyntaxKind.BooleanKeyword)return 'bool';fail(n||sf,'explicit number or boolean signature required');};
  for(const n of sf.statements){
    if(ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n))continue;
    if(!ts.isFunctionDeclaration(n)||!n.name||!n.body||!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)||n.modifiers.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword)||n.typeParameters||n.asteriskToken)fail(n,'only exported non-generic synchronous functions and type declarations');
    const name=n.name.text;if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||name.startsWith('axs_')||name==='main')fail(n,'unsupported export name');
    const ret=typeKind(n.type), args=[], paramKinds=[],s={vars:new Map(),heap:new Map(),path:[name]},out=[];
    for(const p of n.parameters){if(!ts.isIdentifier(p.name)||p.initializer||p.dotDotDotToken||p.questionToken)fail(p,'unsupported parameter');const k=typeKind(p.type),a=`arg${args.length}`;args.push(`${ctype(k)} ${a}`);paramKinds.push(k);s.vars.set(symbol(p.name),scalar(k,a));}
    paths=1;lower([...n.body.statements],s,out,ret);exports.push({name,ret,paramKinds});functions.push(`${target==='wasm'?`__attribute__((export_name("${name}"))) `:''}${ctype(ret)} axs_fn_${name}(${args.join(', ')||'void'}) {\n${out.map(x=>'  '+x).join('\n')}\n}`);
  }
  if(!functions.length)throw Error('AXS102: no exported functions');
  const fields=[...fieldNames.values()].map(f=>`  ${ctype(f.kind)} ${f.name};`).join('\n')||'  unsigned char unused;';
  const pre=target==='native'?'#include <stdlib.h>\n':'';
  const c=pre+`typedef struct Obj Obj;\nstruct Obj {\n${fields}\n};\n`+(target==='native'?'static Obj *axs_alloc(void) { Obj *p = malloc(sizeof(Obj)); if (!p) abort(); return p; }\n':'')+functions.join('\n\n')+'\n';
  verifyRust(certificates);
  return {c,certificates,stats,target,exports};
}
