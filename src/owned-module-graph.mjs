import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {lowerOwnedHIR,verifyOwnedHIR} from './owned-hir.mjs';
import {compileGraphState} from './graph-state.mjs';
import {validateGraphState,graphResetSlots} from './graph-state-schema.mjs';
import {createHash} from 'node:crypto';

// Closed, statically constructed child owners. Every child has exactly one
// readonly field owner, and may only be reached through a direct method call.
// A shared root region preserves internal aggregate identity across those calls.
const fail=m=>{throw Error('AXS-OWNED-MODULE '+m);};
const flag=(n,k)=>n.modifiers?.some(m=>m.kind===k);
const parse=file=>ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.ESNext,true,ts.ScriptKind.TS);
const builtins=new Set(['Array','Map','Set','Uint32Array']);
function resolveClass(sf,name){
 const local=sf.statements.filter(s=>ts.isClassDeclaration(s)&&s.name?.text===name);
 if(local.length===1)return {file:sf.fileName,name};
 const matches=[];
 for(const i of sf.statements){
  if(!ts.isImportDeclaration(i)||!ts.isStringLiteral(i.moduleSpecifier)||i.importClause?.isTypeOnly)continue;
  const b=i.importClause?.namedBindings;
  if(!b||!ts.isNamedImports(b))continue;
  for(const spec of b.elements)if(!spec.isTypeOnly&&spec.name.text===name){
   const rel=i.moduleSpecifier.text;if(!rel.startsWith('.'))fail('nonlocal child class import '+name);
   const base=path.resolve(path.dirname(sf.fileName),rel);
   const candidates=[base,base+'.ts',base.replace(/\.js$/,'.ts'),path.join(base,'index.ts')];
   const target=candidates.find(f=>f.endsWith('.ts')&&fs.existsSync(f)&&fs.statSync(f).isFile());
   if(!target)fail('unresolved child class '+name);
   matches.push({file:target,name:spec.propertyName?.text??name,imported:true});
  }
 }
 if(matches.length!==1)fail('ambiguous or unresolved child class '+name);
 return matches[0];
}
// A constructor closure in this boundary is an immutable read recipe, not
// a retained JS callback or an arbitrary expression. The recipe reads from
// the root on every invocation, so replacement of the source array is visible.
export function readRecipe(arrow,sf){
 if(!ts.isArrowFunction(arrow)||arrow.modifiers?.length||arrow.parameters.length!==1||!ts.isIdentifier(arrow.parameters[0].name)||arrow.parameters[0].initializer||arrow.parameters[0].dotDotDotToken||ts.isBlock(arrow.body))fail('graph child callback must be a closed read path');
 const param=arrow.parameters[0].name.text,steps=[];
 function walk(n){
  if(ts.isNonNullExpression(n)||ts.isParenthesizedExpression(n)){walk(n.expression);return;}
  if(n.kind===ts.SyntaxKind.ThisKeyword)return;
  if(ts.isPropertyAccessExpression(n)&&!ts.isPropertyAccessChain(n)){walk(n.expression);steps.push({kind:'field',name:n.name.text});return;}
  if(ts.isElementAccessExpression(n)&&!ts.isElementAccessChain(n)&&ts.isIdentifier(n.argumentExpression)&&n.argumentExpression.text===param){walk(n.expression);steps.push({kind:'index'});return;}
  fail('graph child callback may only read receiver fields and index by its parameter');
 }
 walk(arrow.body);
 if(steps.length<2||steps[0].kind!=='field'||steps[1].kind!=='index'||steps.filter(s=>s.kind==='index').length!==1)fail('graph child callback path shape');
 return steps;
}
function graphUnit(target,methods,id,args,sf,parentClass,root){
 if(!root)fail('constructor callback child requires stable root receiver');
 let dir=path.dirname(target.file),projectConfig;
 while(true){const t=path.join(dir,'tsconfig.json');if(fs.existsSync(t)){projectConfig=t;break;}const next=path.dirname(dir);if(next===dir)break;dir=next;}
 let projectRoot=projectConfig?path.dirname(projectConfig):path.dirname(target.file);
 for(let d=projectRoot;;d=path.dirname(d)){if(fs.existsSync(path.join(d,'.git'))){projectRoot=d;break;}if(path.dirname(d)===d)break;}
 const targetClass=parse(target.file).statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===target.name);
 if(!targetClass||target.imported&&!flag(targetClass,ts.SyntaxKind.ExportKeyword))fail('graph child declaration not exported');
 const publicMethods=targetClass.members.filter(m=>(ts.isMethodDeclaration(m)||ts.isGetAccessorDeclaration(m))&&ts.isIdentifier(m.name)&&!flag(m,ts.SyntaxKind.PrivateKeyword)&&!flag(m,ts.SyntaxKind.ProtectedKeyword)&&!flag(m,ts.SyntaxKind.StaticKeyword)).map(m=>m.name.text);
 if(methods.some(m=>!publicMethods.includes(m)))fail('graph child method not public');
 const result=compileGraphState(target.file,{className:target.name,methods:publicMethods,projectRoot,projectConfig});
 const state=validateGraphState(result.hir);
 if(!state||!state.ctor||state.callbacks.length!==1||state.ctor.params.filter(p=>p.kind==='callback').length!==1||args.length>state.ctor.params.length)fail('unsupported graph constructor schema');
 const ctor=state.ctor.params.map((p,i)=>{
  const a=args[i];
  if(p.kind==='callback'){
   if(!a)fail('missing graph constructor callback');
   const steps=readRecipe(a,sf);
   const field=parentClass.members.find(m=>ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name)&&m.name.text===steps[0].name);
   if(!field||!field.initializer||!ts.isArrayLiteralExpression(field.initializer))fail('graph callback source must be a root array field');
   return {kind:'callback',steps,fields:p.fields};
  }
  if(a){
   if(p.kind==='num'&&ts.isNumericLiteral(a))return {kind:'num',value:Number(a.text)};
   if(p.kind==='bool'&&[ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(a.kind))return {kind:'bool',value:a.kind===ts.SyntaxKind.TrueKeyword};
   fail('graph constructor scalar literal required');
  }
  if(!Object.hasOwn(p,'default'))fail('missing graph constructor scalar');
  return {kind:p.kind,bits:p.default};
 });
 const source=fs.readFileSync(target.file,'utf8'),sourceSha256=createHash('sha256').update(source).digest('hex');
 const methodsInfo=state.methods.filter(m=>methods.includes(m.name)).map(m=>{const resetSlots=graphResetSlots(result.hir,m);return {name:m.name,arity:m.params.length,min:m.params.length,reset:resetSlots!==null,resetSlots,accessor:!!m.accessor,projection:m.projection?.kind??null};});

 return {id,graph:true,result,state,ctor,source:target.file,sourceSha256,className:target.name,methods:methodsInfo};
}
export function lowerOwnedModuleGraph(file,{className,methods}){
 const units=[],stack=new Set();
 function visit(file,name,selected,imported=false,root=false){
  file=fs.realpathSync(file);const key=file+'#'+name;
  if(stack.has(key))fail('recursive child ownership');
  stack.add(key);
  const sf=parse(file),cls=sf.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===name);
  if(!cls||imported&&!flag(cls,ts.SyntaxKind.ExportKeyword))fail('class definition not exported '+name);
  const links=new Map(),uses=[];
  for(const member of cls.members){
   if(!ts.isPropertyDeclaration(member)||!ts.isIdentifier(member.name)||!member.initializer||!ts.isNewExpression(member.initializer)||!ts.isIdentifier(member.initializer.expression))continue;
   const init=member.initializer,ctor=init.expression.text;
   if(builtins.has(ctor))continue;
   if(!flag(member,ts.SyntaxKind.ReadonlyKeyword))fail('child requires readonly construction');
   const target=resolveClass(sf,ctor);
   links.set(member.name.text,{field:member.name.text,target,site:init.getStart(sf),args:init.arguments??[],methods:new Set()});
  }
  function scan(n){
   if(ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword&&links.has(n.name.text)){
    const p=n.parent,c=p?.parent,link=links.get(n.name.text);
    if(!p||!ts.isPropertyAccessExpression(p)||p.expression!==n||ts.isPropertyAccessChain(p))fail('child owner may not escape its field: '+n.name.text);
    const call=c&&ts.isCallExpression(c)&&c.expression===p&&!ts.isCallChain(c);
    if(!call&&!link.args.length)fail('child owner may not escape its field: '+n.name.text);
    link.methods.add(p.name.text);uses.push({site:(call?c:p).getStart(sf),field:link.field,method:p.name.text,argc:call?c.arguments.length:0,accessor:!call});
   }
   ts.forEachChild(n,scan);
  }
  for(const member of cls.members)scan(member);
  for(const link of links.values()){
   if(!link.methods.size)fail('unused child owner unsupported');
   if(link.args.length){link.unit=graphUnit(link.target,[...link.methods],units.length+1,link.args,sf,cls,root);units.push(link.unit);continue;}
   link.unit=visit(link.target.file,link.target.name,[...link.methods],link.target.imported);
   for(const m of link.unit.lowered.sf.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===link.target.name).members){
    if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&link.methods.has(m.name.text)&&flag(m,ts.SyntaxKind.PrivateKeyword))fail('private child method');
   }
  }
  const children=[...links.values()].map(l=>l.unit.graph?{field:l.field,site:l.site,unit:l.unit.id,className:l.unit.className,sourceSha256:l.unit.sourceSha256,methods:l.unit.methods,graph:true,ctor:l.unit.ctor}:({field:l.field,site:l.site,unit:l.unit.id,className:l.unit.lowered.hir.className,sourceSha256:l.unit.lowered.hir.sourceSha256,methods:l.unit.lowered.hir.functions.filter(f=>l.methods.has(f.name)).map(f=>({name:f.name,arity:f.params.length,min:f.params.reduce((n,p,i)=>p.optional?n:i+1,0),reset:l.unit.proof.resetMethods.has(f.name)}))}));
  // A projection is only admitted at a synchronous lexical consumption site.
  const byField=new Map(children.map(c=>[c.field,c]));
  const bySite=new Map(uses.map(u=>[u.site,u]));
  function verifyConsumption(n){
   if(ts.isCallExpression(n)){
    const u=bySite.get(n.getStart(sf)),m=byField.get(u?.field)?.methods.find(m=>m.name===u.method);
    if(m?.projection==='grid_iterator'){
     if(!ts.isForOfStatement(n.parent)||n.parent.expression!==n||n.parent.awaitModifier)fail('graph iterator must be consumed by lexical for-of');
     u.consume='for_of';
    }
    if(m?.projection==='grid_for_each'){
     const a=n.arguments[0];
     if(n.arguments.length!==1||!a||!ts.isArrowFunction(a)||a.modifiers?.length||a.parameters.length!==1||!ts.isIdentifier(a.parameters[0].name)||a.parameters[0].initializer||a.parameters[0].dotDotDotToken)fail('graph visitor requires synchronous lexical arrow');
     u.consume='visitor';
    }
   }
   ts.forEachChild(n,verifyConsumption);
  }
  verifyConsumption(cls);
  const lowered=lowerOwnedHIR(file,{className:name,methods:selected,children,childUses:uses});
  const proof=verifyOwnedHIR(lowered.hir);
  const unit={id:units.length+1,lowered,proof,links};
  units.push(unit);stack.delete(key);return unit;
 }
 const root=visit(file,className,methods,false,true);
 // Verify module binding, selected callable signature, and reset proof against
 // independently verified child HIR rather than trusting the parent's labels.
 const graph=new Map(units.map(u=>[u.id,u]));
 for(const u of units.filter(u=>!u.graph))for(const c of u.lowered.hir.children){
  const child=graph.get(c.unit);
  if(c.graph){if(!child?.graph||child.id>=u.id||child.className!==c.className||child.sourceSha256!==c.sourceSha256||JSON.stringify(child.methods)!==JSON.stringify(c.methods)||JSON.stringify(child.ctor)!==JSON.stringify(c.ctor))fail('invalid graph child binding');continue;}
  if(!child||child.id>=u.id||child.lowered.hir.className!==c.className||child.lowered.hir.sourceSha256!==c.sourceSha256)fail('invalid linked owner identity');
  for(const m of c.methods){
   const f=child.lowered.hir.functions.find(f=>f.name===m.name);
   if(!f||!child.lowered.hir.publicMethods.includes(m.name)||f.params.length!==m.arity||f.params.reduce((n,p,i)=>p.optional?n:i+1,0)!==m.min||child.proof.resetMethods.has(m.name)!==m.reset)fail('invalid child method proof');
  }
 }
 return {root,units};
}
