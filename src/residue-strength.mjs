// Exact loop residue strength reduction, independent of source names.
// For a canonical ascending zero-origin loop, maintain i mod d using
// one increment/conditional reset. A loop-invariant runtime guard bounds
// the index so all binary64 additions remain exact; the original
// expression executes for an unbounded/nonfinite trip count.
// For a single-reset scalar recurrence x=(x+i)%d, prove x in [0,d]
// from literal initialization and one reset plus at most one +1 write.
// This permits (x + (i mod d)) reduced by one exact subtraction.
// Every input outside the fast domain retains original expression.
const num=n=>{const b=Buffer.alloc(8);b.writeDoubleBE(n);return {op:'num',bits:b.toString('hex')};};
const literal=e=>e?.op==='num'?Buffer.from(e.bits,'hex').readDoubleBE():null;
const variable=id=>({op:'var',id}),bin=(operator,left,right)=>({op:'binary',operator,left,right}),cond=(test,yes,no)=>({op:'conditional',cond:test,yes,no});
const clone=x=>structuredClone(x);
const ref=(e,id)=>e?.op==='var'&&e.id===id;
const addOne=(e,id)=>e?.op==='binary'&&e.operator==='+'&&((ref(e.left,id)&&literal(e.right)===1)||(ref(e.right,id)&&literal(e.left)===1));
const mod=e=>e?.op==='binary'&&e.operator==='%'&&Number.isSafeInteger(literal(e.right))&&literal(e.right)>=2&&literal(e.right)<=0x3fffffff?literal(e.right):null;
function visit(x,fn,depth=0){
 if(!x||typeof x!=='object')return;
 if(Array.isArray(x)){for(const a of x)visit(a,fn,depth);return;}
 fn(x,depth);for(const [k,v] of Object.entries(x))if(k!=='span')visit(v,fn,depth+(x.op==='while'?1:0));
}
const statement=(span,op,x)=>({span,op,...x});
export function strengthenResidues(hir,{recurrenceOnly=true}={}){
 const h=clone(hir);let next=0,count=0,recurrences=0,loops=0;
 visit(h,x=>{if(Number.isSafeInteger(x.id))next=Math.max(next,x.id+1);});
 if(next>0xffffffff-65536)return {hir:h,count,recurrences,loops};
 for(const f of h.functions){
  const defs=new Map(),writes=new Map();
  visit(f.body,x=>{if(x.op==='let'||x.op==='declare'){const a=defs.get(x.id)||[];a.push(x);defs.set(x.id,a);}if(x.op==='assign'){const a=writes.get(x.id)||[];a.push(x);writes.set(x.id,a);}});
  function block(stmts,available=new Set()){
   const out=[],seen=new Set(available);
   for(const s of stmts){
    if(s.op==='block'){out.push({...s,body:block(s.body,seen)});continue;}
    if(s.op==='if'){out.push({...s,yes:block(s.yes,seen),no:block(s.no,seen)});continue;}
    if(s.op!=='while'){out.push(s);if(s.op==='let')seen.add(s.id);continue;}
    const c=s.cond,id=c?.left?.id,bound=c?.right,body=s.body;
    const origin=defs.get(id),allWrites=writes.get(id)||[];
    if(c?.op!=='binary'||c.operator!=='<'||c.left.op!=='var'||!seen.has(id)||origin?.length!==1||origin[0].op!=='let'||!Object.is(literal(origin[0].value),0)||out.at(-1)!==origin[0]||
      !bound||!['var','num'].includes(bound.op)||ref(bound,id)||bound.op==='var'&&(writes.get(bound.id)||[]).some(w=>contains(body,w))||
      !allWrites.length||allWrites.length>128||allWrites.some(w=>!contains(body,w)||!addOne(w.value,id))||
      !body.length||body.at(-1).op!=='assign'||body.at(-1).id!==id){out.push({...s,body:block(body,seen)});continue;}
    let nestedWrite=false;visit(body,(x,depth)=>{if(depth&&x.op==='assign'&&x.id===id)nestedWrite=true;});
    if(nestedWrite){out.push({...s,body:block(body,seen)});continue;}
    const ds=new Set(),special=new Map();
    visit(body,x=>{const d=mod(x);if(d&&ref(x.left,id))ds.add(d);});
    for(let k=0;k<body.length;k++){
     const x=body[k],d=mod(x.value),v=x.value?.left;
     if(x.op!=='assign'||!d||v?.op!=='binary'||v.operator!=='+'||!(ref(v.left,id)&&ref(v.right,x.id)||ref(v.right,id)&&ref(v.left,x.id))||x.id===id||!seen.has(x.id))continue;
     const init=defs.get(x.id),ws=writes.get(x.id)||[],n=literal(init?.[0]?.value);
     if(init?.length!==1||init[0].op!=='let'||!Number.isInteger(n)||n<0||n>d||ws.length<1||ws.length>2||ws.some(w=>w!==x&&(!body.includes(w)||body.indexOf(w)<=k||!addOne(w.value,x.id))))continue;
     // A continue before the reset may leave x unchanged; a continue
     // after it cannot make x exceed d. Direct top-level writes only.
     ds.add(d);special.set(x.value,{x:x.id,d});
    }
    if(recurrenceOnly&&!special.size||!ds.size||ds.size>16||next+ds.size+1>0xffffffff){out.push({...s,body:block(body,seen)});continue;}
    const fast=next++,res=new Map([...ds].map(d=>[d,next++]));
    out.push(statement(s.span,'let',{id:fast,mutable:false,value:bin('<=',clone(bound),num(0x7fffffff))}));
    for(const r of res.values())out.push(statement(s.span,'let',{id:r,mutable:true,value:num(0)}));
    function rewrite(x){
     if(!x||typeof x!=='object')return x;
     if(Array.isArray(x))return x.flatMap(v=>{const y=rewrite(v);if(v?.op==='assign'&&v.id===id){
       return [y,...[...res].map(([d,r])=>statement(v.span??s.span,'assign',{id:r,value:cond(bin('===',bin('+',variable(r),num(1)),num(d)),num(0),bin('+',variable(r),num(1)))}))];
      }return [y];});
     const sp=special.get(x),d=mod(x);
     if(sp){const sum=bin('+',variable(sp.x),variable(res.get(sp.d))),reduced=cond(bin('>=',clone(sum),num(sp.d)),bin('-',clone(sum),num(sp.d)),sum);recurrences++;return cond(variable(fast),reduced,clone(x));}
     if(d&&ref(x.left,id)&&res.has(d)){count++;return cond(variable(fast),variable(res.get(d)),clone(x));}
     return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,k==='span'?v:rewrite(v)]));
    }
    out.push({...s,body:rewrite(body)});loops++;
   }
   return out;
  }
  function contains(xs,target){let yes=false;visit(xs,x=>{if(x===target)yes=true;});return yes;}
  f.body=block(f.body,new Set(f.params.map(p=>p.id)));
 }
 return {hir:h,count,recurrences,loops};
}
