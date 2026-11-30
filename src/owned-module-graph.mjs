import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {lowerOwnedHIR,verifyOwnedHIR} from './owned-hir.mjs';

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
export function lowerOwnedModuleGraph(file,{className,methods}){
 const units=[],stack=new Set();
 function visit(file,name,selected,imported=false){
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
   if(init.arguments?.length||!flag(member,ts.SyntaxKind.ReadonlyKeyword))fail('child requires readonly zero-argument construction');
   const target=resolveClass(sf,ctor);
   links.set(member.name.text,{field:member.name.text,target,site:init.getStart(sf),methods:new Set()});
  }
  function scan(n){
   if(ts.isPropertyAccessExpression(n)&&n.expression.kind===ts.SyntaxKind.ThisKeyword&&links.has(n.name.text)){
    const p=n.parent,c=p?.parent,link=links.get(n.name.text);
    if(!p||!ts.isPropertyAccessExpression(p)||p.expression!==n||!c||!ts.isCallExpression(c)||c.expression!==p||ts.isCallChain(c)||ts.isPropertyAccessChain(p))fail('child owner may not escape its field: '+n.name.text);
    link.methods.add(p.name.text);uses.push({site:c.getStart(sf),field:link.field,method:p.name.text,argc:c.arguments.length});
   }
   ts.forEachChild(n,scan);
  }
  for(const member of cls.members)scan(member);
  for(const link of links.values()){
   if(!link.methods.size)fail('unused child owner unsupported');
   link.unit=visit(link.target.file,link.target.name,[...link.methods],link.target.imported);
   for(const m of link.unit.lowered.sf.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text===link.target.name).members){
    if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&link.methods.has(m.name.text)&&flag(m,ts.SyntaxKind.PrivateKeyword))fail('private child method');
   }
  }
  const children=[...links.values()].map(l=>({field:l.field,site:l.site,unit:l.unit.id,className:l.unit.lowered.hir.className,sourceSha256:l.unit.lowered.hir.sourceSha256,methods:l.unit.lowered.hir.functions.filter(f=>l.methods.has(f.name)).map(f=>({name:f.name,arity:f.params.length,min:f.params.reduce((n,p,i)=>p.optional?n:i+1,0),reset:l.unit.proof.resetMethods.has(f.name)}))}));
  const lowered=lowerOwnedHIR(file,{className:name,methods:selected,children,childUses:uses});
  const proof=verifyOwnedHIR(lowered.hir);
  const unit={id:units.length+1,lowered,proof,links};
  units.push(unit);stack.delete(key);return unit;
 }
 const root=visit(file,className,methods);
 // Verify module binding, selected callable signature, and reset proof against
 // independently verified child HIR rather than trusting the parent's labels.
 const graph=new Map(units.map(u=>[u.id,u]));
 for(const u of units)for(const c of u.lowered.hir.children){
  const child=graph.get(c.unit);
  if(!child||child.id>=u.id||child.lowered.hir.className!==c.className||child.lowered.hir.sourceSha256!==c.sourceSha256)fail('invalid linked owner identity');
  for(const m of c.methods){
   const f=child.lowered.hir.functions.find(f=>f.name===m.name);
   if(!f||!child.lowered.hir.publicMethods.includes(m.name)||f.params.length!==m.arity||f.params.reduce((n,p,i)=>p.optional?n:i+1,0)!==m.min||child.proof.resetMethods.has(m.name)!==m.reset)fail('invalid child method proof');
  }
 }
 return {root,units};
}
