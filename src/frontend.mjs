import {lowerClosedGenerator} from './closed-generator.mjs';
// TypeScript Compiler API frontend. The Rust compiler checks the resulting HIR
// independently for supported value kinds, control-flow and memory invariants.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ts} from './compiler.mjs';
import {inferCheckedJS} from './js-inference.mjs';
import {projectScope,staticInitializer} from './project-modules.mjs';
import {lowerReadOnlyGraph} from './readonly-graph-hir.mjs';
export function extractHIR(file,{entries,valueEntries=[],graphNumeric=false,boundedMaps=false,dynamicMaps=false,optionalRecords=false,nativeClasses=false,finiteStringKeys=false,narrowArrays=false,nativeVectors=false,inferJS=false,denseArrays=false,projectRoot,projectConfig,persistentClass,graphStateClass,persistentRowCoalesce=false,persistentHeaderCache=false,nativeBitwise=false,byteBuffers=false,readonlyGraph=false}={}) {
  if(readonlyGraph&&(!entries?.length||inferJS||graphNumeric||persistentClass||graphStateClass||valueEntries.length))throw Error('read-only graph requires an explicit strict source slice');
  if(!Array.isArray(valueEntries)||new Set(valueEntries).size!==valueEntries.length||valueEntries.some(x=>typeof x!=='string'))throw Error('invalid value entries');
  if(entries!==undefined&&(!Array.isArray(entries)||!entries.length||new Set(entries).size!==entries.length||entries.some(x=>typeof x!=='string'||!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(x))))throw Error('invalid selected entries');
  file=path.resolve(file);
  const project=projectScope(ts,file,projectRoot,projectConfig,entries);
  const options={strict:true,noEmit:true,allowImportingTsExtensions:true,allowJs:true,checkJs:true,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,moduleResolution:ts.ModuleResolutionKind.Node10,types:[],skipLibCheck:true,...project?.options};
  const host=ts.createCompilerHost(options);
  if(project)host.getCurrentDirectory=()=>project.config?path.dirname(project.config):project.root;
  // Explicit relative JS imports refer to the actual runtime implementation
  // when it exists. Do not let an adjacent declaration file substitute for
  // executable source. All selected JS bodies remain subject to checkJs.
  const cache=ts.createModuleResolutionCache(host.getCurrentDirectory(),host.getCanonicalFileName,options);
  host.resolveModuleNames=(names,containingFile)=>names.map(spec=>{
    // Declaration modules must retain TypeScript's declaration-to-declaration
    // resolution. Their .js specifiers describe types, not executable imports.
    if(!/\.d\.(?:ts|mts|cts)$/.test(containingFile)&&/^\.\.?\//.test(spec)&&/\.(?:js|mjs|cjs)$/.test(spec)){
      const actual=path.resolve(path.dirname(containingFile),spec);
      if(host.fileExists(actual))return {resolvedFileName:actual,extension:actual.endsWith('.mjs')?ts.Extension.Mjs:actual.endsWith('.cjs')?ts.Extension.Cjs:ts.Extension.Js,isExternalLibraryImport:false};
    }
    return ts.resolveModuleName(spec,containingFile,options,host,cache).resolvedModule;
  });
  const initialProgram=ts.createProgram([file],options,host);
  const inferredJS=inferJS?inferCheckedJS(ts,file,options,host,initialProgram):null;
  const program=inferredJS?.program??initialProgram;
  const entry=program.getSourceFile(file);
  let sf=entry;
  if(!sf)throw Error('AXS frontend: file not found');
  const checker=program.getTypeChecker();
  // A resident call child may be linked through a checked re-export barrel.
  // Keep the barrel as the entry so every dependency and initializer is
  // audited; bind the public export to the actual resolved implementation
  // symbol instead of recompiling a leaf and skipping barrel initialization.
  const reexportABI=!!project&&(readonlyGraph==='owned'||readonlyGraph==='owned-inout');
  const entryExportNames=new Map();
  if(reexportABI){
    const entrySymbol=checker.getSymbolAtLocation(entry);
    if(entrySymbol)for(const exp of checker.getExportsOfModule(entrySymbol)){
      const name=exp.getName();if(!entries.includes(name))continue;
      const sym=exp.flags&ts.SymbolFlags.Alias?checker.getAliasedSymbol(exp):exp;
      if(checker.getTypeOnlyAliasDeclaration?.(exp)||!(sym.flags&ts.SymbolFlags.Value))throw Error('selected export must be a runtime value '+name);
      if(entryExportNames.has(sym))throw Error('multiple selected exports for one implementation');
      entryExportNames.set(sym,name);
    }
  }
  const explicitExportNames=new Set(entryExportNames.values());
  const diagnostics=ts.getPreEmitDiagnostics(program);
  const diagnosticFailure=ds=>{if(ds.length)throw Error(ts.formatDiagnosticsWithColorAndContext(ds,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>process.cwd(),getNewLine:()=>'\n'}));};
  if(!inferJS||!entries)diagnosticFailure(diagnostics);
  const span=n=>{const src=n.getSourceFile();const p=src.getLineAndCharacterOfPosition(n.getStart(src));return path.relative(process.cwd(),src.fileName)+':'+(p.line+1)+':'+(p.character+1);};
  const fail=(n,msg)=>{throw Error('AXS100 '+span(n)+': '+msg);};
  const syms=new Map(), funcs=new Map();let next=0;
  function id(n,shorthand=false) {
    const sym=shorthand?checker.getShorthandAssignmentValueSymbol(ts.isShorthandPropertyAssignment(n)?n:n.parent):checker.getSymbolAtLocation(n);
    if(!sym)fail(n,'unresolved binding');
    if(!syms.has(sym))syms.set(sym,next++);
    return syms.get(sym);
  }
  const optionalPrefix='__axs_optional_';
  const optionalField=(t,key)=>{const p=t&&checker.getPropertyOfType(t,key);if(!p||!(p.flags&ts.SymbolFlags.Optional))return false;const d=p.valueDeclaration||p.declarations?.[0];if(!d)return false;const v=checker.getTypeOfSymbolAtLocation(p,d),parts=v.isUnion()?v.types:[v];return parts.some(x=>x.flags&ts.TypeFlags.NumberLike)&&parts.every(x=>x.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.Undefined));};
  if(optionalRecords){function reserved(n){if((ts.isIdentifier(n)||ts.isStringLiteral(n))&&n.text.startsWith(optionalPrefix))fail(n,'reserved optional-field marker');ts.forEachChild(n,reserved);}reserved(entry);}
  const num=x=>{if(!Number.isFinite(x))throw Error('AXS non-finite literal');const b=Buffer.alloc(8);b.writeDoubleBE(x);return {op:'num',bits:b.toString('hex')};};
  const kind=n=>{
    if(n?.kind===ts.SyntaxKind.NumberKeyword)return 'num';
    if(n?.kind===ts.SyntaxKind.BooleanKeyword)return 'bool';
    if(bufferType(n))return 'buffer';
    fail(n||sf,'explicit number or boolean signature required');
  };
  const name=n=>{if(ts.isIdentifier(n)||ts.isStringLiteral(n)){if(n.text.startsWith('$axs$'))fail(n,'reserved internal field');return n.text;}fail(n,'fixed field name required');};
  const index=n=>{if(!ts.isNumericLiteral(n)||!Number.isSafeInteger(Number(n.text))||Number(n.text)<0||Number(n.text)>4095)fail(n,'fixed array index must be an integer literal in 0..4095');return Number(n.text);};
  const arrayType=n=>{const t=checker.getTypeAtLocation(n);return checker.isArrayType(t)||checker.isTupleType(t)||ts.isIdentifier(n)&&closedArraySymbols.has(resolve(n));};
  const float64ArrayType=n=>{const t=checker.getTypeAtLocation(n),sym=t?.aliasSymbol??t?.symbol;return sym?.getName?.()==='Float64Array'&&sym.declarations?.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile()));};
  const fixedIndex=n=>ts.isNumericLiteral(n)&&Number.isSafeInteger(Number(n.text))&&Number(n.text)>=0&&Number(n.text)<=4095;
  const builtin=n=>checker.getSymbolAtLocation(n)?.declarations?.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile()));
  const bufferType=n=>!!n&&ts.isTypeReferenceNode(n)&&ts.isIdentifier(n.typeName)&&n.typeName.text==='Float64Array'&&!n.typeArguments&&builtin(n.typeName);
  const primitive=n=>[ts.SyntaxKind.NumberKeyword,ts.SyntaxKind.BooleanKeyword].includes(n?.kind)||bufferType(n);
  const paramType=p=>p.type||ts.getJSDocType(p);
  const exactScalar=t=>t?.flags===ts.TypeFlags.Number?'num':t?.flags===ts.TypeFlags.Boolean?'bool':null;
  const paramKind=p=>{const t=paramType(p);if(t)return primitive(t)?kind(t):project?exactScalar(checker.getTypeFromTypeNode(t)):null;const inferred=checker.getTypeAtLocation(p.name);if(inferred.flags&ts.TypeFlags.NumberLike)return 'num';if(inferred.flags&ts.TypeFlags.BooleanLike||inferred.isUnion()&&inferred.types.every(x=>x.flags&ts.TypeFlags.BooleanLike))return 'bool';return null;};
  const scalarParam=p=>paramKind(p)!==null;
  const modules=[],seen=new Set(),initializing=new Set(),initOrder=[],imports=[],rows=[],constants=new Map(),staticValues=new Map(),builtinAliases=new Map(),deferredClasses=new Map(),valueFns=new Set(),valueAbi=[];
  const classes=new Map(),methods=new Map(),stringKeys=new Map();let thisId=null;
  let graphSpec=null,activeGraph=null;
  let persistentSpec=null,activePersistent=null,persistentLocals=new Map(),persistentLogical=null;
  let closedParams=new Map(),optionalLocals=new Set(),activeOptionalReturn=false,iteratorBindings=new Map(),iteratorValueSymbols=new Set();
  const optionalNumber=t=>!!t?.isUnion()&&t.types.some(x=>x.flags&ts.TypeFlags.Undefined)&&t.types.some(x=>x.flags&ts.TypeFlags.NumberLike)&&t.types.every(x=>x.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.Undefined));
  const optionalParam=p=>graphNumeric&&denseArrays&&optionalNumber(checker.getTypeAtLocation(p.name));
  const optionalReturn=n=>{const sig=checker.getSignatureFromDeclaration(n);return graphNumeric&&denseArrays&&sig&&optionalNumber(checker.getReturnTypeOfSignature(sig));};
  const undefinedValue=n=>ts.isIdentifier(n)&&n.text==='undefined'&&checker.getTypeAtLocation(n).flags===ts.TypeFlags.Undefined&&(!resolve(n)?.declarations?.length||builtin(n));
  const closedVariants=new Map(),closedArrows=new Map();
  let closedValueKinds=new Map(),closedArraySymbols=new Set();
  const callableKind=t=>{
    const parts=t?.isUnion()?t.types:[t],defined=parts.filter(x=>!(x.flags&ts.TypeFlags.Undefined));
    return defined.length===1&&checker.getSignaturesOfType(defined[0],ts.SignatureKind.Call).length===1?{optional:defined.length!==parts.length}:null;
  };
  const callableParam=p=>graphNumeric&&denseArrays&&!!callableKind(checker.getTypeAtLocation(p.name));
  const closedGeneric=row=>!!(row?.n.typeParameters?.length&&!row.n.asteriskToken&&!row.n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind))&&row.n.parameters.some(callableParam));
  const persistentMethods=new Map();
  const captureCells=new Map();
  let identityComparisons=new WeakMap(),typedSnapshots=new Map(),numericRests=new Map(),tupleBindings=new Map(),nullableRecords=new Map(),nullableReads=new WeakSet(),aggregateOutput=null;
  let grids=new Map(),gridAliases=new Map(),gridTransfers=new Map(),stableGridUsed=false;
  let recordBindings=new Map(),recordArrays=new Map(),recordViews=new Map(),closures=new Map(),maps=new Map(),narrow=new Map(),views=new Map(),unions=new Map(),vectors=new Map(),vectorCallbacks=[],hoistedVars=new Map();
  function visit(src){
    if((project||entries)&&initializing.has(src))fail(src,'cyclic runtime module initialization unsupported');
    if(seen.has(src))return;seen.add(src);initializing.add(src);modules.push(src);
    const dependency=(n,spec)=>{
      if(!spec||!ts.isStringLiteral(spec)||!project&&!/^\.\.?\//.test(spec.text)||n.attributes)fail(n,'only checked relative source modules are supported');
      const target=checker.getSymbolAtLocation(spec)?.declarations?.find(ts.isSourceFile);
      if(!target||target.isDeclarationFile||!/\.(?:ts|js|mjs|cjs)$/.test(target.fileName))fail(n,'relative import must resolve to a checked JS/TS source module');
      if(project&&!project.contains(target.fileName))fail(n,'runtime import outside closed project source scope');
      imports.push({from:path.relative(process.cwd(),src.fileName),to:path.relative(process.cwd(),target.fileName)});
      visit(target);
    };
    for(const n of src.statements){
      if(ts.isImportDeclaration(n)){
        if(n.importClause?.isTypeOnly)continue;
        if(!n.importClause||(!n.importClause.name&&!n.importClause.namedBindings)||(n.importClause.namedBindings&&!ts.isNamedImports(n.importClause.namedBindings)))fail(n,'only named/default relative source imports are supported');
        if(!project&&n.importClause.namedBindings&&ts.isNamedImports(n.importClause.namedBindings)&&!n.importClause.name&&n.importClause.namedBindings.elements.length&&n.importClause.namedBindings.elements.every(e=>e.isTypeOnly))continue;
        dependency(n,n.moduleSpecifier);
      }else if(ts.isExportDeclaration(n)){
        if(n.isTypeOnly||!project&&n.exportClause&&ts.isNamedExports(n.exportClause)&&n.exportClause.elements.length&&n.exportClause.elements.every(e=>e.isTypeOnly))continue;
        // Re-export barrels do not bypass source checking; every runtime
        // dependency is visited and its top-level initialization audited.
        if(src===entry&&!reexportABI)fail(n,'entry re-export ABI is not supported');
        if(n.exportClause&&!ts.isNamedExports(n.exportClause))fail(n,'namespace export unsupported');
        if(n.moduleSpecifier)dependency(n,n.moduleSpecifier);
      }
    }
    initializing.delete(src);initOrder.push(src);
  }
  visit(entry);
  const resolve=n=>{const sym=checker.getSymbolAtLocation(n);return sym&&(sym.flags&ts.SymbolFlags.Alias)?checker.getAliasedSymbol(sym):sym;};
  function literal(n){
    if(ts.isParenthesizedExpression(n))return literal(n.expression);
    if(ts.isNumericLiteral(n))return num(Number(n.text.replaceAll('_','')));
    if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:n.kind===ts.SyntaxKind.TrueKeyword};
    if(ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.MinusToken&&ts.isNumericLiteral(n.operand))return num(-Number(n.operand.text.replaceAll('_','')));
    return null;
  }
  // Internal defaults are closed scalar constants. They are materialized
  // only for omitted arguments, after every supplied argument is evaluated.
  function internalDefault(p){
    if(!p.initializer)return null;
    const v=literal(p.initializer)??(ts.isIdentifier(p.initializer)?constants.get(resolve(p.initializer)):null);
    return v&&v.op===paramKind(p)?structuredClone(v):null;
  }
  function register(n,nameNode,owner,source,moduleId){
    const anonymous=!nameNode&&source!==entry&&ts.isFunctionDeclaration(n)&&n.modifiers?.some(m=>m.kind===ts.SyntaxKind.DefaultKeyword);
    if(!anonymous&&(!nameNode||!ts.isIdentifier(nameNode))||!n.body)fail(n,'only named function implementations are supported');
    const unsupported=!!(n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind)));
    if(unsupported&&!project&&(!entries||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword,ts.SyntaxKind.AsyncKeyword].includes(m.kind))))fail(n,'only plain synchronous functions are supported');
    const sym=anonymous?checker.getExportsOfModule(checker.getSymbolAtLocation(source)).find(x=>x.getName()==='default'):checker.getSymbolAtLocation(nameNode);
    if(!sym||funcs.has(sym)||constants.has(sym))fail(n,'duplicate or unresolved function');
    const localName=anonymous?'__default_'+next++:nameNode.text;
    if(localName.startsWith('__axs_mod_')||localName.startsWith('__axs_closure_')||localName.startsWith('__axs_persist_'))fail(n,'reserved function name');
    const publicName=entryExportNames.get(sym);
    if(publicName&&source===entry&&publicName!==localName&&entries.includes(localName)&&!explicitExportNames.has(localName))fail(n,'multiple selected names for one implementation');
    if(publicName?.startsWith('__axs_mod_')||publicName?.startsWith('__axs_closure_')||publicName?.startsWith('__axs_persist_'))fail(n,'reserved exported function name');
    const functionName=publicName??(moduleId===0&&!explicitExportNames.has(localName)?localName:'__axs_mod_'+moduleId+'_'+localName);
    funcs.set(sym,functionName);
    const exported=!!publicName||source===entry&&(entries?entries.includes(nameNode.text)&&!explicitExportNames.has(localName):!!owner.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword));
    const valueABI=exported&&(valueEntries.includes(nameNode.text)||ts.getJSDocTags(owner).some(t=>t.tagName.text==='axsValue'))&&(n.parameters.some(p=>!scalarParam(p))||!returnKind(n));
    if(valueABI)valueFns.add(functionName);
    rows.push({n,source,functionName,exported,valueABI,unsupported});
  }
  // A closed Graph owner may hold scalar fields, independent numeric
  // vectors/grids and numeric Map/Set. State identities cannot escape.
  function registerGraphState(n,source){
    if(!project||source!==entry||graphSpec||!n.name||n.name.text!==graphStateClass||n.typeParameters||n.heritageClauses?.length||n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword))fail(n,'graph state requires a closed project entry class');
    const spec={className:n.name.text,fields:[],callbacks:[],methods:[],ctor:null},names=new Set();
    const privateField=m=>m.modifiers?.some(x=>x.kind===ts.SyntaxKind.PrivateKeyword)&&m.modifiers.every(x=>[ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ReadonlyKeyword].includes(x.kind));
    const numberBits=x=>{const v=literal(x)??(ts.isIdentifier(x)?constants.get(resolve(x)):null);if(v?.op!=='num')fail(x,'state initializer must be a closed numeric literal');return v.bits;};
    const ctor=n.members.find(ts.isConstructorDeclaration)??null;
    const ctorParams=new Map();
    if(ctor){
      if(!ctor.body||ctor.typeParameters||ctor.modifiers?.length)fail(ctor,'graph state constructor must be concrete and unmodified');
      for(const [index,p] of ctor.parameters.entries()){
        if(!ts.isIdentifier(p.name)||p.questionToken||p.dotDotDotToken||p.modifiers?.length)fail(p,'graph state constructor parameter must be an identifier');
        const t=checker.getTypeAtLocation(p.name),calls=checker.getSignaturesOfType(t,ts.SignatureKind.Call);
        if(calls.length){
          if(calls.length!==1||p.initializer)fail(p,'graph state callback constructor parameter must be required and monomorphic');
          const sig=calls[0],ps=sig.getParameters();
          if(ps.length!==1||!(checker.getTypeOfSymbolAtLocation(ps[0],p).flags&ts.TypeFlags.NumberLike))fail(p,'graph state callback requires one numeric parameter');
          const rt=checker.getReturnTypeOfSignature(sig),props=checker.getPropertiesOfType(rt);
          if(!(rt.flags&ts.TypeFlags.Object)||checker.getIndexInfosOfType(rt).length||!props.length||props.length>32)fail(p,'graph state callback requires a fixed record result');
          const fields=props.map(s=>{const ft=checker.getTypeOfSymbolAtLocation(s,p);return {name:s.getName(),kind:ft.flags&ts.TypeFlags.NumberLike?'num':ft.flags&ts.TypeFlags.StringLike?'string':ft.flags&ts.TypeFlags.BooleanLike?'bool':null};});
          if(fields.some(f=>!f.kind))fail(p,'graph state callback record fields must be scalar/string');
          ctorParams.set(resolve(p.name),{index,kind:'callback',fields,param:p});
        }else{
          const kind=paramKind(p);if(!['num','bool'].includes(kind))fail(p,'graph state constructor supports scalar or fixed-record callback parameters');
          const row={index,kind,param:p};
          if(p.initializer){const v=literal(p.initializer)??(ts.isIdentifier(p.initializer)?constants.get(resolve(p.initializer)):null);if(!v||v.op!==kind)fail(p.initializer,'graph state constructor default must be closed scalar');row.default=kind==='num'?v.bits:v.value;}
          ctorParams.set(resolve(p.name),row);
        }
      }
    }
    const ctorAssign=new Map();
    if(ctor)for(const s of ctor.body.statements){
      if(!ts.isExpressionStatement(s)||!ts.isBinaryExpression(s.expression)||s.expression.operatorToken.kind!==ts.SyntaxKind.EqualsToken||!ts.isPropertyAccessExpression(s.expression.left)||s.expression.left.expression.kind!==ts.SyntaxKind.ThisKeyword||!ts.isIdentifier(s.expression.right))fail(s,'graph state constructor body only supports direct parameter-to-field assignment');
      const f=resolve(s.expression.left.name),p=ctorParams.get(resolve(s.expression.right));if(!f||!p||ctorAssign.has(f))fail(s,'invalid or duplicate graph state constructor binding');
      ctorAssign.set(f,p);
    }
    for(const m of n.members){
      if(ts.isConstructorDeclaration(m))continue;
      if(!m.name||!ts.isIdentifier(m.name)||names.has(m.name.text)||['constructor','dispose','prototype','__proto__','then'].includes(m.name.text))fail(m,'invalid graph state member');
      const key=m.name.text;names.add(key);
      if(ts.isPropertyDeclaration(m)){
        if(!privateField(m)||m.questionToken||m.exclamationToken)fail(m,'graph state fields must be private owned data');
        const t=checker.getTypeAtLocation(m.name),e=m.initializer,elem=checker.isArrayType(t)?checker.getTypeArguments(t)[0]:null,nested=elem&&checker.isArrayType(elem)?checker.getTypeArguments(elem)[0]:null;
        let kind,initial,set=false,keyKind='number';
        const binding=ctorAssign.get(resolve(m.name));
        if(binding?.kind==='callback'){
          const sig=checker.getSignaturesOfType(t,ts.SignatureKind.Call);
          const fields=sig.length===1?checker.getPropertiesOfType(checker.getReturnTypeOfSignature(sig[0])).map(s=>{const ft=checker.getTypeOfSymbolAtLocation(s,m);return {name:s.getName(),kind:ft.flags&ts.TypeFlags.NumberLike?'num':ft.flags&ts.TypeFlags.StringLike?'string':ft.flags&ts.TypeFlags.BooleanLike?'bool':null};}):[];
          if(e||sig.length!==1||JSON.stringify(binding.fields)!==JSON.stringify(fields))fail(m,'graph callback field must exactly match its constructor callback');
          spec.callbacks.push({name:key,id:id(m.name),symbol:resolve(m.name),decl:m,index:spec.callbacks.length,param:binding.index,fields:binding.fields});
          continue;
        }
        if(binding){
          const fieldKind=t.flags&ts.TypeFlags.NumberLike?'num':t.flags&ts.TypeFlags.BooleanLike?'bool':null;
          if(binding.kind!==fieldKind)fail(m,'graph constructor field type mismatch');
          kind=binding.kind;const initialValue=e?(literal(e)??(ts.isIdentifier(e)?constants.get(resolve(e)):null)):null;if(e&&initialValue?.op!==kind)fail(m,'constructor field initializer must be closed scalar');initial=e?(kind==='num'?initialValue.bits:initialValue.value):(kind==='num'?'0000000000000000':false);
        }else if(!e)fail(m,'graph state field requires initializer or constructor binding');
        else if(elem?.flags===ts.TypeFlags.Number&&ts.isArrayLiteralExpression(e)){kind='vector';initial=e.elements.map(numberBits);}
        else if(nested?.flags===ts.TypeFlags.Number&&ts.isArrayLiteralExpression(e)){kind='grid';initial=e.elements.map(r=>{if(!ts.isArrayLiteralExpression(r))fail(r,'state grid rows must be dense fresh literals');return r.elements.map(numberBits);});}
        else if(nested?.flags===ts.TypeFlags.Number&&ts.isCallExpression(e)&&ts.isPropertyAccessExpression(e.expression)&&e.expression.name.text==='from'&&ts.isIdentifier(e.expression.expression)&&e.expression.expression.text==='Array'&&builtin(e.expression.expression)&&e.arguments.length===2){
          const [shape,cb]=e.arguments;
          if(!ts.isObjectLiteralExpression(shape)||shape.properties.length!==1||!ts.isPropertyAssignment(shape.properties[0])||name(shape.properties[0].name)!=='length'||!ts.isArrowFunction(cb)||cb.parameters.length||cb.modifiers?.length||cb.typeParameters)fail(e,'state grid requires constant Array.from fresh rows');
          const len=Buffer.from(numberBits(shape.properties[0].initializer),'hex').readDoubleBE();
          let r=cb.body;while(ts.isParenthesizedExpression(r)||ts.isAsExpression(r)||ts.isTypeAssertionExpression(r)||ts.isSatisfiesExpression(r))r=r.expression;
          if(!Number.isInteger(len)||len<0||len>4096||!ts.isArrayLiteralExpression(r)||r.elements.length)fail(e,'state grid Array.from requires empty fresh numeric rows');
          kind='grid';initial=Array.from({length:len},()=>[]);
        }else if(ts.isNewExpression(e)&&ts.isIdentifier(e.expression)&&['Map','Set'].includes(e.expression.text)&&builtin(e.expression)&&!e.arguments?.length){
          set=e.expression.text==='Set';const keys=e.typeArguments??[];
          if(keys.length!==(set?1:2)||!set&&keys[1].kind!==ts.SyntaxKind.NumberKeyword)fail(m,'state collection requires numeric values');
          if(keys[0].kind===ts.SyntaxKind.NumberKeyword)keyKind='number';
          else if(optionalNumber(checker.getTypeFromTypeNode(keys[0])))keyKind='optional';
          else fail(m,'state collection requires numeric keys');
          kind='map';initial=null;
        }else{const v=literal(e)??(ts.isIdentifier(e)?constants.get(resolve(e)):null);if(!v||!['num','bool'].includes(v.op)||!(v.op==='num'?t.flags&ts.TypeFlags.NumberLike:t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)))fail(m,'unsupported graph state field');kind=v.op;initial=kind==='num'?v.bits:v.value;}
        const slot=spec.fields.length;spec.fields.push({name:key,kind,initial,id:id(m.name),symbol:resolve(m.name),decl:m,slot,set,keyKind});
      }else if(ts.isMethodDeclaration(m)||ts.isGetAccessorDeclaration(m)){
        const accessor=ts.isGetAccessorDeclaration(m);if(accessor&&m.modifiers?.some(x=>x.kind===ts.SyntaxKind.PrivateKeyword))fail(m,'graph getter requires a public scalar result');
        const callbackParam=p=>{
          if(!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken||p.modifiers?.length)return null;
          const sigs=checker.getSignaturesOfType(checker.getTypeAtLocation(p.name),ts.SignatureKind.Call);
          if(sigs.length!==1)return null;const sig=sigs[0],ps=sig.getParameters();
          if(ps.length!==1||!(checker.getTypeOfSymbolAtLocation(ps[0],p).flags&ts.TypeFlags.NumberLike)||!(checker.getReturnTypeOfSignature(sig).flags&ts.TypeFlags.Void))return null;
          return {kind:'callback_void_num'};
        };
        if(!m.body||m.typeParameters||accessor&&m.parameters.length||!accessor&&m.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken||p.modifiers?.length||!['num','bool'].includes(paramKind(p))&&!callbackParam(p))||m.modifiers?.some(x=>![ts.SyntaxKind.PublicKeyword,ts.SyntaxKind.PrivateKeyword].includes(x.kind)))fail(m,'graph state methods require verified scalar/callback parameters');
        const exported=!m.modifiers?.some(x=>x.kind===ts.SyntaxKind.PrivateKeyword),functionName='__axs_persist_'+spec.className+'_'+key;
        if(exported&&!entries?.includes(functionName))fail(m,'graph state requires every public method selected');
        const sig=checker.getSignatureFromDeclaration(m),rt=checker.getReturnTypeOfSignature(sig);
        let ret=returnKind(m)??(rt.flags&ts.TypeFlags.Void?'void':optionalNumber(rt)?'opt_num':checker.isArrayType(rt)&&checker.getTypeArguments(rt)[0]?.flags&ts.TypeFlags.Number?'vector_num':null);
        if(m.asteriskToken){
          const yieldType=checker.getTypeArguments(rt)?.[0]??checker.getIndexTypeOfType(rt,ts.IndexKind.Number);
          if(!yieldType||!(yieldType.flags&ts.TypeFlags.NumberLike))fail(m,'graph generator must yield numbers');
          ret='iterator_num';
        }
        if(!ret||!['num','bool','void','opt_num','vector_num','iterator_num'].includes(ret))fail(m,'graph state method requires scalar, optional numeric, numeric vector, iterator or void result');
        const graphParams=m.parameters.map(p=>['num','bool'].includes(paramKind(p))?{kind:paramKind(p)}:callbackParam(p));
        const row={n:m,source,functionName,exported,valueABI:false,graphState:spec,method:key,graphRet:ret,graphParams,graphAccessor:accessor};persistentMethods.set(m,row);rows.push(row);
      }else fail(m,'unsupported graph state member');
    }
    const gridFor=n=>{
      n=unassert(n);if(!ts.isPropertyAccessExpression(n)||n.questionDotToken||n.expression.kind!==ts.SyntaxKind.ThisKeyword)return null;
      const f=spec.fields.find(f=>f.kind==='grid'&&f.symbol===resolve(n.name));return f??null;
    };
    const oneDecl=list=>ts.isVariableDeclarationList(list)&&list.declarations.length===1&&ts.isIdentifier(list.declarations[0].name)?list.declarations[0]:null;
    const projectDirect=row=>{
      const m=row.n,xs=m.body?.statements;if(!xs)return null;
      if(row.graphAccessor&&xs.length===1&&ts.isReturnStatement(xs[0])&&ts.isPropertyAccessExpression(xs[0].expression)&&xs[0].expression.name.text==='length'){
        const f=gridFor(xs[0].expression.expression);if(f)return {kind:'grid_size',slot:f.slot};
      }
      if(row.graphRet==='iterator_num'&&xs.length===1&&ts.isForOfStatement(xs[0])&&!xs[0].awaitModifier){
        const d=oneDecl(xs[0].initializer),f=gridFor(xs[0].expression),s=xs[0].statement;
        if(d&&f&&ts.isExpressionStatement(s)&&ts.isYieldExpression(s.expression)&&s.expression.asteriskToken&&ts.isIdentifier(s.expression.expression)&&resolve(s.expression.expression)===resolve(d.name))return {kind:'grid_iterator',slot:f.slot};
      }
      if(row.graphParams?.length===1&&row.graphParams[0]?.kind==='callback_void_num'&&row.graphRet==='void'&&xs.length===1&&ts.isForOfStatement(xs[0])&&!xs[0].awaitModifier){
        const outer=xs[0],bd=oneDecl(outer.initializer),f=gridFor(outer.expression),inner=ts.isBlock(outer.statement)&&outer.statement.statements.length===1?outer.statement.statements[0]:null;
        if(bd&&f&&ts.isForOfStatement(inner)&&!inner.awaitModifier&&ts.isIdentifier(inner.expression)&&resolve(inner.expression)===resolve(bd.name)){
          const rd=oneDecl(inner.initializer),st=inner.statement,c=ts.isExpressionStatement(st)&&ts.isCallExpression(st.expression)?st.expression:null,p=m.parameters[0];
          if(rd&&c&&ts.isIdentifier(c.expression)&&ts.isIdentifier(p.name)&&resolve(c.expression)===resolve(p.name)&&c.arguments.length===1&&ts.isIdentifier(c.arguments[0])&&resolve(c.arguments[0])===resolve(rd.name))return {kind:'grid_for_each',slot:f.slot};
        }
      }
      if(xs.length===2&&ts.isVariableStatement(xs[0])&&xs[0].declarationList.declarations.length===1&&ts.isReturnStatement(xs[1])){
        const d=xs[0].declarationList.declarations[0],init=d.initializer,ret=xs[1].expression;
        if(ts.isIdentifier(d.name)&&ts.isElementAccessExpression(init)&&!init.questionDotToken){
          const f=gridFor(init.expression),idx=init.argumentExpression;
          const outerLast=ts.isBinaryExpression(idx)&&idx.operatorToken.kind===ts.SyntaxKind.MinusToken&&ts.isPropertyAccessExpression(idx.left)&&idx.left.name.text==='length'&&gridFor(idx.left.expression)===f&&ts.isNumericLiteral(idx.right)&&Number(idx.right.text)===1;
          if(f&&outerLast&&ts.isElementAccessExpression(ret)&&ret.questionDotToken&&ts.isIdentifier(ret.expression)&&resolve(ret.expression)===resolve(d.name)&&ts.isBinaryExpression(ret.argumentExpression)&&ret.argumentExpression.operatorToken.kind===ts.SyntaxKind.MinusToken&&ts.isPropertyAccessExpression(ret.argumentExpression.left)&&ts.isIdentifier(ret.argumentExpression.left.expression)&&resolve(ret.argumentExpression.left.expression)===resolve(d.name)&&ret.argumentExpression.left.name.text==='length'&&ts.isNumericLiteral(ret.argumentExpression.right)&&Number(ret.argumentExpression.right.text)===1)return {kind:'grid_last_optional',slot:f.slot};
        }
      }
      return null;
    };
    const classRows=rows.filter(r=>r.graphState===spec);
    for(const row of classRows){row.graphProjection=projectDirect(row);if(row.graphProjection?.kind==='grid_last_optional')row.graphRet='opt_num';}
    for(const row of classRows)if(!row.graphProjection&&row.graphRet==='vector_num'){
      const xs=row.n.body?.statements;
      if(xs?.length===3&&ts.isVariableStatement(xs[0])&&xs[0].declarationList.declarations.length===1&&ts.isExpressionStatement(xs[1])&&ts.isReturnStatement(xs[2])){
        const d=xs[0].declarationList.declarations[0],call=ts.isCallExpression(xs[1].expression)?xs[1].expression:null;
        if(ts.isIdentifier(d.name)&&ts.isArrayLiteralExpression(d.initializer)&&!d.initializer.elements.length&&call&&ts.isPropertyAccessExpression(call.expression)&&call.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&call.arguments.length===1&&ts.isArrowFunction(call.arguments[0])&&ts.isIdentifier(xs[2].expression)&&resolve(xs[2].expression)===resolve(d.name)){
          const target=persistentMethods.get(checker.getResolvedSignature(call)?.declaration),cb=call.arguments[0],p=cb.parameters[0],body=cb.body;
          if(target?.graphProjection?.kind==='grid_for_each'&&ts.isIdentifier(p?.name)&&ts.isCallExpression(body)&&ts.isPropertyAccessExpression(body.expression)&&ts.isIdentifier(body.expression.expression)&&resolve(body.expression.expression)===resolve(d.name)&&body.expression.name.text==='push'&&body.arguments.length===1&&ts.isIdentifier(body.arguments[0])&&resolve(body.arguments[0])===resolve(p.name))row.graphProjection={kind:'grid_flatten',slot:target.graphProjection.slot};
        }
      }
    }
    if(ctor){
      for(const [field] of ctorAssign)if(!spec.fields.some(f=>f.symbol===field)&&!spec.callbacks.some(f=>f.symbol===field))fail(ctor,'graph constructor assigns an unknown state field');
      spec.ctor={params:ctor.parameters.map(p=>{const row=ctorParams.get(resolve(p.name));return row.kind==='callback'?{kind:'callback',fields:row.fields}:{kind:row.kind,...(Object.hasOwn(row,'default')?{default:row.default}:{})};}),bindings:spec.fields.flatMap(f=>{const b=ctorAssign.get(f.symbol);return b?[{slot:f.slot,param:b.index}]:[]}),...(spec.callbacks.length?{callbacks:spec.callbacks.map(c=>({slot:c.index,param:c.param,fields:c.fields}))}:{})};
    }
    graphSpec=spec;
  }
  const stateMember=n=>activeGraph&&ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&n.expression.kind===ts.SyntaxKind.ThisKeyword?activeGraph.fields.find(f=>f.symbol===resolve(n.name)):null;
  const stateCallback=n=>activeGraph&&ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&n.expression.kind===ts.SyntaxKind.ThisKeyword?activeGraph.callbacks?.find(f=>f.symbol===resolve(n.name)):null;
  const collectionSymbol=n=>ts.isIdentifier(n)?ts.isPropertyAccessExpression(n.parent)&&n.parent.name===n?null:resolve(n):stateMember(n)?.symbol;
  const stateMethod=n=>activeGraph&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&!n.questionDotToken&&!n.expression.questionDotToken&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword?persistentMethods.get(checker.getResolvedSignature(n)?.declaration):null;
  function stateMethodInvalidatesGrid(row,symbol,seen=new Set()){
    if(!row||seen.has(row))return false;seen.add(row);let bad=false;
    function scan(x){
      if(bad)return;
      if(ts.isBinaryExpression(x)&&x.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isPropertyAccessExpression(x.left)&&x.left.name.text==='length'){
        const recv=unassert(x.left.expression);
        if(ts.isPropertyAccessExpression(recv)&&recv.expression.kind===ts.SyntaxKind.ThisKeyword&&resolve(recv.name)===symbol&&ts.isNumericLiteral(x.right)&&Number(x.right.text)===0){bad=true;return;}
      }
      if(ts.isCallExpression(x)){
        const target=stateMethod(x);if(target&&stateMethodInvalidatesGrid(target,symbol,seen)){bad=true;return;}
      }
      if(x!==row.n&&ts.isFunctionLike(x))return;
      ts.forEachChild(x,scan);
    }
    scan(row.n.body);return bad;
  }
  // Persistent scalar-record class. Host owns the header and data buffers;
  // native methods borrow them synchronously, never retain a pointer.
  // No observable field/reference identity, dynamic dispatch, constructor
  // side effects or unbounded per-invocation append is admitted.
  function registerPersistent(n,source){
    if(!project||source!==entry||persistentSpec||!n.name||n.name.text!==persistentClass||n.typeParameters||n.heritageClauses?.length||n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword))fail(n,'persistent class requires a closed project entry class');
    const spec={className:n.name.text,fields:[],vectors:[],vector:null,methods:[]},names=new Set();
    const privateField=m=>m.modifiers?.some(x=>x.kind===ts.SyntaxKind.PrivateKeyword)&&m.modifiers.every(x=>[ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ReadonlyKeyword].includes(x.kind));
    for(const member of n.members){
      if(ts.isConstructorDeclaration(member)){if(!member.body||member.parameters.length||member.body.statements.length||member.modifiers?.length)fail(member,'persistent constructor must be implicit or empty');continue;}
      if(!member.name||!ts.isIdentifier(member.name)||names.has(member.name.text)||['constructor','dispose','__proto__','prototype'].includes(member.name.text))fail(member,'invalid persistent member name');
      const key=member.name.text;names.add(key);
      if(ts.isPropertyDeclaration(member)){
        if(!privateField(member)||!member.initializer||member.questionToken||member.exclamationToken)fail(member,'persistent fields must be private initialized data');
        const type=checker.getTypeAtLocation(member.name);
        if(checker.isArrayType(type)&&ts.isArrayLiteralExpression(member.initializer)&&!member.initializer.elements.length){
          if(spec.vectors.length>=16)fail(member,'persistent class vector count exceeds 16');
          const elem=checker.getTypeArguments(type)[0],fields=checker.getPropertiesOfType(elem).map(f=>({name:f.getName(),kind:checker.getTypeOfSymbolAtLocation(f,member).flags===ts.TypeFlags.Number&&!(f.flags&ts.SymbolFlags.Optional)&&/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(f.getName())&&f.getName()!=='__proto__'?'num':null}));
          if(!(elem.flags&ts.TypeFlags.Object)||checker.getIndexInfosOfType(elem).length||!fields.length||fields.length>32||fields.some(f=>!f.kind))fail(member,'persistent vector requires flat numeric records');
          spec.vectors.push({name:key,fields,width:fields.length,maxElements:Math.floor(10000000/fields.length),index:spec.vectors.length});
        }else{
          const init=literal(member.initializer);
          if(!init||!['num','bool'].includes(init.op))fail(member,'persistent scalar field requires number/boolean literal');
          spec.fields.push({name:key,kind:init.op,initial:init.op==='bool'?Number(init.value):Buffer.from(init.bits,'hex').readDoubleBE(),offset:spec.fields.length});
        }
      }else if(ts.isMethodDeclaration(member)){
        if(!member.body||member.typeParameters||member.asteriskToken||member.modifiers?.some(x=>![ts.SyntaxKind.PublicKeyword,ts.SyntaxKind.PrivateKeyword].includes(x.kind))||member.parameters.some(p=>!ts.isIdentifier(p.name)||p.questionToken||p.dotDotDotToken||p.modifiers?.length))fail(member,'persistent method must be synchronous with fixed parameters');
        const exported=!member.modifiers?.some(x=>x.kind===ts.SyntaxKind.PrivateKeyword);
        const functionName='__axs_persist_'+spec.className+'_'+key;
        if(exported&&!entries?.includes(functionName))fail(member,'persistent class requires every public method selected');
        const row={n:member,source,functionName,exported,valueABI:true,persistent:spec,method:key};
        persistentMethods.set(member,row);rows.push(row);
      }else fail(member,'unsupported persistent member');
    }
    if(!spec.vectors.length)fail(n,'persistent class requires numeric record vectors');
    for(const v of spec.vectors)v.countOffset=spec.fields.length+v.index;
    spec.vector=spec.vectors[0];spec.countOffset=spec.vector.countOffset;spec.headerLength=spec.fields.length+spec.vectors.length;persistentSpec=spec;
    // The reservation certificate counts every potentially executed append
    // on the closed private call graph. Sum branches conservatively. An
    // append-capable helper cannot be called in an unbounded loop.
    const visiting=new Set();
    function bound(row){
      if(row.appendBounds!==undefined)return row.appendBounds;
      if(visiting.has(row))fail(row.n,'recursive persistent method graph');
      visiting.add(row);const total=spec.vectors.map(()=>0);let hasCalls=false;
      function scan(x,loops=0,callbacks=0){
        if(ts.isCallExpression(x)&&ts.isPropertyAccessExpression(x.expression)){
          const callee=persistentMethods.get(checker.getResolvedSignature(x)?.declaration);
          const recv=x.expression.expression;
          if(callee){
            if(recv.kind!==ts.SyntaxKind.ThisKeyword||callee.exported||x.questionDotToken||x.expression.questionDotToken||x.typeArguments||callbacks)fail(x,'persistent call requires direct private receiver outside callbacks');
            const counts=bound(callee);if(loops&&counts.some(Boolean))fail(x,'persistent append through helper in loop lacks finite reservation proof');
            counts.forEach((count,i)=>total[i]+=count);hasCalls=true;
          }else if(x.expression.name.text==='push'&&ts.isPropertyAccessExpression(recv)&&recv.expression.kind===ts.SyntaxKind.ThisKeyword&&spec.vectors.some(v=>v.name===recv.name.text)){
            if(loops||callbacks)fail(x,'persistent append in loop/callback lacks a finite reservation proof');total[spec.vectors.find(v=>v.name===recv.name.text).index]++;
          }
        }
        const depth=loops+Number(ts.isIterationStatement(x,false)),nested=callbacks+Number(ts.isFunctionLike(x));
        ts.forEachChild(x,c=>scan(c,depth,nested));
      }
      scan(row.n.body);visiting.delete(row);
      if(total.some((x,i)=>!Number.isSafeInteger(x)||x>spec.vectors[i].maxElements))fail(row.n,'persistent reservation exceeds capacity');
      row.appendBounds=total;row.appendBound=total[0];row.hasCalls=hasCalls;return total;
    }
    for(const row of persistentMethods.values())bound(row);
    // A method call can invalidate the caller's cached logical length.
    // Keep header authoritative until an interprocedural cache proof exists.
    spec.hasMethodCalls=[...persistentMethods.values()].some(r=>r.hasCalls);
  }
  // Closed classes: statically resolved constructors and methods, no
  // prototype mutation, structural method dispatch, inheritance or escaping
  // callable identity. Represent an instance as a region-owned record.
  function registerClass(n,source,moduleId){
    if(!n.name||n.typeParameters||n.heritageClauses?.length)fail(n,'native class requires a local non-generic closed class');
    const sym=resolve(n.name),c={name:'__axs_class_'+next++,source,fields:[],ctor:null,methods:[],symbol:sym};
    if(!sym||classes.has(sym))fail(n,'duplicate class');
    const names=new Set();
    const addField=(at,key,value)=>{if(names.has(key)||['__proto__','constructor','prototype'].includes(key))fail(at,'duplicate or reserved class member');names.add(key);c.fields.push({name:key,value});};
    const allowedMods=(x,allowed)=>!(x.modifiers||[]).some(m=>!allowed.includes(m.kind));
    if(!allowedMods(n,[ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword]))fail(n,'native class requires a local non-generic closed class');
    const visibility=[ts.SyntaxKind.PublicKeyword,ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ProtectedKeyword,ts.SyntaxKind.ReadonlyKeyword];
    const parameter=p=>ts.isIdentifier(p.name)&&!p.initializer&&!p.questionToken&&!p.dotDotDotToken&&scalarParam(p)&&!bufferType(paramType(p))&&allowedMods(p,visibility);
    for(const m of n.members){
      if(ts.isConstructorDeclaration(m)){
        if(c.ctor||!m.body||m.typeParameters||!allowedMods(m,[])||!m.parameters.every(parameter))fail(m,'native class constructor requires scalar parameters and closed field initialization');
        c.ctor=m;
        const params=new Map(m.parameters.filter(p=>ts.isIdentifier(p.name)).map(p=>[resolve(p.name),p]));
        const initValue=x=>{
          const v=literal(x);if(v)return v;
          if(ts.isIdentifier(x)&&params.has(resolve(x)))return {op:'var',id:id(x)};
          if(ts.isNewExpression(x)&&ts.isIdentifier(x.expression)&&x.expression.text==='Float64Array'&&builtin(x.expression)&&!x.typeArguments&&x.arguments?.length===1){
            const a=x.arguments[0];
            if(ts.isNumericLiteral(a)&&Number.isSafeInteger(Number(a.text))&&Number(a.text)>=0&&Number(a.text)<=64)return {op:'typed_array',items:[],length:Number(a.text)};
            if(ts.isArrayLiteralExpression(a)&&a.elements.length<=64&&!a.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e))){const items=a.elements.map(literal);if(items.every(Boolean)&&items.every(y=>y.op==='num'))return {op:'typed_array',items,length:null};}
          }
          return null;
        };
        for(const st of m.body.statements){
          if(!ts.isExpressionStatement(st)||!ts.isBinaryExpression(st.expression)||st.expression.operatorToken.kind!==ts.SyntaxKind.EqualsToken||!ts.isPropertyAccessExpression(st.expression.left)||st.expression.left.expression.kind!==ts.SyntaxKind.ThisKeyword)fail(st,'native class constructor only allows direct this.field initialization');
          const key=st.expression.left.name.text,v=initValue(st.expression.right);if(!v)fail(st.expression.right,'native class constructor field requires scalar, parameter, or bounded Float64Array initializer');addField(st,key,v);
        }
      }else if(ts.isPropertyDeclaration(m)){
        if(!ts.isIdentifier(m.name)||!allowedMods(m,visibility)||m.questionToken||m.exclamationToken||!m.initializer)fail(m,'native class field requires a closed initializer');
        let v=literal(m.initializer);
        if(!v&&ts.isNewExpression(m.initializer)&&ts.isIdentifier(m.initializer.expression)&&m.initializer.expression.text==='Float64Array'&&builtin(m.initializer.expression)&&!m.initializer.typeArguments&&m.initializer.arguments?.length===1){
          const a=m.initializer.arguments[0];
          if(ts.isNumericLiteral(a)&&Number.isSafeInteger(Number(a.text))&&Number(a.text)>=0&&Number(a.text)<=64)v={op:'typed_array',items:[],length:Number(a.text)};
          else if(ts.isArrayLiteralExpression(a)&&a.elements.length<=64&&!a.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e))){const items=a.elements.map(literal);if(items.every(Boolean)&&items.every(x=>x.op==='num'))v={op:'typed_array',items,length:null};}
        }
        if(!v)fail(m,'native class field requires a scalar literal or bounded Float64Array initializer');addField(m,m.name.text,v);
      }else if(ts.isMethodDeclaration(m)){
        if(!ts.isIdentifier(m.name)||!m.body||m.typeParameters||m.asteriskToken||!allowedMods(m,visibility.slice(0,3))||!m.parameters.every(p=>parameter(p)&&!p.modifiers?.length)||names.has(m.name.text)||['constructor','__proto__','prototype'].includes(m.name.text))fail(m,'unsupported closed class method');
        names.add(m.name.text);
        const returns=[];function scanReturns(x){if(x!==m&&ts.isFunctionLike(x))return;if(ts.isReturnStatement(x))returns.push(x);ts.forEachChild(x,scanReturns);}scanReturns(m.body);const selfReturn=returns.length>0&&returns.every(r=>r.expression?.kind===ts.SyntaxKind.ThisKeyword);
        const ms=resolve(m.name),row={n:m,c,source,name:c.name+'_method_'+next++,receiver:next++,selfReturn};if(!ms||methods.has(ms))fail(m,'duplicate method');
        methods.set(ms,row);methods.set(m,row);c.methods.push(row);
      }else fail(m,'unsupported native class member');
    }
    if(c.ctor)for(const p of c.ctor.parameters)if(p.modifiers?.length)addField(p,p.name.text,{op:'var',id:id(p.name)});
    if(!c.fields.length)fail(n,'native class needs at least one data field');
    classes.set(sym,c);
  }
  // Restrict method dispatch to exact constructor-origin const bindings
  // (and this within a known method). Structural typing or type assertion
  // cannot establish constructor identity.
  function classOrigin(n,depth=0){
    if(depth>32)return null;
    if(ts.isParenthesizedExpression(n))return classOrigin(n.expression,depth+1);
    if(n.kind===ts.SyntaxKind.ThisKeyword)return activeClass;
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression))return classes.get(resolve(n.expression))||null;
    if(ts.isIdentifier(n)){
      const d=resolve(n)?.valueDeclaration;
      if(d&&ts.isVariableDeclaration(d)&&d.initializer&&(d.parent.flags&ts.NodeFlags.Const))return classOrigin(d.initializer,depth+1);
    }
    return null;
  }
  const methodOf=n=>{const sym=resolve(n);return methods.get(sym)||methods.get(sym?.valueDeclaration)||sym?.declarations?.map(d=>methods.get(d)).find(Boolean);};
  const callMethod=n=>methods.get(checker.getResolvedSignature(n)?.declaration)||methodOf(n.expression.name);
  function builtinAliasInit(n){
    if(!ts.isPropertyAccessExpression(n)||n.questionDotToken)return null;
    if(ts.isIdentifier(n.expression)&&n.expression.text==='Array'&&n.name.text==='prototype'&&builtin(n.expression))return {kind:'prototype',owner:'Array'};
    if(ts.isIdentifier(n.expression)){
      const base=builtinAliases.get(resolve(n.expression));
      if(base?.kind==='prototype'&&base.owner==='Array'&&['slice','map'].includes(n.name.text)&&builtin(n.name))return {kind:'method',owner:'Array',method:n.name.text};
    }
    return null;
  }
  function closedFactoryShape(n){
    if(!ts.isCallExpression(n)||n.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement)||!ts.isIdentifier(n.expression))return null;
    const d=resolve(n.expression)?.valueDeclaration;
    if(!d||!ts.isFunctionDeclaration(d)||!d.body||d.typeParameters||d.asteriskToken||d.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken)||n.arguments.length!==d.parameters.length)return null;
    const xs=d.body.statements;if(xs.length!==1||!ts.isReturnStatement(xs[0])||!xs[0].expression)return null;
    const inner=unassert(xs[0].expression);
    if(!(ts.isFunctionExpression(inner)||ts.isArrowFunction(inner))||!ts.isBlock(inner.body)||inner.typeParameters||inner.asteriskToken||inner.modifiers?.length||inner.parameters.some(p=>!ts.isIdentifier(p.name)||p.questionToken||p.dotDotDotToken))return null;
    return {decl:d,inner,source:d.getSourceFile()};
  }
  function pureFactoryCreation(n){
    const shape=closedFactoryShape(n);if(!shape)return false;
    const pure=a=>{
      a=unassert(a);
      if(ts.isArrowFunction(a)||ts.isFunctionExpression(a))return true;
      if(ts.isIdentifier(a)){const d=resolve(a)?.valueDeclaration;return !!d&&ts.isFunctionDeclaration(d);}
      return ts.isPropertyAccessExpression(a)&&!a.questionDotToken&&ts.isIdentifier(a.expression)&&builtin(a.expression)&&builtin(a.name);
    };
    return n.arguments.every(pure);
  }
  let activeClass=null;
  // Postorder is ES module dependency-before-importer initialization.
  // Cycles are rejected in project mode; references to later declarations
  // in a module are not evaluated and fail rather than bypassing TDZ.
  for(const source of project||entries?initOrder:modules){
   const moduleId=modules.indexOf(source);
   sf=source;
   for(const n of sf.statements) {
    if(ts.isInterfaceDeclaration(n)||ts.isTypeAliasDeclaration(n)||ts.isImportDeclaration(n)||ts.isExportDeclaration(n))continue;
    if(ts.isFunctionDeclaration(n)){
      if(!n.body){const sym=n.name&&checker.getSymbolAtLocation(n.name);const implementation=sym?.declarations?.find(d=>ts.isFunctionDeclaration(d)&&d.body&&d.getSourceFile()===source);if(implementation)continue;}
      register(n,n.name,n,source,moduleId);continue;
    }
    if(graphStateClass&&source===entry&&ts.isClassDeclaration(n)&&n.name?.text===graphStateClass){registerGraphState(n,source);continue;}
    if(persistentClass&&source===entry&&ts.isClassDeclaration(n)&&n.name?.text===persistentClass){registerPersistent(n,source);continue;}
    if(project&&ts.isClassDeclaration(n)){
      // Deferring a class is only safe if class creation itself is inert.
      // Constructor/instance fields are not executed until a new expression,
      // which is rejected for deferred classes. Simple known class bases are
      // allowed; computed names, decorators and static members are not.
      if(!n.name||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword,ts.SyntaxKind.AbstractKeyword].includes(m.kind))||
        n.heritageClauses?.some(h=>h.token===ts.SyntaxKind.ExtendsKeyword&&(h.types.length!==1||!ts.isIdentifier(h.types[0].expression)||!deferredClasses.has(resolve(h.types[0].expression))))||
        n.members.some(m=>ts.isClassStaticBlockDeclaration(m)||m.name&&ts.isComputedPropertyName(m.name)||m.modifiers?.some(x=>x.kind===ts.SyntaxKind.StaticKeyword||x.kind===ts.SyntaxKind.Decorator)||m.parameters?.some(p=>p.modifiers?.some(x=>x.kind===ts.SyntaxKind.Decorator))))fail(n,'project class initialization is not proven inert');
      deferredClasses.set(resolve(n.name),n);continue;
    }
    if(nativeClasses&&ts.isClassDeclaration(n)){registerClass(n,source,moduleId);continue;}
    if(ts.isExportAssignment(n)&&!n.isExportEquals&&pureFactoryCreation(n.expression))continue;
    if(ts.isVariableStatement(n)&&!n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword)){
      const aliases=n.declarationList.declarations.map(d=>ts.isIdentifier(d.name)&&d.initializer?[d,builtinAliasInit(d.initializer)]:[d,null]);
      if(aliases.length&&aliases.every(([,a])=>a)){
        for(const [d,a] of aliases){const sym=checker.getSymbolAtLocation(d.name);if(!sym||builtinAliases.has(sym)||constants.has(sym)||staticValues.has(sym)||funcs.has(sym))fail(d,'duplicate or unresolved top-level builtin alias');builtinAliases.set(sym,{...a,decl:d,source});}
        continue;
      }
    }
    if(ts.isVariableStatement(n)&&((n.declarationList.flags&ts.NodeFlags.Const)||entries&&(n.declarationList.flags&ts.NodeFlags.Let))&&!n.modifiers?.some(m=>m.kind!==ts.SyntaxKind.ExportKeyword)){
      for(const d of n.declarationList.declarations){
        if(!ts.isIdentifier(d.name)||!d.initializer)fail(d,'top-level const requires an identifier and initializer');
        if(ts.isArrowFunction(d.initializer)&&(n.declarationList.flags&ts.NodeFlags.Const)){register(d.initializer,d.name,n,source,moduleId);continue;}
        const sym=checker.getSymbolAtLocation(d.name);
        if(!sym||constants.has(sym)||staticValues.has(sym)||funcs.has(sym))fail(d,'duplicate or unresolved top-level binding');
        if(project||entries){
          const v=pureFactoryCreation(d.initializer)?{kind:'aggregate'}:staticInitializer(ts,d.initializer,resolve,staticValues,builtin);
          if(!v)fail(d,'top-level initializer is not proven inert');
          if(!(n.declarationList.flags&ts.NodeFlags.Const)){staticValues.set(sym,{kind:'mutable',initial:v,source});continue;}
          staticValues.set(sym,v);
          if(v.kind==='number')constants.set(sym,num(v.value));
          if(v.kind==='boolean')constants.set(sym,{op:'bool',value:v.value});
        }else{
          const v=literal(d.initializer);if(!v)fail(d,'top-level constants require immutable numeric or boolean literals');constants.set(sym,v);
        }
      }
      continue;
    }
    fail(n,'only plain synchronous functions, literal constants and type declarations are supported');
   }
  }
  // A top-level `let` with a scalar initializer is observationally constant
  // when its declaring module never writes the binding after initialization.
  // Imported live bindings cannot be assigned by consumers, so this proof is
  // valid across the closed module graph without treating `let` as `const`.
  const assignmentOps=new Set([
    ts.SyntaxKind.EqualsToken,ts.SyntaxKind.PlusEqualsToken,ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,ts.SyntaxKind.SlashEqualsToken,ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken,ts.SyntaxKind.AmpersandEqualsToken,ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken,ts.SyntaxKind.LessThanLessThanEqualsToken,ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,ts.SyntaxKind.QuestionQuestionEqualsToken
  ]);
  function bindingWritten(sym,source){
    let written=false;
    const contains=(root,target)=>{let yes=false;function scan(x){if(x===target){yes=true;return;}ts.forEachChild(x,scan);}scan(root);return yes;};
    function scan(n){
      if(written)return;
      if(ts.isIdentifier(n)&&resolve(n)===sym){
        const q=n.parent;
        if(ts.isBinaryExpression(q)&&assignmentOps.has(q.operatorToken.kind)&&contains(q.left,n))written=true;
        else if((ts.isPrefixUnaryExpression(q)||ts.isPostfixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator))written=true;
        else if(ts.isForInStatement(q)||ts.isForOfStatement(q)){if(contains(q.initializer,n))written=true;}
      }
      ts.forEachChild(n,scan);
    }
    scan(source);return written;
  }
  for(const [sym,v] of staticValues)if(v.kind==='mutable'&&v.initial&&['number','boolean'].includes(v.initial.kind)&&!bindingWritten(sym,v.source)){
    staticValues.set(sym,v.initial);
    constants.set(sym,v.initial.kind==='number'?num(v.initial.value):{op:'bool',value:v.initial.value});
  }
  for(const [sym,a] of builtinAliases)if(bindingWritten(sym,a.source))fail(a.decl,'builtin alias must be read-only');
  if(persistentClass&&!persistentSpec)throw Error('persistent class not found');
  if(graphStateClass&&!graphSpec)throw Error('graph state class not found');
  // Date identity, dynamic constructors, and local-time fields are observable.
  // Erase a Date only when a complete wrapper proves fresh numeric construction
  // followed by a timezone-independent observation.
  const rowByName=new Map(rows.map(r=>[r.functionName,r]));
  const callRow=n=>ts.isCallExpression(n)&&ts.isIdentifier(n.expression)?rowByName.get(funcs.get(resolve(n.expression))):null;
  const same=(n,s)=>ts.isIdentifier(n)&&resolve(n)===s;
  const stripType=n=>{while(n&&(ts.isAsExpression(n)||ts.isTypeAssertionExpression(n)||ts.isNonNullExpression(n)||ts.isParenthesizedExpression(n)))n=n.expression;return n;};
  const dateCtorHelper=row=>{
    const ps=row?.n.parameters;if(!ps||ps.length!==2||!ps.every(p=>ts.isIdentifier(p.name))||!ts.isBlock(row.n.body))return false;
    const [ref,value]=ps.map(p=>resolve(p.name)),xs=row.n.body.statements,last=xs.at(-1),tail=ts.isReturnStatement(last)?stripType(last.expression):null;
    if(xs.length!==4||!tail||!ts.isNewExpression(tail)||!ts.isIdentifier(tail.expression)||tail.expression.text!=='Date'||!builtin(tail.expression)||tail.typeArguments||tail.arguments?.length!==1||!same(stripType(tail.arguments[0]),value))return false;
    const eq=(n,text)=>ts.isBinaryExpression(n)&&[ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.EqualsEqualsToken].includes(n.operatorToken.kind)&&ts.isTypeOfExpression(n.left)&&same(n.left.expression,ref)&&ts.isStringLiteral(n.right)&&n.right.text===text;
    const first=xs[0],second=xs[1],third=xs[2];
    if(!ts.isIfStatement(first)||!eq(first.expression,'function')||!ts.isReturnStatement(first.thenStatement))return false;
    if(!ts.isIfStatement(second)||!ts.isBinaryExpression(second.expression)||second.expression.operatorToken.kind!==ts.SyntaxKind.AmpersandAmpersandToken||!ts.isReturnStatement(second.thenStatement))return false;
    const l=second.expression.left,r=second.expression.right;
    if(!ts.isBinaryExpression(l)||l.operatorToken.kind!==ts.SyntaxKind.AmpersandAmpersandToken||!same(l.left,ref)||!eq(l.right,'object')||!ts.isBinaryExpression(r)||r.operatorToken.kind!==ts.SyntaxKind.InKeyword||!same(r.right,ref))return false;
    if(!ts.isIfStatement(third)||!ts.isBinaryExpression(third.expression)||third.expression.operatorToken.kind!==ts.SyntaxKind.InstanceOfKeyword||!same(third.expression.left,ref)||!ts.isIdentifier(third.expression.right)||third.expression.right.text!=='Date'||!builtin(third.expression.right)||!ts.isReturnStatement(third.thenStatement))return false;
    return true;
  };
  const dateNormalizer=row=>{
    const ps=row?.n.parameters;if(!ps||ps.length!==2||!ps.every(p=>ts.isIdentifier(p.name))||!ts.isBlock(row.n.body)||row.n.body.statements.length!==1)return false;
    const st=row.n.body.statements[0];if(!ts.isReturnStatement(st)||!st.expression||!ts.isCallExpression(st.expression)||st.expression.arguments.length!==2)return false;
    const helper=callRow(st.expression);if(!dateCtorHelper(helper))return false;
    const [arg,context]=ps.map(p=>resolve(p.name)),a=st.expression.arguments;
    return ts.isBinaryExpression(a[0])&&a[0].operatorToken.kind===ts.SyntaxKind.BarBarToken&&same(a[0].left,context)&&same(a[0].right,arg)&&same(a[1],arg);
  };
  const normalizedCall=(n,arg,context=null)=>{
    if(!ts.isCallExpression(n)||n.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement))return false;
    const row=callRow(n);if(!dateNormalizer(row)||n.arguments.length<1||n.arguments.length>2||!same(n.arguments[0],arg))return false;
    if(n.arguments.length===1)return true;
    return context&&ts.isPropertyAccessChain(n.arguments[1])&&n.arguments[1].questionDotToken&&same(n.arguments[1].expression,context);
  };
  const dateIntrinsics=new Map();
  if(graphNumeric)for(const row of rows){
    const ps=row.n.parameters;if(!ps?.length||!ps.every(p=>ts.isIdentifier(p.name))||!ts.isBlock(row.n.body))continue;
    const arg=resolve(ps[0].name),xs=row.n.body.statements;
    if(xs.length===1&&ts.isReturnStatement(xs[0])&&xs[0].expression&&ts.isCallExpression(xs[0].expression)&&!xs[0].expression.arguments.length&&ts.isPropertyAccessExpression(xs[0].expression.expression)&&['getTime','valueOf','getMilliseconds','getUTCMilliseconds'].includes(xs[0].expression.expression.name.text)&&normalizedCall(xs[0].expression.expression.expression,arg)){
      dateIntrinsics.set(row.functionName,{kind:'observe',method:xs[0].expression.expression.name.text,required:1});continue;
    }
    if(ps.length===2&&ps[1].questionToken&&xs.length===3&&ts.isVariableStatement(xs[0])&&xs[0].declarationList.declarations.length===1){
      const d=xs[0].declarationList.declarations[0],context=resolve(ps[1].name);
      if(ts.isIdentifier(d.name)&&d.initializer&&normalizedCall(d.initializer,arg,context)&&ts.isExpressionStatement(xs[1])&&ts.isCallExpression(xs[1].expression)&&!xs[1].expression.arguments.some(ts.isSpreadElement)&&xs[1].expression.arguments.length===1&&ts.isPropertyAccessExpression(xs[1].expression.expression)&&same(xs[1].expression.expression.expression,resolve(d.name))&&xs[1].expression.expression.name.text==='setMilliseconds'&&ts.isNumericLiteral(xs[1].expression.arguments[0])&&Number.isInteger(Number(xs[1].expression.arguments[0].text))&&Number(xs[1].expression.arguments[0].text)>=0&&Number(xs[1].expression.arguments[0].text)<=999&&ts.isReturnStatement(xs[2])&&same(xs[2].expression,resolve(d.name)))dateIntrinsics.set(row.functionName,{kind:'set_milliseconds',milliseconds:Number(xs[1].expression.arguments[0].text),required:1});
    }
  }
  // Structurally verified comparison intrinsics. These are recognized by AST
  // semantics only, never by function/package/path names.
  const utf8Comparators=new Set(),recordComparators=new Map();
  const scalarStringKind=t=>t.flags&ts.TypeFlags.NumberLike?'num':t.flags&ts.TypeFlags.BooleanLike?'bool':t.flags&ts.TypeFlags.StringLike?'string':null;
  function verifiedUtf8Comparator(row){
    const ps=row?.n.parameters;
    if(!ps||ps.length!==2||!ps.every(p=>ts.isIdentifier(p.name)&&checker.getTypeAtLocation(p.name).flags&ts.TypeFlags.StringLike)||!ts.isBlock(row.n.body)||returnKind(row.n)!=='num')return false;
    const [leftParam,rightParam]=ps.map(p=>resolve(p.name)),xs=row.n.body.statements;
    const sameId=(n,sym)=>ts.isIdentifier(n)&&resolve(n)===sym;
    const zero=n=>ts.isNumericLiteral(n)&&Number(n.text)===0;
    const one=n=>ts.isNumericLiteral(n)&&Number(n.text)===1;
    const minusOne=n=>ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.MinusToken&&one(n.operand);
    const prop=(n,obj,name)=>ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&sameId(n.expression,obj)&&n.name.text===name;
    const regexTest=(n,sym)=>ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments&&n.arguments.length===1&&sameId(n.arguments[0],sym)&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&n.expression.name.text==='test'&&ts.isRegularExpressionLiteral(n.expression.expression)&&n.expression.expression.text==='/\\P{ASCII}/u';
    if(xs.length!==3)return false;
    const eq=xs[0];
    if(!ts.isIfStatement(eq)||eq.elseStatement||!ts.isBinaryExpression(eq.expression)||eq.expression.operatorToken.kind!==ts.SyntaxKind.EqualsEqualsEqualsToken||!sameId(eq.expression.left,leftParam)||!sameId(eq.expression.right,rightParam)||!ts.isReturnStatement(eq.thenStatement)||!zero(eq.thenStatement.expression))return false;
    const nonAscii=xs[1];
    if(!ts.isIfStatement(nonAscii)||nonAscii.elseStatement||!ts.isBinaryExpression(nonAscii.expression)||nonAscii.expression.operatorToken.kind!==ts.SyntaxKind.BarBarToken||!regexTest(nonAscii.expression.left,leftParam)||!regexTest(nonAscii.expression.right,rightParam)||!ts.isBlock(nonAscii.thenStatement))return false;
    const body=nonAscii.thenStatement.statements;
    if(body.length!==5)return false;
    const decl=(st,kind=ts.NodeFlags.Const)=>{
      if(!ts.isVariableStatement(st)||!(st.declarationList.flags&kind)||st.declarationList.declarations.length!==1)return null;
      const d=st.declarationList.declarations[0];return ts.isIdentifier(d.name)&&d.initializer?d:null;
    };
    const enc=decl(body[0]);if(!enc||!ts.isNewExpression(enc.initializer)||!ts.isIdentifier(enc.initializer.expression)||enc.initializer.expression.text!=='TextEncoder'||!builtin(enc.initializer.expression)||enc.initializer.typeArguments||enc.initializer.arguments?.length)return false;
    const encSym=resolve(enc.name);
    const encoded=(st,param)=>{
      const d=decl(st);if(!d||!ts.isCallExpression(d.initializer)||d.initializer.questionDotToken||d.initializer.typeArguments||d.initializer.arguments.length!==1||!sameId(d.initializer.arguments[0],param)||!ts.isPropertyAccessExpression(d.initializer.expression)||d.initializer.expression.questionDotToken||!sameId(d.initializer.expression.expression,encSym)||d.initializer.expression.name.text!=='encode'||!builtin(d.initializer.expression.name))return null;
      return resolve(d.name);
    };
    const left=encoded(body[1],leftParam),right=encoded(body[2],rightParam);if(!left||!right)return false;
    const loop=body[3];
    if(!ts.isForStatement(loop)||!loop.initializer||!ts.isVariableDeclarationList(loop.initializer)||!(loop.initializer.flags&ts.NodeFlags.Let)||loop.initializer.declarations.length!==1)return false;
    const id=loop.initializer.declarations[0];if(!ts.isIdentifier(id.name)||!zero(id.initializer))return false;const iSym=resolve(id.name);
    if(!loop.condition||!ts.isBinaryExpression(loop.condition)||loop.condition.operatorToken.kind!==ts.SyntaxKind.LessThanToken||!sameId(loop.condition.left,iSym))return false;
    const limit=loop.condition.right;
    if(!ts.isCallExpression(limit)||limit.questionDotToken||limit.typeArguments||limit.arguments.length!==2||!ts.isPropertyAccessExpression(limit.expression)||limit.expression.name.text!=='min'||!ts.isIdentifier(limit.expression.expression)||limit.expression.expression.text!=='Math'||!builtin(limit.expression.expression)||!prop(limit.arguments[0],left,'length')||!prop(limit.arguments[1],right,'length'))return false;
    if(!loop.incrementor||!ts.isPostfixUnaryExpression(loop.incrementor)||loop.incrementor.operator!==ts.SyntaxKind.PlusPlusToken||!sameId(loop.incrementor.operand,iSym)||!ts.isBlock(loop.statement)||loop.statement.statements.length!==1)return false;
    const diff=loop.statement.statements[0];
    const elem=(n,obj)=>{n=unassert(n);return ts.isElementAccessExpression(n)&&!n.questionDotToken&&sameId(n.expression,obj)&&sameId(n.argumentExpression,iSym);};
    if(!ts.isIfStatement(diff)||diff.elseStatement||!ts.isBinaryExpression(diff.expression)||diff.expression.operatorToken.kind!==ts.SyntaxKind.ExclamationEqualsEqualsToken||!elem(diff.expression.left,left)||!elem(diff.expression.right,right)||!ts.isReturnStatement(diff.thenStatement)||!ts.isBinaryExpression(diff.thenStatement.expression)||diff.thenStatement.expression.operatorToken.kind!==ts.SyntaxKind.MinusToken||!elem(diff.thenStatement.expression.left,left)||!elem(diff.thenStatement.expression.right,right))return false;
    const tail=body[4];if(!ts.isReturnStatement(tail)||!ts.isBinaryExpression(tail.expression)||tail.expression.operatorToken.kind!==ts.SyntaxKind.MinusToken||!prop(tail.expression.left,left,'length')||!prop(tail.expression.right,right,'length'))return false;
    const ascii=xs[2];if(!ts.isReturnStatement(ascii)||!ts.isConditionalExpression(ascii.expression)||!ts.isBinaryExpression(ascii.expression.condition)||ascii.expression.condition.operatorToken.kind!==ts.SyntaxKind.LessThanToken||!sameId(ascii.expression.condition.left,leftParam)||!sameId(ascii.expression.condition.right,rightParam)||!minusOne(ascii.expression.whenTrue)||!one(ascii.expression.whenFalse))return false;
    return true;
  }
  if(graphStateClass||readonlyGraph)for(const row of rows)if(verifiedUtf8Comparator(row))utf8Comparators.add(row.functionName);
  function propertyPair(n,left,right){
    if(!ts.isPropertyAccessExpression(n.left)||!ts.isPropertyAccessExpression(n.right)||resolve(n.left.expression)!==left||resolve(n.right.expression)!==right||n.left.name.text!==n.right.name.text)return null;
    return n.left.name.text;
  }
  function verifiedRecordComparator(row){
    const ps=row?.n.parameters;if(!ps||ps.length!==2||!ps.every(p=>ts.isIdentifier(p.name))||!ts.isBlock(row.n.body)||returnKind(row.n)!=='num')return null;
    const left=resolve(ps[0].name),right=resolve(ps[1].name),lt=checker.getTypeAtLocation(ps[0].name),rt=checker.getTypeAtLocation(ps[1].name);
    const lp=checker.getPropertiesOfType(lt),rp=checker.getPropertiesOfType(rt);
    if(!(lt.flags&ts.TypeFlags.Object)||!(rt.flags&ts.TypeFlags.Object)||lp.length!==rp.length||!lp.length||lp.length>32)return null;
    const shape=lp.map((p,i)=>p.getName()===rp[i]?.getName()?{name:p.getName(),kind:scalarStringKind(checker.getTypeOfSymbolAtLocation(p,ps[0])),index:i}:null);
    if(shape.some(x=>!x?.kind))return null;
    const byName=new Map(shape.map(x=>[x.name,x])),plan=[],locals=new Map(),xs=row.n.body.statements;
    for(let i=0;i<xs.length;i++){
      const s=xs[i];
      if(ts.isIfStatement(s)&&ts.isBinaryExpression(s.expression)&&s.expression.operatorToken.kind===ts.SyntaxKind.ExclamationEqualsEqualsToken&&ts.isReturnStatement(s.thenStatement)&&ts.isBinaryExpression(s.thenStatement.expression)&&s.thenStatement.expression.operatorToken.kind===ts.SyntaxKind.MinusToken){
        const field=propertyPair(s.expression,left,right),ret=propertyPair(s.thenStatement.expression,left,right),meta=byName.get(field);
        if(!field||field!==ret||meta?.kind!=='num')return null;plan.push(meta);continue;
      }
      if(ts.isVariableStatement(s)&&s.declarationList.declarations.length===1){
        const d=s.declarationList.declarations[0];if(!ts.isIdentifier(d.name)||!d.initializer||!ts.isCallExpression(d.initializer)||!ts.isIdentifier(d.initializer.expression)||d.initializer.arguments.length!==2)return null;
        const callee=funcs.get(resolve(d.initializer.expression));if(!utf8Comparators.has(callee))return null;
        const [a,b]=d.initializer.arguments;if(!ts.isPropertyAccessExpression(a)||!ts.isPropertyAccessExpression(b)||resolve(a.expression)!==left||resolve(b.expression)!==right||a.name.text!==b.name.text)return null;
        const meta=byName.get(a.name.text);if(meta?.kind!=='string')return null;locals.set(resolve(d.name),meta);continue;
      }
      if(ts.isIfStatement(s)&&ts.isBinaryExpression(s.expression)&&s.expression.operatorToken.kind===ts.SyntaxKind.ExclamationEqualsEqualsToken&&ts.isIdentifier(s.expression.left)&&ts.isNumericLiteral(s.expression.right)&&Number(s.expression.right.text)===0&&ts.isReturnStatement(s.thenStatement)&&ts.isIdentifier(s.thenStatement.expression)&&resolve(s.thenStatement.expression)===resolve(s.expression.left)){
        const meta=locals.get(resolve(s.expression.left));if(!meta)return null;plan.push(meta);locals.delete(resolve(s.expression.left));continue;
      }
      if(ts.isReturnStatement(s)&&s.expression&&ts.isBinaryExpression(s.expression)&&s.expression.operatorToken.kind===ts.SyntaxKind.MinusToken){
        const field=propertyPair(s.expression,left,right),meta=byName.get(field);if(!field||meta?.kind!=='num'||i!==xs.length-1)return null;plan.push(meta);continue;
      }
      return null;
    }
    if(locals.size||plan.length!==shape.length||new Set(plan.map(x=>x.index)).size!==shape.length)return null;
    return {fields:plan.map(({name,kind,index})=>({name,kind,index}))};
  }
  if(graphStateClass)for(const row of rows){const plan=verifiedRecordComparator(row);if(plan)recordComparators.set(row.functionName,plan);}
  for(const name of valueEntries)if(!rows.some(r=>r.functionName===name&&r.valueABI))throw Error('unknown or non-record value entry '+name);
  let activeRows=rows;
  if(entries){
    const byName=new Map(rows.map(row=>[row.functionName,row]));
    for(const name of entries)if(!byName.get(name)?.exported)throw Error('unknown selected entry '+name);
    const reachable=new Set(),todo=[...entries];
    // Every function identity referenced in selected bodies is reachable,
    // even when its use is unsupported by the later lowering. Class bodies
    // are emitted independently, so their dependencies are also roots.
    const readonlyStaticDefault=(node,symbol)=>{
      if(!readonlyGraph||staticValues.get(symbol)?.kind!=='aggregate')return false;
      const d=symbol?.valueDeclaration;if(!d||!ts.isVariableDeclaration(d)||!ts.isIdentifier(d.name)||!(d.parent.flags&ts.NodeFlags.Const)||!d.initializer)return false;
      let e=d.initializer;while(ts.isParenthesizedExpression(e)||ts.isAsExpression(e)||ts.isSatisfiesExpression(e)||ts.isTypeAssertionExpression(e))e=e.expression;
      const t=checker.getTypeAtLocation(d.name),readonlyTuple=checker.isTupleType(t)&&t.target?.readonly===true&&checker.getTypeArguments(t).every(q=>!!(q.flags&ts.TypeFlags.NumberLike));
      if(!readonlyTuple||!ts.isArrayLiteralExpression(e)||e.elements.length>4096||e.elements.some(x=>ts.isOmittedExpression(x)||ts.isSpreadElement(x)))return false;
      let use=node;while(use.parent&&(ts.isParenthesizedExpression(use.parent)||ts.isAsExpression(use.parent)||ts.isSatisfiesExpression(use.parent)||ts.isTypeAssertionExpression(use.parent))&&use.parent.expression===use)use=use.parent;
      return ts.isParameter(use.parent)&&use.parent.initializer===use;
    };
    function visitReferences(n){
      if(ts.isTypeNode(n))return;
      const symbol=ts.isShorthandPropertyAssignment(n)?checker.getShorthandAssignmentValueSymbol(n):ts.isIdentifier(n)?resolve(n):null;
      if(symbol){const target=funcs.get(symbol)||persistentMethods.get(symbol.valueDeclaration)?.functionName;if(target&&!dateIntrinsics.has(target)&&(!graphStateClass||!utf8Comparators.has(target)&&!recordComparators.has(target))&&!reachable.has(target))todo.push(target);if(deferredClasses.has(symbol)||staticValues.has(symbol)&&!constants.has(symbol)&&!(readonlyGraph&&(['string','null'].includes(staticValues.get(symbol).kind)||readonlyStaticDefault(n,symbol))))fail(n,'selected body references unsupported project state or class');}
      ts.forEachChild(n,visitReferences);
    }
    if(inferJS&&!project)for(const source of modules)for(const n of source.statements)if(ts.isClassDeclaration(n)||ts.isTypeAliasDeclaration(n)||ts.isInterfaceDeclaration(n))visitReferences(n);
    while(todo.length){
      const name=todo.pop();if(reachable.has(name))continue;reachable.add(name);
      const row=byName.get(name);if(!row)throw Error('invalid call graph');
      function visitCalls(n){
        if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)){
          const target=funcs.get(resolve(n.expression));if(target&&!dateIntrinsics.has(target)&&(!graphStateClass||!utf8Comparators.has(target)&&!recordComparators.has(target))&&!reachable.has(target))todo.push(target);
        }
        ts.forEachChild(n,visitCalls);
      }
      if(row.unsupported&&!closedGeneric(row)&&!(readonlyGraph==='generator'&&row.n.asteriskToken))fail(row.n,'selected function requires unsupported generic, generator or async semantics');
      visitReferences(row.n);
    }
    activeRows=rows.filter(row=>reachable.has(row.functionName));
  }
  // Scope only noImplicitAny-family diagnostics to the closed executable
  // slice. Do not waive type mismatches, syntax errors, module errors,
  // top-level initialization, or any diagnostic in a selected function.
  // The complete module graph and all top-level statements were audited
  // above; omitted function bodies produce no executable HIR.
  let excludedImplicitAny=0,excludedDeadBooleanArithmetic=0;
  if(inferJS&&entries){
    const selected=new Set(activeRows),dead=rows.filter(row=>!selected.has(row)&&row.source!==entry&&/\.(?:js|mjs|cjs)$/.test(row.source.fileName));
    const factoryParams=[];
    for(const row of activeRows)if(/\.(?:js|mjs|cjs)$/.test(row.source.fileName)&&ts.isBlock(row.n.body)&&row.n.body.statements.length===1&&ts.isReturnStatement(row.n.body.statements[0])){
      const inner=unassert(row.n.body.statements[0].expression);
      if((ts.isFunctionExpression(inner)||ts.isArrowFunction(inner))&&ts.isBlock(inner.body))for(const p of inner.parameters)if(ts.isIdentifier(p.name))factoryParams.push({source:row.source,param:p});
    }
    const codes=new Set([7005,7006,7008,7010,7015,7022,7023,7024,7031,7034,7053]);
    const remaining=diagnostics.filter(d=>{
      if(!d.file||d.start===undefined)return true;
      if(codes.has(d.code)&&factoryParams.some(x=>x.source===d.file&&d.start>=x.param.name.getStart(x.source)&&d.start+(d.length??0)<=x.param.name.end)){excludedImplicitAny++;return false;}
      const row=dead.find(row=>row.source===d.file&&d.start>=row.n.getStart(row.source)&&d.start+(d.length??0)<=row.n.end);
      if(!row)return true;
      if(codes.has(d.code)){excludedImplicitAny++;return false;}
      // Unselected function bodies are not emitted into the closed slice.
      // Preserve syntax/module/top-level diagnostics, but an overload/type
      // mismatch wholly inside such a dead body cannot affect executable HIR.
      if([2345,2769].includes(d.code))return false;
      // JS permits boolean-to-number arithmetic. Only an exact boolean
      // operand inside a non-emitted body may exclude this diagnostic.
      if([2362,2363].includes(d.code)&&d.start>=row.n.body.getStart(row.source)){
        let operand=null;
        function locate(n){
          if(n.getStart(row.source)>d.start||n.end<d.start+(d.length??0))return;
          if(ts.isBinaryExpression(n)){
            const x=d.code===2362?n.left:n.right;
            if(x.getStart(row.source)===d.start&&x.end===d.start+(d.length??0))operand=x;
          }
          ts.forEachChild(n,locate);
        }
        locate(row.n.body);
        if(operand){const t=checker.getTypeAtLocation(operand);if(t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)){excludedDeadBooleanArithmetic++;return false;}}
      }
      return true;
    });
    diagnosticFailure(remaining);
  }
  if(readonlyGraph==='generator')return lowerClosedGenerator({ts,checker,rows:activeRows,funcs,resolve,builtin,fail});
  if(readonlyGraph)return lowerReadOnlyGraph({ts,checker,rows:activeRows,funcs,resolve,constants,staticValues,builtin,utf8Comparators,fail,owned:readonlyGraph==='owned'||readonlyGraph==='owned-inout',inout:readonlyGraph==='owned-inout'});
  function returnKind(n){
    if(n.type)return primitive(n.type)?kind(n.type):project?exactScalar(checker.getTypeFromTypeNode(n.type)):null;
    const sig=checker.getSignatureFromDeclaration(n);
    if(!sig)return null;
    const t=checker.getReturnTypeOfSignature(sig);
    if(t.flags&ts.TypeFlags.NumberLike)return 'num';
    if(t.flags&ts.TypeFlags.BooleanLike)return 'bool';
    return null;
  }
  // Flat, required scalar tuple / fresh record boundary. No identity
  // preservation, arbitrary getters, variadic tuple or nested reference ABI.
  const scalarType=t=>t.flags===ts.TypeFlags.Number?'num':t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)?'bool':null;
  function tupleLayout(t){
    if(!checker.isTupleType(t))return null;
    const elements=checker.getTypeArguments(t),flags=t.target.elementFlags;
    if(!elements.length||elements.length>32||!flags||flags.some(f=>f!==ts.ElementFlags.Required))return null;
    const fields=elements.map((e,i)=>({name:String(i),kind:scalarType(e)}));
    return fields.every(f=>f.kind)?fields:null;
  }
  function outputLayout(n){
    const sig=checker.getSignatureFromDeclaration(n);if(!sig)return null;
    let t=checker.getReturnTypeOfSignature(sig),nullable=false;
    if(t.isUnion()){
      const types=t.types.filter(x=>!(x.flags&ts.TypeFlags.Null));
      if(types.length!==1||types.length===t.types.length)return null;
      nullable=true;t=types[0];
    }
    const tuple=tupleLayout(t);
    if(tuple)return {kind:'tuple',fields:tuple,nullable};
    if(!nullable&&checker.isArrayType(t)&&checker.getTypeArguments(t)[0]?.flags===ts.TypeFlags.Number)return {kind:'numeric_array',maxElements:10000000};
    if(!(t.flags&ts.TypeFlags.Object)||checker.isArrayType(t)||checker.isTupleType(t)||checker.getSignaturesOfType(t,ts.SignatureKind.Call).length||checker.getIndexInfosOfType(t).length)return null;
    const props=checker.getPropertiesOfType(t);
    if(!props.length||props.length>32)return null;
    const fields=props.map(f=>({name:f.getName(),kind:!(f.flags&ts.SymbolFlags.Optional)&&/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(f.getName())&&f.getName()!=='__proto__'?scalarType(checker.getTypeOfSymbolAtLocation(f,n)):null}));
    return fields.every(f=>f.kind)?{kind:'record',fields,nullable}:null;
  }
  // A fresh dense numeric result may be streamed into a caller-owned
  // buffer. Its logical length is independent of capacity. A short buffer
  // receives a prefix; the logical facade retries using identical snapshots.
  // Reject all uses that can observe array identity, elements or mutation
  // beyond append/length, and all external borrowed input buffers.
  function resultVector(n){
    if(!ts.isBlock(n.body))fail(n,'dynamic result requires a block body');
    let candidate=null,decl=null;
    function collect(x){
      if(x!==n&&ts.isFunctionLike(x))fail(x,'dynamic result does not permit nested functions');
      if(ts.isReturnStatement(x)){
        if(!x.expression||!ts.isIdentifier(x.expression))fail(x,'dynamic result must return a single local vector');
        const s=resolve(x.expression);if(candidate&&candidate!==s)fail(x,'dynamic result requires one allocation identity');candidate=s;
      }
      ts.forEachChild(x,collect);
    }
    collect(n.body);
    if(!candidate)fail(n,'dynamic result has no return');
    decl=candidate.valueDeclaration;
    if(!decl||!ts.isVariableDeclaration(decl)||!ts.isIdentifier(decl.name)||!(decl.parent.flags&ts.NodeFlags.Const)||!decl.initializer||!ts.isArrayLiteralExpression(decl.initializer)||decl.initializer.elements.length||!ts.isVariableStatement(decl.parent.parent)||decl.parent.parent.parent!==n.body)fail(n,'dynamic result requires a top-level const empty array');
    function check(x){
      if(ts.isIdentifier(x)&&resolve(x)===candidate){
        const par=x.parent;
        if(par===decl||ts.isReturnStatement(par)&&par.expression===x)return;
        if(ts.isPropertyAccessExpression(par)&&par.expression===x&&!par.questionDotToken){
          if(par.name.text==='length')return;
          if(par.name.text==='push'&&ts.isCallExpression(par.parent)&&par.parent.expression===par&&!par.parent.questionDotToken&&!par.parent.typeArguments&&ts.isExpressionStatement(par.parent.parent)&&par.parent.arguments.every(a=>!ts.isSpreadElement(a)&&!!(checker.getTypeAtLocation(a).flags&ts.TypeFlags.NumberLike)))return;
        }
        fail(x,'dynamic result permits only direct push, length and return');
      }
      ts.forEachChild(x,check);
    }
    check(n.body);return {symbol:candidate,decl,length:next++};
  }
  // A nullable snapshot is encoded as presence + scalar fields. Reading
  // its fields requires a separate, syntactic must-present control-flow
  // check; TypeScript assertions/narrowing alone are insufficient.
  function nullTest(n){
    while(ts.isParenthesizedExpression(n))n=n.expression;
    if(ts.isIdentifier(n)&&nullableRecords.has(resolve(n)))return {sym:resolve(n),yes:true};
    if(ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken){const x=nullTest(n.operand);return x?{...x,yes:!x.yes}:null;}
    if(ts.isBinaryExpression(n)&&[ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind)){
      const x=n.left.kind===ts.SyntaxKind.NullKeyword?n.right:n.right.kind===ts.SyntaxKind.NullKeyword?n.left:null;
      if(x&&ts.isIdentifier(x)&&nullableRecords.has(resolve(x)))return {sym:resolve(x),yes:n.operatorToken.kind===ts.SyntaxKind.ExclamationEqualsEqualsToken};
    }
    return null;
  }
  function branchFacts(facts,test,yes){
    const result=new Set(facts);if(test){if(test.yes===yes)result.add(test.sym);else result.delete(test.sym);}return result;
  }
  function condition(n){if(graphNumeric&&denseArrays&&optionLike(n))return {op:'opt_truth',value:optionExpr(n)};const t=nullTest(n);if(!t){const v=expr(n);return graphNumeric&&(checker.getTypeAtLocation(n).flags&ts.TypeFlags.NumberLike)?{op:'unary',operator:'!',value:{op:'unary',operator:'!',value:v}}:v;}const v=variable(nullableRecords.get(t.sym));return t.yes?v:{op:'unary',operator:'!',value:v};}
  function checkNullable(n){
    function read(x,facts){
      if(ts.isPropertyAccessExpression(x)&&ts.isIdentifier(x.expression)&&nullableRecords.has(resolve(x.expression))){
        if(!facts.has(resolve(x.expression)))fail(x,'nullable snapshot read requires dominating presence test');nullableReads.add(x);
      }
      if(ts.isConditionalExpression(x)){
        read(x.condition,facts);const t=nullTest(x.condition);read(x.whenTrue,branchFacts(facts,t,true));read(x.whenFalse,branchFacts(facts,t,false));return;
      }
      if(ts.isFunctionLike(x))fail(x,'nullable snapshot cannot enter nested function');
      ts.forEachChild(x,c=>read(c,facts));
    }
    function statement(x,facts){
      if(ts.isBlock(x)){let current=facts;for(const child of x.statements){if(current===null)break;current=statement(child,current);}return current;}
      if(ts.isReturnStatement(x)){if(x.expression)read(x.expression,facts);return null;}
      if(ts.isIfStatement(x)){
        read(x.expression,facts);const t=nullTest(x.expression),a=statement(x.thenStatement,branchFacts(facts,t,true)),b=x.elseStatement?statement(x.elseStatement,branchFacts(facts,t,false)):branchFacts(facts,t,false);
        return a===null?b:b===null?a:new Set([...a].filter(x=>b.has(x)));
      }
      if(ts.isWhileStatement(x)){read(x.expression,facts);statement(x.statement,facts);return facts;}
      if(ts.isForStatement(x)){for(const e of [x.initializer,x.condition,x.incrementor])if(e)read(e,facts);statement(x.statement,facts);return facts;}
      read(x,facts);return facts;
    }
    if(ts.isBlock(n.body))statement(n.body,new Set());else read(n.body,new Set());
  }
  // Snapshot aggregates may be materialized for a statically resolved
  // helper only if its parameter has no identity/mutation/escape use.
  // Each materialization is local; no host object is reconstructed as a
  // live reference. The independently checked HIR still validates fields.
  function snapshotArg(e,target,i){
    if(!ts.isIdentifier(e))return null;
    const sym=resolve(e),tuple=tupleBindings.get(sym),record=recordBindings.get(sym);
    if(!tuple&&!record)return null;
    if(nullableRecords.has(sym))fail(e,'nullable snapshot helper forwarding unsupported');
    const row=rows.find(r=>r.functionName===target),p=row?.n.parameters[i];
    if(!p||!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken)fail(e,'snapshot helper requires a fixed plain parameter');
    const ps=resolve(p.name);
    const writeTarget=x=>{const par=x.parent;return ts.isBinaryExpression(par)&&par.left===x&&par.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&par.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(par)||ts.isPrefixUnaryExpression(par)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(par.operator)||ts.isPostfixUnaryExpression(par);};
    function check(x){
      if(ts.isIdentifier(x)&&resolve(x)===ps){
        const par=x.parent;
        if(tuple&&ts.isElementAccessExpression(par)&&par.expression===x&&!par.questionDotToken&&fixedIndex(par.argumentExpression)&&Number(par.argumentExpression.text)<tuple.length&&!writeTarget(par))return;
        if(ts.isPropertyAccessExpression(par)&&par.expression===x&&!par.questionDotToken&&!writeTarget(par)&&(tuple?par.name.text==='length':record.has(par.name.text)))return;
        if(tuple&&ts.isVariableDeclaration(par)&&par.initializer===x&&ts.isArrayBindingPattern(par.name)&&par.name.elements.length<=tuple.length&&par.name.elements.every(a=>ts.isOmittedExpression(a)||ts.isIdentifier(a.name)&&!a.initializer&&!a.dotDotDotToken))return;
        fail(x,'snapshot helper parameter identity, mutation or escape is unsupported');
      }
      if(ts.isFunctionLike(x))fail(x,'snapshot helper nested function not supported');
      ts.forEachChild(x,check);
    }
    check(row.n.body);
    return tuple?{op:'array',items:tuple.map(f=>variable(f.id))}:{op:'object',fields:[...record].map(([name,f])=>({name,value:variable(f.id)}))};
  }
  // A map followed by a Math.min/max spread over an immutable literal
  // array is a fixed, statically enumerable read. Prove all array uses,
  // reject arbitrary callbacks/aliases and preserve element order.
  function mappedSpread(n){
    if(!ts.isSpreadElement(n)||!ts.isCallExpression(n.expression))return null;
    const call=n.expression,prop=call.expression;
    if(!ts.isPropertyAccessExpression(prop)||prop.name.text!=='map'||!ts.isIdentifier(prop.expression)||call.arguments.length!==1||call.questionDotToken||prop.questionDotToken||call.typeArguments)return null;
    const sym=resolve(prop.expression),d=sym?.valueDeclaration;
    if(!d||!ts.isVariableDeclaration(d)||!(d.parent.flags&ts.NodeFlags.Const)||!d.initializer||!ts.isArrayLiteralExpression(d.initializer)||!d.initializer.elements.length||d.initializer.elements.length>32||d.initializer.elements.some(x=>ts.isOmittedExpression(x)||ts.isSpreadElement(x)))return null;
    const callback=call.arguments[0];
    if(!ts.isArrowFunction(callback)||callback.parameters.length!==1||!ts.isIdentifier(callback.parameters[0].name)||callback.parameters[0].initializer||callback.parameters[0].dotDotDotToken||callback.modifiers?.length||callback.typeParameters||!ts.isPropertyAccessExpression(callback.body)||callback.body.questionDotToken||!ts.isIdentifier(callback.body.expression)||resolve(callback.body.expression)!==resolve(callback.parameters[0].name)||!(checker.getTypeAtLocation(callback.body).flags&ts.TypeFlags.NumberLike))return null;
    let owner=d;while(owner&&!ts.isFunctionLike(owner))owner=owner.parent;
    if(!owner)return null;
    function check(x){
      if(ts.isIdentifier(x)&&resolve(x)===sym){
        if(x===d.name)return;
        const a=x.parent,c=a.parent,spread=c.parent,outer=spread.parent;
        if(ts.isPropertyAccessExpression(a)&&a.expression===x&&a.name.text==='map'&&!a.questionDotToken&&ts.isCallExpression(c)&&c.expression===a&&!c.questionDotToken&&ts.isSpreadElement(spread)&&spread.expression===c&&ts.isCallExpression(outer)&&outer.arguments.includes(spread)&&ts.isPropertyAccessExpression(outer.expression)&&ts.isIdentifier(outer.expression.expression)&&outer.expression.expression.text==='Math'&&builtin(outer.expression.expression)&&['min','max'].includes(outer.expression.name.text))return;
        fail(x,'mapped spread array must remain immutable and unaliased');
      }
      ts.forEachChild(x,check);
    }
    check(owner.body);
    return d.initializer.elements.map((_,i)=>({op:'get',object:{op:'get_index',object:variable(id(prop.expression)),index:i},field:name(callback.body.name)}));
  }
  // Lambda lifting for nonescaping local const arrows. Explicit arguments
  // are evaluated first, then scalar captures are read at the call site,
  // preserving capture-by-binding semantics for synchronous direct calls.
  // No closure identity, heap environment or general function value exists.
  function prepareClosures(owner){
    const local=new Map(),rows=[];
    function scan(n){
      if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isArrowFunction(n.initializer)){
        const a=n.initializer;
        if(!ts.isIdentifier(n.name)||!(n.parent.flags&ts.NodeFlags.Const)||a.modifiers?.length||a.typeParameters||
          a.parameters.some(p=>!ts.isIdentifier(p.name)||!paramType(p)||!scalarParam(p)||bufferType(paramType(p))||p.initializer||p.questionToken||p.dotDotDotToken))fail(n,'local closure requires const and scalar parameters');
        const ret=returnKind(a);
        if(!['num','bool'].includes(ret))fail(n,'local closure requires scalar return');
        const expression=ts.isBlock(a.body)?a.body.statements.length===1&&ts.isReturnStatement(a.body.statements[0])?a.body.statements[0].expression:null:a.body;
        if(!expression&&(!ts.isBlock(a.body)||!a.body.statements.length))fail(n,'local closure requires scalar body');
        const sym=resolve(n.name),row={symbol:sym,decl:n,arrow:a,expression,ret,name:'__axs_closure_'+next++,captures:[]};
        if(!sym||local.has(sym))fail(n,'duplicate local closure');
        local.set(sym,row);rows.push(row);return;
      }
      if(n!==owner&&ts.isFunctionLike(n))return;
      ts.forEachChild(n,scan);
    }
    scan(owner.body);
    // Only direct ordinary calls of the const binding are legal. In
    // particular, aliasing, storing, comparison, passing and returning it
    // would observe or escape a function object and must be rejected.
    function uses(n){
      if(ts.isShorthandPropertyAssignment(n)&&local.has(checker.getShorthandAssignmentValueSymbol(n)))fail(n,'local closure cannot escape');
      if(ts.isIdentifier(n)&&local.has(resolve(n))){
        const row=local.get(resolve(n));
        if(n!==row.decl.name){
          const p=n.parent;
          if(!ts.isCallExpression(p)||p.expression!==n||p.questionDotToken||p.typeArguments||n.getStart()<row.decl.end)fail(n,'local closure only supports direct calls after declaration');
          for(let a=n.parent;a&&a!==owner;a=a.parent)if(ts.isFunctionLike(a))fail(n,'nested closure calls are unsupported');
        }
      }
      ts.forEachChild(n,uses);
    }
    uses(owner.body);
    for(const row of rows){
      const params=new Set(row.arrow.parameters.map(p=>resolve(p.name))),captures=new Map();
      function capture(n){
        if(ts.isShorthandPropertyAssignment(n))fail(n,'closure shorthand capture unsupported');
        if(!row.expression&&(ts.isForStatement(n)||ts.isForOfStatement(n)||ts.isWhileStatement(n)||ts.isDoStatement(n)))fail(n,'block closure loop lowering not yet supported');
        if(ts.isFunctionLike(n)||ts.isAwaitExpression(n)||ts.isYieldExpression(n)||n.kind===ts.SyntaxKind.ThisKeyword||n.kind===ts.SyntaxKind.SuperKeyword)fail(n,'unsupported nested or dynamic closure context');
        if(ts.isIdentifier(n)&&!(ts.isPropertyAccessExpression(n.parent)&&n.parent.name===n)&&!(ts.isPropertyAssignment(n.parent)&&n.parent.name===n)){
          const sym=resolve(n);
          if(!params.has(sym)&&!constants.has(sym)&&!funcs.has(sym)&&!builtin(n)){
            const d=sym?.valueDeclaration;
            if(!d||!(ts.isVariableDeclaration(d)||ts.isParameter(d))||!ts.isIdentifier(d.name)||local.has(sym))fail(n,'closure capture must be a local scalar');
            let parent=d.parent;while(parent&&parent!==owner&&!ts.isFunctionLike(parent))parent=parent.parent;
            if(parent===row.arrow)return;
            if(parent!==owner)fail(n,'closure capture must belong to the enclosing function');
            const t=checker.getTypeAtLocation(d.name),k=t.flags&ts.TypeFlags.NumberLike?'num':(t.flags&ts.TypeFlags.BooleanLike)||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)?'bool':null;
            if(!k)fail(n,'closure capture must be number or boolean');
            const binding=id(d.name);
            const mutable=ts.isParameter(d)||ts.isVariableDeclaration(d)&&!!(d.parent.flags&ts.NodeFlags.Let);
            let target=n,q=n.parent;
            while(ts.isParenthesizedExpression(q)){target=q;q=q.parent;}
            const write=ts.isBinaryExpression(q)&&q.left===target&&q.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&q.operatorToken.kind<=ts.SyntaxKind.LastAssignment||(ts.isPrefixUnaryExpression(q)||ts.isPostfixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator);
            if(write){if(!mutable)fail(n,'capture write requires mutable scalar');if(!captureCells.has(binding))captureCells.set(binding,next++);}
            captures.set(sym,{id:binding,kind:k});
          }
        }
        ts.forEachChild(n,capture);
      }
      capture(row.expression??row.arrow.body);row.captures=[...captures.values()];
    }
    return {local,rows};
  }
  // Restricted dense Map lowering. Prove the keys occupy a finite integral
  // interval. No Map identity, iteration, escaping reference or dynamic key
  // is accepted. Preserve order of key/value evaluation and occupancy.
  function prepareMaps(owner){
    const result=new Map();
    if(!boundedMaps&&!dynamicMaps)return result;
    if(activeGraph)for(const f of activeGraph.fields)if(f.kind==='map')result.set(f.symbol,{decl:f.decl,head:f.id,dynamic:true,set:f.set,keyKind:f.keyKind,state:true});
    function find(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isNewExpression(n.initializer)){
        const e=n.initializer;
        if(ts.isIdentifier(e.expression)&&(e.expression.text==='Map'||dynamicMaps&&e.expression.text==='Set')&&builtin(e.expression)){
          const set=e.expression.text==='Set',inferred=graphNumeric&&denseArrays&&inferJS&&dynamicMaps&&set&&!e.typeArguments?.length&&/\.(?:js|mjs|cjs)$/.test(n.getSourceFile().fileName);
          const key=e.typeArguments?.[0],keyKind=key?.kind===ts.SyntaxKind.StringKeyword&&dynamicMaps&&finiteStringKeys?'string':key&&graphNumeric&&denseArrays&&dynamicMaps&&optionalNumber(checker.getTypeFromTypeNode(key))?'optional':'number';
          if(!ts.isIdentifier(n.name)||!(n.parent.flags&ts.NodeFlags.Const)||e.arguments?.length||!inferred&&(e.typeArguments?.length!==(set?1:2)||e.typeArguments.some((t,i)=>i===0&&keyKind==='optional'?false:t.kind!==(i===0&&keyKind==='string'?ts.SyntaxKind.StringKeyword:ts.SyntaxKind.NumberKeyword))))fail(n,'native collection requires verified numeric, optional numeric or opt-in finite string keys');
          result.set(resolve(n.name),{decl:n,values:next++,present:next++,size:next++,head:next++,capacity:1,dynamic:dynamicMaps,set,keyKind,inferred});
        }
      }
      ts.forEachChild(n,find);
    }
    find(owner);
    function keyBound(n,depth=0){
      if(depth>8)fail(n,'bounded Map key alias depth');
      while(ts.isParenthesizedExpression(n))n=n.expression;
      if(ts.isNumericLiteral(n)){const x=Number(n.text);if(Number.isSafeInteger(x)&&x>=0&&x<4096)return x+1;}
      if(ts.isIdentifier(n)){
        const d=resolve(n)?.valueDeclaration;
        if(d&&ts.isVariableDeclaration(d)&&d.initializer&&(d.parent.flags&ts.NodeFlags.Const))return keyBound(d.initializer,depth+1);
      }
      if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.PercentToken&&ts.isIdentifier(n.left)&&ts.isNumericLiteral(n.right)){
        const k=Number(n.right.text),sym=resolve(n.left),d=sym?.valueDeclaration,loop=d?.parent?.parent;
        if(Number.isSafeInteger(k)&&k>0&&k<=4096&&d&&ts.isVariableDeclaration(d)&&d.initializer&&ts.isNumericLiteral(d.initializer)&&Number(d.initializer.text)===0&&loop&&ts.isForStatement(loop)&&loop.initializer===d.parent&&d.parent.declarations.length===1&&loop.incrementor&&(ts.isPostfixUnaryExpression(loop.incrementor)||ts.isPrefixUnaryExpression(loop.incrementor))&&loop.incrementor.operator===ts.SyntaxKind.PlusPlusToken&&resolve(loop.incrementor.operand)===sym){
          // The modulo expression must execute in the induction variable's
          // loop body; no other write to that binding is allowed.
          let ancestor=n;while(ancestor&&ancestor!==loop.statement)ancestor=ancestor.parent;
          if(!ancestor)fail(n,'bounded Map key must be inside induction loop');
          let safe=true;
          function scan(x){
            if(ts.isIdentifier(x)&&resolve(x)===sym&&x!==d.name&&x!==loop.incrementor.operand){
              const p=x.parent;
              if((ts.isBinaryExpression(p)&&p.left===x&&p.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&p.operatorToken.kind<=ts.SyntaxKind.LastAssignment)||((ts.isPrefixUnaryExpression(p)||ts.isPostfixUnaryExpression(p))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(p.operator)))safe=false;
            }
            ts.forEachChild(x,scan);
          }
          scan(loop);if(safe)return k;
        }
      }
      fail(n,'bounded Map key requires literal or nonnegative canonical induction modulo literal <=4096');
    }
    function uses(n){
      if(collectionSymbol(n)&&result.has(collectionSymbol(n))){
        const m=result.get(collectionSymbol(n));if(n!==m.decl.name){
          const p=n.parent;
          if(!ts.isPropertyAccessExpression(p)||p.expression!==n||p.questionDotToken)fail(n,'bounded Map cannot escape');
          if(p.name.text!=='size'){
            const c=p.parent;
            const method=p.name.text,allowed=m.dynamic?(m.set?['add','has','delete','clear']:['set','get','has','delete','clear']):['set','get','delete'];
            if(!ts.isCallExpression(c)||c.expression!==p||c.questionDotToken||c.typeArguments||!allowed.includes(method)||c.arguments.length!==(method==='set'?2:method==='clear'?0:1)||c.arguments.some(ts.isSpreadElement))fail(p,'unsupported native collection operation');
            if(p.name.text==='get'){
              if(!ts.isBinaryExpression(c.parent)||c.parent.left!==c||c.parent.operatorToken.kind!==ts.SyntaxKind.QuestionQuestionToken)fail(c,'bounded Map get requires explicit nullish fallback');
            }else if((!m.dynamic||['set','add','clear'].includes(method))&&!ts.isExpressionStatement(c.parent))fail(c,'collection mutation must be a standalone statement');
            if(m.inferred&&method!=='clear'){
              const t=checker.getTypeAtLocation(c.arguments[0]);if(optionLike(c.arguments[0])||optionalNumber(t))m.keyKind='optional';
              else if(!(t.flags&ts.TypeFlags.NumberLike))fail(c,'inferred Set key domain is not numeric');
            }
            if(!m.dynamic)m.capacity=Math.max(m.capacity,keyBound(c.arguments[0]));
          }else if(ts.isBinaryExpression(p.parent)&&p.parent.left===p&&p.parent.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&p.parent.operatorToken.kind<=ts.SyntaxKind.LastAssignment)fail(p,'Map size is readonly');
        }
      }
      ts.forEachChild(n,uses);
    }
    uses(owner);return result;
  }
  // Only closed literal strings are represented by injective numeric IDs.
  // No general coercion, concatenation, indexing, string ABI, or mutable
  // aliases. IDs cannot be observed as user values.
  function mapKey(n,m,depth=0){
    if(m.keyKind==='optional')return optionExpr(n);
    if(m.keyKind!=='string')return expr(n);
    if(depth>32)fail(n,'finite string key depth');
    if(ts.isParenthesizedExpression(n))return mapKey(n.expression,m,depth+1);
    if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n)){
      if(!stringKeys.has(n.text))stringKeys.set(n.text,stringKeys.size+1);
      return num(stringKeys.get(n.text));
    }
    if(ts.isConditionalExpression(n))return {op:'conditional',cond:expr(n.condition),yes:mapKey(n.whenTrue,m,depth+1),no:mapKey(n.whenFalse,m,depth+1)};
    fail(n,'string key requires closed literal or conditional literal domain');
  }
  const mapCall=n=>ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)?maps.get(collectionSymbol(n.expression.expression)):null;
  const variable=id=>({op:'var',id});
  // G19: local immutable finite discriminated records. Every alternative
  // is normalized to a single shape, with a private numeric tag and dummy
  // scalar slots for absent fields. The latter are never observable: the
  // source checker must narrow each field read, and the binding cannot
  // escape, be mutated, enumerated or used as an object value.
  const scalarKind=t=>t.flags&ts.TypeFlags.NumberLike?'num':(t.flags&ts.TypeFlags.BooleanLike)||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)?'bool':null;
  const zeroKind=k=>k==='num'?num(0):{op:'bool',value:false};
  const stringId=v=>{if(!stringKeys.has(v))stringKeys.set(v,stringKeys.size+1);return num(stringKeys.get(v));};
  const stringLiteral=n=>ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n);
  function prepareUnions(owner){
    const out=new Map();if(!graphNumeric||!finiteStringKeys)return out;
    const safeKey=k=>/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(k)&&!['__proto__','constructor','prototype'].includes(k)&&!k.startsWith(optionalPrefix);
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&(n.parent.flags&ts.NodeFlags.Const)){
        // Declared type, not initializer flow type, determines the family.
        const t=n.type?checker.getTypeFromTypeNode(n.type):checker.getTypeAtLocation(n.name);
        if(t.isUnion()&&t.types.length>=2&&t.types.length<=16&&t.types.every(x=>x.flags&ts.TypeFlags.Object)){
          const variants=t.types.map(x=>new Map(checker.getPropertiesOfType(x).map(p=>[p.getName(),{p,t:checker.getTypeOfSymbolAtLocation(p,n)}])));
          const keys=[...variants[0].keys()].filter(k=>safeKey(k)&&variants.every(v=>v.has(k)&&!(v.get(k).p.flags&ts.SymbolFlags.Optional)&&v.get(k).t.flags&ts.TypeFlags.StringLiteral));
          const tag=keys.find(k=>new Set(variants.map(v=>v.get(k).t.value)).size===variants.length);
          if(tag){
            const all=new Map([[tag,'num']]),byTag=new Map();
            for(const v of variants){
              const fields=new Map();
              for(const [k,p] of v){if(!safeKey(k)||p.p.flags&ts.SymbolFlags.Optional)fail(n,'finite union requires required plain scalar fields');if(k===tag)continue;const kind=scalarKind(p.t);if(!kind||all.has(k)&&all.get(k)!==kind)fail(n,'finite union field must have consistent scalar kind');fields.set(k,kind);all.set(k,kind);}
              byTag.set(v.get(tag).t.value,fields);
            }
            if(all.size>32)fail(n,'finite union shape limit');
            out.set(resolve(n.name),{decl:n,id:id(n.name),tag,all,byTag});
          }
        }
      }ts.forEachChild(n,scan);
    }scan(owner.body);
    function uses(n){
      if(ts.isShorthandPropertyAssignment(n)&&out.has(checker.getShorthandAssignmentValueSymbol(n)))fail(n,'finite union cannot escape');
      if(ts.isIdentifier(n)&&out.has(resolve(n))&&n!==out.get(resolve(n)).decl.name){
        const u=out.get(resolve(n)),p=n.parent,q=p.parent;
        if(!ts.isPropertyAccessExpression(p)||p.expression!==n||p.questionDotToken||!u.all.has(p.name.text))fail(n,'finite union identity, alias or escape unsupported');
        for(let a=p.parent;a&&a!==owner;a=a.parent)if(ts.isFunctionLike(a))fail(n,'finite union closure escape unsupported');
        if(ts.isDeleteExpression(q)||ts.isBinaryExpression(q)&&q.left===p&&q.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&q.operatorToken.kind<=ts.SyntaxKind.LastAssignment||(ts.isPrefixUnaryExpression(q)||ts.isPostfixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator))fail(p,'finite union fields are immutable');
        if(p.name.text===u.tag){
          if(!ts.isBinaryExpression(q)||!['===','!=='].includes(q.operatorToken.getText(sf))||!stringLiteral(q.left===p?q.right:q.left))fail(p,'finite union tag supports strict literal comparison only');
        }else{
          const type=checker.getTypeAtLocation(p.expression),parts=type.isUnion()?type.types:[type];
          if(!parts.every(v=>{const d=checker.getPropertyOfType(v,u.tag);if(!d)return false;const dt=checker.getTypeOfSymbolAtLocation(d,p);return !!(dt.flags&ts.TypeFlags.StringLiteral)&&u.byTag.get(dt.value)?.has(p.name.text);}))fail(p,'finite union field requires discriminant narrowing');
        }
      }ts.forEachChild(n,uses);
    }uses(owner.body);return out;
  }
  function unionAccess(n){
    return ts.isPropertyAccessExpression(n)&&ts.isIdentifier(n.expression)?unions.get(resolve(n.expression)):null;
  }
  function unionValue(n,u){
    if(ts.isParenthesizedExpression(n))return unionValue(n.expression,u);
    if(ts.isConditionalExpression(n))return {op:'conditional',cond:expr(n.condition),yes:unionValue(n.whenTrue,u),no:unionValue(n.whenFalse,u)};
    if(!ts.isObjectLiteralExpression(n))fail(n,'finite union initializer requires literal or conditional literals');
    const fields=[],seen=new Set(),tag=n.properties.find(p=>ts.isPropertyAssignment(p)&&name(p.name)===u.tag);
    if(!tag||!stringLiteral(tag.initializer)||!u.byTag.has(tag.initializer.text))fail(n,'finite union literal tag required');
    const shape=u.byTag.get(tag.initializer.text);
    for(const p of n.properties){
      if(!ts.isPropertyAssignment(p)&&!ts.isShorthandPropertyAssignment(p))fail(p,'finite union literal data fields required');
      const k=name(p.name);if(seen.has(k)||k!==u.tag&&!shape.has(k))fail(p,'finite union literal has unexpected or duplicate field');seen.add(k);
      if(k===u.tag){if(p!==tag)fail(p,'invalid finite union tag');fields.push({name:k,value:stringId(tag.initializer.text)});}
      else if(ts.isPropertyAssignment(p))fields.push({name:k,value:expr(p.initializer)});
      else {if(p.objectAssignmentInitializer)fail(p,'invalid shorthand');fields.push({name:k,value:{op:'var',id:id(p,true)}});}
    }
    if(seen.size!==shape.size+1)fail(n,'finite union literal missing field');
    for(const [k,kind] of u.all)if(!seen.has(k))fields.push({name:k,value:zeroKind(kind)});
    return {op:'object',fields};
  }
  const loadMap=(id,key)=>({op:'index_or',object:variable(id),index:key,fallback:num(0)});
  const occupied=(m,key)=>({op:'binary',operator:'!==',left:loadMap(m.present,key),right:num(0)});
  function unassert(n){while(ts.isParenthesizedExpression(n)||ts.isNonNullExpression(n))n=n.expression;return n;}
  const narrowKinds={Uint8Array:'to_u8',Uint16Array:'to_u16',Uint32Array:'to_u32',Int8Array:'to_i8',Int16Array:'to_i16',Int32Array:'to_i32',Float32Array:'to_f32'};
  const convert=(op,value)=>({op:'unary',operator:op,value});
  function prepareNarrow(owner){
    const out=new Map();if(!narrowArrays)return out;
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isNewExpression(n.initializer)&&ts.isIdentifier(n.initializer.expression)&&Object.hasOwn(narrowKinds,n.initializer.expression.text)&&builtin(n.initializer.expression)){
        const e=n.initializer,arg=e.arguments?.[0];
        if(!ts.isIdentifier(n.name)||!(n.parent.flags&ts.NodeFlags.Const)||e.typeArguments||e.arguments?.length!==1||!arg)fail(n,'narrow typed array requires local const and fixed length or literal');
        const len=fixedIndex(arg)?Number(arg.text):ts.isArrayLiteralExpression(arg)&&arg.elements.length<=4096&&!arg.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e))?arg.elements.length:null;
        if(len===null)fail(n,'narrow typed array requires fixed length or dense literal');
        out.set(resolve(n.name),{decl:n,op:narrowKinds[e.expression.text],len});
      }
      ts.forEachChild(n,scan);
    }scan(owner.body);
    function uses(n){
      if(collectionSymbol(n)&&out.has(collectionSymbol(n))){
        const a=out.get(collectionSymbol(n));if(n!==a.decl.name){
          const p=n.parent;
          if(ts.isElementAccessExpression(p)&&p.expression===n&&!p.questionDotToken){
            const parent=p.parent,write=ts.isBinaryExpression(parent)&&parent.left===p&&parent.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&parent.operatorToken.kind<=ts.SyntaxKind.LastAssignment;
            if(write&&(!fixedIndex(p.argumentExpression)||Number(p.argumentExpression.text)>=a.len||parent.operatorToken.kind!==ts.SyntaxKind.EqualsToken))fail(p,'narrow typed array write requires fixed in-bounds assignment');
            if((ts.isPrefixUnaryExpression(parent)||ts.isPostfixUnaryExpression(parent))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(parent.operator))fail(p,'unsupported typed array update');
            if(ts.isDeleteExpression(parent))fail(p,'typed array delete unsupported');
          }else if(ts.isPropertyAccessExpression(p)&&p.expression===n&&p.name.text==='length'&&!p.questionDotToken){
            if(ts.isBinaryExpression(p.parent)&&p.parent.left===p&&p.parent.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&p.parent.operatorToken.kind<=ts.SyntaxKind.LastAssignment)fail(p,'length is readonly');
          }else fail(n,'narrow typed array identity, alias, method or view escape unsupported');
          for(let q=n.parent;q&&q!==owner;q=q.parent)if(ts.isFunctionLike(q))fail(n,'narrow array cannot escape into closure');
        }
      }ts.forEachChild(n,uses);
    }uses(owner.body);return out;
  }
  // Fixed, nonescaping DataView over a fresh ArrayBuffer. The physical
  // byte cells are existing verified fixed-array numeric storage. Integer
  // byte conversions use exact binary64 arithmetic and existing ToUint ops.
  const viewKinds={Int8:1,Uint8:1,Int16:2,Uint16:2,Int32:4,Uint32:4};
  function viewCall(n,table=views){
    if(!ts.isCallExpression(n)||!ts.isPropertyAccessExpression(n.expression)||!ts.isIdentifier(n.expression.expression))return null;
    const v=table.get(resolve(n.expression.expression));if(!v)return null;if(v.kind!=='view')fail(n,'ArrayBuffer methods unsupported');
    const method=n.expression.name.text,m=/^(get|set)(Int8|Uint8|Int16|Uint16|Int32|Uint32)$/.exec(method);
    if(!m||n.questionDotToken||n.expression.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement))fail(n,'unsupported DataView operation');
    const write=m[1]==='set',width=viewKinds[m[2]],base=write?2:1,args=n.arguments;
    if(args.length<base||args.length>base+(width>1?1:0)||!fixedIndex(args[0]))fail(n,'DataView requires fixed offset and optional literal endian');
    const offset=Number(args[0].text),endian=args[base];
    if(offset+width>v.len)fail(n,'DataView access out of bounds');
    if(endian&&endian.kind!==ts.SyntaxKind.TrueKeyword&&endian.kind!==ts.SyntaxKind.FalseKeyword)fail(n,'DataView endian must be boolean literal');
    if(write&&!ts.isExpressionStatement(n.parent))fail(n,'DataView setter must be a statement');
    return {...v,write,width,signed:m[2].startsWith('Int'),offset,little:endian?.kind===ts.SyntaxKind.TrueKeyword};
  }
  function viewProperty(n,table=views){
    if(!ts.isPropertyAccessExpression(n)||!ts.isIdentifier(n.expression))return null;
    const v=table.get(resolve(n.expression));if(!v)return null;
    if(n.questionDotToken||!['byteLength',...(v.kind==='view'?['byteOffset']:[])].includes(n.name.text))return null;
    const p=n.parent;if(ts.isBinaryExpression(p)&&p.left===n&&p.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&p.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(p)||(ts.isPostfixUnaryExpression(p)||ts.isPrefixUnaryExpression(p))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(p.operator))fail(n,'readonly binary view property');
    return num(n.name.text==='byteLength'?v.len:v.base);
  }
  function prepareViews(owner){
    const out=new Map();if(!narrowArrays)return out;
    const isCtor=(n,k)=>n&&ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text===k&&builtin(n.expression);
    const bufferLen=(n)=>{const len=n.arguments?.[0];if(n.typeArguments||n.arguments?.length!==1||!len||!fixedIndex(len)||Number(len.text)===0)fail(n,'ArrayBuffer requires fixed nonempty length');return Number(len.text);};
    const localConst=n=>ts.isIdentifier(n.name)&&(n.parent.flags&ts.NodeFlags.Const);
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&n.initializer){
        const e=n.initializer;
        if(isCtor(e,'ArrayBuffer')){
          if(!localConst(n))fail(n,'ArrayBuffer requires local const');
          const len=bufferLen(e);out.set(resolve(n.name),{kind:'buffer',decl:n,id:id(n.name),len,base:0,owns:true,storageLen:len});
        }else if(isCtor(e,'DataView')){
          const buf=e.arguments?.[0];
          if(!localConst(n)||e.typeArguments||!e.arguments||e.arguments.length<1||e.arguments.length>3)fail(n,'DataView requires local const and fixed buffer slice');
          const backing=isCtor(buf,'ArrayBuffer')?{id:id(n.name),len:bufferLen(buf),owns:true}:ts.isIdentifier(buf)?out.get(resolve(buf)):null;
          if(!backing||backing.kind&&backing.kind!=='buffer')fail(n,'DataView requires fresh or local fixed ArrayBuffer');
          const offset=e.arguments[1],length=e.arguments[2];if(offset&&!fixedIndex(offset)||length&&!fixedIndex(length))fail(n,'DataView slice must use fixed integer offset/length');
          const base=offset?Number(offset.text):0,len=length?Number(length.text):backing.len-base;
          if(base>backing.len||len<0||base+len>backing.len)fail(n,'DataView slice out of bounds');
          out.set(resolve(n.name),{kind:'view',decl:n,id:backing.id,len,base,owns:!backing.kind,storageLen:backing.len});
        }
      }ts.forEachChild(n,scan);
    }scan(owner.body);
    function uses(n){
      if(ts.isIdentifier(n)&&out.has(resolve(n))){
        const v=out.get(resolve(n));if(n!==v.decl.name){
          const p=n.parent,q=p.parent;
          if(v.kind==='buffer'&&isCtor(p,'DataView')&&p.arguments?.[0]===n&&ts.isVariableDeclaration(q)&&out.get(resolve(q.name))?.kind==='view'){/* verified slice shares backing storage */}
          else if(ts.isPropertyAccessExpression(p)&&p.expression===n&&(viewProperty(p,out)||ts.isCallExpression(q)&&q.expression===p&&viewCall(q,out))){/* fixed view access */}
          else fail(n,'binary buffer/view alias, escape or property unsupported');
          for(let k=n.parent;k&&k!==owner;k=k.parent)if(ts.isFunctionLike(k))fail(n,'binary buffer/view cannot escape into closure');
        }
      }ts.forEachChild(n,uses);
    }uses(owner.body);return out;
  }
  const arith=(operator,left,right)=>({op:'binary',operator,left,right});
  const dateNaN=()=>({op:'num',bits:'7ff8000000000000'});
  const pureDateScalar=n=>{
    while(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isTypeAssertionExpression(n)||ts.isNonNullExpression(n))n=n.expression;
    if(ts.isNumericLiteral(n)||ts.isIdentifier(n))return true;
    if(ts.isPrefixUnaryExpression(n))return [ts.SyntaxKind.PlusToken,ts.SyntaxKind.MinusToken].includes(n.operator)&&pureDateScalar(n.operand);
    if(ts.isBinaryExpression(n))return [ts.SyntaxKind.PlusToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.AsteriskToken,ts.SyntaxKind.SlashToken,ts.SyntaxKind.PercentToken].includes(n.operatorToken.kind)&&pureDateScalar(n.left)&&pureDateScalar(n.right);
    return false;
  };
  const dateClipValue=v=>{
    const finite=arith('&&',arith('===',v,v),arith('<=',{op:'unary',operator:'abs',value:v},num(8640000000000000)));
    const clipped={op:'conditional',cond:arith('===',v,num(0)),yes:num(0),no:{op:'unary',operator:'trunc',value:v}};
    return {op:'conditional',cond:finite,yes:clipped,no:dateNaN()};
  };
  const dateMillisecondsValue=v=>{
    const r=arith('%',dateClipValue(v),num(1000));
    return arith('%',arith('+',r,num(1000)),num(1000));
  };
  const dateSetMillisecondsValue=(v,milliseconds)=>{
    const c=dateClipValue(v),base=arith('*',{op:'unary',operator:'floor',value:arith('/',c,num(1000))},num(1000));
    return dateClipValue(arith('+',base,milliseconds));
  };
  const dateIntrinsicCall=(n,wantDate=false)=>{
    if(!ts.isCallExpression(n)||!ts.isIdentifier(n.expression))return null;
    const name=funcs.get(resolve(n.expression)),spec=dateIntrinsics.get(name);if(!spec)return null;
    if(n.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement)||n.arguments.length!==spec.required)fail(n,'verified Date intrinsic requires the proven fixed call shape');
    const arg=n.arguments[0];if(!pureDateScalar(arg))fail(arg,'verified Date scalar input must be a pure numeric expression');
    const value=expr(arg);
    if(spec.kind==='observe'){
      if(wantDate)fail(n,'numeric Date observation is not a Date value');
      return spec.method==='getTime'||spec.method==='valueOf'?dateClipValue(value):dateMillisecondsValue(value);
    }
    if(spec.kind==='set_milliseconds'){
      if(!wantDate)fail(n,'Date value requires an immediate supported observation');
      return dateSetMillisecondsValue(value,num(spec.milliseconds));
    }
    fail(n,'invalid Date intrinsic');
  };
  const dateValue=n=>{
    if(!graphNumeric)return null;
    const intrinsic=dateIntrinsicCall(n,true);if(intrinsic)return intrinsic;
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='Date'&&builtin(n.expression)&&!n.typeArguments&&n.arguments?.length===1&&!ts.isSpreadElement(n.arguments[0])){
      if(!pureDateScalar(n.arguments[0]))fail(n.arguments[0],'Date numeric constructor requires a pure numeric expression');
      return dateClipValue(expr(n.arguments[0]));
    }
    return null;
  };
  function readView(v){
    let result=num(0);
    for(let k=0;k<v.width;k++){
      const byte={op:'get_index',object:variable(v.id),index:v.base+v.offset+(v.little?k:v.width-1-k)};
      result=arith('+',result,arith('*',byte,num(256**k)));
    }
    return v.signed?convert('to_i'+(v.width*8),result):result;
  }
  function writeView(n,v){
    const value=next++,body=[node(n,{op:'let',id:value,mutable:false,value:convert('to_u32',expr(n.arguments[1]))})];
    for(let k=0;k<v.width;k++)body.push(node(n,{op:'set_index',object:variable(v.id),index:v.base+v.offset+(v.little?k:v.width-1-k),value:convert('to_u8',arith('/',variable(value),num(256**k)))}));
    return node(n,{op:'block',body});
  }
  // Dense numeric dynamic arrays: local identity is not exposed; only
  // push, pop with nullish fallback, indexed fallback, length and pure
  // scalar reduction are initially supported. Reject holes/aliases.
  function prepareVectors(owner){
    const out=new Map();if(!nativeVectors)return out;
    if(activeGraph)for(const f of activeGraph.fields)if(f.kind==='vector')out.set(f.symbol,{decl:f.decl,id:f.id,used:true,fixedLen:null,state:true});
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isArrayLiteralExpression(n.initializer)&&(n.parent.flags&ts.NodeFlags.Const)){
        const t=checker.getTypeAtLocation(n.name);const element=checker.isArrayType(t)?checker.getTypeArguments(t)[0]:null;
        if(element&&(element.flags&ts.TypeFlags.Number)&&!n.initializer.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e)))out.set(resolve(n.name),{decl:n,id:id(n.name),used:false,fixedLen:n.initializer.elements.length});
      }ts.forEachChild(n,scan);
    }scan(owner.body);
    // Opt into dynamic storage only when a supported dynamic method is used.
    function mark(n){if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)){
      const v=out.get(resolve(n.expression.expression));if(v&&['push','pop','reduce','sort','indexOf','includes','splice'].includes(n.expression.name.text)){v.used=true;if(['push','pop','splice'].includes(n.expression.name.text))v.fixedLen=null;}
    }if(ts.isForOfStatement(n)&&ts.isIdentifier(n.expression)){const v=out.get(resolve(n.expression));if(v)v.used=true;}ts.forEachChild(n,mark);}mark(owner.body);
    for(const [k,v] of out)if(!v.used)out.delete(k);
    function uses(n){
      if(collectionSymbol(n)&&out.has(collectionSymbol(n))){
        const a=out.get(collectionSymbol(n));if(n!==a.decl.name){
          const p=n.parent;
          if(ts.isForOfStatement(p)&&p.expression===n&&!p.awaitModifier){/* local dense iterator */}
          else if(ts.isElementAccessExpression(p)&&p.expression===n&&!p.questionDotToken){
            const q=p.parent;
            if(ts.isBinaryExpression(q)&&q.left===p&&q.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&q.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(q)||(ts.isPrefixUnaryExpression(q)||ts.isPostfixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator))fail(p,'vector indexed writes unsupported');
            if(!(a.fixedLen!==null&&fixedIndex(p.argumentExpression)&&Number(p.argumentExpression.text)<a.fixedLen)&&(!ts.isBinaryExpression(q)||q.left!==p||q.operatorToken.kind!==ts.SyntaxKind.QuestionQuestionToken))fail(p,'vector indexed read needs explicit nullish fallback or proven fixed index');
          }else if(ts.isPropertyAccessExpression(p)&&p.expression===n&&!p.questionDotToken){
            const q=p.parent,method=p.name.text;
            if(method==='length'){
              if(ts.isBinaryExpression(q)&&q.left===p&&q.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&q.operatorToken.kind<=ts.SyntaxKind.LastAssignment&&!(a.state&&q.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isNumericLiteral(q.right)&&Number(q.right.text)===0&&ts.isExpressionStatement(q.parent)))fail(p,'vector length write unsupported');
              if((ts.isPostfixUnaryExpression(q)||ts.isPrefixUnaryExpression(q))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(q.operator))fail(p,'vector length update unsupported');
            }else{
              if(!ts.isCallExpression(q)||q.expression!==p||q.questionDotToken||q.typeArguments||q.arguments.some(ts.isSpreadElement)||!['push','pop','reduce','sort','indexOf','includes','splice'].includes(method))fail(p,'unsupported vector method');
              if(['indexOf','includes'].includes(method)&&(q.arguments.length<1||q.arguments.length>2||q.arguments.some(v=>!(checker.getTypeAtLocation(v).flags&ts.TypeFlags.NumberLike))))fail(q,'vector search requires numeric value and optional numeric fromIndex');
              if(method==='splice'&&(!ts.isExpressionStatement(q.parent)||q.arguments.length<1||q.arguments.length>2||q.arguments.some(v=>!(checker.getTypeAtLocation(v).flags&ts.TypeFlags.NumberLike))))fail(q,'vector splice requires discarded result, numeric start and optional deleteCount');
              if(method==='push'&&!ts.isExpressionStatement(q.parent))fail(q,'vector push currently requires statement call');
              if(method==='pop'&&(q.arguments.length!==0||!ts.isExpressionStatement(q.parent)&&(!ts.isBinaryExpression(q.parent)||q.parent.left!==q||q.parent.operatorToken.kind!==ts.SyntaxKind.QuestionQuestionToken)))fail(q,'vector pop needs explicit nullish fallback or discarded result');
              if(method==='reduce'&&(q.arguments.length!==2||!ts.isArrowFunction(q.arguments[0])))fail(q,'vector reduce requires scalar arrow and explicit initial value');
              if(method==='sort'&&(!ts.isExpressionStatement(q.parent)||q.arguments.length!==1||!ts.isArrowFunction(q.arguments[0])))fail(q,'vector sort requires discarded result and numeric comparator');
            }
          }else fail(n,'dynamic vector alias, escape or iteration unsupported');
          for(let q=n.parent;q&&q!==owner;q=q.parent)if(ts.isFunctionLike(q))fail(n,'dynamic vector cannot escape into closure');
        }
      }ts.forEachChild(n,uses);
    }uses(owner.body);return out;
  }
  // Closed, function-owned nested vectors. Stable row identity is represented
  // by an opaque slot+epoch handle in HIR; logical order may relocate freely.
  // Any outer clear with aliases is conservatively forbidden. Inner
  // rows can grow/clear independently; all allocations are owned by
  // exactly one outer binding and released on every exit.
  function prepareGrids(owner){
    const outer=new Map(),aliases=new Map(),transfers=new Map();if(!nativeVectors)return {outer,aliases,transfers};
    if(activeGraph)for(const f of activeGraph.fields)if(f.kind==='grid')outer.set(f.symbol,{decl:f.decl,id:f.id,aliases:0,clear:false,state:true});
    const numeric=t=>!!(t?.flags&ts.TypeFlags.NumberLike);
    const literalRow=n=>ts.isArrayLiteralExpression(n)&&n.elements.length<=64&&n.elements.every(x=>!ts.isSpreadElement(x)&&!ts.isOmittedExpression(x)&&numeric(checker.getTypeAtLocation(x)));
    const scan=n=>{
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isArrayLiteralExpression(n.initializer)&&n.parent.flags&ts.NodeFlags.Const){
        const t=checker.getTypeAtLocation(n.name),r=checker.isArrayType(t)?checker.getTypeArguments(t)[0]:null,e=r&&checker.isArrayType(r)?checker.getTypeArguments(r)[0]:null;
        if(e?.flags===ts.TypeFlags.Number&&n.initializer.elements.every(literalRow))outer.set(resolve(n.name),{id:id(n.name),decl:n,aliases:0,clear:false});
      }
      ts.forEachChild(n,scan);
    };scan(owner.body);
    // Fixed nonempty nested literals passed directly to existing reference
    // helpers belong to the dense-array representation. Do not claim those
    // bindings as private growable grids; their calls are checked by the
    // ordinary reference-helper expansion and independent graph verifier.
    if(denseArrays){
      const fixed=new Map([...outer].filter(([,g])=>!g.state&&g.decl.initializer.elements.length).map(([sym])=>[sym,{uses:0,other:false}]));
      function classify(n){
        if(ts.isIdentifier(n)){
          const sym=resolve(n),row=fixed.get(sym),g=outer.get(sym);
          if(row&&n!==g.decl.name){
            const p=n.parent;
            if(ts.isCallExpression(p)&&!p.questionDotToken&&p.arguments.includes(n)&&ts.isIdentifier(p.expression)&&!p.arguments.some(ts.isSpreadElement))row.uses++;
            else row.other=true;
          }
        }
        ts.forEachChild(n,classify);
      }classify(owner.body);
      for(const [sym,row] of fixed)if(row.uses&&!row.other)outer.delete(sym);
    }
    const gridRef=n=>outer.get(collectionSymbol(n));
    const direct=n=>{
      n=unassert(n);
      if(!ts.isElementAccessExpression(n)||n.questionDotToken)return null;
      const g=gridRef(n.expression);return g?{grid:g,expr:n.argumentExpression,node:n}:null;
    };
    const collect=n=>{
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.parent.flags&ts.NodeFlags.Const){
        const init=n.initializer&&direct(n.initializer);
        const loop=n.parent.parent;
        const iterable=!n.initializer&&ts.isForOfStatement(loop)&&loop.initializer===n.parent?gridRef(loop.expression):null;
        if(init||iterable){const g=init?.grid??iterable;g.aliases++;aliases.set(resolve(n.name),{grid:g,id:id(n.name),decl:n,init: init?.expr??null});}
      }
      ts.forEachChild(n,collect);
    };collect(owner.body);
    function row(n){const x=unassert(n);return ts.isIdentifier(x)&&aliases.has(resolve(x))?aliases.get(resolve(x)):direct(x);}
    function parent(n){let p=n.parent;while(ts.isParenthesizedExpression(p)||ts.isNonNullExpression(p)){n=p;p=p.parent;}return [n,p];}
    function numericArgs(n,min,max){return n.arguments.length>=min&&n.arguments.length<=max&&!n.typeArguments&&!n.questionDotToken&&n.arguments.every(a=>!ts.isSpreadElement(a)&&numeric(checker.getTypeAtLocation(a)));}
    const assignment=(n,p)=>ts.isBinaryExpression(p)&&p.left===n&&p.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&p.operatorToken.kind<=ts.SyntaxKind.LastAssignment;
    const clear=(n,p)=>assignment(n,p)&&p.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isNumericLiteral(p.right)&&Number(p.right.text)===0&&ts.isExpressionStatement(p.parent);
    const mutation=(n,p)=>assignment(n,p)||ts.isDeleteExpression(p)||(ts.isPrefixUnaryExpression(p)||ts.isPostfixUnaryExpression(p))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(p.operator);
    function collectTransfers(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&n.parent.flags&ts.NodeFlags.Const&&ts.isCallExpression(n.initializer)&&ts.isPropertyAccessExpression(n.initializer.expression)&&n.initializer.expression.name.text==='splice'){
        const call=n.initializer,r=row(call.expression.expression);
        if(r&&numericArgs(call,1,1))transfers.set(resolve(n.name),{id:id(n.name),decl:n,call,grid:r.grid,uses:0});
      }
      ts.forEachChild(n,collectTransfers);
    }collectTransfers(owner.body);
    function rowUse(base,at){
      const [x,p]=parent(base);
      if(ts.isVariableDeclaration(p)&&p.initializer===x&&aliases.get(resolve(p.name))?.grid===at.grid)return;
      if(ts.isForOfStatement(p)&&p.expression===x&&!p.awaitModifier){at.grid.aliases++;return;}
      if(ts.isElementAccessExpression(p)&&p.expression===x&&!p.questionDotToken){
        const [q,z]=parent(p);
        if(mutation(q,z))fail(p,'nested vector indexed write unsupported');
        const optionalBinding=ts.isVariableDeclaration(z)&&z.initializer===q&&ts.isIdentifier(z.name)&&optionalLocals.has(resolve(z.name));
        const asserted=ts.isNonNullExpression(q);
        if((!ts.isBinaryExpression(z)||z.left!==q||z.operatorToken.kind!==ts.SyntaxKind.QuestionQuestionToken)&&!optionalNumber(checker.getTypeAtLocation(p))&&!optionalBinding&&!asserted)fail(p,'nested vector item requires nullish fallback, non-null assertion or optional numeric flow');
        if(!numeric(checker.getTypeAtLocation(p.argumentExpression)))fail(p,'nested vector numeric index required');return;
      }
      if(ts.isPropertyAccessExpression(p)&&p.expression===x&&!p.questionDotToken){
        const q=p.parent,m=p.name.text;
        if(m==='length'){if(mutation(p,q)&&!clear(p,q))fail(p,'nested vector only supports length=0');return;}
        if(!ts.isCallExpression(q)||q.expression!==p||q.questionDotToken)fail(p,'nested vector method must be directly invoked');
        const stmt=ts.isExpressionStatement(q.parent);
        const transfer=ts.isVariableDeclaration(q.parent)&&q.parent.initializer===q&&ts.isIdentifier(q.parent.name)?transfers.get(resolve(q.parent.name)):null;
        if(m==='push'&&stmt&&numericArgs(q,0,64)||m==='splice'&&(stmt&&numericArgs(q,1,64)||transfer?.call===q&&numericArgs(q,1,1))||['indexOf','includes'].includes(m)&&numericArgs(q,1,2))return;
        if(m==='pop'&&numericArgs(q,0,0)&&(stmt||ts.isBinaryExpression(q.parent)&&q.parent.left===q&&q.parent.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken))return;
      }
      fail(base,'nested row cannot escape, alias indirectly or expose identity');
    }
    function uses(n){
      if(ts.isShorthandPropertyAssignment(n)&&(outer.has(checker.getShorthandAssignmentValueSymbol(n))||aliases.has(checker.getShorthandAssignmentValueSymbol(n))))fail(n,'nested collection cannot escape');
      if(collectionSymbol(n)){
        const g=outer.get(collectionSymbol(n)),a=ts.isIdentifier(n)?aliases.get(resolve(n)):null;
        if(g&&n!==g.decl.name){
          const [x,p]=parent(n);
          if(ts.isForOfStatement(p)&&p.expression===x&&!p.awaitModifier){if(!ts.isVariableDeclarationList(p.initializer)||p.initializer.declarations.length!==1||!aliases.has(resolve(p.initializer.declarations[0].name)))fail(p,'nested row iteration requires const binding');}
          else if(ts.isElementAccessExpression(p)&&p.expression===x&&!p.questionDotToken){
            if(!numeric(checker.getTypeAtLocation(p.argumentExpression)))fail(p,'nested vector numeric row index required');rowUse(p,{grid:g});
          }else if(ts.isPropertyAccessExpression(p)&&p.expression===x&&!p.questionDotToken){
            const q=p.parent;
            if(p.name.text==='length'){if(mutation(p,q)){if(!clear(p,q))fail(p,'nested vector only supports length=0');g.clear=true;}}
            else if(p.name.text==='push'&&ts.isCallExpression(q)&&q.expression===p&&!q.questionDotToken&&!q.typeArguments&&q.arguments.length===1&&literalRow(q.arguments[0])&&ts.isExpressionStatement(q.parent)){/* fresh owned row */}
            else if(p.name.text==='splice'&&ts.isCallExpression(q)&&q.expression===p&&!q.questionDotToken&&!q.typeArguments&&q.arguments.length===3&&numeric(checker.getTypeAtLocation(q.arguments[0]))&&ts.isNumericLiteral(q.arguments[1])&&Number(q.arguments[1].text)===0&&ts.isExpressionStatement(q.parent)){
              const moved=ts.isIdentifier(q.arguments[2])?transfers.get(resolve(q.arguments[2])):null;
              if(!literalRow(q.arguments[2])&&!moved)fail(q.arguments[2],'outer splice insertion requires a fresh numeric row or exclusive suffix vector');
              if(moved&&++moved.uses>1)fail(q.arguments[2],'exclusive suffix vector may be moved only once');
            }else fail(p,'outer nested vector requires fresh row append/insert');
          }else fail(n,'nested vector cannot escape');
          for(let z=n.parent;z&&z!==owner;z=z.parent)if(ts.isFunctionLike(z))fail(n,'nested vector cannot enter closure');
        }
        if(a&&n!==a.decl.name){rowUse(n,a);for(let z=n.parent;z&&z!==owner;z=z.parent)if(ts.isFunctionLike(z))fail(n,'nested row cannot enter closure');}
        const moved=ts.isIdentifier(n)?transfers.get(resolve(n)):null;
        if(moved&&n!==moved.decl.name){
          const q=n.parent;
          if(!ts.isCallExpression(q)||q.arguments[2]!==n||!ts.isPropertyAccessExpression(q.expression)||q.expression.name.text!=='splice'||!gridRef(q.expression.expression)||q.arguments.length!==3||!ts.isNumericLiteral(q.arguments[1])||Number(q.arguments[1].text)!==0||!ts.isExpressionStatement(q.parent))fail(n,'exclusive suffix vector cannot escape before move');
          for(let z=n.parent;z&&z!==owner;z=z.parent)if(ts.isFunctionLike(z))fail(n,'exclusive suffix vector cannot enter closure');
        }
      }
      ts.forEachChild(n,uses);
    }
    uses(owner.body);
    for(const g of outer.values())if(g.clear&&g.aliases)fail(g.decl,'outer clear conflicts with stable row aliases');
    if(activeGraph){
      for(const g of outer.values())if(g.state&&g.aliases){
        const check=x=>{const target=stateMethod(x);if(target&&stateMethodInvalidatesGrid(target,g.symbol))fail(x,'state method call may invalidate a live row borrow');ts.forEachChild(x,check);};check(owner.body);
      }
    }
    return {outer,aliases,transfers};
  }
  function gridOuter(n){n=unassert(n);return grids.get(collectionSymbol(n));}
  function gridRow(n){
    n=unassert(n);
    if(ts.isIdentifier(n)){const a=gridAliases.get(resolve(n));if(a)return {id:a.grid.id,ref:variable(a.id)};return null;}
    if(ts.isElementAccessExpression(n)&&!n.questionDotToken){const g=gridOuter(n.expression);if(g)return {id:g.id,ref:{op:'grid_row_ref',id:g.id,index:expr(n.argumentExpression)}};}
    return null;
  }
  function gridMethod(n){
    if(!ts.isCallExpression(n)||!ts.isPropertyAccessExpression(n.expression))return null;
    const r=gridRow(n.expression.expression);return r?{...r,method:n.expression.name.text}:null;
  }
  const vectorCall=n=>ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)?vectors.get(collectionSymbol(n.expression.expression)):null;
  function sortDirection(n){
    if(n.modifiers?.length||n.typeParameters||n.parameters.length!==2||n.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken||paramKind(p)!=='num'))fail(n,'sort requires two numeric comparator parameters');
    let b=ts.isBlock(n.body)?n.body.statements.length===1&&ts.isReturnStatement(n.body.statements[0])?n.body.statements[0].expression:null:n.body;
    while(b&&ts.isParenthesizedExpression(b))b=b.expression;
    if(!b||!ts.isBinaryExpression(b)||b.operatorToken.kind!==ts.SyntaxKind.MinusToken||!ts.isIdentifier(b.left)||!ts.isIdentifier(b.right))fail(n,'sort only supports a-b or b-a comparator');
    const a=resolve(n.parameters[0].name),z=resolve(n.parameters[1].name),l=resolve(b.left),r=resolve(b.right);
    if(l===a&&r===z)return false;if(l===z&&r===a)return true;
    fail(n,'sort only supports a-b or b-a comparator');
  }
  // Closed dense-array reduction: the actual receiver and initial value
  // are evaluated once. Pure scalar captures are read after the initial
  // argument, and no callback can write them or mutate the receiver.
  function denseReduce(n){
    if(!graphNumeric||!denseArrays||!ts.isPropertyAccessExpression(n.expression)||n.expression.name.text!=='reduce'||n.expression.questionDotToken||n.questionDotToken||n.typeArguments||n.arguments.length!==2||!builtin(n.expression.name)||!arrayType(n.expression.expression))return null;
    const cb=n.arguments[0],receiver=n.expression.expression;
    if(!ts.isArrowFunction(cb)||cb.modifiers?.length||cb.typeParameters||cb.parameters.length<1||cb.parameters.length>3||cb.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken||paramKind(p)!=='num')||returnKind(cb)!=='num')fail(n,'dense reduce requires pure numeric arrow and explicit initial value');
    const b=ts.isBlock(cb.body)?cb.body.statements.length===1&&ts.isReturnStatement(cb.body.statements[0])?cb.body.statements[0].expression:null:cb.body;
    if(!b||!(checker.getTypeAtLocation(n.arguments[1]).flags&ts.TypeFlags.NumberLike))fail(cb,'dense reduce requires numeric initial value and scalar expression');
    const params=new Set(cb.parameters.map(p=>resolve(p.name))),captures=new Map();
    function check(x){
      if(ts.isIdentifier(x)){
        const sym=resolve(x);if(params.has(sym)||constants.has(sym))return;
        const d=sym?.valueDeclaration;if(!d||!(ts.isParameter(d)||ts.isVariableDeclaration(d))||!ts.isIdentifier(d.name)||!exactScalar(checker.getTypeAtLocation(d.name)))fail(x,'dense reduce requires local scalar capture');
        const binding=id(d.name);if(captureCells.has(binding))fail(x,'dense reduce cannot observe mutable closure cells');captures.set(sym,binding);return;
      }
      if(ts.isNumericLiteral(x)||x.kind===ts.SyntaxKind.TrueKeyword||x.kind===ts.SyntaxKind.FalseKeyword)return;
      if(ts.isParenthesizedExpression(x))return check(x.expression);
      if(ts.isPrefixUnaryExpression(x)&&[ts.SyntaxKind.MinusToken,ts.SyntaxKind.ExclamationToken,ts.SyntaxKind.TildeToken].includes(x.operator))return check(x.operand);
      if(ts.isBinaryExpression(x)&&['+','-','*','/','%','<','>','<=','>=','===','!==','&&','||','**','&','|','^','<<','>>','>>>'].includes(x.operatorToken.getText(x.getSourceFile()))){check(x.left);check(x.right);return;}
      if(ts.isConditionalExpression(x)){check(x.condition);check(x.whenTrue);check(x.whenFalse);return;}
      if(ts.isCallExpression(x)&&!x.questionDotToken&&!x.typeArguments&&ts.isPropertyAccessExpression(x.expression)&&!x.expression.questionDotToken&&ts.isIdentifier(x.expression.expression)&&x.expression.expression.text==='Math'&&builtin(x.expression.expression)&&['abs','sqrt','floor','ceil','trunc','round','min','max','imul'].includes(x.expression.name.text)){x.arguments.forEach(check);return;}
      fail(x,'dense reduce callback must be a pure scalar expression');
    }check(b);
    const name='__axs_dense_reduce_'+next++,arr=next++,acc=next++,i=next++;
    const lane=(op,value)=>node(cb,{op:'let',id:op,mutable:false,value});
    const values=[variable(acc),{op:'array_get',object:variable(arr),index:variable(i)},variable(i)];
    const iter=[...cb.parameters.map((p,j)=>lane(id(p.name),values[j])),node(cb,{op:'assign',id:acc,value:expr(b)}),node(n,{op:'assign',id:i,value:arith('+',variable(i),num(1))})];
    inline_functions.push({name,params:[arr,acc,...captures.values()],body:[node(n,{op:'let',id:i,mutable:true,value:num(0)}),node(n,{op:'while',cond:arith('<',variable(i),{op:'array_length',object:variable(arr)}),body:iter}),node(n,{op:'return',value:variable(acc)})]});
    return {op:'call',function:name,args:[expr(receiver),expr(n.arguments[1]),...[...captures.values()].map(variable)]};
  }
  function reduceCallback(n){
    if(n.modifiers?.length||n.typeParameters||n.parameters.length!==2||n.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken||paramKind(p)!=='num'))fail(n,'reduce callback requires two numeric parameters');
    const b=ts.isBlock(n.body)?n.body.statements.length===1&&ts.isReturnStatement(n.body.statements[0])?n.body.statements[0].expression:null:n.body;
    if(!b||returnKind(n)!=='num')fail(n,'reduce callback requires scalar numeric expression');
    const params=new Set(n.parameters.map(p=>resolve(p.name)));
    // No captures, calls, property reads, mutation or allocation. The
    // independently audited scalar HIR can be called once per dense item.
    function check(x){
      if(ts.isIdentifier(x)){if(!params.has(resolve(x)))fail(x,'reduce callback cannot capture');return;}
      if(ts.isNumericLiteral(x)||x.kind===ts.SyntaxKind.TrueKeyword||x.kind===ts.SyntaxKind.FalseKeyword)return;
      if(ts.isParenthesizedExpression(x))return check(x.expression);
      if(ts.isPrefixUnaryExpression(x)&&[ts.SyntaxKind.MinusToken,ts.SyntaxKind.ExclamationToken,ts.SyntaxKind.TildeToken].includes(x.operator))return check(x.operand);
      if(ts.isBinaryExpression(x)&&['+','-','*','/','%','<','>','<=','>=','===','!==','&&','||','**','&','|','^','<<','>>','>>>'].includes(x.operatorToken.getText(sf))){check(x.left);check(x.right);return;}
      if(ts.isConditionalExpression(x)){check(x.condition);check(x.whenTrue);check(x.whenFalse);return;}
      fail(x,'reduce callback must be pure scalar expression');
    }check(b);
    const name='__axs_vec_reduce_'+next++;vectorCallbacks.push({name,exported:false,params:n.parameters.map(p=>({id:id(p.name),kind:'num'})),ret:'num',body:[{span:span(b),op:'return',value:expr(b)}]});return name;
  }
  function recordView(n){
    n=unassert(n);
    if(ts.isIdentifier(n))return recordViews.get(resolve(n))||null;
    if(ts.isElementAccessExpression(n)&&!n.questionDotToken&&ts.isIdentifier(n.expression)){
      const a=recordArrays.get(resolve(n.expression));
      if(a)return {array:a,index:expr(n.argumentExpression)};
    }
    return null;
  }
  // Persistent state operations use only existing verified buffer loads,
  // stores and scalar control flow. An invalid logical row becomes a
  // checked record-load failure, not a fabricated value.
  const pThis=n=>!!activePersistent&&ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&n.expression.kind===ts.SyntaxKind.ThisKeyword;
  const pVector=n=>pThis(n)?activePersistent.spec.vectors.find(v=>v.name===n.name.text):null;
  const pSelected=()=>activePersistent.selected;
  function pWith(v,fn){const old=activePersistent.selected;activePersistent.selected=v;try{return fn();}finally{activePersistent.selected=old;}}
  const pField=n=>pThis(n)?activePersistent.spec.fields.find(f=>f.name===n.name.text):null;
  const pLength=n=>!!activePersistent&&ts.isPropertyAccessExpression(n)&&!n.questionDotToken&&n.name.text==='length'&&pVector(n.expression);
  function pCall(n){return activePersistent&&ts.isCallExpression(n)&&!n.questionDotToken&&!n.typeArguments&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&pVector(n.expression.expression)?n.expression.name.text:null;}
  const pHeader=()=>variable(activePersistent.header),pData=(v=pSelected())=>variable(activePersistent.data[v.index]);
  const pHeaderRead=i=>({op:'record_load',buffer:pHeader(),index:num(i),stride:1,field:0});
  const pCount=(v=pSelected())=>activePersistent.countIds[v.index]===null?pHeaderRead(v.countOffset):variable(activePersistent.countIds[v.index]);
  const pCapacity=()=>arith('/',{op:'get',object:pData(),field:'length'},num(pSelected().width));
  const pCountSet=(n,value)=>{
    const id=activePersistent.countIds[pSelected().index],write=v=>node(n,{op:'set_dynamic_index',object:pHeader(),index:num(pSelected().countOffset),value:v});
    return id===null?write(value):node(n,{op:'block',body:[node(n,{op:'assign',id,value}),write(variable(id))]});
  };
  const pAsNumber=v=>({op:'conditional',cond:v,yes:num(1),no:num(0)});
  const pRowIndex=i=>({op:'conditional',cond:arith('&&',arith('>=',structuredClone(i),num(0)),arith('<',structuredClone(i),pCount())),yes:structuredClone(i),no:num(-1)});
  const pReadAt=(i,k)=>({op:'record_load',buffer:pData(),index:i,stride:pSelected().width,field:k});
  const pRead=(i,k)=>pReadAt(pRowIndex(i),k);
  // A sequence of scalar reads of one record cannot change its header or
  // backing extent. Materialize the checked logical row index exactly
  // once; the CIR LLVM emitter shares the dominating physical bounds
  // check for all fields on that SSA register. No hoist across writes.
  function pRowReads(n,i,shape){
    if(!persistentRowCoalesce)return {prefix:[],values:shape.map((_,k)=>pRead(i,k))};
    const row=next++;
    return {prefix:[node(n,{op:'let',id:row,mutable:false,value:pRowIndex(i)})],values:shape.map((_,k)=>pReadAt(variable(row),k))};
  }
  const pWrite=(n,i,k,v)=>node(n,{op:'set_dynamic_index',object:pData(),index:arith('+',arith('*',structuredClone(i),num(pSelected().width)),num(k)),value:v});
  function pRecordShape(n){
    const t=checker.getTypeAtLocation(n),props=checker.getPropertiesOfType(t);
    if(!(t.flags&ts.TypeFlags.Object)||checker.isArrayType(t)||checker.isTupleType(t)||checker.getIndexInfosOfType(t).length||!props.length||props.length>32)return null;
    const fields=props.map(f=>({name:f.getName(),kind:checker.getTypeOfSymbolAtLocation(f,n).flags===ts.TypeFlags.Number&&!(f.flags&ts.SymbolFlags.Optional)&&/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(f.getName())&&f.getName()!=='__proto__'?'num':null}));
    return fields.every(f=>f.kind)?fields:null;
  }
  function pBindRecord(n,sym,shape,values,mutable){
    const fields=new Map(shape.map(f=>[f.name,{id:next++,kind:f.kind}]));
    recordBindings.set(sym,fields);if(mutable)persistentLocals.set(sym,fields);
    return [...fields.values()].map((f,i)=>node(n,{op:'let',id:f.id,mutable,value:values[i]}));
  }
  function pRecordValues(n,value,shape){
    if(ts.isIdentifier(value)){
      const fields=recordBindings.get(resolve(value));
      if(fields){
        if(activePersistent.paramSymbols.has(resolve(value)))fail(value,'persistent record cannot retain host snapshot identity; use a fresh record copy');
        if(fields.size!==shape.length||[...fields.keys()].some((k,i)=>k!==shape[i].name)||shape.some(f=>fields.get(f.name)?.kind!==f.kind))fail(value,'persistent record shape mismatch');
        const i=activePersistent.paramSymbols.get(resolve(value));if(i!==undefined)persistentLogical[i].exactOwn=true;
        return {prefix:[],values:shape.map(f=>variable(fields.get(f.name).id))};
      }
    }
    // Structural TS types alone cannot prove the observable own-key layout.
    // Admit only fresh exact literals or a resolved helper whose every
    // return is such a literal, never a record hidden behind a narrower type.
    const exactKeys=(v,allowSpread)=>{
      v=unassert(v);if(!ts.isObjectLiteralExpression(v))return false;
      const keys=[];
      for(const p of v.properties){
        if(ts.isSpreadAssignment(p)&&allowSpread&&ts.isIdentifier(p.expression)){
          const f=recordBindings.get(resolve(p.expression));if(!f)return false;keys.push(...f.keys());
        }else if((ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p))&&ts.isIdentifier(p.name))keys.push(p.name.text);
        else return false;
      }
      return keys.length===shape.length&&keys.every((k,i)=>k===shape[i].name);
    };
    let exact=exactKeys(value,true);
    if(!exact&&ts.isCallExpression(value)&&ts.isIdentifier(value.expression)){
      const decl=resolve(value.expression)?.valueDeclaration;
      const body=decl?.body??decl?.initializer?.body;
      if(body){
        if(!ts.isBlock(body))exact=exactKeys(body,false);
        else {let seen=0,ok=true;const visit=x=>{if(ts.isFunctionLike(x)){ok=false;return;}if(ts.isReturnStatement(x)){seen++;if(!x.expression||!exactKeys(x.expression,false))ok=false;}else ts.forEachChild(x,visit);};visit(body);exact=ok&&seen>0;}
      }
    }
    if(!exact)fail(value,'persistent record requires proven exact own-key layout');
    const tmp=next++;
    return {prefix:[node(n,{op:'let',id:tmp,mutable:false,value:expr(value)})],values:shape.map(f=>({op:'get',object:variable(tmp),field:f.name}))};
  }
  function pSpread(prop){
    if(!activePersistent||!ts.isSpreadAssignment(prop)||!ts.isIdentifier(prop.expression))return null;
    const sym=resolve(prop.expression),fields=recordBindings.get(sym);if(!fields||nullableRecords.has(sym))fail(prop,'persistent spread requires flat snapshot record');
    const i=activePersistent.paramSymbols.get(sym);if(i!==undefined)persistentLogical[i].exactOwn=true;
    return [...fields].map(([name,f])=>({name,value:variable(f.id)}));
  }
  function pDeclaration(d,flags){
    if(!activePersistent||!ts.isIdentifier(d.name)||!d.initializer)return null;
    const value=unassert(d.initializer),sym=resolve(d.name),mutable=!!(flags&ts.NodeFlags.Let);
    if(ts.isElementAccessExpression(value)&&pVector(value.expression)&&!value.questionDotToken){
      const v=pVector(value.expression),i=next++,shape=v.fields;
      if(mutable)fail(d,'persistent row snapshots must be const');
      return pWith(v,()=>{const r=pRowReads(d,variable(i),shape);return [node(d,{op:'let',id:i,mutable:false,value:expr(value.argumentExpression)}),...r.prefix,...pBindRecord(d,sym,shape,r.values,false)];});
    }
    if(pCall(value)==='reduce')return pWith(pVector(value.expression.expression),()=>{
      if(value.arguments.length!==2)fail(value,'persistent reduce requires callback and initial value');
      const cb=value.arguments[0];
      if(!ts.isArrowFunction(cb)||cb.parameters.length!==2||cb.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.dotDotDotToken)||ts.isBlock(cb.body)||returnKind(cb)!=='num')fail(cb,'persistent reduce requires scalar expression callback');
      const acc=id(cb.parameters[0].name),i=next++,shape=pSelected().fields,item=resolve(cb.parameters[1].name);
      const r=pRowReads(cb,variable(i),shape),body=[...r.prefix,...pBindRecord(cb,item,shape,r.values,false)];
      body.push(node(cb,{op:'assign',id:acc,value:expr(cb.body)}),node(d,{op:'assign',id:i,value:arith('+',variable(i),num(1))}));
      return [node(d,{op:'let',id:acc,mutable:true,value:expr(value.arguments[1])}),node(d,{op:'let',id:i,mutable:true,value:num(0)}),node(d,{op:'while',cond:arith('<',variable(i),pCount()),body}),node(d,{op:'let',id:id(d.name),mutable,value:variable(acc)})];
    });
    // Scalarize mutable fresh flat record locals; all identity/alias
    // uses are rejected by ordinary record snapshot restrictions.
    if(mutable){
      const shape=pRecordShape(d.name);
      if(shape){const r=pRecordValues(d,value,shape);return [...r.prefix,...pBindRecord(d,sym,shape,r.values,true)];}
    }
    return null;
  }
  function pEffect(n){
    if(!activePersistent)return null;
    if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken){
      const f=pField(n.left);
      if(f){const v=expr(n.right);return node(n,{op:'set_dynamic_index',object:pHeader(),index:num(f.offset),value:f.kind==='bool'?pAsNumber(v):v});}
      if(pLength(n.left)){
        if(!ts.isNumericLiteral(n.right)||Number(n.right.text)!==0)fail(n,'persistent length assignment only supports clear to zero');
        return pWith(pLength(n.left),()=>pCountSet(n,num(0)));
      }
      const fields=ts.isIdentifier(n.left)?persistentLocals.get(resolve(n.left)):null;
      if(fields){
        const shape=[...fields].map(([name,f])=>({name,kind:f.kind})),r=pRecordValues(n,n.right,shape),temps=r.values.map(value=>({id:next++,value}));
        return node(n,{op:'block',body:[...r.prefix,...temps.map(t=>node(n,{op:'let',id:t.id,mutable:false,value:t.value})),...[...fields.values()].map((f,i)=>node(n,{op:'assign',id:f.id,value:variable(temps[i].id)}))]});
      }
    }
    const method=pCall(n);if(!method)return null;
    return pWith(pVector(n.expression.expression),()=>{const shape=pSelected().fields;
    if(method==='push'){
      if(n.arguments.length!==1||ts.isSpreadElement(n.arguments[0]))fail(n,'persistent push requires one record');
      const a=unassert(n.arguments[0]);
      if(ts.isIdentifier(a)&&activePersistent.paramSymbols.has(resolve(a)))fail(a,'persistent vector cannot retain host snapshot identity');
      const r=pRecordValues(n,a,shape),i=next++,temps=r.values.map(value=>({id:next++,value}));
      return node(n,{op:'block',body:[...r.prefix,...temps.map(t=>node(n,{op:'let',id:t.id,mutable:false,value:t.value})),node(n,{op:'let',id:i,mutable:false,value:pCount()}),...temps.map((t,k)=>pWrite(n,variable(i),k,variable(t.id))),pCountSet(n,arith('+',variable(i),num(1)))]});
    }
    if(method==='splice'){
      if(n.arguments.length!==2||!ts.isNumericLiteral(n.arguments[1])||Number(n.arguments[1].text)!==1)fail(n,'persistent splice requires one valid index and delete count one');
      const arg=next++,i=next++,j=next++,end=next++,from=arith('+',variable(j),num(1));
      let body;
      if(persistentHeaderCache){
        const reads=pRowReads(n,from,shape),temps=reads.values.map(value=>({id:next++,value}));
        body=[...reads.prefix,...temps.map(t=>node(n,{op:'let',id:t.id,mutable:false,value:t.value})),...temps.map((t,k)=>pWrite(n,variable(j),k,variable(t.id)))];
      }else body=shape.map((_,k)=>pWrite(n,variable(j),k,pRead(from,k)));
      body.push(node(n,{op:'assign',id:j,value:arith('+',variable(j),num(1))}));
      const v=variable(arg),integer={op:'conditional',cond:arith('===',v,structuredClone(v)),yes:{op:'unary',operator:'trunc',value:v},no:num(0)},idx=variable(i);
      // splice(start,1): truncate, normalize negative indices, clamp;
      // a start at or beyond length is a no-op.
      return node(n,{op:'block',body:[node(n,{op:'let',id:arg,mutable:false,value:expr(n.arguments[0])}),node(n,{op:'let',id:i,mutable:true,value:integer}),node(n,{op:'assign',id:i,value:{op:'conditional',cond:arith('<',idx,num(0)),yes:arith('max',num(0),arith('+',pCount(),idx)),no:arith('min',pCount(),idx)}}),node(n,{op:'if',cond:arith('<',idx,pCount()),yes:[node(n,{op:'let',id:end,mutable:false,value:arith('-',pCount(),num(1))}),node(n,{op:'let',id:j,mutable:true,value:idx}),node(n,{op:'while',cond:arith('<',variable(j),variable(end)),body}),pCountSet(n,variable(end))],no:[]})]});
    }
    fail(n,'unsupported persistent vector operation '+method);
    });
  }
  function pReturn(n,loop){
    const p=activePersistent;
    if(loop)fail(n,'persistent early return inside loop unsupported');
    if(p.kind==='void'){if(n.expression)fail(n,'persistent void return requires no expression');return [node(n,{op:'return',value:num(1)})];}
    if(p.kind==='bool'||p.kind==='num'){if(!n.expression)fail(n,'persistent scalar return value required');const v=expr(n.expression);return [node(n,{op:'return',value:p.kind==='bool'&&!p.internal?pAsNumber(v):v})];}
    const v=n.expression;
    if(!v||pCall(v)!=='map'||v.arguments.length!==1)fail(n,'persistent record array output requires direct map copy');
    const cb=v.arguments[0];
    if(!ts.isArrowFunction(cb)||cb.parameters.length!==1||!ts.isIdentifier(cb.parameters[0].name)||cb.parameters[0].initializer||cb.parameters[0].dotDotDotToken)fail(cb,'persistent copy callback requires one record');
    const body=unassert(cb.body);
    if(!ts.isObjectLiteralExpression(body)||body.properties.length!==1||!ts.isSpreadAssignment(body.properties[0])||!ts.isIdentifier(body.properties[0].expression)||resolve(body.properties[0].expression)!==resolve(cb.parameters[0].name))fail(cb,'persistent copy callback must clone record');
    return pWith(pVector(v.expression.expression),()=>{
    const i=next++,w=pSelected().width;
    let writes;
    const put=(v,k)=>node(n,{op:'set_dynamic_index',object:variable(p.output),index:arith('+',arith('*',variable(i),num(w)),num(k)),value:v});
    if(persistentHeaderCache){const reads=pRowReads(n,variable(i),pSelected().fields),temps=reads.values.map(value=>({id:next++,value}));writes=[...reads.prefix,...temps.map(t=>node(n,{op:'let',id:t.id,mutable:false,value:t.value})),...temps.map((t,k)=>put(variable(t.id),k))];}
    else writes=pSelected().fields.map((_,k)=>put(pRead(variable(i),k),k));
    writes.push(node(n,{op:'assign',id:i,value:arith('+',variable(i),num(1))}));
    return [node(n,{op:'if',cond:arith('!==',{op:'get',object:variable(p.output),field:'length'},arith('*',pCount(),num(w))),yes:[node(n,{op:'return',value:num(-1)})],no:[]}),node(n,{op:'let',id:i,mutable:true,value:num(0)}),node(n,{op:'while',cond:arith('<',variable(i),pCount()),body:writes}),node(n,{op:'return',value:pCount()})];
    });
  }
  function pSetup(n,spec,method){
    const sig=checker.getSignatureFromDeclaration(n),t=checker.getReturnTypeOfSignature(sig);
    const row=persistentMethods.get(n),internal=!row.exported;
    const kind=t.flags&ts.TypeFlags.Void?'void':returnKind(n)==='bool'?'bool':internal&&returnKind(n)==='num'?'num':checker.isArrayType(t)?'records':null;
    if(!kind||kind==='records'&&(internal||n.body.statements.length!==1||!ts.isReturnStatement(n.body.statements[0])))fail(n,'persistent methods require void, boolean or direct record copy result; private helpers may return number');
    if(internal&&n.parameters.some(p=>!['num','bool'].includes(paramKind(p))))fail(n,'private persistent helper requires scalar parameters');
    const state={spec,method,kind,internal,header:next++,data:spec.vectors.map(()=>next++),countIds:spec.vectors.map(()=>persistentHeaderCache&&!spec.hasMethodCalls&&!internal?next++:null),selected:spec.vector,output:kind==='records'?next++:null,paramSymbols:new Map(n.parameters.map((p,i)=>[resolve(p.name),i])),appendBound:row.appendBound,appendBounds:row.appendBounds};
    if(kind==='records'){const v=n.body.statements[0].expression;if(!v||!ts.isCallExpression(v)||!ts.isPropertyAccessExpression(v.expression)||!ts.isPropertyAccessExpression(v.expression.expression)||v.expression.expression.expression.kind!==ts.SyntaxKind.ThisKeyword)fail(n,'persistent record result requires direct vector copy');const result=spec.vectors.find(x=>x.name===v.expression.expression.name.text);if(!result)fail(n,'unknown persistent result vector');state.resultVector=result.index;}
    activePersistent=state;return state;
  }
  function pGuards(n,p){
    const bad=value=>node(n,{op:'if',cond:value,yes:[node(n,{op:'return',value:num(-1)})],no:[]});
    return [bad(arith('!==',{op:'get',object:pHeader(),field:'length'},num(p.spec.headerLength))),
      ...p.spec.vectors.flatMap(v=>pWith(v,()=>{
        const size={op:'get',object:pData(),field:'length'},count=pCount(),w=num(v.width),cid=p.countIds[v.index];
        return [...(cid===null?[]:[node(n,{op:'let',id:cid,mutable:true,value:pHeaderRead(v.countOffset)})]),
          bad(arith('!==',arith('%',size,w),num(0))),
          bad({op:'unary',operator:'!',value:arith('&&',arith('>=',count,num(0)),arith('&&',arith('===',count,{op:'unary',operator:'trunc',value:count}),arith('<=',arith('+',count,num(p.appendBounds[v.index])),pCapacity())))})];
      })),
      ...p.spec.fields.filter(f=>f.kind==='bool').map(f=>{const v=pHeaderRead(f.offset);return bad(arith('&&',arith('!==',v,num(0)),arith('!==',v,num(1))));})];
  }
  // A projected snapshot may discard fields only after checking every use
  // of the original parameter. No reference identity or mutation crosses ABI.
  function projectedFields(p,owner,props,kind){
    const sym=resolve(p.name),used=new Set();
    const visit=n=>{
      if(ts.isIdentifier(n)&&resolve(n)===sym){
        const q=n.parent;
        if(!ts.isPropertyAccessExpression(q)||q.expression!==n||q.questionDotToken)fail(n,'projected record requires direct scalar reads');
        const z=q.parent;
        if(ts.isBinaryExpression(z)&&z.left===q&&z.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&z.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(z)||(ts.isPrefixUnaryExpression(z)||ts.isPostfixUnaryExpression(z))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(z.operator))fail(q,'projected record is read-only');
        for(let k=q.parent;k&&k!==owner;k=k.parent)if(ts.isFunctionLike(k))fail(q,'projected record cannot escape into closure');
        const f=props.find(f=>f.getName()===q.name.text);
        if(!f||!kind(f))fail(q,'projected record field must be required scalar data');
        used.add(f);
      }
      if(ts.isShorthandPropertyAssignment(n)&&checker.getShorthandAssignmentValueSymbol(n)===sym)fail(n,'projected record cannot escape');
      ts.forEachChild(n,visit);
    };
    visit(owner.body);
    const selected=props.filter(f=>used.has(f));
    if(!selected.length||selected.length>32)fail(p,'projected record requires 1..32 observed scalar fields');
    return selected;
  }
  // Equality of two immutable host snapshot references is independent of
  // their scalar contents. A logical facade supplies a per-call boolean
  // witness, never a persistent identity or a native pointer.
  function snapshotIdentities(owner,logical,params){
    const bySymbol=new Map(owner.parameters.map((p,i)=>[resolve(p.name),i])),pairs=[],keys=new Map(),participants=new Set();
    const eligible=i=>i!==undefined&&['record','tuple'].includes(logical[i]?.kind)&&!logical[i].projected;
    function discover(n){
      if(ts.isBinaryExpression(n)&&[ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind)&&ts.isIdentifier(n.left)&&ts.isIdentifier(n.right)){
        const a=bySymbol.get(resolve(n.left)),b=bySymbol.get(resolve(n.right));
        if(eligible(a)&&eligible(b)){
          const left=Math.min(a,b),right=Math.max(a,b),key=left+':'+right;
          if(!keys.has(key)){const id=next++;keys.set(key,id);pairs.push({left,right});params.push({id,kind:'bool'});}
          participants.add(a);participants.add(b);identityComparisons.set(n,{id:keys.get(key),negate:n.operatorToken.kind===ts.SyntaxKind.ExclamationEqualsEqualsToken});
        }
      }
      ts.forEachChild(n,discover);
    }
    discover(owner.body);
    if(!pairs.length)return pairs;
    // A participant cannot be rebound, mutated, captured, or passed
    // elsewhere. The equality witness is valid for the entire call.
    function check(n){
      if(ts.isIdentifier(n)&&participants.has(bySymbol.get(resolve(n)))){
        const q=n.parent;
        for(let k=q;k&&k!==owner;k=k.parent)if(ts.isFunctionLike(k))fail(q,'identity snapshot cannot escape into closure');
        if(identityComparisons.has(q))return;
        const kind=logical[bySymbol.get(resolve(n))].kind;
        const read=ts.isPropertyAccessExpression(q)&&q.expression===n&&!q.questionDotToken||kind==='tuple'&&ts.isElementAccessExpression(q)&&q.expression===n&&!q.questionDotToken;
        if(!read)fail(n,'identity snapshot requires direct reads and equality only');
        let z=q.parent,base=q;
        while(ts.isParenthesizedExpression(z)){base=z;z=z.parent;}
        if(ts.isBinaryExpression(z)&&z.left===base&&z.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&z.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(z)||(ts.isPrefixUnaryExpression(z)||ts.isPostfixUnaryExpression(z))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(z.operator))fail(q,'identity snapshot is read-only');
      }
      if(ts.isShorthandPropertyAssignment(n)&&participants.has(bySymbol.get(checker.getShorthandAssignmentValueSymbol(n))))fail(n,'identity snapshot cannot escape');
      ts.forEachChild(n,check);
    }
    check(owner.body);
    return pairs;
  }
  function snapshotType(p){
    const t=paramType(p);
    return narrowArrays&&t&&ts.isTypeReferenceNode(t)&&ts.isIdentifier(t.typeName)&&!t.typeArguments&&builtin(t.typeName)&&Object.hasOwn(narrowKinds,t.typeName.text)?t.typeName.text:null;
  }
  function checkSnapshot(p,owner){
    const sym=resolve(p.name);
    function visit(n){
      if(ts.isIdentifier(n)&&resolve(n)===sym&&n!==p.name){
        const q=n.parent;
        if(ts.isForOfStatement(q)&&q.expression===n&&!q.awaitModifier){/* dense intrinsic iterator */}
        else if(ts.isPropertyAccessExpression(q)&&q.expression===n&&!q.questionDotToken&&q.name.text==='length'){
          const z=q.parent;
          if(ts.isBinaryExpression(z)&&z.left===q&&z.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&z.operatorToken.kind<=ts.SyntaxKind.LastAssignment||ts.isDeleteExpression(z)||(ts.isPrefixUnaryExpression(z)||ts.isPostfixUnaryExpression(z))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(z.operator))fail(q,'typed snapshot is read-only');
        }else fail(n,'typed snapshot only supports length and intrinsic for-of; no escape or mutation');
        for(let z=n.parent;z&&z!==owner;z=z.parent)if(ts.isFunctionLike(z))fail(n,'typed snapshot cannot escape into closure');
      }
      ts.forEachChild(n,visit);
    }
    visit(owner.body);
  }
  function iteratorNext(n){
    n=unassert(n);
    if(!ts.isCallExpression(n)||n.questionDotToken||n.typeArguments||n.arguments.length||!ts.isPropertyAccessExpression(n.expression)||n.expression.questionDotToken||n.expression.name.text!=='next'||!ts.isIdentifier(n.expression.expression))return null;
    return iteratorBindings.get(resolve(n.expression.expression))??null;
  }
  function iteratorTargets(left,binding){
    const items=binding?left.elements:left.properties,targets=[],keys=new Set();
    for(const p of items){
      let key,sym,bindingId,at;
      if(binding){
        if(!ts.isBindingElement(p)||p.dotDotDotToken||p.initializer||!ts.isIdentifier(p.name)||p.propertyName&&!ts.isIdentifier(p.propertyName)&&!ts.isStringLiteral(p.propertyName))fail(p,'iterator destructuring requires simple bindings');
        key=(p.propertyName??p.name).text;sym=resolve(p.name);bindingId=id(p.name);at=p.name;
      }else{
        if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer){key=p.name.text;sym=checker.getShorthandAssignmentValueSymbol(p);bindingId=id(p,true);at=p.name;}
        else if(ts.isPropertyAssignment(p)&&ts.isIdentifier(p.initializer)&&(ts.isIdentifier(p.name)||ts.isStringLiteral(p.name))){key=p.name.text;sym=resolve(p.initializer);bindingId=id(p.initializer);at=p.initializer;}
        else fail(p,'iterator destructuring requires simple assignment targets');
        const d=sym?.valueDeclaration;if(!d||!ts.isVariableDeclaration(d)||!ts.isIdentifier(d.name)||!(d.parent.flags&ts.NodeFlags.Let))fail(p,'iterator assignment requires mutable local binding');
      }
      if(!sym||!['value','done'].includes(key)||keys.has(key))fail(p,'unsupported or duplicate iterator result field');
      keys.add(key);targets.push({key,sym,id:bindingId,at});
    }
    if(!targets.length)fail(left,'empty iterator destructuring unsupported');
    return targets;
  }
  function iteratorAssignment(n){
    while(ts.isParenthesizedExpression(n))n=n.expression;
    if(!ts.isBinaryExpression(n)||n.operatorToken.kind!==ts.SyntaxKind.EqualsToken||!ts.isObjectLiteralExpression(n.left))return null;
    const it=iteratorNext(n.right);return it?{it,targets:iteratorTargets(n.left,false)}:null;
  }
  function iteratorBinding(n){
    if(!ts.isVariableDeclaration(n)||!ts.isObjectBindingPattern(n.name)||!n.initializer)return null;
    const it=iteratorNext(n.initializer);return it?{it,targets:iteratorTargets(n.name,true)}:null;
  }
  function prepareIterators(owner){
    iteratorBindings=new Map();iteratorValueSymbols=new Set();
    if(!graphNumeric||!denseArrays)return;
    function collect(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.parent.flags&ts.NodeFlags.Const&&n.initializer&&ts.isCallExpression(n.initializer)){
        const c=n.initializer,e=c.expression;
        if(ts.isElementAccessExpression(e)&&!e.questionDotToken&&!c.questionDotToken&&!c.typeArguments&&!c.arguments.length&&ts.isPropertyAccessExpression(e.argumentExpression)&&e.argumentExpression.name.text==='iterator'&&ts.isIdentifier(e.argumentExpression.expression)&&e.argumentExpression.expression.text==='Symbol'&&builtin(e.argumentExpression.expression)&&builtin(e.argumentExpression.name)){
          const t=checker.getTypeAtLocation(e.expression),elem=checker.isArrayType(t)?checker.getTypeArguments(t)[0]:null;
          if(!elem||!(elem.flags&ts.TypeFlags.NumberLike))fail(c,'native iterator requires a dense numeric array');
          iteratorBindings.set(resolve(n.name),{decl:n,receiver:e.expression,array:next++,index:next++});
        }
      }
      ts.forEachChild(n,collect);
    }
    collect(owner.body);
    function validate(n){
      if(ts.isIdentifier(n)&&iteratorBindings.has(resolve(n))&&n!==iteratorBindings.get(resolve(n)).decl.name){
        const p=n.parent,c=p.parent;
        if(!ts.isPropertyAccessExpression(p)||p.expression!==n||!iteratorNext(c))fail(n,'iterator identity cannot escape');
        for(let q=n.parent;q&&q!==owner;q=q.parent)if(ts.isFunctionLike(q))fail(n,'iterator cannot escape into closure');
        let at=c,outer=at.parent;while(ts.isParenthesizedExpression(outer)){at=outer;outer=outer.parent;}
        const supported=ts.isVariableDeclaration(outer)&&outer.initializer===at&&ts.isObjectBindingPattern(outer.name)||ts.isBinaryExpression(outer)&&outer.right===at&&outer.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isObjectLiteralExpression(outer.left);
        if(!supported)fail(c,'iterator next requires checked result destructuring');
      }
      const a=iteratorAssignment(n),b=iteratorBinding(n);
      if(a)for(const t of a.targets)if(t.key==='value')iteratorValueSymbols.add(t.sym);
      if(b)for(const t of b.targets)if(t.key==='value')iteratorValueSymbols.add(t.sym);
      ts.forEachChild(n,validate);
    }
    validate(owner.body);
  }
  function iteratorStep(n,{it,targets},binding=false,mutable=false){
    const tmp=next++,v=variable(tmp),idx=variable(it.index),arr=variable(it.array);
    const value={op:'conditional',cond:arith('<',idx,{op:'array_length',object:arr}),yes:{op:'opt_some',value:{op:'array_get',object:arr,index:{op:'update',id:it.index,operator:'+',prefix:false}}},no:{op:'opt_none'}};
    return [node(n,{op:'let',id:tmp,mutable:false,value}),...targets.map(t=>node(t.at,{op:binding?'let':'assign',id:t.id,...(binding?{mutable}:{}),value:t.key==='value'?v:{op:'unary',operator:'!',value:{op:'opt_present',value:v}}}))];
  }
  function prepareOptional(owner){
    const out=new Set(iteratorValueSymbols);if(!graphNumeric||!denseArrays)return out;
    for(const p of owner.parameters)if(optionalParam(p)){if(!ts.isIdentifier(p.name))fail(p,'optional parameter must be identifier');out.add(resolve(p.name));}
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&optionalNumber(checker.getTypeAtLocation(n.name))){
        if(!(n.parent.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))fail(n,'optional var storage unsupported');
        out.add(resolve(n.name));
      }
      if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer){
        let v=unassert(n.initializer);
        if(ts.isElementAccessExpression(v)&&!v.questionDotToken){
          const base=checker.getTypeAtLocation(v.expression),elem=checker.isArrayType(base)?checker.getTypeArguments(base)[0]:null;
          if(elem?.flags&ts.TypeFlags.NumberLike)out.add(resolve(n.name));
        }
      }
      ts.forEachChild(n,scan);
    }
    scan(owner.body);
    // JS evolving lets can start as undefined and acquire a number on
    // later control-flow paths. Require every syntactic write to fit the
    // numeric/undefined domain; unrelated any-typed locals stay rejected.
    if(inferJS&&/\.(?:js|mjs|cjs)$/.test(owner.getSourceFile().fileName)){
      const candidates=new Map();
      function collect(n){
        if(n!==owner&&ts.isFunctionLike(n))return;
        if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&!n.initializer&&ts.isVariableStatement(n.parent.parent)&&n.parent.flags&ts.NodeFlags.Let&&!out.has(resolve(n.name)))candidates.set(resolve(n.name),{decl:n,writes:0,ok:true});
        ts.forEachChild(n,collect);
      }
      collect(owner.body);
      function uses(n){
        if(ts.isIdentifier(n)&&candidates.has(resolve(n))){
          const c=candidates.get(resolve(n)),q=n.parent;
          if(n!==c.decl.name){
            if(ts.isBinaryExpression(q)&&q.left===n&&q.operatorToken.kind===ts.SyntaxKind.EqualsToken){
              const t=checker.getTypeAtLocation(q.right);c.writes++;if(!(t.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.Undefined))&&!optionalNumber(t))c.ok=false;
            }else{
              const t=checker.getTypeAtLocation(n);
              if(!(t.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.Undefined))&&!optionalNumber(t))c.ok=false;
            }
          }
        }
        ts.forEachChild(n,uses);
      }
      uses(owner.body);for(const [sym,c] of candidates)if(c.ok&&c.writes)out.add(sym);
    }
    function check(n){
      if(ts.isIdentifier(n)&&out.has(resolve(n))){for(let q=n.parent;q&&q!==owner;q=q.parent)if(ts.isFunctionLike(q))fail(n,'optional numeric capture requires an explicit environment');}
      ts.forEachChild(n,check);
    }
    check(owner.body);return out;
  }
  function optionLike(n){
    while(ts.isParenthesizedExpression(n))n=n.expression;
    return undefinedValue(n)||ts.isIdentifier(n)&&optionalLocals.has(resolve(n))||ts.isElementAccessExpression(n)&&optionalNumber(checker.getTypeAtLocation(n))||
      (ts.isConditionalExpression(n)||ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&funcs.has(resolve(n.expression)))&&optionalNumber(checker.getTypeAtLocation(n));
  }
  function optionExpr(n){
    while(ts.isParenthesizedExpression(n))n=n.expression;
    if(undefinedValue(n))return {op:'opt_none'};
    if(ts.isIdentifier(n)&&optionalLocals.has(resolve(n)))return variable(id(n));
    if(ts.isConditionalExpression(n))return {op:'conditional',cond:condition(n.condition),yes:optionExpr(n.whenTrue),no:optionExpr(n.whenFalse)};
    if(ts.isElementAccessExpression(n)&&!n.questionDotToken){
      const row=gridRow(n.expression);if(row)return {op:'grid_row_get_optional',...row,index:expr(n.argumentExpression)};
      const v=vectors.get(collectionSymbol(n.expression));if(v)return {op:'vec_get_optional',id:v.id,index:expr(n.argumentExpression)};
    }
    if((ts.isCallExpression(n)||ts.isElementAccessExpression(n))&&optionalNumber(checker.getTypeAtLocation(n)))return expr(n);
    if(checker.getTypeAtLocation(n).flags&ts.TypeFlags.NumberLike)return {op:'opt_some',value:expr(n)};
    fail(n,'unsupported optional numeric source');
  }
  function numericArg(n,p,f,i){
    if(optionalParam(p))return n?optionExpr(n):{op:'opt_none'};
    const d=internalDefault(p);
    if(graphNumeric&&denseArrays&&d?.op==='num'&&n&&optionLike(n))return {op:'opt_or',value:optionExpr(n),fallback:d};
    if(!n){if(d)return d;fail(p,'omitted argument requires checked scalar default or optional number');}
    return snapshotArg(n,f,i)??expr(n);
  }
  // A closed callback may be directly invoked or inspected for its
  // standard function length/type. It cannot be rebound, stored, returned,
  // captured by another function, or pass through an unproven alias.
  function closedArrow(n){
    n=unassert(n);
    if(ts.isIdentifier(n)&&closedParams.has(resolve(n)))return closedParams.get(resolve(n));
    if(ts.isIdentifier(n)&&funcs.has(resolve(n))){
      const row=rows.find(r=>r.functionName===funcs.get(resolve(n)));
      if(!row||row.unsupported||row.valueABI||row.n.parameters.some(p=>!ts.isIdentifier(p.name)||!['num','bool'].includes(paramKind(p))&&!optionalParam(p)||p.initializer||p.questionToken&&!optionalParam(p)||p.dotDotDotToken)||!returnKind(row.n))return null;
      return {name:row.functionName,arity:row.n.parameters.length,params:row.n.parameters};
    }
    if(!ts.isArrowFunction(n)||ts.isBlock(n.body)||n.typeParameters||n.modifiers?.length||n.parameters.some(p=>!ts.isIdentifier(p.name)||!['num','bool'].includes(paramKind(p))||p.initializer||p.questionToken||p.dotDotDotToken))return null;
    const ret=returnKind(n);if(!['num','bool'].includes(ret))return null;
    if(closedArrows.has(n))return closedArrows.get(n);
    const params=new Set(n.parameters.map(p=>resolve(p.name)));
    function scan(x){
      if(ts.isFunctionLike(x))fail(x,'nested callback identity unsupported');
      if(ts.isIdentifier(x)){
        const q=x.parent,sym=resolve(x);
        if(ts.isPropertyAccessExpression(q)&&q.name===x||ts.isPropertyAssignment(q)&&q.name===x||ts.isTypeNode(q))return;
        if(!params.has(sym)&&!constants.has(sym)&&!funcs.has(sym)&&!builtin(x))fail(x,'callback captures require explicit environment proof');
      }
      ts.forEachChild(x,scan);
    }
    scan(n.body);
    const row={name:'__axs_closed_arrow_'+next++,arity:n.parameters.length};
    // Noncapturing expression arrows have no allocation-visible identity.
    // All function arguments remain ordinary typed HIR values.
    const saved=closedParams;closedParams=new Map();
    try{functions.push({name:row.name,exported:false,params:n.parameters.map(p=>({id:id(p.name),kind:paramKind(p)})),ret,body:[node(n,{op:'return',value:expr(n.body)})]});}
    finally{closedParams=saved;}
    closedArrows.set(n,row);return row;
  }
  function closedFactoryCall(n){
    if(!graphNumeric||!denseArrays||!ts.isCallExpression(n)||!ts.isCallExpression(n.expression))return null;
    const create=n.expression,shape=closedFactoryShape(create);if(!shape)return null;
    if(n.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement)||n.arguments.length>shape.inner.parameters.length)fail(n,'closed factory invocation requires fixed immediate call');
    const bindings=new Map();
    for(const [i,p] of shape.decl.parameters.entries()){
      const cb=closedArrow(create.arguments[i]);if(!cb)fail(create.arguments[i],'closed factory arguments require proven function identities');
      bindings.set(resolve(p.name),cb);
    }
    const inner=shape.inner,helper='__axs_closed_factory_'+next++,helperParams=[],paramKinds=[],prefix=[];
    const savedSf=sf,savedClosed=closedParams,savedArrays=closedArraySymbols,savedOptional=optionalLocals;
    sf=shape.source;closedParams=bindings;closedArraySymbols=new Set();optionalLocals=new Set();
    try{
      for(const [i,p] of inner.parameters.entries()){
        const pid=id(p.name);
        if(i<n.arguments.length){
          helperParams.push(pid);
          const actual=n.arguments[i],k=scalarKind(checker.getTypeAtLocation(actual));
          paramKinds.push(['num','bool'].includes(k)?k:null);
          if(arrayType(actual))closedArraySymbols.add(resolve(p.name));
        }else{
          if(!p.initializer)fail(p,'omitted closed factory argument requires a default');
          prefix.push(node(p,{op:'let',id:pid,mutable:true,value:expr(p.initializer)}));
        }
      }
      const body=[...prefix,...stmts(inner.body)];
      if(body.at(-1)?.op!=='return')fail(inner,'closed factory helper requires a terminal return');
      inline_functions.push({name:helper,params:helperParams,paramKinds,body});
    }finally{sf=savedSf;closedParams=savedClosed;closedArraySymbols=savedArrays;optionalLocals=savedOptional;}
    return {op:'call',function:helper,args:n.arguments.map(expr)};
  }
  function closedCall(n,target){
    if(!target||!target.n.parameters.some(callableParam))return null;
    if(target.unsupported&&!closedGeneric(target)||n.arguments.some(ts.isSpreadElement)||n.arguments.length>target.n.parameters.length)fail(n,'closed callback specialization requires a supported generic or ordinary fixed call');
    const bindings=new Map(),args=[],valueKinds=[];
    for(const [i,p] of target.n.parameters.entries()){
      if(callableParam(p)){
        const a=n.arguments[i],missing=!a||undefinedValue(a)||(ts.isIdentifier(a)&&closedParams.get(resolve(a))?.absent);
        const f=missing?(p.initializer?closedArrow(p.initializer):callableKind(checker.getTypeAtLocation(p.name))?.optional?{name:'__axs_absent',arity:0,absent:true}:null):closedArrow(a);
        if(!f)fail(a??p,'callback identity or environment not proven');
        bindings.set(resolve(p.name),f);
      }else{
        const a=n.arguments[i],v=numericArg(a,p,target.functionName,i);
        args.push(v);
        let k=a&&ts.isIdentifier(a)?closedValueKinds.get(resolve(a)):null;
        k=k??(a?scalarKind(checker.getTypeAtLocation(a)):null)??(optionalParam(p)?'opt_num':['num','bool'].includes(paramKind(p))?paramKind(p):null);
        if(!k&&p.initializer){const d=internalDefault(p);k=d?.op==='bool'?'bool':d?.op==='num'?'num':null;}
        if(closedGeneric(target)&&!['num','bool'].includes(k))fail(a??p,'generic callback specialization requires a concrete scalar value kind');
        valueKinds.push(k);

      }
    }
    const key=target.functionName+':'+[...bindings.values()].map(f=>f.name).join(',')+':'+valueKinds.map(k=>k??'?').join(',');
    let variant=closedVariants.get(key);
    if(!variant){
      if(closedVariants.size>=128)fail(n,'closed callback specialization budget exceeded');
      variant={...target,functionName:'__axs_closed_'+next++,exported:false,closedBindings:bindings,...(closedGeneric(target)?{closedParamKinds:valueKinds}:{})};closedVariants.set(key,variant);activeRows.push(variant);
    }
    return {op:'call',function:variant.functionName,args};
  }
  function closedTest(n){
    if(!closedParams.size||!ts.isBinaryExpression(n)||!['===','!==','==','!='].includes(n.operatorToken.getText()))return null;
    const op=n.operatorToken.getText(),test=(a,b)=>{
      if(ts.isPropertyAccessExpression(a)&&a.name.text==='length'&&!a.questionDotToken&&ts.isIdentifier(a.expression)&&closedParams.has(resolve(a.expression))&&!closedParams.get(resolve(a.expression)).absent&&ts.isNumericLiteral(b))return closedParams.get(resolve(a.expression)).arity===Number(b.text);
      if(ts.isIdentifier(a)&&closedParams.has(resolve(a))&&(undefinedValue(b)||b.kind===ts.SyntaxKind.NullKeyword&&['==','!='].includes(op)))return !!closedParams.get(resolve(a)).absent;
      if(ts.isTypeOfExpression(a)&&ts.isIdentifier(a.expression)&&closedParams.has(resolve(a.expression))&&ts.isStringLiteral(b))return b.text===(closedParams.get(resolve(a.expression)).absent?'undefined':'function');
      return null;
    };
    const left=test(n.left,n.right),equal=left===null?test(n.right,n.left):left;
    return equal===null?null:{op:'bool',value:op.startsWith('!')?!equal:equal};
  }
  function expr(n){
    if(ts.isParenthesizedExpression(n))return expr(n.expression);
    const staticTest=closedTest(n);if(staticTest)return staticTest;
    if(ts.isPropertyAccessExpression(n)&&ts.isIdentifier(n.expression)&&closedParams.has(resolve(n.expression))){
      if(n.name.text!=='length'||n.questionDotToken||closedParams.get(resolve(n.expression)).absent)fail(n,'unsupported callable observation');
      return num(closedParams.get(resolve(n.expression)).arity);
    }
    if(graphNumeric&&denseArrays&&ts.isPropertyAccessExpression(n)&&n.name.text==='length'&&!n.questionDotToken&&ts.isCallExpression(n.expression)){
      const c=n.expression,e=c.expression;
      if(ts.isPropertyAccessExpression(e)&&e.name.text==='call'&&!e.questionDotToken&&ts.isIdentifier(e.expression)){
        const alias=builtinAliases.get(resolve(e.expression));
        if(alias?.kind==='method'&&alias.owner==='Array'&&alias.method==='slice'){
          if(c.questionDotToken||c.typeArguments||c.arguments.length<1||c.arguments.length>3||c.arguments.some(ts.isSpreadElement))fail(c,'verified Array.prototype.slice alias requires fixed call form');
          const receiver=c.arguments[0];if(!arrayType(receiver))fail(receiver,'verified slice alias requires a dense array receiver');
          const lit=x=>{if(x===undefined)return null;x=unassert(x);if(!ts.isNumericLiteral(x)&&!(ts.isPrefixUnaryExpression(x)&&x.operator===ts.SyntaxKind.MinusToken&&ts.isNumericLiteral(x.operand)))fail(x,'verified slice alias requires literal integer bounds');const v=ts.isNumericLiteral(x)?Number(x.text):-Number(x.operand.text);if(!Number.isSafeInteger(v)||Math.abs(v)>4096)fail(x,'verified slice alias bound out of range');return v;};
          const start=lit(c.arguments[1])??0,end=lit(c.arguments[2]),arr=next++,len={op:'array_length',object:variable(arr)};
          const clamp=k=>k>=0?{op:'conditional',cond:arith('<',num(k),len),yes:num(k),no:len}:{op:'conditional',cond:arith('>',arith('+',len,num(k)),num(0)),yes:arith('+',len,num(k)),no:num(0)};
          const a=clamp(start),b=end===null?len:clamp(end),value={op:'conditional',cond:arith('>',b,a),yes:arith('-',b,a),no:num(0)},helper='__axs_builtin_slice_length_'+next++;
          inline_functions.push({name:helper,params:[arr],paramKinds:[null],body:[node(n,{op:'return',value})]});
          return {op:'call',function:helper,args:[expr(receiver)]};
        }
      }
    }
    if(activeGraph){
      if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
        const cb=stateCallback(n.expression);
        if(cb){
          if(n.questionDotToken||n.expression.questionDotToken||n.typeArguments||n.arguments.length!==1||n.arguments.some(ts.isSpreadElement)||!(checker.getTypeAtLocation(n.arguments[0]).flags&ts.TypeFlags.NumberLike))fail(n,'graph callback requires one numeric argument');
          return {op:'callback_call',callback:cb.index,arg:expr(n.arguments[0])};
        }
      }
      const m=stateMethod(n);
      if(m){if(m.exported||n.typeArguments||n.arguments.length!==m.n.parameters.length||n.arguments.some(ts.isSpreadElement)||m.graphRet==='void'&&!ts.isExpressionStatement(n.parent))fail(n,'invalid graph state private call');return {op:'call',function:m.functionName,args:n.arguments.map(expr)};}
      const f=stateMember(n);if(f){if(!['num','bool'].includes(f.kind))fail(n,'state collection identity cannot escape');return variable(f.id);}
      if(n.kind===ts.SyntaxKind.ThisKeyword)fail(n,'state identity cannot escape');
    }
    if(activePersistent&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&pThis(n.expression)){
      const row=persistentMethods.get(checker.getResolvedSignature(n)?.declaration);
      if(!row||row.exported||n.questionDotToken||n.typeArguments||n.arguments.some(ts.isSpreadElement)||n.arguments.length>row.n.parameters.length)fail(n,'invalid private persistent method call');
      const args=n.arguments.map(expr);
      for(const p of row.n.parameters.slice(args.length)){const v=internalDefault(p);if(!v)fail(n,'missing private helper argument');args.push(v);}
      const t=checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(row.n));
      if(t.flags&ts.TypeFlags.Void&&!ts.isExpressionStatement(n.parent))fail(n,'void persistent helper used as value');
      return {op:'call',function:row.functionName,args:[pHeader(),...activePersistent.spec.vectors.map(pData),...args]};
    }
    if(activePersistent){if(pLength(n))return pCount(pLength(n));const f=pField(n);if(f){const v=pHeaderRead(f.offset);return f.kind==='bool'?arith('!==',v,num(0)):v;}if(pThis(n)||n.kind===ts.SyntaxKind.ThisKeyword)fail(n,'persistent state identity cannot escape');}
    if((ts.isPrefixUnaryExpression(n)||ts.isBinaryExpression(n))&&nullTest(n))return condition(n);
    if(graphNumeric&&denseArrays&&undefinedValue(n))return {op:'opt_none'};
    if(graphNumeric&&denseArrays&&ts.isIdentifier(n)&&builtin(n)&&['NaN','Infinity'].includes(n.text))return {op:'num',bits:n.text==='NaN'?'7ff8000000000000':'7ff0000000000000'};
    if(ts.isIdentifier(n)&&optionalLocals.has(resolve(n))){
      const v=variable(id(n));return checker.getTypeAtLocation(n).flags&ts.TypeFlags.NumberLike?{op:'opt_value',mode:'require',value:v}:v;
    }
    if(ts.isNumericLiteral(n))return num(Number(n.text.replaceAll('_','')));
    if(n.kind===ts.SyntaxKind.TrueKeyword||n.kind===ts.SyntaxKind.FalseKeyword)return {op:'bool',value:n.kind===ts.SyntaxKind.TrueKeyword};
    if(n.kind===ts.SyntaxKind.NullKeyword)return {op:'null'};
    if(ts.isIdentifier(n)){const sym=resolve(n);if(closedParams.has(sym))fail(n,'closed function identity cannot escape');if(grids.has(sym)||gridAliases.has(sym))fail(n,'nested collection cannot escape');if(gridTransfers.has(sym))fail(n,'exclusive suffix vector cannot escape before move');if(typedSnapshots.has(sym))fail(n,"typed snapshot cannot escape");if(numericRests.has(sym))fail(n,"numeric rest snapshot cannot escape");if(maps.has(sym))fail(n,'bounded Map cannot escape');if(vectors.has(sym))fail(n,'dynamic vector cannot escape');if(views.has(sym))fail(n,'DataView cannot escape');if(unions.has(sym))fail(n,'finite union cannot escape');if(closures.has(sym))fail(n,'local closure cannot escape');if(tupleBindings.has(sym)||recordBindings.has(sym)||recordViews.has(sym)||recordArrays.has(sym))fail(n,'value ABI record may only be read through scalar fields');const c=constants.get(sym);return c?structuredClone(c):{op:'var',id:id(n)};}
    if(nativeClasses&&n.kind===ts.SyntaxKind.ThisKeyword){if(thisId===null)fail(n,'this outside native class method');return variable(thisId);}
    if(nativeClasses&&ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&classes.has(resolve(n.expression))){const c=classes.get(resolve(n.expression)),args=n.arguments??[];if(n.typeArguments||args.length!==(c.ctor?.parameters.length??0)||args.some(ts.isSpreadElement))fail(n,'invalid native constructor arguments');return {op:'call',function:c.name+'_new',args:args.map(expr)};}
    if(ts.isNewExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='Float64Array'&&builtin(n.expression)&&!n.typeArguments&&n.arguments?.length===1){
      const arg=n.arguments[0];
      if(fixedIndex(arg))return {op:'typed_array',items:[],length:Number(arg.text)};
      if(ts.isArrayLiteralExpression(arg)&&arg.elements.length<=4096&&!arg.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e)))return {op:'typed_array',items:arg.elements.map(expr),length:null};
      if(checker.getTypeAtLocation(arg).flags&ts.TypeFlags.NumberLike)return {op:'owned_array',length:expr(arg)};
      fail(n,'Float64Array requires a numeric length or dense literal initializer');
    }
    if(ts.isArrayLiteralExpression(n)){if(n.elements.length>4096||n.elements.some(e=>ts.isOmittedExpression(e)||ts.isSpreadElement(e)))fail(n,'only dense fixed arrays');return {op:'array',items:n.elements.map(expr)};}
    if(ts.isElementAccessExpression(n)&&!n.questionDotToken){
      const tuple=ts.isIdentifier(n.expression)?tupleBindings.get(resolve(n.expression)):null;
      if(tuple){const i=index(n.argumentExpression);if(i>=tuple.length)fail(n,'tuple index out of bounds');return variable(tuple[i].id);}
      const row=gridRow(n.expression);
      if(row&&optionalNumber(checker.getTypeAtLocation(n)))return {op:'grid_row_get_optional',...row,index:expr(n.argumentExpression)};
      const v=vectors.get(collectionSymbol(n.expression));
      if(v){if(optionalNumber(checker.getTypeAtLocation(n)))return {op:'vec_get_optional',id:v.id,index:expr(n.argumentExpression)};if(v.fixedLen===null||!fixedIndex(n.argumentExpression)||Number(n.argumentExpression.text)>=v.fixedLen)fail(n,'vector read requires proven fixed index');return {op:'vec_get',id:v.id,index:num(Number(n.argumentExpression.text)),fallback:num(0)};}
      if(graphNumeric&&denseArrays&&(arrayType(n.expression)||float64ArrayType(n.expression))&&!fixedIndex(n.argumentExpression))return {op:'array_get',object:expr(n.expression),index:expr(n.argumentExpression)};
      return {op:'get_index',object:expr(n.expression),index:index(n.argumentExpression)};
    }
    if(ts.isObjectLiteralExpression(n)){
      const fields=n.properties.flatMap(p=>{
        const spread=pSpread(p);if(spread)return spread;
        if(ts.isPropertyAssignment(p))return {name:name(p.name),value:expr(p.initializer)};
        if(ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer)return {name:p.name.text,value:{op:'var',id:id(p,true)}};
        fail(p,'unsupported object member');
      });
      if(activePersistent&&new Set(fields.map(f=>f.name)).size!==fields.length)fail(n,'persistent spread requires distinct fields');
      if(optionalRecords){const t=checker.getContextualType(n);if(t){for(const p of checker.getPropertiesOfType(t)){const key=p.getName();if(!(p.flags&ts.SymbolFlags.Optional))continue;if(!optionalField(t,key)||!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(key)||key==='__proto__')fail(n,'optional records require statically declared optional numeric fields');const present=fields.some(f=>f.name===key);if(!present)fields.push({name:key,value:num(0)});fields.push({name:optionalPrefix+key,value:{op:'bool',value:present}});}}}
      return {op:'object',fields};
    }
    if(ts.isPropertyAccessExpression(n)&&!n.questionDotToken){
      const rest=ts.isIdentifier(n.expression)?numericRests.get(resolve(n.expression)):null;
      if(rest){if(n.name.text!=='length')fail(n,'numeric rest snapshot supports only length and indexed reads');return {op:'get',object:variable(rest.id),field:'length'};}
      const g=gridOuter(n.expression),r=gridRow(n.expression);
      if(g){if(n.name.text!=='length')fail(n,'outer grid length only');return {op:'grid_size',id:g.id};}
      if(r){if(n.name.text!=='length')fail(n,'nested row length only');return {op:'grid_row_size',...r};}
      if(aggregateOutput?.kind==='numeric_array'&&ts.isIdentifier(n.expression)&&resolve(n.expression)===aggregateOutput.vector.symbol){if(n.name.text!=='length')fail(n,'dynamic output length only');return variable(aggregateOutput.vector.length);}
      const snap=ts.isIdentifier(n.expression)?typedSnapshots.get(resolve(n.expression)):null;if(snap){if(n.name.text!=='length')fail(n,'typed snapshot supports only length');return {op:'get',object:variable(snap.id),field:'length'};}
      const tuple=ts.isIdentifier(n.expression)?tupleBindings.get(resolve(n.expression)):null;if(tuple){if(n.name.text!=='length')fail(n,'tuple supports only fixed indexed reads and length');return num(tuple.length);}
      const u=unionAccess(n);if(u)return {op:'get',object:variable(u.id),field:n.name.text};
      const binaryProperty=viewProperty(n);if(binaryProperty)return binaryProperty;
      if(nativeClasses&&methodOf(n.name))fail(n,'native method value cannot escape');
      const vec=vectors.get(collectionSymbol(n.expression));if(vec){if(n.name.text!=='length')fail(n,'unsupported vector property');return {op:'vec_size',id:vec.id};}
      const map=maps.get(collectionSymbol(n.expression));
      if(map){if(n.name.text!=='size')fail(n,'unsupported Map property');return map.dynamic?{op:'map_size',id:map.head}:variable(map.size);}
      const array=ts.isIdentifier(n.expression)?recordArrays.get(resolve(n.expression)):null;
      if(array){
        if(n.name.text!=='length')fail(n,'record array supports only length and indexed scalar fields');
        return {op:'binary',operator:'/',left:{op:'get',object:{op:'var',id:array.id},field:'length'},right:num(array.fields.length)};
      }
      const view=recordView(n.expression);
      if(view){
        const field=view.array.fields.findIndex(f=>f.name===n.name.text);
        if(field<0)fail(n,'unknown packed record field');
        return {op:'record_load',buffer:{op:'var',id:view.array.id},index:view.index,stride:view.array.fields.length,field};
      }
      const record=ts.isIdentifier(n.expression)?recordBindings.get(resolve(n.expression)):null;
      if(record){
        if(nullableRecords.has(resolve(n.expression))&&!nullableReads.has(n))fail(n,'nullable snapshot read requires dominating presence test');
        const field=record.get(n.name.text);if(!field)fail(n,'unknown scalar value ABI field');
        return {op:'var',id:field.id};
      }
      if(graphNumeric&&denseArrays&&n.name.text==='length'&&(arrayType(n.expression)||float64ArrayType(n.expression)))return {op:'array_length',object:expr(n.expression)};
      return {op:'get',object:expr(n.expression),field:name(n.name)};
    }
    if(graphNumeric&&(ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&ts.isIdentifier(n.operand)){
      const sym=resolve(n.operand),d=sym?.valueDeclaration;if(!d||!(checker.getTypeAtLocation(n.operand).flags&ts.TypeFlags.NumberLike)||constants.has(sym)||recordBindings.has(sym)||captureCells.has(id(n.operand))||ts.isVariableDeclaration(d)&&(d.parent.flags&ts.NodeFlags.Const))fail(n,'update expression requires mutable scalar binding');
      return {op:'update',id:id(n.operand),operator:n.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',prefix:ts.isPrefixUnaryExpression(n)};
    }
    if(graphNumeric&&denseArrays&&ts.isNonNullExpression(n)){
      const inner=unassert(n.expression);
      if(ts.isElementAccessExpression(inner)&&!inner.questionDotToken){
        const row=gridRow(inner.expression);if(row)return {op:'opt_value',mode:'require',value:{op:'grid_row_get_optional',...row,index:expr(inner.argumentExpression)}};
        const v=vectors.get(collectionSymbol(inner.expression));if(v)return {op:'opt_value',mode:'require',value:{op:'vec_get_optional',id:v.id,index:expr(inner.argumentExpression)}};
      }
      if(optionLike(n.expression)){if(!(checker.getTypeAtLocation(n.expression).flags&ts.TypeFlags.NumberLike))fail(n,'non-null assertion does not prove optional numeric presence');return expr(n.expression);}
    }
    if(graphNumeric&&denseArrays&&ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.PlusToken){
      if(nativeClasses){const c=classOrigin(n.operand),m=c?.methods.find(x=>x.n.name?.text==='valueOf'&&x.n.parameters.length===0&&returnKind(x.n)==='num');if(c&&m)return {op:'call',function:m.name,args:[expr(n.operand)]};}
      if(optionLike(n.operand))return {op:'opt_value',mode:'coerce',value:optionExpr(n.operand)};
      if(checker.getTypeAtLocation(n.operand).flags&ts.TypeFlags.NumberLike)return expr(n.operand);
      fail(n,'unary plus requires numeric value');
    }
    if(graphNumeric&&denseArrays&&ts.isPrefixUnaryExpression(n)&&n.operator===ts.SyntaxKind.ExclamationToken&&optionLike(n.operand))return {op:'unary',operator:'!',value:{op:'opt_truth',value:optionExpr(n.operand)}};
    if(ts.isPrefixUnaryExpression(n)&&([ts.SyntaxKind.MinusToken,ts.SyntaxKind.ExclamationToken].includes(n.operator)||(graphNumeric||nativeBitwise)&&n.operator===ts.SyntaxKind.TildeToken))
      return {op:'unary',operator:n.operator===ts.SyntaxKind.MinusToken?'-':n.operator===ts.SyntaxKind.TildeToken?'~':'!',value:expr(n.operand)};
    if(ts.isConditionalExpression(n)){
      if(graphNumeric&&denseArrays&&optionalNumber(checker.getTypeAtLocation(n)))return optionExpr(n);
      return {op:'conditional',cond:condition(n.condition),yes:expr(n.whenTrue),no:expr(n.whenFalse)};
    }
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(graphNumeric&&denseArrays&&op==='='&&ts.isIdentifier(n.left)){
        const sym=resolve(n.left),d=sym?.valueDeclaration;
        if(!d||constants.has(sym)||optionalLocals.has(sym)||captureCells.has(id(n.left))||ts.isVariableDeclaration(d)&&d.parent.flags&ts.NodeFlags.Const||!['num','bool'].includes(scalarKind(checker.getTypeAtLocation(n.right))))fail(n,'assignment expression requires mutable scalar binding');
        return {op:'assign_expr',id:id(n.left),value:expr(n.right)};
      }
      if(graphNumeric&&denseArrays&&['===','!==','==','!='].includes(op)&&(optionLike(n.left)||optionLike(n.right))){
        const l=n.left.kind===ts.SyntaxKind.NullKeyword,r=n.right.kind===ts.SyntaxKind.NullKeyword;
        if((l||r)&&!['==','!='].includes(op))fail(n,'strict optional-null comparison unsupported');
        const v={op:'opt_eq',left:l?{op:'opt_none'}:optionExpr(n.left),right:r?{op:'opt_none'}:optionExpr(n.right)};
        return op.startsWith('!')?{op:'unary',operator:'!',value:v}:v;
      }
      if(graphNumeric&&denseArrays&&['==','!='].includes(op)){
        const other=n.left.kind===ts.SyntaxKind.NullKeyword?n.right:n.right.kind===ts.SyntaxKind.NullKeyword?n.left:null;
        if(other&&checker.getTypeAtLocation(other).flags&ts.TypeFlags.NumberLike){
          const eq={op:'opt_eq',left:n.left===other?optionExpr(other):{op:'opt_none'},right:n.right===other?optionExpr(other):{op:'opt_none'}};
          return op==='!='?{op:'unary',operator:'!',value:eq}:eq;
        }
      }
      const identity=identityComparisons.get(n);if(identity){const v=variable(identity.id);return identity.negate?{op:'unary',operator:'!',value:v}:v;}
      if(op==='==='||op==='!=='){const l=unionAccess(n.left),r=unionAccess(n.right);if(l&&n.left.name.text===l.tag&&stringLiteral(n.right))return arith(op,expr(n.left),stringId(n.right.text));if(r&&n.right.name.text===r.tag&&stringLiteral(n.left))return arith(op,stringId(n.left.text),expr(n.right));}
      if(op==='??'){
        let left=n.left;while(ts.isParenthesizedExpression(left))left=left.expression;
        if(graphNumeric&&denseArrays&&optionLike(left)&&(ts.isIdentifier(left)||ts.isCallExpression(left)||ts.isConditionalExpression(left)))return {op:'opt_or',value:optionExpr(left),fallback:expr(n.right)};
        const gm=gridMethod(left);if(gm&&gm.method==='pop'){const {method,...r}=gm;return {op:'grid_row_pop',...r,fallback:expr(n.right)};}
        if(ts.isElementAccessExpression(left)){
          const rest=ts.isIdentifier(left.expression)?numericRests.get(resolve(left.expression)):null;
          if(rest)return {op:'index_or',object:variable(rest.id),index:expr(left.argumentExpression),fallback:expr(n.right)};
          const r=gridRow(left.expression);if(r)return {op:'grid_row_get',...r,index:expr(left.argumentExpression),fallback:expr(n.right)};
        }
        const vec=vectorCall(left);if(vec&&left.expression.name.text==='pop')return {op:'vec_pop',id:vec.id,fallback:expr(n.right)};
        if(ts.isElementAccessExpression(left)&&vectors.has(collectionSymbol(left.expression)))return {op:'vec_get',id:vectors.get(collectionSymbol(left.expression)).id,index:expr(left.argumentExpression),fallback:expr(n.right)};
        const m=mapCall(left);
        if(m&&left.expression.name.text==='get'){const key=mapKey(left.arguments[0],m);if(m.dynamic)return {op:m.keyKind==='optional'?'map_get_optional':'map_get',id:m.head,key,fallback:expr(n.right)};return {op:'conditional',cond:occupied(m,key),yes:loadMap(m.values,structuredClone(key)),no:expr(n.right)};}
        if(optionalRecords&&ts.isPropertyAccessExpression(left)&&!left.questionDotToken&&optionalField(checker.getTypeAtLocation(left.expression),left.name.text))return {op:'get_optional',object:expr(left.expression),field:left.name.text,fallback:expr(n.right)};
        if(!ts.isElementAccessExpression(left)||left.questionDotToken)fail(n,'nullish fallback currently requires a local indexed numeric array');
        return {op:'index_or',object:expr(left.expression),index:expr(left.argumentExpression),fallback:expr(n.right)};
      }
      if(graphNumeric&&denseArrays&&['&&','||'].includes(op)&&(optionLike(n.left)||optionLike(n.right))){
        if(!scalarType(checker.getTypeAtLocation(n))||scalarType(checker.getTypeAtLocation(n))!=='bool')fail(n,'optional short-circuit value requires tagged result');
        return {op:'binary',operator:op,left:condition(n.left),right:condition(n.right)};
      }
      if(optionalRecords&&op==='in'&&ts.isStringLiteral(n.left)&&optionalField(checker.getTypeAtLocation(n.right),n.left.text))return {op:'has_optional',object:expr(n.right),field:n.left.text};
      if(!['+','-','*','/','%','<','>','<=','>=','===','!==','&&','||','**'].includes(op)&&!((graphNumeric||nativeBitwise)&&['&','|','^','<<','>>','>>>'].includes(op)))fail(n,'unsupported expression operator '+op);
      return {op:'binary',operator:op,left:expr(n.left),right:expr(n.right)};
    }
    if(graphNumeric&&denseArrays&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments&&n.arguments.length===2&&!n.arguments.some(ts.isSpreadElement)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Object'&&n.expression.name.text==='is'&&builtin(n.expression.expression)&&builtin(n.expression.name)){
      return {op:'opt_same',left:optionExpr(n.arguments[0]),right:optionExpr(n.arguments[1])};
    }
    if(graphNumeric&&denseArrays&&ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='Number'&&builtin(n.expression)&&!n.questionDotToken&&!n.typeArguments&&n.arguments.length===1&&!ts.isSpreadElement(n.arguments[0])){
      const v=n.arguments[0];if(optionLike(v))return {op:'opt_value',mode:'coerce',value:optionExpr(v)};
      if(checker.getTypeAtLocation(v).flags&ts.TypeFlags.NumberLike)return expr(v);
      fail(n,'Number conversion requires numeric or tagged undefined domain');
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      const method=n.expression.name.text;
      if(!n.arguments.length&&['getTime','valueOf','getMilliseconds','getUTCMilliseconds'].includes(method)){
        const d=dateValue(n.expression.expression);
        if(d)return method==='getTime'||method==='valueOf'?dateClipValue(d):dateMillisecondsValue(d);
      }
      if(method==='setMilliseconds'&&n.arguments.length===1&&!ts.isSpreadElement(n.arguments[0])){
        const d=dateValue(n.expression.expression);
        if(d){
          const a=stripType(n.arguments[0]);
          if(!ts.isNumericLiteral(a)||!Number.isInteger(Number(a.text))||Number(a.text)<0||Number(a.text)>999)fail(n.arguments[0],'Date local milliseconds setter requires a literal integer in 0..999');
          return dateSetMillisecondsValue(d,num(Number(a.text)));
        }
      }
    }
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&dateIntrinsics.has(funcs.get(resolve(n.expression)))){
      return dateIntrinsicCall(n,false);
    }
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)){
      const plan=recordComparators.get(funcs.get(resolve(n.expression)));
      if(plan){
        if(n.questionDotToken||n.typeArguments||n.arguments.length!==2||n.arguments.some(ts.isSpreadElement))fail(n,'verified record comparator requires two ordinary arguments');
        const sig=JSON.stringify(plan.fields.map(({name,kind})=>({name,kind}))),matches=(activeGraph?.callbacks??[]).filter(c=>JSON.stringify(c.fields)===sig);
        if(matches.length!==1)fail(n,'record comparator requires one exact callback record owner');
        return {op:'callback_record_compare',callback:matches[0].index,left:expr(n.arguments[0]),right:expr(n.arguments[1]),fields:plan.fields};
      }
    }
    if(ts.isCallExpression(n)){const r=closedFactoryCall(n);if(r)return r;}
    if(ts.isCallExpression(n)&&!vectorCall(n)){const r=denseReduce(n);if(r)return r;}
    if(ts.isCallExpression(n)){const v=viewCall(n);if(v){if(v.write)fail(n,'DataView setter has no scalar value');return readView(v);}}
    if(ts.isCallExpression(n)){const g=gridMethod(n);if(g&&['indexOf','includes'].includes(g.method)){const {method,...r}=g;return {op:'grid_row_search',...r,mode:method,value:expr(n.arguments[0]),start:n.arguments.length===2?expr(n.arguments[1]):num(0)};}}
    if(ts.isCallExpression(n)){const v=vectorCall(n);if(v&&['indexOf','includes'].includes(n.expression.name.text))return {op:'vec_search',id:v.id,mode:n.expression.name.text,value:expr(n.arguments[0]),start:n.arguments.length===2?expr(n.arguments[1]):num(0)};if(v&&n.expression.name.text==='reduce')return {op:'vec_reduce',id:v.id,function:reduceCallback(n.arguments[0]),initial:expr(n.arguments[1])};}
    if(nativeClasses&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&callMethod(n)){const m=callMethod(n);const sig=checker.getSignatureFromDeclaration(m.n);if(checker.getReturnTypeOfSignature(sig).flags&ts.TypeFlags.Void&&!ts.isExpressionStatement(n.parent))fail(n,'void method cannot be used as a value');if(classOrigin(n.expression.expression)!==m.c||n.questionDotToken||n.expression.questionDotToken||n.typeArguments||n.arguments.length!==m.n.parameters.length||n.arguments.some(ts.isSpreadElement))fail(n,'method requires exact closed class receiver and ordinary call');return {op:'call',function:m.name,args:[expr(n.expression.expression),...n.arguments.map(expr)]};}
    if(ts.isCallExpression(n)){const m=mapCall(n);if(m?.dynamic&&['has','delete'].includes(n.expression.name.text))return {op:(n.expression.name.text==='has'?'map_has':'map_remove')+(m.keyKind==='optional'?'_optional':''),id:m.head,key:mapKey(n.arguments[0],m)};}
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&(graphNumeric||nativeBitwise)&&n.expression.name.text==='imul'&&n.arguments.length===2&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      if(!builtin(n.expression.expression)||n.arguments.some(a=>ts.isSpreadElement(a)||!(checker.getTypeAtLocation(a).flags&ts.TypeFlags.NumberLike)))fail(n,'Math.imul requires two numeric arguments and standard Math');
      return arith('imul',expr(n.arguments[0]),expr(n.arguments[1]));
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&['abs','sqrt','floor','ceil','trunc','round'].includes(n.expression.name.text)&&n.arguments.length===1&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      if(!builtin(n.expression.expression)||n.arguments.some(ts.isSpreadElement))fail(n,'Math must resolve to the standard library with scalar argument');
      return {op:'unary',operator:n.expression.name.text,value:expr(n.arguments[0])};
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&['min','max'].includes(n.expression.name.text)&&n.arguments.length>0&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      if(!builtin(n.expression.expression))fail(n,'Math must resolve to the standard library');
      const args=n.arguments.flatMap(a=>{if(!ts.isSpreadElement(a))return [expr(a)];const items=mappedSpread(a);if(!items)fail(a,'Math spread requires a proven fixed numeric map');return items;});
      return args.reduce((l,r)=>arith(n.expression.name.text,l,r));
    }
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='Math'&&graphNumeric&&n.expression.name.text==='hypot'&&n.arguments.length===2&&!n.questionDotToken&&!n.expression.questionDotToken&&!n.typeArguments){
      const sym=checker.getSymbolAtLocation(n.expression.expression);
      if(!sym?.declarations?.every(d=>program.isSourceFileDefaultLibrary(d.getSourceFile())))fail(n,'Math must resolve to the standard library');
      return {op:'binary',operator:n.expression.name.text,left:expr(n.arguments[0]),right:expr(n.arguments[1])};
    }
    if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&!n.questionDotToken&&!n.typeArguments){
      const cb=closedParams.get(resolve(n.expression));
      if(cb){
        if(cb.absent||n.arguments.some(ts.isSpreadElement)||n.arguments.length<cb.arity)fail(n,'closed callback arguments require present fixed formals');
        const args=n.arguments.map((a,i)=>cb.params&&i<cb.arity?numericArg(a,cb.params[i],cb.name,i):expr(a));
        if(args.length===cb.arity)return {op:'call',function:cb.name,args};
        // JS evaluates unused extra arguments, including their mutations.
        // The reference helper consumes them before invoking the callee.
        const name='__axs_closed_extra_'+next++,params=args.map(()=>next++);
        inline_functions.push({name,params,body:[node(n,{op:'return',value:{op:'call',function:cb.name,args:params.slice(0,cb.arity).map(variable)}})]});
        return {op:'call',function:name,args};
      }
      const closure=closures.get(resolve(n.expression));
      if(closure){
        if(n.arguments.length!==closure.arrow.parameters.length||n.arguments.some(ts.isSpreadElement))fail(n,'invalid local closure arity');
        return {op:'call',function:closure.name,args:[...n.arguments.map(expr),...closure.captures.map(c=>({op:'var',id:captureCells.get(c.id)??c.id}))]};
      }
      const f=funcs.get(resolve(n.expression));
      if(!f)fail(n,'only statically resolved local scalar function calls are supported');
      if(valueFns.has(f))fail(n,'value ABI exports are host entry points, not internal callees');
      const target=rows.find(r=>r.functionName===f),ps=target?.n.parameters;
      const specialized=closedCall(n,target);if(specialized)return specialized;
      if(graphNumeric&&denseArrays&&ps&&ps.some(p=>optionalParam(p)||p.initializer)&&!target.exported){
        if(n.arguments.length>ps.length||n.arguments.some(ts.isSpreadElement))fail(n,'optional/default call requires fixed parameters');
        return {op:'call',function:f,args:ps.map((p,i)=>numericArg(n.arguments[i],p,f,i))};
      }
      if(ps&&n.arguments.length<ps.length){
        if(target.exported||n.arguments.some(ts.isSpreadElement))fail(n,'unsupported omitted argument');
        const args=n.arguments.map((a,i)=>snapshotArg(a,f,i)??expr(a));
        for(const p of ps.slice(args.length)){const v=internalDefault(p);if(!v)fail(n,'omitted argument requires a closed scalar default');args.push(v);}
        return {op:'call',function:f,args};
      }
      return {op:'call',function:f,args:n.arguments.map((a,i)=>snapshotArg(a,f,i)??expr(a))};
    }
    fail(n,'unsupported expression '+ts.SyntaxKind[n.kind]);
  }
  const node=(n,v)=>({span:span(n),...v});
  function prepareVar(owner){
    const out=new Map();if(!graphNumeric||!inferJS||!owner.body)return out;
    const params=new Set(owner.parameters.filter(p=>ts.isIdentifier(p.name)).map(p=>resolve(p.name)));
    function scan(n){
      if(n!==owner&&ts.isFunctionLike(n))return;
      if(ts.isVariableDeclarationList(n)&&!(n.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const)))for(const d of n.declarations){
        if(!ts.isIdentifier(d.name))fail(d,'var destructuring unsupported');
        const sym=resolve(d.name);if(!sym)fail(d,'unresolved var');
        if(!params.has(sym)&&!out.has(sym))out.set(sym,{id:id(d.name),decl:d});
      }
      ts.forEachChild(n,scan);
    }
    scan(owner.body);return out;
  }
  function declarations(n){
    if(!(n.flags&(ts.NodeFlags.Let|ts.NodeFlags.Const))){
      if(!graphNumeric||!inferJS)fail(n,'var is unsupported');
      // Function-scope storage was declared once at entry. A var
      // declaration without initializer preserves its existing value.
      return n.declarations.flatMap(d=>{
        if(!ts.isIdentifier(d.name))fail(d,'var identifier required');
        return d.initializer?[node(d,{op:'assign',id:id(d.name),value:expr(d.initializer)})]:[];
      });
    }
    return n.declarations.flatMap(d=>{
      const persistent=pDeclaration(d,n.flags);if(persistent)return persistent;
      const it=ts.isIdentifier(d.name)?iteratorBindings.get(resolve(d.name)):null;
      if(it)return [node(d,{op:'let',id:it.array,mutable:false,value:expr(it.receiver)}),node(d,{op:'let',id:it.index,mutable:true,value:num(0)})];
      const step=iteratorBinding(d);if(step)return iteratorStep(d,step,true,!!(n.flags&ts.NodeFlags.Let));
      if(ts.isArrayBindingPattern(d.name)&&d.initializer&&ts.isIdentifier(d.initializer)){
        const tuple=tupleBindings.get(resolve(d.initializer));
        if(tuple){
          if(d.name.elements.length>tuple.length||d.name.elements.some(e=>!ts.isOmittedExpression(e)&&(!ts.isIdentifier(e.name)||e.dotDotDotToken||e.initializer)))fail(d,'tuple destructuring requires fixed scalar elements');
          return d.name.elements.flatMap((e,i)=>ts.isOmittedExpression(e)?[]:[node(e,{op:'let',id:id(e.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:variable(tuple[i].id)})]);
        }
        const shape=tupleLayout(checker.getTypeAtLocation(d.initializer));
        if(shape){
          if(d.name.elements.length>shape.length||d.name.elements.some(e=>!ts.isOmittedExpression(e)&&(!ts.isIdentifier(e.name)||e.dotDotDotToken||e.initializer)))fail(d,'fixed tuple destructuring requires scalar elements');
          const tmp=next++;
          return [node(d,{op:'let',id:tmp,mutable:false,value:expr(d.initializer)}),...d.name.elements.flatMap((e,i)=>ts.isOmittedExpression(e)?[]:[node(e,{op:'let',id:id(e.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:{op:'get_index',object:variable(tmp),index:i}})])];
        }
      }
      if(!ts.isIdentifier(d.name))fail(d,'local identifier required');
      if(optionalLocals.has(resolve(d.name)))return node(d,{op:'let',id:id(d.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:d.initializer?optionExpr(d.initializer):{op:'opt_none'}});
      if(!d.initializer){
        if(!graphNumeric||!(n.flags&ts.NodeFlags.Let))fail(d,'initialized local identifier required');
        return node(d,{op:'declare',id:id(d.name)});
      }
      if(aggregateOutput?.kind==='numeric_array'&&d===aggregateOutput.vector.decl)return node(d,{op:'let',id:aggregateOutput.vector.length,mutable:true,value:num(0)});
      const u=unions.get(resolve(d.name));if(u)return node(d,{op:'let',id:u.id,mutable:false,value:unionValue(d.initializer,u)});
      const dataView=views.get(resolve(d.name));if(dataView)return dataView.owns?node(d,{op:'let',id:dataView.id,mutable:false,value:{op:'typed_array',items:[],length:dataView.storageLen}}):[];
      const grid=grids.get(resolve(d.name));if(grid)return node(d,{op:'grid_init',id:grid.id,rows:d.initializer.elements.map(r=>r.elements.map(expr))});
      const alias=gridAliases.get(resolve(d.name));if(alias)return node(d,{op:'let',id:alias.id,mutable:false,value:{op:'grid_row_ref',id:alias.grid.id,index:expr(alias.init)}});
      const transfer=gridTransfers.get(resolve(d.name));if(transfer){const r=gridRow(transfer.call.expression.expression);if(!r)fail(d,'exclusive suffix source row unavailable');return node(d,{op:'grid_take_suffix',id:r.id,ref:r.ref,start:expr(transfer.call.arguments[0]),out:transfer.id});}
      const vec=vectors.get(resolve(d.name));if(vec)return node(d,{op:'vec_init',id:vec.id,items:d.initializer.elements.map(expr)});
      const a=narrow.get(resolve(d.name));if(a){const arg=d.initializer.arguments[0],value=ts.isArrayLiteralExpression(arg)?{op:'typed_array',items:arg.elements.map(e=>convert(a.op,expr(e))),length:null}:{op:'typed_array',items:[],length:a.len};return node(d,{op:'let',id:id(d.name),mutable:false,value});}
      const m=maps.get(resolve(d.name));
      if(m?.dynamic)return [node(d,{op:'map_init',id:m.head})];
      if(m)return [node(d,{op:'let',id:m.values,mutable:false,value:{op:'owned_array',length:num(m.capacity)}}),node(d,{op:'let',id:m.present,mutable:false,value:{op:'owned_array',length:num(m.capacity)}}),node(d,{op:'let',id:m.size,mutable:true,value:num(0)})];
      if(closures.has(resolve(d.name)))return [];
      const view=recordView(d.initializer);
      if(view){
        if(!(n.flags&ts.NodeFlags.Const))fail(d,'record view binding must be const');
        const index=next++;
        recordViews.set(resolve(d.name),{array:view.array,index:{op:'var',id:index}});
        return node(d,{op:'let',id:index,mutable:false,value:view.index});
      }
      return node(d,{op:'let',id:id(d.name),mutable:!!(n.flags&ts.NodeFlags.Let),value:expr(d.initializer)});
    });
  }
  function effect(n){
    const persistent=pEffect(n);if(persistent)return persistent;
    if(activeGraph){
      if(ts.isBinaryExpression(n)){
        const f=stateMember(n.left),op=n.operatorToken.getText(sf);
        if(f){if(!['num','bool'].includes(f.kind)||!['=','+=','-=','*=','/=','%='].includes(op)||op!=='='&&f.kind!=='num')fail(n,'invalid state assignment');return node(n,{op:'assign',id:f.id,value:op==='='?expr(n.right):arith(op[0],variable(f.id),expr(n.right))});}
      }
      if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)){
        const f=stateMember(n.operand);if(f){if(f.kind!=='num')fail(n,'numeric state update required');return node(n,{op:'assign',id:f.id,value:arith(n.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',variable(f.id),num(1))});}
      }
    }
    const step=iteratorAssignment(n);if(step)return node(n,{op:'block',body:iteratorStep(n,step)});
    if(aggregateOutput?.kind==='numeric_array'&&ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&ts.isIdentifier(n.expression.expression)&&resolve(n.expression.expression)===aggregateOutput.vector.symbol&&n.expression.name.text==='push'){
      const out=aggregateOutput,len=out.vector.length,args=n.arguments.map(a=>({id:next++,value:expr(a)}));
      return node(n,{op:'block',body:[...args.map(a=>node(n,{op:'let',id:a.id,mutable:false,value:a.value})),...args.flatMap(a=>[node(n,{op:'if',cond:arith('<',variable(len),{op:'get',object:variable(out.id),field:'length'}),yes:[node(n,{op:'set_dynamic_index',object:variable(out.id),index:variable(len),value:variable(a.id)})],no:[]}),node(n,{op:'assign',id:len,value:arith('+',variable(len),num(1))})])]});
    }
    if(graphNumeric&&inferJS&&ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.CommaToken)return node(n,{op:'block',body:[effect(n.left),effect(n.right)]});
    if(optionalRecords&&ts.isDeleteExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&!n.expression.questionDotToken&&optionalField(checker.getTypeAtLocation(n.expression.expression),n.expression.name.text))return node(n,{op:'delete_optional',object:expr(n.expression.expression),field:n.expression.name.text});
    const view=viewCall(n);if(view){if(view.write)return writeView(n,view);return node(n,{op:'eval',value:readView(view)});}
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
      const g=gridOuter(n.expression.expression),r=gridMethod(n);
      if(g&&n.expression.name.text==='push')return node(n,{op:'grid_append',id:g.id,items:n.arguments[0].elements.map(expr)});
      if(g&&n.expression.name.text==='splice'){
        const index=expr(n.arguments[0]),item=n.arguments[2];
        if(ts.isArrayLiteralExpression(item))return node(n,{op:'grid_insert_copy',id:g.id,index,items:item.elements.map(expr)});
        const moved=ts.isIdentifier(item)?gridTransfers.get(resolve(item)):null;if(!moved)fail(item,'invalid stable row insertion source');
        return node(n,{op:'grid_insert_move',id:g.id,index,source:moved.id});
      }
      if(r){const {method,...row}=r;
        if(method==='push')return node(n,{op:'grid_row_push',...row,items:n.arguments.map(expr)});
        if(method==='splice')return node(n,{op:'grid_row_splice',...row,start:expr(n.arguments[0]),count:n.arguments.length>1?expr(n.arguments[1]):arith('/',num(1),num(0)),items:n.arguments.slice(2).map(expr)});
        if(method==='pop')return node(n,{op:'let',id:next++,mutable:false,value:{op:'grid_row_pop',...row,fallback:num(0)}});
        if(['indexOf','includes'].includes(method))return node(n,{op:'let',id:next++,mutable:false,value:expr(n)});
      }
    }
    if(ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isPropertyAccessExpression(n.left)&&n.left.name.text==='length'){
      const g=gridOuter(n.left.expression),r=gridRow(n.left.expression);
      if(g)return node(n,{op:'grid_clear',id:g.id});
      if(r)return node(n,{op:'grid_row_clear',...r});
      const v=vectors.get(collectionSymbol(n.left.expression));if(v?.state)return node(n,{op:'vec_splice',id:v.id,start:num(0),count:arith('/',num(1),num(0))});
    }
    const vec=vectorCall(n);if(vec){
      if(n.expression.name.text==='push'){
        // Evaluate all argument expressions before the first mutation,
        // including arguments that read length or pop the same vector.
        if(n.arguments.length===1)return node(n,{op:'vec_push',id:vec.id,value:expr(n.arguments[0])});
        const args=n.arguments.map(a=>({id:next++,value:expr(a)}));
        return node(n,{op:'block',body:[...args.map(a=>node(n,{op:'let',id:a.id,mutable:false,value:a.value})),...args.map(a=>node(n,{op:'vec_push',id:vec.id,value:variable(a.id)}))]});
      }
      if(n.expression.name.text==='sort')return node(n,{op:'vec_sort',id:vec.id,descending:sortDirection(n.arguments[0])});
      if(n.expression.name.text==='pop')return node(n,{op:'let',id:next++,mutable:false,value:{op:'vec_pop',id:vec.id,fallback:num(0)}});
      if(n.expression.name.text==='splice')return node(n,{op:'vec_splice',id:vec.id,start:expr(n.arguments[0]),count:n.arguments.length===2?expr(n.arguments[1]):arith('/',num(1),num(0))});
      if(['reduce','indexOf','includes'].includes(n.expression.name.text))return node(n,{op:'let',id:next++,mutable:false,value:expr(n)});
      fail(n,'unsupported vector statement');
    }
    const m=mapCall(n);
    if(m){
      const method=n.expression.name.text;if(m.dynamic){if(method==='clear')return node(n,{op:'map_clear',id:m.head});if(method==='set'||method==='add')return node(n,{op:m.keyKind==='optional'?'map_set_optional':'map_set',id:m.head,key:mapKey(n.arguments[0],m),value:method==='set'?expr(n.arguments[1]):num(1)});if(method==='delete')return node(n,{op:m.keyKind==='optional'?'map_delete_optional':'map_delete',id:m.head,key:mapKey(n.arguments[0],m)});fail(n,'unsupported collection statement');}const key=next++,val=next++;
      const set=(id,value)=>node(n,{op:'set_dynamic_index',object:variable(id),index:variable(key),value});
      const adjust=op=>node(n,{op:'assign',id:m.size,value:{op:'binary',operator:op,left:variable(m.size),right:num(1)}});
      const xs=[node(n,{op:'let',id:key,mutable:false,value:expr(n.arguments[0])})];
      if(method==='set'){
        xs.push(node(n,{op:'let',id:val,mutable:false,value:expr(n.arguments[1])}));
        xs.push(node(n,{op:'if',cond:occupied(m,variable(key)),yes:[],no:[set(m.present,num(1)),adjust('+')]}),set(m.values,variable(val)));
      }else if(method==='delete')xs.push(node(n,{op:'if',cond:occupied(m,variable(key)),yes:[set(m.present,num(0)),adjust('-')],no:[]}));
      else fail(n,'unsupported Map statement');
      return node(n,{op:'block',body:xs});
    }
    if(ts.isBinaryExpression(n)){
      const op=n.operatorToken.getText(sf);
      if(op==='='){
        if(ts.isIdentifier(n.left))return node(n,{op:'assign',id:id(n.left),value:optionalLocals.has(resolve(n.left))?optionExpr(n.right):expr(n.right)});
        if(ts.isElementAccessExpression(n.left)&&!n.left.questionDotToken){
          const a=n.left.argumentExpression;
          const narrowType=ts.isIdentifier(n.left.expression)?narrow.get(resolve(n.left.expression)):null;
          if(narrowType){if(!fixedIndex(a)||Number(a.text)>=narrowType.len)fail(n,'narrow array write out of bounds');return node(n,{op:'set_index',object:expr(n.left.expression),index:index(a),value:convert(narrowType.op,expr(n.right))});}
          if(fixedIndex(a))return node(n,{op:'set_index',object:expr(n.left.expression),index:index(a),value:expr(n.right)});
          return node(n,{op:'set_dynamic_index',object:expr(n.left.expression),index:expr(a),value:expr(n.right)});
        }
        if(ts.isPropertyAccessExpression(n.left)&&!n.left.questionDotToken)return node(n,{op:'set',object:expr(n.left.expression),field:name(n.left.name),value:expr(n.right)});
        fail(n,'unsupported assignment target');
      }
      if(['+=','-=','*=','/='].includes(op)&&ts.isPropertyAccessExpression(n.left)&&!n.left.questionDotToken){
        return node(n,{op:'update_field',object:expr(n.left.expression),field:name(n.left.name),operator:op[0],value:expr(n.right)});
      }
      if((['+=','-=','*=','/=','%='].includes(op)||(graphNumeric||nativeBitwise)&&['&=','|=','^=','<<=','>>=','>>>='].includes(op))&&ts.isIdentifier(n.left)){
        return node(n,{op:'assign',id:id(n.left),value:{op:'binary',operator:op.slice(0,-1),left:expr(n.left),right:expr(n.right)}});
      }
    }
    if((ts.isPrefixUnaryExpression(n)||ts.isPostfixUnaryExpression(n))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)&&ts.isIdentifier(n.operand)){
      return node(n,{op:'assign',id:id(n.operand),value:{op:'binary',operator:n.operator===ts.SyntaxKind.PlusPlusToken?'+':'-',left:expr(n.operand),right:num(1)}});
    }
    if(ts.isCallExpression(n)){if(nativeClasses&&ts.isPropertyAccessExpression(n.expression)&&callMethod(n))return node(n,{op:'let',id:next++,mutable:false,value:expr(n)});return node(n,{op:'eval',value:expr(n)});}
    fail(n,'unsupported statement expression');
  }
  // Lower scalar early returns to an ordinary verified loop exit and
  // propagate the return flag through enclosing loops. No hidden heap exit.
  let early=null;
  function loopReturn(n,depth=0){
    if(ts.isFunctionLike(n))return false;
    if(ts.isReturnStatement(n))return depth>0;
    const d=depth+(ts.isForStatement(n)||ts.isForOfStatement(n)||ts.isWhileStatement(n)?1:0);
    return !!ts.forEachChild(n,x=>loopReturn(x,d)||undefined);
  }
  function afterLoop(n,outer){
    if(!early||!loopReturn(n))return [];
    return [node(n,{op:'if',cond:{op:'var',id:early.flag},yes:[outer?node(n,{op:'break'}):node(n,{op:'return',value:{op:'var',id:early.result}})],no:[]})];
  }
  function aggregateReturn(n,value){
    const spec=aggregateOutput;
    if(spec.kind==='numeric_array'){if(!ts.isIdentifier(value)||resolve(value)!==spec.vector.symbol)fail(n,'dynamic result vector identity');return [node(n,{op:'return',value:variable(spec.vector.length)})];}
    while(ts.isParenthesizedExpression(value)||ts.isAsExpression(value)||ts.isSatisfiesExpression(value))value=value.expression;
    const status=v=>spec.aliases?.length?num(v):{op:'bool',value:v!==0};
    if(value.kind===ts.SyntaxKind.NullKeyword&&spec.nullable)return [node(n,{op:'return',value:status(0)})];
    if(ts.isIdentifier(value)&&spec.aliasSymbols?.has(resolve(value)))return [node(n,{op:'return',value:status(2+spec.aliasSymbols.get(resolve(value)))})];
    if(ts.isConditionalExpression(value))return [node(n,{op:'if',cond:condition(value.condition),yes:aggregateReturn(n,value.whenTrue),no:aggregateReturn(n,value.whenFalse)})];
    let items=[];
    if(spec.kind==='tuple'&&ts.isArrayLiteralExpression(value)){
      for(const e of value.elements){
        if(ts.isSpreadElement(e)&&ts.isIdentifier(e.expression)){
          const tuple=tupleBindings.get(resolve(e.expression));if(!tuple)fail(e,'aggregate tuple spread requires snapshot tuple parameter');
          items.push(...tuple.map(f=>({kind:f.kind,value:variable(f.id)})));
        }else{
          if(ts.isOmittedExpression(e)||ts.isSpreadElement(e))fail(e,'aggregate return requires dense tuple');
          items.push({kind:scalarType(checker.getTypeAtLocation(e))??(checker.getTypeAtLocation(e).flags&ts.TypeFlags.NumberLike?'num':null),value:expr(e)});
        }
      }
    }else if(spec.kind==='record'&&ts.isObjectLiteralExpression(value)){
      for(const prop of value.properties){
        if(ts.isSpreadAssignment(prop)&&ts.isIdentifier(prop.expression)){
          const sym=resolve(prop.expression),fields=recordBindings.get(sym),logical=spec.logical[spec.paramSymbols.get(sym)];
          if(!fields||logical?.kind!=='record')fail(prop,'record spread requires exact plain snapshot input');
          logical.exactOwn=true;items.push(...[...fields].map(([name,f])=>({name,kind:f.kind,value:variable(f.id)})));continue;
        }
        if(!ts.isPropertyAssignment(prop)&&!ts.isShorthandPropertyAssignment(prop))fail(prop,'aggregate return requires fresh plain data literal');
        const key=name(prop.name),e=ts.isPropertyAssignment(prop)?prop.initializer:prop.name;
        const t=checker.getTypeAtLocation(e),k=scalarType(t)??(t.flags&ts.TypeFlags.NumberLike?'num':null);
        let v;if(ts.isShorthandPropertyAssignment(prop)){
          const sym=checker.getShorthandAssignmentValueSymbol(prop);if(!sym)fail(prop,'unresolved shorthand');
          v=constants.has(sym)?structuredClone(constants.get(sym)):variable(id(prop.name,true));
        }else v=expr(e);
        items.push({name:key,kind:k,value:v});
      }
    }else fail(value,'aggregate output must be fresh record/tuple literal or null');
    if(items.length!==spec.fields.length||items.some((x,i)=>x.kind!==spec.fields[i].kind||spec.kind==='record'&&x.name!==spec.fields[i].name))fail(value,'aggregate return layout/order differs from declared boundary');
    // Evaluate every field once, in original source order, before storing.
    const temps=items.map(x=>({id:next++,value:x.value,kind:x.kind}));
    return [...temps.map(x=>node(n,{op:'let',id:x.id,mutable:false,value:x.value})),...temps.map((x,i)=>node(n,{op:'set_index',object:variable(spec.id),index:i,value:x.kind==='bool'?{op:'conditional',cond:variable(x.id),yes:num(1),no:num(0)}:variable(x.id)})),node(n,{op:'return',value:status(1)})];
  }
  function checkedThrow(n){
    const e=n.expression;
    if(!e||!ts.isNewExpression(e)||!ts.isIdentifier(e.expression)||!['Error','RangeError','TypeError'].includes(e.expression.text)||!builtin(e.expression)||e.typeArguments?.length)fail(n,'throw requires a built-in Error constructor');
    const safe=x=>{
      if(ts.isStringLiteral(x)||ts.isNoSubstitutionTemplateLiteral(x)||ts.isNumericLiteral(x)||x.kind===ts.SyntaxKind.TrueKeyword||x.kind===ts.SyntaxKind.FalseKeyword)return true;
      if(ts.isIdentifier(x)){
        const t=checker.getTypeAtLocation(x);
        return !!(t.flags&(ts.TypeFlags.NumberLike|ts.TypeFlags.BooleanLike|ts.TypeFlags.StringLike));
      }
      if(ts.isTemplateExpression(x))return x.templateSpans.every(span=>safe(span.expression));
      return false;
    };
    if((e.arguments?.length??0)>1||e.arguments?.some(x=>!safe(x)))fail(n,'throw message must be side-effect-free scalar data');
    return node(n,{op:'trap',code:5});
  }
  function stmts(n,loop=null){
    if(ts.isBlock(n))return n.statements.flatMap(x=>stmts(x,loop));
    if(ts.isBreakStatement(n)||ts.isContinueStatement(n)){
      if(!loop||n.label)fail(n,'only unlabeled loop exits supported');
      if(ts.isBreakStatement(n))return [node(n,{op:'break'})];
      return [...(loop.increment?[effect(loop.increment)]:[]),node(n,{op:'continue'})];
    }
    if(ts.isVariableStatement(n))return declarations(n.declarationList);
    if(ts.isExpressionStatement(n))return [effect(n.expression)];
    if(ts.isThrowStatement(n))return [checkedThrow(n)];
    if(ts.isReturnStatement(n)&&activePersistent)return pReturn(n,loop);
    if(ts.isReturnStatement(n)&&activeGraph&&!n.expression)return [node(n,{op:'return',value:num(0)})];
    if(ts.isReturnStatement(n)&&activeOptionalReturn)return [node(n,{op:'return',value:n.expression?optionExpr(n.expression):{op:'opt_none'}})];
    if(ts.isReturnStatement(n)&&n.expression){
      if(aggregateOutput){if(loop)fail(n,'aggregate return inside loop unsupported');return aggregateReturn(n,n.expression);}
      if(loop&&early)return [node(n,{op:'assign',id:early.result,value:expr(n.expression)}),node(n,{op:'assign',id:early.flag,value:{op:'bool',value:true}}),node(n,{op:'break'})];
      return [node(n,{op:'return',value:expr(n.expression)})];
    }
    if(ts.isIfStatement(n)){
      const known=closedTest(n.expression);
      if(known)return known.value?stmts(n.thenStatement,loop):n.elseStatement?stmts(n.elseStatement,loop):[];
    }
    if(ts.isIfStatement(n))return [node(n,{op:'if',cond:condition(n.expression),yes:stmts(n.thenStatement,loop),no:n.elseStatement?stmts(n.elseStatement,loop):[]})];
    if(ts.isWhileStatement(n)){
      const step=iteratorAssignment(n.expression);
      if(step)return [node(n,{op:'while',cond:{op:'bool',value:true},body:[...iteratorStep(n.expression,step),...stmts(n.statement,{increment:null})]}),...afterLoop(n,loop)];
      const c=n.expression;
      if(graphNumeric&&inferJS&&ts.isBinaryExpression(c)&&['<','>','<=','>=','===','!=='].includes(c.operatorToken.getText(sf))&&ts.isPrefixUnaryExpression(c.left)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(c.left.operator)&&ts.isIdentifier(c.left.operand)){
        const condition=arith(c.operatorToken.getText(sf),expr(c.left.operand),expr(c.right));
        return [node(n,{op:'while',cond:{op:'bool',value:true},body:[effect(c.left),node(c,{op:'if',cond:{op:'unary',operator:'!',value:condition},yes:[node(c,{op:'break'})],no:[]}),...stmts(n.statement,{increment:null})]}),...afterLoop(n,loop)];
      }
      return [node(n,{op:'while',cond:condition(n.expression),body:stmts(n.statement,{increment:null})}),...afterLoop(n,loop)];
    }
    if(ts.isForOfStatement(n)){
      const g=gridOuter(n.expression),r=gridRow(n.expression);
      if(g||r){
        const init=n.initializer;if(n.awaitModifier||!ts.isVariableDeclarationList(init)||init.declarations.length!==1||!(init.flags&(ts.NodeFlags.Const|ts.NodeFlags.Let)))fail(n,'nested collection iterator binding');
        const d=init.declarations[0];if(!ts.isIdentifier(d.name)||d.initializer)fail(n,'nested collection iterator binding');
        const i=next++,v=id(d.name),rowId=r?next++:null;
        const rr=r?{id:r.id,ref:variable(rowId)}:null;
        const len=g?{op:'grid_size',id:g.id}:{op:'grid_row_size',...rr};
        const item=g?{op:'grid_row_ref',id:g.id,index:variable(i)}:{op:'grid_row_get',...rr,index:variable(i),fallback:num(0)};
        const iter=[node(d,{op:'let',id:v,mutable:!(init.flags&ts.NodeFlags.Const),value:item}),node(n,{op:'assign',id:i,value:arith('+',variable(i),num(1))}),...stmts(n.statement,{increment:null})];
        const prefix=r?[node(n,{op:'let',id:rowId,mutable:false,value:r.ref})]:[];
        return [node(n,{op:'block',body:[...prefix,node(n,{op:'let',id:i,mutable:true,value:num(0)}),node(n,{op:'while',cond:arith('<',variable(i),len),body:iter}),...afterLoop(n,loop)]})];
      }
      const vec=vectors.get(collectionSymbol(n.expression)),snap=ts.isIdentifier(n.expression)?typedSnapshots.get(resolve(n.expression)):null,init=n.initializer;
      const dense=!vec&&!snap&&graphNumeric&&denseArrays&&arrayType(n.expression);
      if(!vec&&!snap&&!dense||n.awaitModifier||!ts.isVariableDeclarationList(init)||init.declarations.length!==1||!(init.flags&(ts.NodeFlags.Const|ts.NodeFlags.Let)))fail(n,'for-of requires verified dense array and let/const binding');
      const d=init.declarations[0];if(!ts.isIdentifier(d.name)||d.initializer)fail(n,'for-of requires scalar iterator binding');
      const i=next++,v=id(d.name),step=node(n,{op:'assign',id:i,value:arith('+',variable(i),num(1))});
      if(dense){
        // The iterable expression is evaluated once, before iteration.
        // The graph verifier independently checks the actual array layout
        // and index accesses, so external iterables and holes are rejected.
        const a=next++,iter=[node(d,{op:'let',id:v,mutable:!(init.flags&ts.NodeFlags.Const),value:{op:'array_get',object:variable(a),index:variable(i)}}),step,...stmts(n.statement,{increment:null})];
        return [node(n,{op:'block',body:[node(n,{op:'let',id:a,mutable:false,value:expr(n.expression)}),node(n,{op:'let',id:i,mutable:true,value:num(0)}),node(n,{op:'while',cond:arith('<',variable(i),{op:'array_length',object:variable(a)}),body:iter}),...afterLoop(n,loop)]})];
      }
      const iter=[node(d,{op:'let',id:v,mutable:!(init.flags&ts.NodeFlags.Const),value:snap?{op:'record_load',buffer:variable(snap.id),index:variable(i),stride:1,field:0}:{op:'vec_get',id:vec.id,index:variable(i),fallback:num(0)}}),step,...stmts(n.statement,{increment:null})];
      // JS ArrayIterator advances its index before the body, and observes
      // the current length on every next() call, including mutations.
      return [node(n,{op:'block',body:[node(n,{op:'let',id:i,mutable:true,value:num(0)}),node(n,{op:'while',cond:arith('<',variable(i),snap?{op:'get',object:variable(snap.id),field:'length'}:{op:'vec_size',id:vec.id}),body:iter}),...afterLoop(n,loop)]})];
    }
    if(ts.isForStatement(n)){
      const init=n.initializer?(ts.isVariableDeclarationList(n.initializer)?declarations(n.initializer):[effect(n.initializer)]):[];
      const body=stmts(n.statement,{increment:n.incrementor});
      if(n.incrementor)body.push(effect(n.incrementor));
      return [node(n,{op:'block',body:[...init,node(n,{op:'while',cond:n.condition?condition(n.condition):{op:'bool',value:true},body}),...afterLoop(n,loop)]})];
    }
    fail(n,'unsupported statement '+ts.SyntaxKind[n.kind]);
  }
  // Structured return normalization: a block closure is a statically
  // inlined call with a private result and returned flag. The remaining
  // lexical suffix is guarded as a unit; no statement after a return runs.
  function normalizeClosureReturns(xs,ret,at){
    if(xs.length===1&&xs[0].op==='return')return xs;
    const result=next++,done=next++,bool=value=>({op:'bool',value});
    const definitelyReturns=xs=>xs.some(x=>x.op==='return'||x.op==='if'&&definitelyReturns(x.yes)&&definitelyReturns(x.no)||x.op==='block'&&definitelyReturns(x.body));
    if(!definitelyReturns(xs))fail(at,'block closure must return a scalar on every path');
    function seq(xs){
      const out=[];let may=false;
      for(let i=0;i<xs.length;i++){
        const x=xs[i];let m=false;
        if(x.op==='return'){
          out.push(node(at,{op:'assign',id:result,value:x.value}),node(at,{op:'assign',id:done,value:bool(true)}));m=true;
        }else if(x.op==='if'){
          const a=seq(x.yes),b=seq(x.no);out.push({...x,yes:a.body,no:b.body});m=a.may||b.may;
        }else if(x.op==='block'){
          const a=seq(x.body);out.push({...x,body:a.body});m=a.may;
        }else out.push(x);
        if(m){may=true;if(i+1<xs.length)out.push(node(at,{op:'if',cond:{op:'unary',operator:'!',value:variable(done)},yes:seq(xs.slice(i+1)).body,no:[]}));break;}
      }
      return {body:out,may};
    }
    return [node(at,{op:'let',id:result,mutable:true,value:ret==='num'?num(0):bool(false)}),node(at,{op:'let',id:done,mutable:true,value:bool(false)}),...seq(xs).body,node(at,{op:'return',value:variable(result)})];
  }
  // Normalize fresh fixed numeric aggregate returns in internal helpers.
  // Preserve evaluation order; the private scalar lanes cannot alias inputs.
  // A syntactic control-flow proof excludes implicit undefined returns.
  function normalizeAggregateHelper(xs,at){
    if(!graphNumeric)return xs;
    const returns=[];
    function scan(xs){for(const x of xs){if(x.op==='return')returns.push(x);else if(x.op==='if'){scan(x.yes);scan(x.no);}else if(x.op==='block'||x.op==='while')scan(x.body);}}
    scan(xs);
    if(returns.length===1&&returns[0]===xs.at(-1))return xs;
    const scalar=optionalReturn(at)?'opt_num':returnKind(at),width=scalar?1:returns[0]?.value?.items?.length;
    if(!width||width>32||!scalar&&returns.some(x=>x.value.op!=='array'||x.value.items.length!==width))return xs;
    const canBreak=xs=>xs.some(x=>x.op==='break'||x.op==='block'&&canBreak(x.body)||x.op==='if'&&(canBreak(x.yes)||canBreak(x.no)));
    const terminal=xs=>xs.some(x=>x.op==='return'||x.op==='if'&&terminal(x.yes)&&terminal(x.no)||x.op==='block'&&terminal(x.body)||x.op==='while'&&x.cond.op==='bool'&&x.cond.value&&!canBreak(x.body));
    if(!terminal(xs))fail(at,'aggregate helper requires a return or nonterminating path');
    const done=next++,lanes=Array.from({length:width},()=>next++),bool=value=>({op:'bool',value});
    const stop=()=>node(at,{op:'if',cond:variable(done),yes:[node(at,{op:'break'})],no:[]});
    function seq(xs,inLoop){
      const out=[];let may=false;
      for(let i=0;i<xs.length;i++){
        const x=xs[i];let m=false;
        if(x.op==='return'){
          for(let j=0;j<width;j++)out.push(node(at,{op:'assign',id:lanes[j],value:scalar?x.value:x.value.items[j]}));
          out.push(node(at,{op:'assign',id:done,value:bool(true)}));if(inLoop)out.push(node(at,{op:'break'}));m=true;
        }else if(x.op==='if'){
          const a=seq(x.yes,inLoop),b=seq(x.no,inLoop);out.push({...x,yes:a.body,no:b.body});m=a.may||b.may;
        }else if(x.op==='block'){
          const a=seq(x.body,inLoop);out.push({...x,body:a.body});m=a.may;
        }else if(x.op==='while'){
          const a=seq(x.body,true);out.push({...x,body:a.body});m=a.may;
          if(m&&inLoop)out.push(stop());
        }else out.push(x);
        if(m){may=true;if(i+1<xs.length)out.push(node(at,{op:'if',cond:{op:'unary',operator:'!',value:variable(done)},yes:seq(xs.slice(i+1),inLoop).body,no:[]}));break;}
      }
      return {body:out,may};
    }
    return [node(at,{op:'let',id:done,mutable:true,value:bool(false)}),...lanes.map(id=>node(at,{op:'let',id,mutable:true,value:scalar==='bool'?bool(false):scalar==='opt_num'?{op:'opt_none'}:num(0)})),...seq(xs,false).body,node(at,{op:'return',value:scalar?variable(lanes[0]):{op:'array',items:lanes.map(variable)}})];
  }
  // Captures are stack/region-owned scalar cells in the original function.
  // Every read and write of a captured mutable binding is redirected, even
  // in other direct closures. No source-level reference to a cell exists.
  function lowerCaptureCells(f,inline){
    const field=id=>'__axs_capture_'+captureCells.get(id),make=(id,v)=>({op:'object',fields:[{name:field(id),value:v}]}),cell=id=>variable(captureCells.get(id));
    function rewrite(x){
      if(!x||typeof x!=='object')return x;
      if(Array.isArray(x))return x.map(rewrite);
      if((x.op==='update'||x.op==='assign_expr')&&captureCells.has(x.id))throw Error('captured update expression unsupported');
      if(x.op==='var'&&captureCells.has(x.id))return {op:'get',object:cell(x.id),field:field(x.id)};
      if(x.op==='assign'&&captureCells.has(x.id))return {span:x.span,op:'set',object:cell(x.id),field:field(x.id),value:rewrite(x.value)};
      if(x.op==='let'&&captureCells.has(x.id)){
        if(!x.mutable)throw Error('captured mutable binding is immutable');
        return {...x,id:captureCells.get(x.id),mutable:false,value:make(x.id,rewrite(x.value))};
      }
      if(x.op==='declare'&&captureCells.has(x.id))throw Error('captured binding requires an initializer');
      return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,rewrite(v)]));
    }
    const params=inline?f.params:f.params.map(p=>p.id);
    f.body=[...params.filter(id=>captureCells.has(id)).map(id=>({span:'closure parameter cell',op:'let',id:captureCells.get(id),mutable:false,value:make(id,variable(id))})),...rewrite(f.body)];
  }
  const functions=[],inline_functions=[];
  const body=n=>ts.isBlock(n.body)?[...[...hoistedVars.values()].map(v=>node(v.decl,{op:'declare',id:v.id})),...stmts(n.body),...(activeOptionalReturn?[node(n,{op:'return',value:{op:'opt_none'}})]:[])]:aggregateOutput?aggregateReturn(n.body,n.body):[node(n.body,{op:'return',value:activeOptionalReturn?optionExpr(n.body):expr(n.body)})];
  for(const {n,source,functionName,exported,valueABI,persistent,method,closedBindings,closedParamKinds,graphState,graphRet,graphParams,graphAccessor,graphProjection} of activeRows){
    if(!closedBindings&&n.parameters.some(callableParam)&&!graphState){if(entries?.includes(functionName))fail(n,'callable export requires a runtime ABI');continue;}
    closedParams=closedBindings??new Map();
    if(graphState&&graphProjection){
      if(!exported)fail(n,'graph projection must be a public ABI member');
      graphState.methods.push({name:method,exportName:functionName,params:graphParams??[],ret:graphRet,...(graphAccessor?{accessor:true}:{}),projection:graphProjection});
      continue;
    }
    const valueParams=n.parameters.filter(p=>!closedParams.has(resolve(p.name)));
    closedValueKinds=new Map(valueParams.map((p,i)=>[resolve(p.name),closedParamKinds?.[i]??null]).filter(([,k])=>k));
    prepareIterators(n);optionalLocals=prepareOptional(n);activeOptionalReturn=!!optionalReturn(n);
    if(closedBindings){
      // Lexically validate every use, even in a dead branch, before
      // replacing the typeof witness by its statically known result.
      function check(x){
        if(ts.isIdentifier(x)&&closedBindings.has(resolve(x))){
          const q=x.parent;
          if(ts.isCallExpression(q)&&q.expression===x&&!q.questionDotToken&&!q.typeArguments||ts.isBinaryExpression(q)&&closedTest(q)||ts.isTypeOfExpression(q)||ts.isPropertyAccessExpression(q)&&q.expression===x&&q.name.text==='length'&&!q.questionDotToken||ts.isCallExpression(q)&&q.arguments.includes(x)&&ts.isIdentifier(q.expression)&&funcs.has(resolve(q.expression)))return;
          fail(x,'unsupported callback mutation, escape or alias');
        }
        if(ts.isFunctionLike(x))fail(x,'callback specialization cannot capture callable identity');
        ts.forEachChild(x,check);
      }
      check(n.body);
    }
    sf=source;activeGraph=graphState??null;activePersistent=null;persistentLocals=new Map();persistentLogical=null;identityComparisons=new WeakMap();typedSnapshots=new Map();numericRests=new Map();tupleBindings=new Map();nullableRecords=new Map();nullableReads=new WeakSet();aggregateOutput=null;recordBindings=new Map();recordArrays=new Map();recordViews=new Map();closures=new Map();
    hoistedVars=prepareVar(n);maps=prepareMaps(n);narrow=prepareNarrow(n);views=prepareViews(n);unions=prepareUnions(n);vectors=prepareVectors(n);const nested=prepareGrids(n);grids=nested.outer;gridAliases=nested.aliases;gridTransfers=nested.transfers;if(grids.size)stableGridUsed=true;const local=prepareClosures(n);closures=local.local;
    if(local.rows.length&&(persistent||graphState))fail(n,'local closures in persistent methods unsupported');
    for(const row of local.rows){
      const params=[...row.arrow.parameters.map(p=>({id:id(p.name),kind:paramKind(p)})),...row.captures.map(c=>({...c,id:captureCells.get(c.id)??c.id}))];
      const b=row.expression?[node(row.expression,{op:'return',value:expr(row.expression)})]:stmts(row.arrow.body);
      if(row.captures.some(c=>captureCells.has(c.id))){
        inline_functions.push({name:row.name,params:params.map(p=>p.id),body:normalizeClosureReturns(b,row.ret,row.arrow)});
      }else functions.push({name:row.name,exported:false,params,ret:row.ret,body:b});
    }
    if(graphState){
      if(graphParams?.some(p=>!['num','bool'].includes(p.kind)))fail(n,'callback graph method requires a verified projection ABI');
      const params=n.parameters.map(p=>({id:id(p.name),kind:paramKind(p)}));
      const b=body(n);if(graphRet==='void')b.push(node(n,{op:'return',value:num(0)}));
      functions.push({name:functionName,exported,params,ret:graphRet==='void'?'num':graphRet,stateBindings:graphState.fields.map(f=>({id:f.id,slot:f.slot})),body:b});
      if(exported)graphState.methods.push({name:method,exportName:functionName,params:params.map(p=>({kind:p.kind})),ret:graphRet,...(graphAccessor?{accessor:true}:{})});
      activeGraph=null;continue;
    }
    let ret=returnKind(n);
    const output=valueABI&&!persistent&&!ret?outputLayout(n):null;
    if(output){if(loopReturn(n.body))fail(n,'aggregate return from loop unsupported');ret=output.kind==='numeric_array'?'num':'bool';}
    if(closedBindings){
      const actual=n.parameters.filter(p=>!closedBindings.has(resolve(p.name)));
      const params=actual.map(p=>{if(p.initializer&&!internalDefault(p)||p.questionToken&&!optionalParam(p)||p.dotDotDotToken)fail(p,'closed specialization requires fixed value parameters');return id(p.name);});
      if(!ret&&!activeOptionalReturn)fail(n,'closed specialization currently requires scalar or optional numeric result');
      const kinds=closedParamKinds??actual.map(p=>optionalParam(p)?'opt_num':['num','bool'].includes(paramKind(p))?paramKind(p):null);
      const raw=body(n),scalarClosed=ret&&kinds.every(k=>k==='num'||k==='bool');
      if(scalarClosed)functions.push({name:functionName,exported:false,params:params.map((id,i)=>({id,kind:kinds[i]})),ret,body:raw});
      else inline_functions.push({name:functionName,params,...(graphNumeric?{paramKinds:kinds}:{}),body:normalizeAggregateHelper(raw,n)});
      continue;
    }
    if(!persistent&&!exported&&(!ret||activeOptionalReturn||n.parameters.some(p=>optionalParam(p)||!scalarParam(p)))){
      const params=n.parameters.map(p=>{if(!ts.isIdentifier(p.name)||p.initializer&&!internalDefault(p)||p.questionToken&&!optionalParam(p)||p.dotDotDotToken)fail(p,'unsupported inline parameter');return id(p.name);});
      inline_functions.push({name:functionName,params,...(graphNumeric?{paramKinds:n.parameters.filter(p=>!closedBindings?.has(resolve(p.name))).map(p=>optionalParam(p)?'opt_num':['num','bool'].includes(paramKind(p))?paramKind(p):null)}:{}),body:normalizeAggregateHelper(body(n),n)});continue;
    }
    const logical=[];
    if(persistent){pSetup(n,persistent,method);persistentLogical=logical;}
    const params=n.parameters.flatMap((p,paramIndex)=>{
      if(!ts.isIdentifier(p.name)||p.initializer&&!activePersistent&&(exported||!internalDefault(p))||p.questionToken)fail(p,'unsupported parameter');
      if(p.dotDotDotToken){
        if(activePersistent||graphNumeric||!valueABI||paramIndex!==n.parameters.length-1||p.initializer)fail(p,'numeric rest parameter requires CIR value ABI and final position');
        const t=checker.getTypeAtLocation(p.name);
        if(!checker.isArrayType(t))fail(p,'rest parameter must be a numeric array');
        const e=checker.getTypeArguments(t)[0];
        if(!e||(e.flags&ts.TypeFlags.NumberLike)===0)fail(p,'rest parameter must contain only numbers');
        const binding=id(p.name);numericRests.set(resolve(p.name),{id:binding});logical.push({kind:'rest_num'});return [{id:binding,kind:'buffer'}];
      }
      if(scalarParam(p)){
        const k=paramKind(p);let defaultValue;if(p.initializer){const v=activePersistent?literal(p.initializer):internalDefault(p);if(!v||v.op!==k||k==='buffer')fail(p,'persistent default requires scalar literal');defaultValue=v.op==='bool'?v.value:Buffer.from(v.bits,'hex').readDoubleBE();}logical.push({kind:k,...(p.initializer?{default:defaultValue}:{})});return [{id:id(p.name),kind:k}];
      }
      if(!valueABI||!p.type)fail(p,'object boundary requires explicit @axsValue scalar-record ABI');
      const snap=snapshotType(p);
      if(snap){if(activePersistent||graphNumeric)fail(p,'typed snapshots require CIR value ABI');checkSnapshot(p,n);const binding=id(p.name);typedSnapshots.set(resolve(p.name),{id:binding});const direct=byteBuffers&&snap==='Uint8Array';logical.push({kind:'typed_snapshot',type:snap,...(direct?{borrowBytes:true}:{})});return [{id:binding,kind:direct?'byte_buffer':'buffer'}];}
      let t=checker.getTypeAtLocation(p.name),nullable=false;
      if(t.isUnion()){
        const rest=t.types.filter(x=>!(x.flags&ts.TypeFlags.Null));
        if(rest.length===1&&rest.length!==t.types.length){nullable=true;t=rest[0];}
      }
      const tuple=tupleLayout(t);
      if(tuple){if(nullable)fail(p,'nullable tuple snapshot unsupported');const fields=tuple.map(f=>({...f,id:next++}));tupleBindings.set(resolve(p.name),fields);logical.push({kind:'tuple',fields:tuple});return fields.map(({id,kind})=>({id,kind}));}
      const isArray=checker.isArrayType(t);
      if(isArray){if(nullable)fail(p,'nullable array snapshot unsupported');t=checker.getTypeArguments(t)[0];if(!t)fail(p,'unknown record array element type');}
      const props=checker.getPropertiesOfType(t);
      if(!(t.flags&ts.TypeFlags.Object)||checker.getSignaturesOfType(t,ts.SignatureKind.Call).length||checker.getIndexInfosOfType(t).length||!props.length)fail(p,'value ABI requires a fixed scalar record');
      const scalarField=f=>{
        const key=f.getName(),ft=checker.getTypeOfSymbolAtLocation(f,p);
        const k=ft.flags===ts.TypeFlags.Number?'num':(ft.flags&ts.TypeFlags.BooleanLike)||ft.isUnion()&&ft.types.every(x=>x.flags&ts.TypeFlags.BooleanLike)?'bool':null;
        return !k||isArray&&k!=='num'||f.flags&ts.SymbolFlags.Optional||!/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(key)||key==='__proto__'?null:k;
      };
      const projected=props.length>32||props.some(f=>!scalarField(f));
      if(projected&&(isArray||nullable||activePersistent||graphNumeric))fail(p,'value ABI fields must be required number or boolean data');
      const selected=projected?projectedFields(p,n,props,scalarField):props;
      const fields=new Map();
      for(const f of selected)fields.set(f.getName(),{id:next++,kind:scalarField(f)});
      if(isArray){
        const layout=[...fields].map(([name,v])=>({name,kind:v.kind}));
        const array={id:id(p.name),fields:layout};
        recordArrays.set(resolve(p.name),array);logical.push({kind:'record_array',fields:layout});
        return [{id:array.id,kind:'buffer'}];
      }
      const sym=resolve(p.name);recordBindings.set(sym,fields);
      const layout=[...fields].map(([name,v])=>({name,kind:v.kind}));
      if(nullable){const present=next++;nullableRecords.set(sym,present);logical.push({kind:'nullable_record',fields:layout});return [{id:present,kind:'bool'},...fields.values()];}
      logical.push({kind:'record',fields:layout,...(projected?{projected:true}:{})});
      return [...fields.values()];
    });
    if(activePersistent){
      if(params.some(p=>p.kind==='buffer')||logical.some(p=>!['num','bool','record'].includes(p.kind)))fail(n,'persistent methods accept scalar or flat record snapshots only');
      const s=activePersistent;const nativeParams=[{id:s.header,kind:'buffer'},...s.data.map(id=>({id,kind:'buffer'})),...params,...(s.kind==='records'?[{id:s.output,kind:'buffer'}]:[])];
      const b=body(n);if(s.kind==='void')b.push(node(n,{op:'return',value:num(1)}));
      functions.push({name:functionName,exported,params:nativeParams,ret:s.internal&&s.kind==='bool'?'bool':'num',body:[...(s.internal?[]:pGuards(n,s)),...b]});
      if(exported)persistent.methods.push({name:method,exportName:functionName,params:logical,kind:s.kind,appendBound:s.appendBound,appendBounds:s.appendBounds,...(s.kind==='records'?{resultVector:s.resultVector}:{})});activePersistent=null;continue;
    }
    if(nullableRecords.size)checkNullable(n);
    const identityPairs=valueABI?snapshotIdentities(n,logical,params):[];
    if(output){
      if(output.kind==='numeric_array'&&params.some(p=>p.kind==='buffer'))fail(n,'dynamic result retry requires scalar or flat snapshot inputs only');
      const aliasSymbols=new Map();
      if(output.kind!=='numeric_array'){
        function aliases(x){
          if(ts.isReturnStatement(x)&&x.expression)inspect(x.expression);
          else ts.forEachChild(x,aliases);
        }
        function inspect(x){
          while(ts.isParenthesizedExpression(x)||ts.isAsExpression(x)||ts.isSatisfiesExpression(x))x=x.expression;
          if(ts.isConditionalExpression(x)){inspect(x.whenTrue);inspect(x.whenFalse);return;}
          if(!ts.isIdentifier(x))return;
          const sym=resolve(x),i=n.parameters.findIndex(p=>ts.isIdentifier(p.name)&&resolve(p.name)===sym),l=logical[i];
          if(l&&(l.kind==='record'||l.kind==='tuple')){
            if(l.kind!==output.kind||JSON.stringify(l.fields)!==JSON.stringify(output.fields))fail(x,'aliased aggregate return requires matching snapshot layout');
            aliasSymbols.set(sym,i);
          }
        }
        if(ts.isBlock(n.body))aliases(n.body);else inspect(n.body);
        if(aliasSymbols.size){output.aliases=[...aliasSymbols.values()];ret='num';}
      }
      aggregateOutput={...output,id:next++,aliasSymbols,logical,paramSymbols:new Map(n.parameters.map((p,i)=>[resolve(p.name),i])),...(output.kind==='numeric_array'?{vector:resultVector(n)}:{})};params.push({id:aggregateOutput.id,kind:'buffer'});
    }
    if(valueABI)valueAbi.push({name:functionName,params:logical,ret,...(identityPairs.length?{identityPairs}:{}),...(output?{output}:{})});
    if(!ret||activeOptionalReturn||n.parameters.some(optionalParam))fail(n,'exported functions require number or boolean return and supported boundary parameters');
    if(output?.kind==='numeric_array'){
      functions.push({name:functionName,exported,params,ret,body:body(n)});aggregateOutput=null;
    }else if(output){
      const guard=node(n,{op:'if',cond:arith('!==',{op:'get',object:variable(aggregateOutput.id),field:'length'},num(output.fields.length)),yes:[node(n,{op:'return',value:output.aliases?.length?num(0):{op:'bool',value:false}})],no:[]});
      functions.push({name:functionName,exported,params,ret,body:[guard,...body(n)]});aggregateOutput=null;
    }else if(loopReturn(n.body)&&(ret==='num'||ret==='bool')){
      early={flag:next++,result:next++};
      const prefix=[node(n,{op:'let',id:early.flag,mutable:true,value:{op:'bool',value:false}}),node(n,{op:'let',id:early.result,mutable:true,value:ret==='num'?num(0):{op:'bool',value:false}})];
      try{functions.push({name:functionName,exported,params,ret,body:[...prefix,...body(n)]});}finally{early=null;}
    }else functions.push({name:functionName,exported,params,ret,body:body(n)});
  }
  // The Graph verifier sees plain reference helpers and their complete
  // record fields. Constructor arguments are evaluated once before allocation.
  for(const c of classes.values()){
    optionalLocals=new Set();activeOptionalReturn=false;closedParams=new Map();iteratorBindings=new Map();iteratorValueSymbols=new Set();sf=c.source;
    inline_functions.push({name:c.name+'_new',params:(c.ctor?.parameters??[]).map(p=>id(p.name)),body:[{span:span(c.ctor??c.symbol.valueDeclaration),op:'return',value:{op:'object',fields:c.fields.map(f=>({name:f.name,value:structuredClone(f.value)}))}}]});
    for(const m of c.methods){
      thisId=m.receiver;activeClass=c;grids=new Map();gridAliases=new Map();gridTransfers=new Map();recordBindings=new Map();recordArrays=new Map();recordViews=new Map();maps=new Map();closures=new Map();narrow=new Map();views=new Map();unions=new Map();vectors=new Map();hoistedVars=prepareVar(m.n);prepareIterators(m.n);optionalLocals=prepareOptional(m.n);activeOptionalReturn=!!optionalReturn(m.n);
      // No closure captures of this; no early/void returns; method calls
      // are restricted to exact receivers. A void body gets an unobservable
      // scalar result only for a statement call.
      const ret=returnKind(m.n),sig=checker.getSignatureFromDeclaration(m.n),isVoid=!!(checker.getReturnTypeOfSignature(sig).flags&ts.TypeFlags.Void);
      if(!ret&&!isVoid&&!m.selfReturn)fail(m.n,'native method return must be scalar, void, or verified this');
      if(isVoid){function check(x){if(ts.isReturnStatement(x))fail(x,'void method early return unsupported');ts.forEachChild(x,check);}check(m.n.body);}
      let b=body(m.n);if(isVoid)b.push(node(m.n,{op:'return',value:num(0)}));
      inline_functions.push({name:m.name,params:[m.receiver,...m.n.parameters.map(p=>id(p.name))],body:b});
      thisId=null;activeClass=null;
    }
  }
  functions.push(...vectorCallbacks);
  if(captureCells.size){for(const f of functions)lowerCaptureCells(f,false);for(const f of inline_functions)lowerCaptureCells(f,true);}
  const sources=modules.map(src=>({path:path.relative(process.cwd(),src.fileName),sha256:createHash('sha256').update(inferredJS?.originals.get(host.getCanonicalFileName(src.fileName))??src.text).digest('hex')}));
  const nativeClassABI=[...classes.values()].map(c=>({id:c.name,constructor:c.name+'_new',fields:c.fields.map(f=>({name:f.name,kind:f.value.op==='typed_array'?'typed_array':'scalar',...(f.value.op==='typed_array'?{length:f.value.length??f.value.items.length}:{})})),methods:c.methods.map(m=>({helper:m.name,receiver:m.receiver,return:m.selfReturn?'self':returnKind(m.n)??'void'}))}));
  return {version:1,functions,inline_functions,...(nativeClassABI.length?{native_classes:nativeClassABI}:{}),...(optionalRecords||denseArrays||stableGridUsed?{features:{...(optionalRecords?{optionalRecords:true}:{}),...(denseArrays?{denseArrays:true}:{}),...(stableGridUsed?{stableGrid:true}:{})}}:{}),dependencies:{sources,imports,selected:entries||null,valueEntries,...(project?{project:{root:path.relative(process.cwd(),project.root),config:project.config?path.relative(process.cwd(),project.config):null,initializationOrder:initOrder.map(x=>path.relative(process.cwd(),x.fileName)),discardedStaticValues:staticValues.size-constants.size,deferredClasses:deferredClasses.size}}:{}),...(inferredJS?{jsInference:{rounds:inferredJS.rounds,excludedImplicitAny,excludedDeadBooleanArithmetic,verifiedNumericCoercions:inferredJS.numericCoercions??[],scalarFolds:inferredJS.folds??[],annotations:inferredJS.annotations.map(a=>({...a,file:path.relative(process.cwd(),a.file)}))}}:{})},value_abi:valueAbi,...(graphSpec?{state_abi:{className:graphSpec.className,fields:graphSpec.fields.map(({name,kind,initial})=>({name,kind,initial})),...(graphSpec.callbacks.length?{callbacks:graphSpec.callbacks.map(({name,index,param,fields})=>({name,index,param,fields}))}:{}),methods:graphSpec.methods,...(graphSpec.ctor?{ctor:graphSpec.ctor}:{})}}:{}),...(persistentSpec?{persistent_abi:persistentSpec}:{})};
}
