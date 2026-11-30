// Bounded, capture-free expression inlining. Only scalar value arguments
// that can be substituted without reordering effects are admitted.
export function inlineScalarHIR(hir,{budget=2048}={}){
 const h=structuredClone(hir),helpers=new Map();
 const eligible=(e,ids)=>{
  if(!e||typeof e!=='object')return false;
  if(['num','bool'].includes(e.op))return true;
  if(e.op==='var')return ids.has(e.id);
  if(e.op==='unary')return eligible(e.value,ids);
  if(e.op==='binary')return eligible(e.left,ids)&&eligible(e.right,ids);
  if(e.op==='conditional')return eligible(e.cond,ids)&&eligible(e.yes,ids)&&eligible(e.no,ids);
  return false;
 };
 for(const f of h.functions){
  if(!['num','bool'].includes(f.ret)||!f.params.every(x=>['num','bool'].includes(x.kind))||f.body.length!==1||f.body[0].op!=='return')continue;
  const ids=new Set(f.params.map(x=>x.id)),e=f.body[0].value;
  if(eligible(e,ids)&&JSON.stringify(e).length<=4096)helpers.set(f.name,f);
 }
 let count=0,remaining=budget;
 function rewrite(x){
  if(!x||typeof x!=='object')return x;
  if(Array.isArray(x))return x.map(rewrite);
  const y=Object.fromEntries(Object.entries(x).map(([k,v])=>[k,rewrite(v)]));
  if(y.op!=='call'||!helpers.has(y.function)||remaining<=0)return y;
  const f=helpers.get(y.function);if(y.args.length!==f.params.length||!y.args.every(e=>['var','num','bool'].includes(e.op)))return y;
  const map=new Map(f.params.map((p,i)=>[p.id,y.args[i]]));let size=0;
  function substitute(e){size++;if(e.op==='var')return structuredClone(map.get(e.id));if(e.op==='unary')return {...e,value:substitute(e.value)};if(e.op==='binary')return {...e,left:substitute(e.left),right:substitute(e.right)};if(e.op==='conditional')return {...e,cond:substitute(e.cond),yes:substitute(e.yes),no:substitute(e.no)};return structuredClone(e);}
  const result=substitute(f.body[0].value);if(size>remaining)return y;
  remaining-=size;count++;return result;
 }
 for(const f of h.functions)f.body=rewrite(f.body);
 return {hir:h,inlined:count};
}
