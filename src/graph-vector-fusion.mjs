// Prove scalar replacement of an append-only private numeric vector.
// Called only after the independent type/scope/definite-assignment audit.
// The reducer must be closed, scalar, total and effect-free. No reassociation.
export function proveAppendFold(f,functions){
 const proofs=new Map();
 if(f.stateBindings||f.body.at(-1)?.op!=='return')return proofs;
 const terminal=f.body.at(-1).value;
 if(terminal?.op!=='vec_reduce'||terminal.initial?.op!=='num')return proofs;
 const id=terminal.id,init=f.body.find(s=>s.op==='vec_init'&&s.id===id);
 if(!init)return proofs;
 const reducer=functions.find(x=>x.name===terminal.function);
 if(!reducer||reducer.stateBindings||reducer.params.length!==2||reducer.params.some(p=>p.kind!=='num')||reducer.ret!=='num'||reducer.body.length!==1||reducer.body[0].op!=='return')return proofs;
 const params=new Set(reducer.params.map(p=>p.id));
 const pure=e=>{
  if(!e||typeof e!=='object')return false;
  switch(e.op){
   case 'num':case 'bool':return true;
   case 'var':return params.has(e.id);
   case 'unary':return ['-','!','~','abs','sqrt','floor','ceil','trunc','round'].includes(e.operator)&&pure(e.value);
   case 'binary':return ['+','-','*','/','%','min','max','<','>','<=','>=','===','!==','&&','||','&','|','^','<<','>>','>>>'].includes(e.operator)&&pure(e.left)&&pure(e.right);
   case 'conditional':return pure(e.cond)&&pure(e.yes)&&pure(e.no);
   default:return false;
  }
 };
 if(!pure(reducer.body[0].value))return proofs;
 let valid=true,pushes=0;
 const walk=x=>{
  if(!x||typeof x!=='object')return;
  if(x.id===id){
   if(x===init||x===terminal){}
   else if(x.op==='vec_push')pushes++;
   else valid=false;
  }
  // Do not move the reducer across an earlier return. Also exclude inline
  // helper regions, which may bind a collection under a different scope.
  if(x.op==='return'&&x!==f.body.at(-1)||x.op==='inline')valid=false;
  for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(walk):walk(v);
 };
 walk(f.body);
 if(valid)proofs.set(id,{reducer:reducer.name,initial:terminal.initial,appendSites:pushes,initialItems:init.items.length,params:reducer.params.map(p=>p.id),expression:reducer.body[0].value});
 return proofs;
}

// Both arguments have already been evaluated to binary64 temporaries.
// Pure expression syntax is re-derived above; no source text is interpolated.
export function emitFoldExpression(proof,acc,item){
 const env=new Map([[proof.params[0],acc],[proof.params[1],item]]);
 const emit=e=>{
  if(e.op==='num')return 'axs_bits(UINT64_C(0x'+e.bits+'))';
  if(e.op==='bool')return e.value?'1':'0';
  if(e.op==='var')return '((double)'+env.get(e.id)+')';
  if(e.op==='conditional')return '('+emit(e.cond)+'?'+emit(e.yes)+':'+emit(e.no)+')';
  if(e.op==='unary'){
   const v=emit(e.value),op=e.operator;
   if(op==='!')return '(('+v+')==0||isnan((double)('+v+')))';
   if(op==='~')return 'axs_signed(~axs_u32('+v+'))';
   if(op==='-')return '(-('+v+'))';
   return ({abs:'fabs',round:'axs_round'}[op]??op)+'('+v+')';
  }
  if(e.op==='binary'){
   const l=emit(e.left),r=emit(e.right),op=e.operator;
   if(op==='%')return 'fmod('+l+','+r+')';
   if(op==='min'||op==='max')return 'axs_'+op+'('+l+','+r+')';
   const b={'&':'and','|':'or','^':'xor','<<':'shl','>>':null,'>>>':'ushr'};
   if(Object.hasOwn(b,op))return op==='>>'?'axs_shr_bits(axs_u32('+l+'),axs_u32('+r+'))':'axs_'+b[op]+'('+l+','+r+')';
   return '(('+l+')'+({'===':'==','!==':'!='}[op]??op)+'('+r+'))';
  }
  throw Error('invalid fold expression');
 };
 return emit(proof.expression);
}
