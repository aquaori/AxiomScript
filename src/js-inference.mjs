// Closed-world candidate inference for unannotated JavaScript. Virtual
// JSDoc is checked by TypeScript; it is not a certificate of runtime types.
// Source bytes are preserved, and the independently typed backends remain
// responsible for proving every emitted operation.
export function inferCheckedJS(ts,file,options,host,initial){
 const originals=new Map(),inferred=new Map(),key=p=>host.getCanonicalFileName(p),entry=key(file);
 const originalGet=host.getSourceFile.bind(host);
 const numeric=t=>!!(t?.flags&ts.TypeFlags.NumberLike);
 const format=(checker,t,depth=0)=>{
  if(!t||depth>5)return null;
  if(numeric(t))return 'number';
  if(t.flags&ts.TypeFlags.Undefined)return 'undefined';
  if(t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike))return 'boolean';
  if(t.isUnion()){
   const defined=t.types.filter(x=>!(x.flags&ts.TypeFlags.Undefined));
   if(defined.length===1&&defined.length!==t.types.length){const v=format(checker,defined[0],depth+1);return v?'('+v+')|undefined':null;}
   return null;
  }
  if(checker.isArrayType(t)){const v=format(checker,checker.getTypeArguments(t)[0],depth+1);return v?(/^[a-z]+(?:\[\])*$/.test(v)?v:'('+v+')')+'[]':null;}
  const calls=checker.getSignaturesOfType(t,ts.SignatureKind.Call);
  if(calls.length===1&&calls[0].declaration&&!calls[0].typeParameters?.length){
   const sig=calls[0],ps=sig.getParameters(),fixed=[];
   for(const p of ps){
    const d=p.valueDeclaration;if(!d||d.questionToken||d.initializer)return null;
    if(d.dotDotDotToken){const r=checker.getTypeOfSymbolAtLocation(p,d);if(!checker.isArrayType(r)||!(checker.getTypeArguments(r)[0]?.flags&ts.TypeFlags.Unknown))return null;break;}
    const v=format(checker,checker.getTypeOfSymbolAtLocation(p,d),depth+1);if(!v)return null;fixed.push(v);
   }
   const ret=format(checker,checker.getReturnTypeOfSignature(sig),depth+1);
   // Extra JS arguments are still evaluated by the lowering. The rest lane
   // is only for call checking, not a runtime function-value representation.
   if(ret)return '('+fixed.map((t,i)=>'a'+i+':'+t).concat('...extra:unknown[]').join(',')+')=>'+ret;
  }
  return null;
 };
 const join=values=>{
  const v=new Set();let absent=false;
  for(const x of values){if(x==='undefined'){absent=true;continue;}if(x.startsWith('(')&&x.endsWith(')|undefined')){absent=true;v.add(x.slice(1,-11));}else v.add(x);}
  if(v.size!==1)return null;const t=[...v][0];
  return absent?'('+t+')|undefined':t;
 };
 let program=initial,rounds=0;
 while(rounds<12){
  const checker=program.getTypeChecker(),functions=new Map(),byDecl=new Map(),byParam=new Map();
  const resolve=n=>{const s=checker.getSymbolAtLocation(n);return s&&(s.flags&ts.SymbolFlags.Alias)?checker.getAliasedSymbol(s):s;};
  for(const source of program.getSourceFiles()){
   const k=key(source.fileName);
   if(source.isDeclarationFile||k===entry||!/(?:\.js|\.mjs|\.cjs)$/.test(source.fileName)||program.isSourceFileDefaultLibrary(source))continue;
   if(!originals.has(k))originals.set(k,source.text);
   let ordinal=0;
   for(const n of source.statements){
    if(!ts.isFunctionDeclaration(n))continue;
    const id=k+':'+ordinal++;
    if(!n.body||n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind))||n.parameters.some(p=>!ts.isIdentifier(p.name)||p.dotDotDotToken))continue;
    if(!inferred.has(id)&&ts.getJSDocTags(n).length)continue;
    const row={id,k,n,params:n.parameters.map((p,i)=>({p,name:p.name.text,old:inferred.get(id)?.params[i],observed:new Set(),usage:new Set(),omitted:false}))};
    functions.set(id,row);byDecl.set(n,row);
    for(const p of row.params){const sym=resolve(p.p.name);if(sym)byParam.set(sym,p);}
   }
  }
  let classOrdinal=0;
  for(const source of program.getSourceFiles()){
   const k=key(source.fileName);
   if(source.isDeclarationFile||k===entry||!/(?:\.js|\.mjs|\.cjs)$/.test(source.fileName)||program.isSourceFileDefaultLibrary(source))continue;
   let co=0;
   for(const st of source.statements)if(ts.isClassDeclaration(st)){
    let methodOrdinal=0;
    for(const n of st.members)if(ts.isMethodDeclaration(n)){
     const id=k+':class:'+co+':'+methodOrdinal++;
     if(!n.body||n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>![ts.SyntaxKind.PublicKeyword,ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ProtectedKeyword].includes(m.kind))||n.parameters.some(p=>!ts.isIdentifier(p.name)||p.dotDotDotToken))continue;
     if(!inferred.has(id)&&ts.getJSDocTags(n).length)continue;
     const row={id,k,n,params:n.parameters.map((p,i)=>({p,name:p.name.text,old:inferred.get(id)?.params[i],observed:new Set(),usage:new Set(),omitted:false}))};
     functions.set(id,row);byDecl.set(n,row);
     for(const p of row.params){const sym=resolve(p.p.name);if(sym)byParam.set(sym,p);}
    }
    co++;
   }
  }
  function observe(row,args){
   if(!row||args.length>row.params.length)return;
   for(const [i,p] of row.params.entries()){
    if(i>=args.length){p.omitted=true;continue;}
    const v=format(checker,checker.getTypeAtLocation(args[i]));if(v)p.observed.add(v);
   }
  }
  function scan(n){
   if(ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments&&!n.arguments.some(ts.isSpreadElement)){
    const sig=checker.getResolvedSignature(n);observe(byDecl.get(sig?.declaration),n.arguments);
   }
   if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&!n.questionDotToken&&!n.typeArguments&&!n.arguments.some(ts.isSpreadElement)){
    const sig=checker.getResolvedSignature(n),param=byParam.get(resolve(n.expression));
    if(param){
     // Calls through a statically named default also constrain that
     // function. Inference never assumes the default is the actual value.
     if(param.p.initializer&&ts.isIdentifier(param.p.initializer)){
      const d=resolve(param.p.initializer)?.valueDeclaration;observe(byDecl.get(d),n.arguments);
     }
     const args=n.arguments.map(a=>format(checker,checker.getTypeAtLocation(a)));
     let ret=format(checker,checker.getContextualType(n));
     if(!ret&&ts.isPrefixUnaryExpression(n.parent)&&n.parent.operand===n&&n.parent.operator===ts.SyntaxKind.PlusToken)ret='number';
     if(!ret&&ts.isBinaryExpression(n.parent)&&n.parent.right===n&&n.parent.operatorToken.kind===ts.SyntaxKind.EqualsToken)ret=format(checker,checker.getTypeAtLocation(n.parent.left));
     if(ret&&ret!=='undefined'&&args.every(Boolean))param.usage.add('('+args.map((t,i)=>'a'+i+':'+t).concat('...extra:unknown[]').join(',')+')=>'+ret);
    }
    // A parameter forwarded to an already checked function inherits a
    // candidate from that call's declared formal type, not its result.
    if(sig)for(const [i,a] of n.arguments.entries())if(ts.isIdentifier(a)){
     const p=byParam.get(resolve(a)),formal=sig.getParameters()[i];
     if(p&&formal?.valueDeclaration){const t=format(checker,checker.getTypeOfSymbolAtLocation(formal,formal.valueDeclaration));if(t)p.usage.add(t);}
    }
   }
   ts.forEachChild(n,scan);
  }
  for(const source of program.getSourceFiles())if(!source.isDeclarationFile&&!program.isSourceFileDefaultLibrary(source))scan(source);
  let changed=false;
  for(const row of functions.values()){
   const ps=row.params.map(p=>{
    const existing=p.old?.type,observed=join(p.observed),used=join(p.usage);
    // Explicit observations take priority. Default parameters have their
    // own initializer type, so we need not invent a callable annotation.
    let type=observed||existing||(!p.p.initializer?used:null);
    if(p.observed.size&&p.observed.size>1&&!observed&&![...p.observed].every(v=>v==='undefined'))type=null;
    const optional=!!(p.omitted||p.observed.has('undefined')||p.old?.optional)&&!p.p.initializer;
    if(type==='undefined')type=null;
    return {name:p.name,type,optional};
   });
   if(!ps.some(p=>p.type))continue;
   const old=inferred.get(row.id),updated={file:row.k,params:ps};
   if(JSON.stringify(old)!==JSON.stringify(updated)){inferred.set(row.id,updated);changed=true;}
  }
  if(!changed)break;
  rounds++;
  const virtual=new Map();
  for(const [k,source] of originals){
   const parsed=ts.createSourceFile(k,source,options.target,true,ts.ScriptKind.JS),patches=[];let ordinal=0;
   for(const n of parsed.statements)if(ts.isFunctionDeclaration(n)){
    const row=inferred.get(k+':'+ordinal++);
    if(row)patches.push({at:n.getStart(parsed),text:'\n/** '+row.params.filter(p=>p.type).map(p=>'@param {'+(p.optional?'('+p.type+')=':p.type)+'} '+p.name).join(' ')+' */\n'});
   }
   let classOrdinal=0;
   for(const st of parsed.statements)if(ts.isClassDeclaration(st)){
    let methodOrdinal=0;
    for(const n of st.members)if(ts.isMethodDeclaration(n)){
     const row=inferred.get(k+':class:'+classOrdinal+':'+methodOrdinal++);
     if(row)patches.push({at:n.getStart(parsed),text:'\n/** '+row.params.filter(p=>p.type).map(p=>'@param {'+(p.optional?'('+p.type+')=':p.type)+'} '+p.name).join(' ')+' */\n'});
    }
    classOrdinal++;
   }
   let text=source;for(const p of patches.sort((a,b)=>b.at-a.at))text=text.slice(0,p.at)+p.text+text.slice(p.at);
   if(patches.length)virtual.set(k,text);
  }
  host.getSourceFile=(name,language,onError,createNew)=>{
   const content=virtual.get(key(name));return content===undefined?originalGet(name,language,onError,createNew):ts.createSourceFile(name,content,language,true,ts.ScriptKind.JS);
  };
  program=ts.createProgram([file],options,host);
 }
 // A final checked specialization of pure scalar predicates. This is
 // a semantics-preserving virtual source transform, not a diagnostic
 // exclusion: rebuild checkJs on the transformed body and retain every
 // diagnostic it produces. Only immutable parameters with an inferred
 // numeric/undefined domain may prove a predicate. Their helper ABI is
 // independently kind-checked by the backend.
 const folds=[],numericCoercions=[],specialized=new Map(),checker=program.getTypeChecker();
 const diagnostics=ts.getPreEmitDiagnostics(program);
 for(const source of program.getSourceFiles()){
  const k=key(source.fileName);if(!originals.has(k))continue;
  const patches=[];
  for(const fn of source.statements){
   if(!ts.isFunctionDeclaration(fn)||!fn.body)continue;
   const eligible=new Map();
   for(const p of fn.parameters){
    if(!ts.isIdentifier(p.name))continue;
    const sym=checker.getSymbolAtLocation(p.name),t=checker.getTypeAtLocation(p.name),parts=t.isUnion()?t.types:[t];
    if(!sym||!parts.some(numeric)||!parts.every(x=>numeric(x)||x.flags&ts.TypeFlags.Undefined))continue;
    let safe=true;
    function check(x){
     if(ts.isIdentifier(x)&&checker.getSymbolAtLocation(x)===sym){
      const q=x.parent;
      if(ts.isBinaryExpression(q)&&q.left===x&&q.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&q.operatorToken.kind<=ts.SyntaxKind.LastAssignment||
         (ts.isPrefixUnaryExpression(q)||ts.isPostfixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator))safe=false;
      for(let a=q;a&&a!==fn;a=a.parent)if(ts.isFunctionLike(a))safe=false;
     }
     ts.forEachChild(x,check);
    }
    check(fn.body);if(safe)eligible.set(sym,{mayUndefined:parts.some(x=>x.flags&ts.TypeFlags.Undefined)});
   }
   const param=n=>ts.isIdentifier(n)?eligible.get(checker.getSymbolAtLocation(n)):null;
   function predicate(n){
    while(ts.isParenthesizedExpression(n))n=n.expression;
    if(!ts.isBinaryExpression(n))return null;
    const op=n.operatorToken.kind;
    if(op===ts.SyntaxKind.AmpersandAmpersandToken||op===ts.SyntaxKind.BarBarToken){
     const a=predicate(n.left);if(a===null)return null;
     return op===ts.SyntaxKind.AmpersandAmpersandToken?(a?predicate(n.right):false):(a?true:predicate(n.right));
    }
    if(![ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(op))return null;
    function equal(a,b){
     if(param(a)&&b.kind===ts.SyntaxKind.NullKeyword)return false;
     if(ts.isTypeOfExpression(a)&&param(a.expression)&&ts.isStringLiteral(b)){
      const p=param(a.expression);if(b.text==='number')return p.mayUndefined?null:true;if(b.text==='undefined')return p.mayUndefined?null:false;return false;
     }
     return null;
    }
    let v=equal(n.left,n.right);if(v===null)v=equal(n.right,n.left);
    return v===null?null:op===ts.SyntaxKind.ExclamationEqualsEqualsToken?!v:v;
   }
   function scan(n){
    if(n!==fn&&ts.isFunctionLike(n))return;
    if(ts.isConditionalExpression(n)){
     const v=predicate(n.condition);
     if(v!==null){const chosen=v?n.whenTrue:n.whenFalse,from=n.getStart(source),to=n.end;
      patches.push({from,to,text:'('+chosen.getText(source)+')'});
      folds.push({file:source.fileName,offset:from,condition:n.condition.getText(source),result:v,proof:'immutable scalar parameter domain'});return;
     }
    }
    ts.forEachChild(n,scan);
   }
   scan(fn.body);
  }
  // checkJs flags relational comparisons of number|undefined. JavaScript
  // defines them via ToNumber(undefined) == NaN. Make that conversion
  // explicit in the virtual typed program, then run the full checker again.
  // The compiler independently lowers only the standard Number intrinsic.
  const optionalNumeric=t=>t?.isUnion()&&t.types.some(numeric)&&t.types.some(x=>x.flags&ts.TypeFlags.Undefined)&&t.types.every(x=>numeric(x)||x.flags&ts.TypeFlags.Undefined);
  for(const d of diagnostics)if(d.file===source&&d.code===18048&&d.start!==undefined){
   let operand=null,other=null,operator=null;
   function locate(n){
    if(n.getStart(source)>d.start||n.end<d.start+(d.length??0))return;
    if(ts.isBinaryExpression(n)&&['<','>','<=','>='].includes(n.operatorToken.getText(source))){
     for(const [a,b] of [[n.left,n.right],[n.right,n.left]])if(a.getStart(source)===d.start&&a.end===d.start+(d.length??0)){operand=a;other=b;operator=n.operatorToken.getText(source);}
    }
    ts.forEachChild(n,locate);
   }
   locate(source);
   if(!operand){
    function locateArithmetic(n){
     if(n.getStart(source)>d.start||n.end<d.start+(d.length??0))return;
     if(ts.isBinaryExpression(n)&&['+','-','*','/','%','**'].includes(n.operatorToken.getText(source))){
      for(const [a,b] of [[n.left,n.right],[n.right,n.left]])if(a.getStart(source)===d.start&&a.end===d.start+(d.length??0)){operand=a;other=b;operator=n.operatorToken.getText(source);}
     }
     ts.forEachChild(n,locateArithmetic);
    }
    locateArithmetic(source);
   }
   if(!operand||!ts.isIdentifier(operand)||!optionalNumeric(checker.getTypeAtLocation(operand))||!(numeric(checker.getTypeAtLocation(other))||optionalNumeric(checker.getTypeAtLocation(other))))continue;
   const sym=checker.resolveName('Number',operand,ts.SymbolFlags.Value,false);
   if(!sym?.declarations?.length||!sym.declarations.every(x=>program.isSourceFileDefaultLibrary(x.getSourceFile())))continue;
   const from=operand.getStart(source),to=operand.end;
   if(patches.some(p=>from<p.to&&to>p.from))continue;
   patches.push({from,to,text:'Number('+operand.getText(source)+')'});
   numericCoercions.push({file:source.fileName,offset:from,operator,code:d.code,semantics:'standard ToNumber on number|undefined; rechecked virtual source'});
  }
  if(patches.length){let text=source.text;for(const p of patches.sort((a,b)=>b.from-a.from))text=text.slice(0,p.from)+p.text+text.slice(p.to);specialized.set(k,text);}
 }
 if(specialized.size){const previous=host.getSourceFile.bind(host);host.getSourceFile=(name,language,onError,createNew)=>specialized.has(key(name))?ts.createSourceFile(name,specialized.get(key(name)),language,true,ts.ScriptKind.JS):previous(name,language,onError,createNew);program=ts.createProgram([file],options,host);}
 return {program,originals,rounds,folds,numericCoercions,annotations:[...inferred.values()]};
}
