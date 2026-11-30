// Opt-in closed-world candidate inference for unannotated JS functions.
// Never suppress diagnostics. Rebuild a strict checkJs program with virtual
// JSDoc annotations derived from typed direct call arguments. The ordinary
// frontend and independent backend verifier still determine admissibility.
// No changes to upstream files, external ABI inference or type assertions.
export function inferCheckedJS(ts,file,options,host,initial){
 const originals=new Map(),inferred=new Map(),key=p=>host.getCanonicalFileName(p);
 const entry=key(file),format=(checker,t,depth=0)=>{
  if(!t||depth>4)return null;
  if(t.flags&ts.TypeFlags.NumberLike)return 'number';
  if(t.flags&ts.TypeFlags.BooleanLike||t.isUnion()&&t.types.every(x=>x.flags&ts.TypeFlags.BooleanLike))return 'boolean';
  if(checker.isArrayType(t)){const v=format(checker,checker.getTypeArguments(t)[0],depth+1);return v?v+'[]':null;}
  return null;
 };
 const originalGet=host.getSourceFile.bind(host);
 let program=initial,rounds=0;
 // Resolve declarations by original filename and ordinal of a plain
 // function in its source. Added comments do not change AST ordinals.
 while(rounds<12){
  const checker=program.getTypeChecker(),functions=new Map(),byDecl=new Map();
  for(const source of program.getSourceFiles()){
   const k=key(source.fileName);
   if(source.isDeclarationFile||k===entry||!/(?:\.js|\.mjs|\.cjs)$/.test(source.fileName)||program.isSourceFileDefaultLibrary(source))continue;
   if(!originals.has(k))originals.set(k,source.text);
   let ordinal=0;
   for(const n of source.statements){
    if(!ts.isFunctionDeclaration(n))continue;
    const id=k+':'+ordinal++;
    if(!n.body||n.typeParameters||n.asteriskToken||n.modifiers?.some(m=>![ts.SyntaxKind.ExportKeyword,ts.SyntaxKind.DefaultKeyword].includes(m.kind))||n.parameters.some(p=>!ts.isIdentifier(p.name)||p.initializer||p.questionToken||p.dotDotDotToken))continue;
    if(!inferred.has(id)&&ts.getJSDocTags(n).length)continue;
    const row={id,k,n,params:n.parameters.map(p=>({name:p.name.text,kind:format(checker,checker.getTypeAtLocation(p.name)),observed:new Set()}))};
    functions.set(id,row);byDecl.set(n,row);
   }
  }
  function scan(n){
   if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&!n.questionDotToken&&!n.typeArguments&&!n.arguments.some(ts.isSpreadElement)){
    const row=byDecl.get(checker.getResolvedSignature(n)?.declaration);
    if(row&&row.params.length===n.arguments.length)for(const [i,a] of n.arguments.entries()){
     const t=format(checker,checker.getTypeAtLocation(a));if(t)row.params[i].observed.add(t);
    }
   }
   ts.forEachChild(n,scan);
  }
  for(const source of program.getSourceFiles())if(!source.isDeclarationFile&&!program.isSourceFileDefaultLibrary(source))scan(source);
  let changed=false;
  for(const row of functions.values()){
   if(inferred.has(row.id)||!row.params.length||row.params.every(p=>p.kind)||row.params.some(p=>p.observed.size!==1||p.kind&&p.kind!==[...p.observed][0]))continue;
   inferred.set(row.id,{file:row.k,params:row.params.map(p=>({name:p.name,type:[...p.observed][0]}))});changed=true;
  }
  if(!changed)break;
  rounds++;
  const virtual=new Map();
  for(const [k,source] of originals){
   const parsed=ts.createSourceFile(k,source,options.target,true,ts.ScriptKind.JS),patches=[];let ordinal=0;
   for(const n of parsed.statements)if(ts.isFunctionDeclaration(n)){
    const row=inferred.get(k+':'+ordinal++);if(row)patches.push({at:n.getStart(parsed),text:'\n/** '+row.params.map(p=>'@param {'+p.type+'} '+p.name).join(' ')+' */\n'});
   }
   let text=source;for(const p of patches.reverse())text=text.slice(0,p.at)+p.text+text.slice(p.at);
   if(patches.length)virtual.set(k,text);
  }
  host.getSourceFile=(name,language,onError,createNew)=>{
   const content=virtual.get(key(name));return content===undefined?originalGet(name,language,onError,createNew):ts.createSourceFile(name,content,language,true,ts.ScriptKind.JS);
  };
  program=ts.createProgram([file],options,host);
 }
 return {program,originals,rounds,annotations:[...inferred.values()]};
}
