// TypeScript Compiler API frontend. The Rust compiler checks the resulting HIR
// independently for supported value kinds, control-flow and memory invariants.
import path from 'node:path';
import {ts} from './compiler.mjs';
export function extractHIR(file) {
  file=path.resolve(file);
  const program=ts.createProgram([file],{strict:true,noEmit:true,target:ts.ScriptTarget.ES2022,types:[],skipLibCheck:true});
  const sf=program.getSourceFile(file);
  if(!sf)throw Error('AXS frontend: file not found');
  const checker=program.getTypeChecker();
  const diagnostics=ts.getPreEmitDiagnostics(program);
  if(diagnostics.length)throw Error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>process.cwd(),getNewLine:()=>'\n'}));
  const span=n=>{const p=sf.getLineAndCharacterOfPosition(n.getStart(sf));return path.relative(process.cwd(),file)+':'+(p.line+1)+':'+(p.character+1);};
  const fail=(n,msg)=>{throw Error('AXS100 '+span(n)+': '+msg);};
  const syms=new Map(), funcs=new Map();let next=0;
  function id(n,shorthand=false) {
    const sym=shorthand?checker.getShorthandAssignmentValueSymbol(n):checker.getSymbolAtLocation(n);
    if(!sym)fail(n,'unresolved binding');
    if(!syms.has(sym))syms.set(sym,next++);
    return syms.get(sym);
  }
  const num=x=>{if(!Number.isFinite(x))throw Error('AXS non-finite literal');const b=Buffer.alloc(8);b.writeDoubleBE(x);return {op:'num',bits:b.toString('hex')};};
  const kind=n=>{
    if(n?.kind===ts.SyntaxKind.NumberKeyword)return 'num';
    if(n?.kind===ts.SyntaxKind.BooleanKeyword)return 'bool';
    fail(n||sf,'explicit number or boolean signature required');
  };
  const name=n=>{if(ts.isIdentifier(n)||ts.isStringLiteral(n)){if(n.text.startsWith('$axs
  for(const n of sf.statements) {
    if(ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n))continue;
    if(!ts.isFunctionDeclaration(n)||!n.name||!n.body||n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword))fail(n,'only plain synchronous functions and type declarations are supported');
    const sym=checker.getSymbolAtLocation(n.name);
    if(!sym||funcs.has(sym))fail(n,'duplicate or unresolved function');
    funcs.set(sym,n.name.text);
  }
  function expr(n){
    if(ts.isParenthesizedExpression(n))return expr(n.expression);
    if(ts.isNumericLiteral(n))return num(Number(n.text.replaceAll('_','')));
    if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:n.kind===ts.SyntaxKind.TrueKeyword};
    if(n.kind===ts.SyntaxKind.NullKeyword)return {op:'null'};
    if(ts.isIdentifier(n))return {op:'var',id:id(n)};
    if(ts.isArrayLiteralExpression(n)){if(n.elements.length>4096||n.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e)))fail(n,'only dense fixed arrays');return {op:'array',items:n.elements.map(expr)};}
    if(ts.isElementAccessExpression(n)&&!n.questionDotToken)return {op:'get_index',object:expr(n.expression),index:index(n.argumentExpression)};
    if(ts.isObjectLiteralExpression(n)){
      return {op:'object',fields:n.properties.map(p=>{
        if(ts.isPropertyAssignment(p))return {name:name(p.name),value:expr(p.initializer)};
        if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer)return {name:p.name.text,value:{op:'var',id:id(p,true)}};
        fail(p,'unsupported object member');
      })};
    }
    if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken)return {op:'get',object:expr(n.expression),field:n.name.text};
    if(ts.isPrefixUnaryExpression(n)&&[ts.SyntaxKind.MinusToken,ts.SyntaxKind.ExclamationToken].includes(n.operator))
      return {op:'unary',operator:n.operator===ts.SyntaxKind.MinusToken?'-':'!',value:expr(n.operand)};
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(op==='**'&&(!ts.isNumericLiteral(n.right)||Number(n.right.text)!==2))fail(n,'only exponent 2 supported');
      if(!['+','-','*','/','<','>','<=','>=','===','!==','&&','||','**'].includes(op))fail(n,'unsupported expression operator '+op);
      return {op:'binary',operator:op,left:expr(n.left),right:expr(n.right)};
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&['min','max'].includes(n.expression.name.text)&&n.arguments.length===2&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      const sym=checker.getSymbolAtLocation(n.expression.expression);
      if(!sym?.declarations?.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile())))fail(n,'Math must resolve to the standard library');
      return {op:'binary',operator:n.expression.name.text,left:expr(n.arguments[0]),right:expr(n.arguments[1])};
    }
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&!n.questionDotToken&&!n.typeArguments){
      const f=funcs.get(checker.getSymbolAtLocation(n.expression));
      if(!f)fail(n,'only statically resolved local scalar function calls are supported');
      return {op:'call',function:f,args:n.arguments.map(expr)};
    }
    fail(n,'unsupported expression '+ts.SyntaxKind[n.kind]);
  }
  const node=(n,v)=>({span:span(n),...v});
  function declarations(n){
    if(!(n.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))fail(n,'var is unsupported');
    return n.declarations.map(d=>{
      if(!ts.isIdentifier(d.name)||!d.initializer)fail(d,'initialized local identifier required');
      return node(d,{op:'let',id:id(d.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:expr(d.initializer)});
    });
  }
  function effect(n){
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(op==='='){
        if(ts.isIdentifier(n.left))return node(n,{op:'assign',id:id(n.left),value:expr(n.right)});
        if(ts.isElementAccessExpression(n.left)&&!n.left.questionDotToken)return node(n,{op:'set_index',object:expr(n.left.expression),index:index(n.left.argumentExpression),value:expr(n.right)});
        if(ts.isPropertyAccessExpression(n.left)&&!n.left.questionDotToken)return node(n,{op:'set',object:expr(n.left.expression),field:n.left.name.text,value:expr(n.right)});
        fail(n,'unsupported assignment target');
      }
      if(['+=','-=','*=','/='].includes(op)&&ts.isIdentifier(n.left)){
        return node(n,{op:'assign',id:id(n.left),value:{op:'binary',operator:op[0],left:expr(n.left),right:expr(n.right)}});
      }
    }
    if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&ts.isIdentifier(n.operand)){
      return node(n,{op:'assign',id:id(n.operand),value:{op:'binary',operator:n.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',left:expr(n.operand),right:num(1)}});
    }
    if(ts.isCallExpression(n))return node(n,{op:'eval',value:expr(n)});
    fail(n,'unsupported statement expression');
  }
  function stmts(n){
    if(ts.isBlock(n))return n.statements.flatMap(stmts);
    if(ts.isVariableStatement(n))return declarations(n.declarationList);
    if(ts.isExpressionStatement(n))return [effect(n.expression)];
    if(ts.isReturnStatement(n)&&n.expression)return [node(n,{op:'return',value:expr(n.expression)})];
    if(ts.isIfStatement(n))return [node(n,{op:'if',cond:expr(n.expression),yes:stmts(n.thenStatement),no:n.elseStatement?stmts(n.elseStatement):[]})];
    if(ts.isWhileStatement(n))return [node(n,{op:'while',cond:expr(n.expression),body:stmts(n.statement)})];
    if(ts.isForStatement(n)){
      const init=n.initializer?(ts.isVariableDeclarationList(n.initializer)?declarations(n.initializer):[effect(n.initializer)]):[];
      const body=stmts(n.statement);
      if(n.incrementor)body.push(effect(n.incrementor));
      return [node(n,{op:'block',body:[...init,node(n,{op:'while',cond:n.condition?expr(n.condition):{op:'bool',value:true},body})]})];
    }
    fail(n,'unsupported statement '+ts.SyntaxKind[n.kind]);
  }
  const functions=[],inline_functions=[];
  for(const n of sf.statements){
    if(!ts.isFunctionDeclaration(n))continue;
    const exported=!!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword);
    if(!exported&&(!primitive(n.type)||n.parameters.some(p=>!primitive(p.type)))){
      const params=n.parameters.map(p=>{if(!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken)fail(p,'unsupported inline parameter');return id(p.name);});
      inline_functions.push({name:n.name.text,params,body:stmts(n.body)});continue;
    }
    const params=n.parameters.map(p=>{
      if(!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken)fail(p,'unsupported parameter');
      return {id:id(p.name),kind:kind(p.type)};
    });
    functions.push({name:n.name.text,exported:!!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword),params,ret:kind(n.type),body:stmts(n.body)});
  }
  return {version:1,functions,inline_functions};
}
))fail(n,'reserved internal field');return n.text;}fail(n,'fixed field name required');};
  const index=n=>{if(!ts.isNumericLiteral(n)||!Number.isSafeInteger(Number(n.text))||Number(n.text)<0||Number(n.text)>4095)fail(n,'fixed array index must be an integer literal in 0..4095');return Number(n.text);};
  const primitive=n=>[ts.SyntaxKind.NumberKeyword,ts.SyntaxKind.BooleanKeyword].includes(n?.kind);
  for(const n of sf.statements) {
    if(ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n))continue;
    if(!ts.isFunctionDeclaration(n)||!n.name||!n.body||n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword))fail(n,'only plain synchronous functions and type declarations are supported');
    const sym=checker.getSymbolAtLocation(n.name);
    if(!sym||funcs.has(sym))fail(n,'duplicate or unresolved function');
    funcs.set(sym,n.name.text);
  }
  function expr(n){
    if(ts.isParenthesizedExpression(n))return expr(n.expression);
    if(ts.isNumericLiteral(n))return num(Number(n.text.replaceAll('_','')));
    if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:n.kind===ts.SyntaxKind.TrueKeyword};
    if(n.kind===ts.SyntaxKind.NullKeyword)return {op:'null'};
    if(ts.isIdentifier(n))return {op:'var',id:id(n)};
    if(ts.isObjectLiteralExpression(n)){
      return {op:'object',fields:n.properties.map(p=>{
        if(ts.isPropertyAssignment(p))return {name:name(p.name),value:expr(p.initializer)};
        if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer)return {name:p.name.text,value:{op:'var',id:id(p,true)}};
        fail(p,'unsupported object member');
      })};
    }
    if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken)return {op:'get',object:expr(n.expression),field:n.name.text};
    if(ts.isPrefixUnaryExpression(n)&&[ts.SyntaxKind.MinusToken,ts.SyntaxKind.ExclamationToken].includes(n.operator))
      return {op:'unary',operator:n.operator===ts.SyntaxKind.MinusToken?'-':'!',value:expr(n.operand)};
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(op==='**'&&(!ts.isNumericLiteral(n.right)||Number(n.right.text)!==2))fail(n,'only exponent 2 supported');
      if(!['+','-','*','/','<','>','<=','>=','===','!==','&&','||','**'].includes(op))fail(n,'unsupported expression operator '+op);
      return {op:'binary',operator:op,left:expr(n.left),right:expr(n.right)};
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&['min','max'].includes(n.expression.name.text)&&n.arguments.length===2&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      const sym=checker.getSymbolAtLocation(n.expression.expression);
      if(!sym?.declarations?.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile())))fail(n,'Math must resolve to the standard library');
      return {op:'binary',operator:n.expression.name.text,left:expr(n.arguments[0]),right:expr(n.arguments[1])};
    }
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&!n.questionDotToken&&!n.typeArguments){
      const f=funcs.get(checker.getSymbolAtLocation(n.expression));
      if(!f)fail(n,'only statically resolved local scalar function calls are supported');
      return {op:'call',function:f,args:n.arguments.map(expr)};
    }
    fail(n,'unsupported expression '+ts.SyntaxKind[n.kind]);
  }
  const node=(n,v)=>({span:span(n),...v});
  function declarations(n){
    if(!(n.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))fail(n,'var is unsupported');
    return n.declarations.map(d=>{
      if(!ts.isIdentifier(d.name)||!d.initializer)fail(d,'initialized local identifier required');
      return node(d,{op:'let',id:id(d.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:expr(d.initializer)});
    });
  }
  function effect(n){
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(op==='='){
        if(ts.isIdentifier(n.left))return node(n,{op:'assign',id:id(n.left),value:expr(n.right)});
        if(ts.isPropertyAccessExpression(n.left)&&!n.left.questionDotToken)return node(n,{op:'set',object:expr(n.left.expression),field:n.left.name.text,value:expr(n.right)});
        fail(n,'unsupported assignment target');
      }
      if(['+=','-=','*=','/='].includes(op)&&ts.isIdentifier(n.left)){
        return node(n,{op:'assign',id:id(n.left),value:{op:'binary',operator:op[0],left:expr(n.left),right:expr(n.right)}});
      }
    }
    if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&ts.isIdentifier(n.operand)){
      return node(n,{op:'assign',id:id(n.operand),value:{op:'binary',operator:n.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',left:expr(n.operand),right:num(1)}});
    }
    if(ts.isCallExpression(n))return node(n,{op:'eval',value:expr(n)});
    fail(n,'unsupported statement expression');
  }
  function stmts(n){
    if(ts.isBlock(n))return n.statements.flatMap(stmts);
    if(ts.isVariableStatement(n))return declarations(n.declarationList);
    if(ts.isExpressionStatement(n))return [effect(n.expression)];
    if(ts.isReturnStatement(n)&&n.expression)return [node(n,{op:'return',value:expr(n.expression)})];
    if(ts.isIfStatement(n))return [node(n,{op:'if',cond:expr(n.expression),yes:stmts(n.thenStatement),no:n.elseStatement?stmts(n.elseStatement):[]})];
    if(ts.isWhileStatement(n))return [node(n,{op:'while',cond:expr(n.expression),body:stmts(n.statement)})];
    if(ts.isForStatement(n)){
      const init=n.initializer?(ts.isVariableDeclarationList(n.initializer)?declarations(n.initializer):[effect(n.initializer)]):[];
      const body=stmts(n.statement);
      if(n.incrementor)body.push(effect(n.incrementor));
      return [node(n,{op:'block',body:[...init,node(n,{op:'while',cond:n.condition?expr(n.condition):{op:'bool',value:true},body})]})];
    }
    fail(n,'unsupported statement '+ts.SyntaxKind[n.kind]);
  }
  const functions=[];
  for(const n of sf.statements){
    if(!ts.isFunctionDeclaration(n))continue;
    const params=n.parameters.map(p=>{
      if(!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken)fail(p,'unsupported parameter');
      return {id:id(p.name),kind:kind(p.type)};
    });
    functions.push({name:n.name.text,exported:!!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword),params,ret:kind(n.type),body:stmts(n.body)});
  }
  return {version:1,functions};
}
