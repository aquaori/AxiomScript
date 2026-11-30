//! HIR -> path-specialized CIR. Every generated release is subsequently
//! checked by an independent forward memory verifier.
use crate::{hir::{self,Expr,Statement,Stmt,Kind},cir::{self,Inst,Value,Scalar,Slot},Graph,Edge};
use std::collections::{BTreeMap,BTreeSet};
type Res<T>=Result<T,String>;
const NULL_REF:usize=usize::MAX;
fn tag_id(id:usize)->f64{if id==NULL_REF{-1.0}else{id as f64}}
#[derive(Debug,Clone)]
struct Binding {value:Value,mutable:bool}
#[derive(Debug,Clone,Default)]
struct State {vars:BTreeMap<u32,Binding>,heap:BTreeMap<usize,BTreeMap<String,Value>>,pinned:BTreeSet<usize>,dynamic:BTreeMap<(usize,String),BTreeSet<usize>>}
#[derive(Clone)]
struct Carry{slots:Vec<(u32,Slot,Kind)>,refs:BTreeMap<u32,Value>,ref_slots:BTreeMap<u32,Slot>,ref_domains:BTreeMap<u32,BTreeSet<usize>>,heap:cir::Heap}
#[derive(Clone)]
enum End {Return(Kind),Loop(Carry),Join(Carry),Inline(BTreeSet<u32>)}
struct Lower<'a> {
    cache: &'a mut crate::pac::Cache, query_scope:String, query_index:usize,
    inline:BTreeMap<String,hir::InlineFunction>, active:BTreeSet<String>, choices:Vec<BTreeSet<usize>>, effects:BTreeMap<String,crate::effects::Effect>,reuse:crate::reuse::Candidates,
    signatures:BTreeMap<String,(Vec<Kind>,Kind)>, reg:usize,obj:usize,slot:usize,branches:usize,budget:usize,
}
fn scalar(v:Value)->Res<Scalar>{v.scalar().ok_or_else(||"scalar value required".into())}
fn err<T>(s:&str)->Res<T>{Err(s.to_owned())}
// Eager boolean lowering is legal only for total, side-effect-free expressions
// over primitive locals. Calls, allocation and property access are excluded.
fn pure(e:&Expr,s:&State)->bool{
    match e{
        Expr::Num{..}|Expr::Bool{..}|Expr::Null=>true,
        Expr::Var{id}=>s.vars.get(id).is_some_and(|b|b.value.scalar().is_some()||matches!(b.value,Value::Null)),
        Expr::Unary{value,..}=>pure(value,s),
        Expr::Binary{left,right,..}=>pure(left,s)&&pure(right,s),
        _=>false,
    }
}
fn collect_expr(e:&Expr,s:&mut BTreeSet<u32>){
    match e{
        Expr::Var{id}=>{s.insert(*id);}
        Expr::Object{fields}=>for f in fields{collect_expr(&f.value,s)},
        Expr::OwnedArray{length}=>collect_expr(length,s),
        Expr::Array{items}|Expr::TypedArray{items,..}=>for e in items{collect_expr(e,s)},
        Expr::RecordLoad{buffer,index,..}=>{collect_expr(buffer,s);collect_expr(index,s);}
        Expr::IndexOr{object,index,fallback}=>{collect_expr(object,s);collect_expr(index,s);collect_expr(fallback,s);}
        Expr::GetIndex{object,..}=>collect_expr(object,s),
        Expr::Get{object,..}=>collect_expr(object,s),
        Expr::Conditional{cond,yes,no}=>{collect_expr(cond,s);collect_expr(yes,s);collect_expr(no,s);}
        Expr::Unary{value,..}=>collect_expr(value,s),
        Expr::Binary{left,right,..}=>{collect_expr(left,s);collect_expr(right,s);}
        Expr::Call{args,..}=>for a in args{collect_expr(a,s)},
        _=>{}
    }
}
fn falls_through(stmts:&[Stmt])->bool{
    stmts.iter().all(|st|match &st.node{
        Statement::Return{..}|Statement::Break|Statement::Continue=>false,
        Statement::If{yes,no,..}=>falls_through(yes)&&falls_through(no),
        Statement::Block{body}=>falls_through(body),
        Statement::While{..}=>true,
        _=>true,
    })
}
fn collect_stmts(stmts:&[Stmt],s:&mut BTreeSet<u32>){
    for st in stmts{match &st.node{
        Statement::Let{value,..}|Statement::Return{value}|Statement::Eval{value}=>collect_expr(value,s),
        Statement::Assign{id,value}=>{s.insert(*id);collect_expr(value,s);}
        Statement::Set{object,value,..}|Statement::SetIndex{object,value,..}|Statement::UpdateField{object,value,..}=>{collect_expr(object,s);collect_expr(value,s);}
        Statement::SetDynamicIndex{object,index,value}=>{collect_expr(object,s);collect_expr(index,s);collect_expr(value,s);}
        Statement::If{cond,yes,no}=>{collect_expr(cond,s);collect_stmts(yes,s);collect_stmts(no,s);}
        Statement::While{cond,body}=>{collect_expr(cond,s);collect_stmts(body,s);}
        Statement::Block{body}=>collect_stmts(body,s),
        Statement::Break|Statement::Continue=>{},
    }}
}
fn assignment_edges<'a>(xs:&'a [Stmt],out:&mut Vec<(u32,&'a Expr)>){
    for st in xs{match &st.node{
        Statement::Let{id,value,..}|Statement::Assign{id,value}=>out.push((*id,value)),
        Statement::If{yes,no,..}=>{assignment_edges(yes,out);assignment_edges(no,out);}
        Statement::Block{body}|Statement::While{body,..}=>assignment_edges(body,out),
        _=>{}
    }}
}
fn abstract_refs(e:&Expr,env:&BTreeMap<u32,BTreeSet<usize>>,heap:&cir::Heap,dynamic:&BTreeMap<(usize,String),BTreeSet<usize>>)->BTreeSet<usize>{
    match e{
        Expr::Var{id}=>env.get(id).cloned().unwrap_or_default(),
        Expr::Null=>BTreeSet::from([NULL_REF]),
        Expr::Get{object,field}=>abstract_refs(object,env,heap,dynamic).iter().flat_map(|id|{
            if let Some(ids)=dynamic.get(&(*id,field.clone())){return ids.clone();}
            match heap.get(id).and_then(|h|h.get(field)){Some(Value::Ref{object})=>BTreeSet::from([*object]),Some(Value::Null)=>BTreeSet::from([NULL_REF]),_=>BTreeSet::new()}
        }).collect(),
        Expr::GetIndex{object,index}=>abstract_refs(&Expr::Get{object:object.clone(),field:format!("$axs${index}")},env,heap,dynamic),
        Expr::Conditional{yes,no,..}=>{let mut a=abstract_refs(yes,env,heap,dynamic);a.extend(abstract_refs(no,env,heap,dynamic));a},
        // Unknown reference-returning helper: safe overapproximation.
        Expr::Call{..}=>heap.keys().copied().collect(),
        _=>BTreeSet::new(),
    }
}
impl Lower<'_>{
    fn new_reg(&mut self,k:Kind)->Scalar{let reg=self.reg;self.reg+=1;Scalar{reg,kind:k}}
    fn number(&mut self,v:f64,out:&mut Vec<Inst>)->Scalar{
        let dst=self.new_reg(Kind::Num);out.push(Inst::Number{dst:dst.reg,bits:v.to_bits()});dst
    }
    fn binary(&mut self,operator:&str,left:Scalar,right:Scalar,kind:Kind,out:&mut Vec<Inst>)->Scalar{
        let dst=self.new_reg(kind);out.push(Inst::Binary{dst,operator:operator.into(),left,right});dst
    }
    fn candidates(&self,v:Value)->Res<BTreeSet<usize>>{
        match v{
            Value::Ref{object}=>Ok(BTreeSet::from([object])),
            Value::Null=>Ok(BTreeSet::from([NULL_REF])),
            Value::Choice{set,..}=>self.choices.get(set).cloned().ok_or("unknown alias set".into()),
            _=>err("non-null reference required"),
        }
    }
    fn tag(&mut self,v:Value,out:&mut Vec<Inst>)->Res<Scalar>{
        match v{
            Value::Ref{object}=>Ok(self.number(object as f64,out)),
            Value::Null=>Ok(self.number(-1.0,out)),
            Value::Choice{reg,..}=>Ok(Scalar{reg,kind:Kind::Num}),
            _=>err("non-null reference required"),
        }
    }
    fn array_info(&self,s:&State,object:usize,typed:bool)->Res<usize>{
        let f=s.heap.get(&object).ok_or("dead array")?;
        if !f.contains_key("$axs$array")||typed&&!f.contains_key("$axs$typed64"){return err("numeric dense array required; dynamic writes require Float64Array");}
        let len=f.keys().filter(|k|k.starts_with("$axs$")&&k[5..].parse::<usize>().is_ok()).count();
        if len>4096||(0..len).any(|i|f.get(&format!("$axs${i}")).and_then(|v|v.scalar()).map(|x|x.kind)!=Some(Kind::Num)){return err("indexed array must be dense and numeric");}
        Ok(len)
    }
    fn dynamic_set(&mut self,object:&Expr,index:&Expr,value:&Expr,s:&mut State,out:&mut Vec<Inst>)->Res<()>{
        let target=self.expr(object,s,out)?;
        let index=scalar(self.expr(index,s,out)?)?;
        let value=scalar(self.expr(value,s,out)?)?;
        if index.kind!=Kind::Num||value.kind!=Kind::Num{return err("Float64Array write requires number");}
        if let Value::Buffer{reg}=target{out.push(Inst::BufferStore{buffer:Scalar{reg,kind:Kind::Buffer},index,value});return Ok(());}
        let Value::Ref{object}=target else{return err("dynamic write requires known array identity");};
        if s.heap.get(&object).is_some_and(|h|h.contains_key("$axs$owned64")){out.push(Inst::OwnedStore{object,index,value});return Ok(());}
        let len=self.array_info(s,object,true)?;
        out.push(Inst::IndexStore{object,len,index,value});Ok(())
    }
    // Finite edge abstraction. Physical tags carry exact runtime identity;
    // synthetic reference fields give the independent cut checker a may-edge
    // superset. Shape compatibility is a conservative candidate heuristic.
    fn effect_targets(&self,s:&State,body:&[Stmt])->crate::effects::Targets{
        let seed=s.vars.iter().filter_map(|(&id,b)|self.candidates(b.value).ok()
            .map(|ids|(id,ids.into_iter().map(Some).collect()))).collect();
        crate::effects::region_targets(body,&seed,&self.effects).1
    }
    fn widen_edges(&mut self,s:&mut State,fields:&BTreeSet<String>,nullable:&BTreeSet<String>,targets:&crate::effects::Targets,out:&mut Vec<Inst>)->Res<()>{
        fn shape(h:&BTreeMap<String,Value>)->Vec<(String,Option<Kind>)>{
            h.iter().filter(|(f,_)|!f.starts_with("$axs$edge$"))
                .map(|(f,v)|(f.clone(),v.scalar().map(|a|a.kind))).collect()
        }
        let mut work=Vec::new();
        for (&id,fs) in &s.heap{
            for (field,v) in fs{
                if !fields.contains(field)||s.dynamic.contains_key(&(id,field.clone())){continue;}
                if targets.get(field).is_some_and(|d|!d.is_empty()&&!d.contains(&None)&&!d.contains(&Some(id))){continue;}
                if matches!(v,Value::Ref{..}|Value::Null){
                    let initial=if let Value::Ref{object}=v{*object}else{NULL_REF};
                    let mut domain:BTreeSet<_>=if initial==NULL_REF{s.heap.keys().copied().collect()}else{
                        let target=s.heap.get(&initial).ok_or("dead edge target")?;
                        let target_keys:Vec<_>=shape(target).into_iter().map(|(k,_)|k).collect();
                        s.heap.iter().filter(|(_,h)|shape(h).into_iter().map(|(k,_)|k).eq(target_keys.iter().cloned())).map(|(&i,_)|i).collect()
                    };
                    if initial==NULL_REF||nullable.contains(field){domain.insert(NULL_REF);}
                    if domain.len()>128{return err("finite edge domain budget exceeded");}
                    work.push((id,field.clone(),initial,domain));
                }
            }
        }
        for (id,field,initial,domain) in work{
            let value=Value::from_scalar(self.number(tag_id(initial),out));
            let h=s.heap.get_mut(&id).unwrap();h.insert(field.clone(),value);
            out.push(Inst::Store{object:id,field:field.clone(),value});
            for &target in &domain{
                if target==NULL_REF{continue;}
                let edge=format!("$axs$edge${}:${field}:${target}",field.len());
                let value=Value::Ref{object:target};
                h.insert(edge.clone(),value);out.push(Inst::Store{object:id,field:edge,value});
            }
            s.dynamic.insert((id,field),domain);
        }
        Ok(())
    }
    fn get_field(&mut self,v:Value,field:&str,s:&State,out:&mut Vec<Inst>)->Res<Value>{
        if let Value::Buffer{reg}|Value::ByteBuffer{reg}=v{
            if field!="length"{return err("borrowed buffer supports only length and explicit indexed fallback");}
            let dst=self.new_reg(Kind::Num);out.push(Inst::BufferLength{buffer:Scalar{reg,kind:v.scalar().unwrap().kind},dst});return Ok(Value::from_scalar(dst));
        }
        if let Value::Ref{object}=v{
            if s.heap.get(&object).is_some_and(|h|h.contains_key("$axs$owned64")){
                if field!="length"{return err("owned buffer reads require explicit indexed fallback");}
                let dst=self.new_reg(Kind::Num);out.push(Inst::OwnedLength{object,dst});return Ok(Value::from_scalar(dst));
            }
            if let Some(domain)=s.dynamic.get(&(object,field.to_owned())){
                let dst=self.new_reg(Kind::Num);out.push(Inst::Load{object,field:field.into(),dst});
                let set=self.choices.len();self.choices.push(domain.clone());
                return Ok(Value::Choice{reg:dst.reg,set});
            }
            let value=*s.heap.get(&object).and_then(|h|h.get(field)).ok_or("unknown property or dead object")?;
            if let Some(a)=value.scalar(){
                let dst=self.new_reg(a.kind);out.push(Inst::Load{object,field:field.into(),dst});return Ok(Value::from_scalar(dst));
            }
            out.push(Inst::ReadRef{object,field:field.into(),value});return Ok(value);
        }
        let ids=self.candidates(v)?;
        if ids.contains(&NULL_REF){return err("nullable reference requires a non-null local guard before dereference");}
        let tag=self.tag(v,out)?;
        let mut values=Vec::new();
        for object in ids{values.push((object,self.get_field(Value::Ref{object},field,s,out)?));}
        let reference=values.iter().all(|(_,v)|self.candidates(*v).is_ok());
        let mut domain=BTreeSet::new();let mut options=Vec::new();
        for (id,v) in values{
            let value=if reference{domain.extend(self.candidates(v)?);self.tag(v,out)?}else{scalar(v)?};
            options.push((id,value));
        }
        let (_,mut result)=options.pop().ok_or("empty alias set")?;
        for (id,value) in options{
            if value.kind!=result.kind{return err("guarded alias field types disagree");}
            let key=self.number(id as f64,out);let cond=self.binary("===",tag,key,Kind::Bool,out);
            let dst=self.new_reg(result.kind);out.push(Inst::Select{dst,cond,yes:value,no:result});result=dst;
        }
        if reference{let set=self.choices.len();self.choices.push(domain);Ok(Value::Choice{reg:result.reg,set})}
        else{Ok(Value::from_scalar(result))}
    }
    fn conditional(&mut self,condition:Value,yes:&Expr,no:&Expr,s:&mut State,out:&mut Vec<Inst>)->Res<Value>{
        let cond=scalar(condition)?;
        if cond.kind!=Kind::Bool{return err("conditional requires boolean");}
        if let Value::Bool{constant:Some(b),..}=condition{return self.expr(if b{yes}else{no},s,out);}
        let mut a=s.clone();let mut b=s.clone();
        a.pinned.extend(s.heap.keys().copied());b.pinned.extend(s.heap.keys().copied());
        let mut ai=Vec::new();let mut bi=Vec::new();
        let av=scalar(self.expr(yes,&mut a,&mut ai)?)?;
        let bv=scalar(self.expr(no,&mut b,&mut bi)?)?;
        if av.kind!=bv.kind||matches!(av.kind,Kind::Buffer|Kind::ByteBuffer){return err("conditional result must have one scalar kind");}
        let needed=s.vars.keys().copied().collect();
        self.reclaim(&mut a,&needed,&mut ai)?;self.reclaim(&mut b,&needed,&mut bi)?;
        if !cir::same_shape(&a.heap,&s.heap)||!cir::same_shape(&b.heap,&s.heap){return err("conditional expression changes reference topology");}
        let slot=self.slot;self.slot+=1;
        let initial=if av.kind==Kind::Num{self.number(0.0,out)}else{scalar(self.boolean(false,out))?};
        out.push(Inst::SlotInit{slot,value:initial});
        ai.push(Inst::SlotStore{slot,value:av});bi.push(Inst::SlotStore{slot,value:bv});
        out.push(Inst::Join{cond,yes:ai,no:bi});
        let dst=self.new_reg(av.kind);out.push(Inst::SlotLoad{slot,dst});Ok(Value::from_scalar(dst))
    }
    fn boolean(&mut self,v:bool,out:&mut Vec<Inst>)->Value{
        let dst=self.new_reg(Kind::Bool).reg;out.push(Inst::Boolean{dst,value:v});Value::Bool{reg:dst,constant:Some(v)}
    }
    fn expr(&mut self,e:&Expr,s:&mut State,out:&mut Vec<Inst>)->Res<Value>{
        match e{
            Expr::Num{bits}=>{
                if bits.len()!=16{return err("invalid binary64 literal");}
                let bits=u64::from_str_radix(bits,16).map_err(|_|"invalid binary64 literal".to_owned())?;
                if !f64::from_bits(bits).is_finite(){return err("nonfinite numeric literal");}
                let dst=self.new_reg(Kind::Num).reg;out.push(Inst::Number{dst,bits});Ok(Value::Num{reg:dst})
            }
            Expr::Bool{value}=>Ok(self.boolean(*value,out)),
            Expr::Null=>Ok(Value::Null),
            Expr::Var{id}=>s.vars.get(id).map(|b|b.value).ok_or_else(||"unknown local binding".into()),
            Expr::Object{fields}=>{
                let object=self.obj;self.obj+=1;
                if self.obj>100_000{return err("object site budget exceeded");}
                out.push(Inst::Alloc{object});s.heap.insert(object,BTreeMap::new());
                for f in fields{
                    if f.name=="__proto__"||f.name.starts_with("$axs$")||s.heap[&object].contains_key(&f.name){return err("invalid object field");}
                    let value=self.expr(&f.value,s,out)?;if matches!(value,Value::Choice{..}|Value::Buffer{..}|Value::ByteBuffer{..}){return err("guarded reference fields are unsupported");}
                    s.heap.get_mut(&object).unwrap().insert(f.name.clone(),value);
                    out.push(Inst::Store{object,field:f.name.clone(),value});
                }
                Ok(Value::Ref{object})
            }
            Expr::Array{items}=>{
                if items.len()>4096{return err("fixed array size budget exceeded");}
                let object=self.obj;self.obj+=1;
                if self.obj>100_000{return err("object site budget exceeded");}
                out.push(Inst::Alloc{object});s.heap.insert(object,BTreeMap::new());
                let len=self.new_reg(Kind::Num);
                out.push(Inst::Number{dst:len.reg,bits:(items.len() as f64).to_bits()});
                let length=Value::from_scalar(len);
                s.heap.get_mut(&object).unwrap().insert("length".into(),length);
                s.heap.get_mut(&object).unwrap().insert("$axs$array".into(),Value::Null);
                out.push(Inst::Store{object,field:"$axs$array".into(),value:Value::Null});
                out.push(Inst::Store{object,field:"length".into(),value:length});
                for (i,e) in items.iter().enumerate(){
                    let field=format!("$axs${i}");let value=self.expr(e,s,out)?;if matches!(value,Value::Choice{..}|Value::Buffer{..}|Value::ByteBuffer{..}){return err("guarded reference fields are unsupported");}
                    s.heap.get_mut(&object).unwrap().insert(field.clone(),value);
                    out.push(Inst::Store{object,field,value});
                }
                Ok(Value::Ref{object})
            }
            Expr::OwnedArray{length}=>{
                let length=scalar(self.expr(length,s,out)?)?;
                if length.kind!=Kind::Num{return err("owned array length must be numeric");}
                let object=self.obj;self.obj+=1;
                if self.obj>100_000{return err("object site budget exceeded");}
                s.heap.insert(object,BTreeMap::from([("$axs$owned64".into(),Value::Null)]));
                out.push(Inst::OwnedAlloc{object,length});Ok(Value::Ref{object})
            }
            Expr::TypedArray{items,length}=>{
                let zero=Expr::Num{bits:"0000000000000000".into()};
                let actual=if let Some(n)=length{if *n>4096||!items.is_empty(){return err("invalid fixed typed array length");}vec![zero;*n as usize]}else{items.clone()};
                let v=self.expr(&Expr::Array{items:actual},s,out)?;
                let Value::Ref{object}=v else{return err("invalid typed array");};
                self.array_info(s,object,false)?;
                s.heap.get_mut(&object).unwrap().insert("$axs$typed64".into(),Value::Null);
                out.push(Inst::Store{object,field:"$axs$typed64".into(),value:Value::Null});Ok(v)
            }
            Expr::RecordLoad{buffer,index,stride,field}=>{
                let buffer=scalar(self.expr(buffer,s,out)?)?;
                let index=scalar(self.expr(index,s,out)?)?;
                if !matches!(buffer.kind,Kind::Buffer|Kind::ByteBuffer)||buffer.kind==Kind::ByteBuffer&&(*stride!=1||*field!=0)||index.kind!=Kind::Num||!(1..=32).contains(stride)||field>=stride{return err("invalid packed record load");}
                let dst=self.new_reg(Kind::Num);
                out.push(Inst::RecordLoad{buffer,index,stride:*stride,field:*field,dst});Ok(Value::from_scalar(dst))
            }
            Expr::IndexOr{object,index,fallback}=>{
                let target=self.expr(object,s,out)?;
                let index=scalar(self.expr(index,s,out)?)?;
                if !pure(fallback,s){return err("index fallback must be total and side-effect-free");}
                let fallback=scalar(self.expr(fallback,s,out)?)?;
                if index.kind!=Kind::Num||fallback.kind!=Kind::Num{return err("numeric index and fallback required");}
                let dst=self.new_reg(Kind::Num);
                if let Value::Buffer{reg}=target{out.push(Inst::BufferLoad{buffer:Scalar{reg,kind:Kind::Buffer},index,fallback,dst});return Ok(Value::from_scalar(dst));}
                let Value::Ref{object}=target else{return err("indexed read requires known array identity");};
                if s.heap.get(&object).is_some_and(|h|h.contains_key("$axs$owned64")){out.push(Inst::OwnedLoad{object,index,fallback,dst});return Ok(Value::from_scalar(dst));}
                let len=self.array_info(s,object,false)?;
                out.push(Inst::IndexLoad{object,len,index,fallback,dst});Ok(Value::from_scalar(dst))
            }
            Expr::GetIndex{object,index}=>{
                self.expr(&Expr::Get{object:object.clone(),field:format!("$axs${index}")},s,out)
            }
            Expr::Get{object,field}=>{
                let v=self.expr(object,s,out)?;self.get_field(v,field,s,out)
            }
            Expr::Conditional{cond,yes,no}=>{
                let condition=self.expr(cond,s,out)?;self.conditional(condition,yes,no,s,out)
            }
            Expr::Unary{operator,value}=>{
                let v=self.expr(value,s,out)?;
                let a=scalar(v)?;
                match (operator.as_str(),a.kind){
                    ("-"|"~"|"to_u8"|"to_u16"|"to_u32"|"to_i8"|"to_i16"|"to_i32"|"to_f32"|"abs"|"sqrt"|"floor"|"ceil"|"trunc"|"round",Kind::Num)|("!",Kind::Bool)=>{},
                    _=>return err("unsupported unary operation"),
                }
                let dst=self.new_reg(a.kind);
                out.push(Inst::Unary{dst,operator:operator.clone(),value:a});
                if let Value::Bool{constant:Some(b),..}=v{Ok(Value::Bool{reg:dst.reg,constant:Some(!b)})}else{Ok(Value::from_scalar(dst))}
            }
            Expr::Binary{operator,left,right}=>{
                let op=operator.as_str();
                if matches!(op,"&&"|"||")&&!pure(right,s){
                    let condition=self.expr(left,s,out)?;
                    let literal=Expr::Bool{value:op=="||"};
                    let value=if op=="&&"{self.conditional(condition,right,&literal,s,out)?}else{self.conditional(condition,&literal,right,s,out)?};
                    if scalar(value)?.kind!=Kind::Bool{return err("logical expression requires boolean operands");}
                    return Ok(value);
                }
                if op=="**"{
                    if !matches!(right.as_ref(),Expr::Num{bits} if bits=="4000000000000000"){return err("only exponent 2 supported");}
                    let a=scalar(self.expr(left,s,out)?)?;
                    if a.kind!=Kind::Num{return err("square requires number");}
                    let dst=self.new_reg(Kind::Num);
                    out.push(Inst::Binary{dst,operator:"*".into(),left:a,right:a});
                    return Ok(Value::from_scalar(dst));
                }
                let a=self.expr(left,s,out)?;let b=self.expr(right,s,out)?;
                if matches!(a,Value::Buffer{..}|Value::ByteBuffer{..})||matches!(b,Value::Buffer{..}|Value::ByteBuffer{..}){return err("borrowed buffer identity/comparison unsupported");}
                if op=="==="||op=="!=="{
                    if matches!(a,Value::Choice{..})||matches!(b,Value::Choice{..}){
                        if self.candidates(a).is_ok()&&self.candidates(b).is_ok(){
                            let left=self.tag(a,out)?;let right=self.tag(b,out)?;
                            return Ok(Value::from_scalar(self.binary(op,left,right,Kind::Bool,out)));
                        }
                        return Ok(self.boolean(op=="!==",out));
                    }
                    match (a.scalar(),b.scalar()){
                        (Some(x),Some(y)) if x.kind==y.kind=>{},
                        _=>{
                            let eq=match (a,b){(Value::Ref{object:x},Value::Ref{object:y})=>x==y,(Value::Null,Value::Null)=>true,_=>false};
                            return Ok(self.boolean(if op=="==="{eq}else{!eq},out));
                        }
                    }
                }
                let a=scalar(a)?;let b=scalar(b)?;
                if a.kind!=b.kind{return err("binary type mismatch");}
                let k=match (op,a.kind){
                    ("+"|"-"|"*"|"/"|"%"|"min"|"max"|"&"|"|"|"^"|"<<"|">>"|">>>"|"imul",Kind::Num)=>Kind::Num,
                    ("&&"|"||",Kind::Bool)=>Kind::Bool,
                    ("<"|">"|"<="|">=",Kind::Num)=>Kind::Bool,
                    ("==="|"!==",_)=>Kind::Bool,
                    _=>return err("unsupported binary operation"),
                };
                let dst=self.new_reg(k);out.push(Inst::Binary{dst,operator:operator.clone(),left:a,right:b});Ok(Value::from_scalar(dst))
            }
            Expr::Call{function,args}=>{
                if let Some(f)=self.inline.get(function).cloned(){
                    if f.params.len()!=args.len(){return err("inline call arity mismatch");}
                    if self.active.len()>=32||self.active.contains(function){return err("recursive reference-valued helper unsupported");}
                    let mut vars=BTreeMap::new();
                    for (id,arg) in f.params.iter().zip(args){
                        let v=self.expr(arg,s,out)?;
                        if vars.insert(*id,Binding{value:v,mutable:true}).is_some(){return err("duplicate inline parameter");}
                    }
                    let saved=std::mem::replace(&mut s.vars,vars);
                    self.active.insert(function.clone());
                    let previous_reuse=std::mem::replace(&mut self.reuse,crate::reuse::analyze(&f.body));
                    let result=self.inline_body(&f.body,s,out);
                    self.reuse=previous_reuse;self.active.remove(function);s.vars=saved;
                    return result;
                }
                let (params,ret)=self.signatures.get(function).cloned().ok_or("unsupported call target")?;
                if params.len()!=args.len(){return err("call arity mismatch");}
                let mut vals=Vec::new();
                for (a,k) in args.iter().zip(params){let v=scalar(self.expr(a,s,out)?)?;if v.kind!=k{return err("call type mismatch");}vals.push(v);}
                let dst=self.new_reg(ret);out.push(Inst::Call{dst,function:function.clone(),args:vals});Ok(Value::from_scalar(dst))
            }
        }
    }
    // Pin caller objects, including temporary expression operands, across
    // helper-local liveness analysis.
    fn inline_body(&mut self,body:&[Stmt],s:&mut State,out:&mut Vec<Inst>)->Res<Value>{
        let Some((last,prefix))=body.split_last() else{return err("missing inline return");};
        let Statement::Return{value}=&last.node else{return err("reference helper requires final return");};
        if !falls_through(prefix){return err("early return in reference helper unsupported");}
        let previous=s.pinned.clone();s.pinned.extend(s.heap.keys().copied());
        let mut needed=BTreeSet::new();collect_expr(value,&mut needed);
        let result=(||{
            self.list(prefix,s,out,&End::Inline(needed))?;
            self.expr(value,s,out)
        })();
        s.pinned=previous;result
    }
    fn update_field(&mut self,object:&Expr,field:&str,operator:&str,value:&Expr,s:&mut State,out:&mut Vec<Inst>)->Res<()>{
        let target=self.expr(object,s,out)?;
        let old=scalar(self.get_field(target,field,s,out)?)?;
        let right=scalar(self.expr(value,s,out)?)?;
        if old.kind!=Kind::Num||right.kind!=Kind::Num||!matches!(operator,"+"|"-"|"*"|"/"){return err("unsupported compound field assignment");}
        let result=self.binary(operator,old,right,Kind::Num,out);
        self.write_field(target,field,Value::from_scalar(result),s,out)
    }
    fn set_field(&mut self,object:&Expr,field:&str,value:&Expr,s:&mut State,out:&mut Vec<Inst>)->Res<()>{
        let target=self.expr(object,s,out)?;
        let v=self.expr(value,s,out)?;
        self.write_field(target,field,v,s,out)
    }
    fn write_field(&mut self,target:Value,field:&str,v:Value,s:&mut State,out:&mut Vec<Inst>)->Res<()>{
        if let Value::Buffer{reg}=target{
            let i=field.strip_prefix("$axs$").and_then(|s|s.parse::<usize>().ok()).ok_or("borrowed buffer supports only indexed writes")?;
            let index=self.number(i as f64,out);let value=scalar(v)?;
            if value.kind!=Kind::Num{return err("borrowed buffer requires numeric store");}
            out.push(Inst::BufferStore{buffer:Scalar{reg,kind:Kind::Buffer},index,value});return Ok(());
        }
        if let Value::Ref{object}=target{
            if s.heap.get(&object).is_some_and(|h|h.contains_key("$axs$owned64")){
                let i=field.strip_prefix("$axs$").and_then(|s|s.parse::<usize>().ok()).ok_or("owned buffer supports indexed writes only")?;
                let index=self.number(i as f64,out);let value=scalar(v)?;
                if value.kind!=Kind::Num{return err("owned buffer store requires number");}
                out.push(Inst::OwnedStore{object,index,value});return Ok(());
            }
        }
        let ids=self.candidates(target)?;
        if ids.contains(&NULL_REF){return err("nullable reference requires a non-null local guard before store");}
        for id in &ids{
            let f=s.heap.get(id).ok_or("dead object")?;
            if !f.contains_key(field){return err("dynamic field creation or out-of-bounds fixed index unsupported");}
            if field=="length"&&f.contains_key("$axs$array"){return err("fixed array length mutation unsupported");}
        }
        if field.starts_with("$axs$")&&ids.iter().any(|id|s.heap[id].contains_key("$axs$typed64"))&&v.scalar().map(|x|x.kind)!=Some(Kind::Num){return err("Float64Array write requires number");}
        if ids.iter().any(|id|s.dynamic.contains_key(&(*id,field.to_owned()))){
            let targets=self.candidates(v)?;
            for id in &ids{
                let domain=s.dynamic.get(&(*id,field.to_owned())).ok_or("mixed static and widened edge write")?;
                if !targets.is_subset(domain){return err("reference write outside finite edge domain");}
            }
            let value=Value::from_scalar(self.tag(v,out)?);
            if let Value::Ref{object}=target{
                s.heap.get_mut(&object).unwrap().insert(field.into(),value);out.push(Inst::Store{object,field:field.into(),value});
            }else{
                let tag=self.tag(target,out)?;
                for object in ids{
                    let key=self.number(object as f64,out);let cond=self.binary("===",tag,key,Kind::Bool,out);
                    out.push(Inst::Join{cond,yes:vec![Inst::Store{object,field:field.into(),value}],no:vec![]});
                }
            }
            return Ok(());
        }
        if matches!(v,Value::Choice{..}|Value::Buffer{..}|Value::ByteBuffer{..}){return err("guarded reference or borrowed buffer fields are unsupported");}
        if let Value::Ref{object}=target{
            s.heap.get_mut(&object).unwrap().insert(field.to_owned(),v);
            out.push(Inst::Store{object,field:field.to_owned(),value:v});return Ok(());
        }
        let a=scalar(v)?;let tag=self.tag(target,out)?;
        for object in ids{
            if s.heap.get(&object).and_then(|f|f.get(field)).and_then(|v|v.scalar()).map(|x|x.kind)!=Some(a.kind){return err("guarded write requires unchanged scalar field kind");}
            let key=self.number(object as f64,out);let cond=self.binary("===",tag,key,Kind::Bool,out);
            out.push(Inst::Join{cond,yes:vec![Inst::Store{object,field:field.into(),value:v}],no:vec![]});
        }
        Ok(())
    }
    fn reclaim(&mut self,s:&mut State,needed:&BTreeSet<u32>,out:&mut Vec<Inst>)->Res<()>{
        let ids:Vec<_>=s.heap.keys().copied().collect();
        let index:BTreeMap<_,_>=ids.iter().enumerate().map(|(i,&id)|(id,i)).collect();
        let mut roots=vec![0;ids.len()];
        for object in &s.pinned{roots[*index.get(object).ok_or("pinned object is dead")?]=1;}
        for (id,b) in &s.vars{if needed.contains(id){
            if matches!(b.value,Value::Ref{..}|Value::Choice{..}){
                for object in self.candidates(b.value)?{
                    if object==NULL_REF{continue;}
                    let i=*index.get(&object).ok_or("live binding points to dead object")?;roots[i]=1;
                }
            }
        }}
        let mut edges=Vec::new();
        for (&id,fields) in &s.heap{for v in fields.values(){if let Value::Ref{object}=v{
            edges.push(Edge{from:index[&id],to:*index.get(object).ok_or("dangling heap edge")?,when:1});
        }}}
        let g=Graph{worlds:1,allocated:vec![1;ids.len()],roots:roots.clone(),edges};
        let site=format!("{}#{}",self.query_scope,self.query_index);self.query_index+=1;
        let cert=self.cache.solve_at(&g,&site).map_err(str::to_owned)?;
        let drop:Vec<_>=ids.iter().enumerate().filter(|(i,_)|cert.drop[*i]!=0).map(|(_,id)|*id).collect();
        if !drop.is_empty(){
            let root_ids=ids.iter().enumerate().filter(|(i,_)|roots[*i]!=0).map(|(_,id)|*id).collect();
            for id in &drop{s.heap.remove(id);}
            s.dynamic.retain(|(id,_),_|!drop.contains(id));
            out.push(Inst::Release{roots:root_ids,drop});
        }
        s.vars.retain(|id,_|needed.contains(id));
        Ok(())
    }
    fn loop_domains(&self,s:&State,body:&[Stmt])->Res<BTreeMap<u32,BTreeSet<usize>>>{
        let mut edges=Vec::new();assignment_edges(body,&mut edges);
        let mut env=BTreeMap::new();
        for (&id,b) in &s.vars{if let Ok(c)=self.candidates(b.value){env.insert(id,c);}}
        let assigned:BTreeSet<_>=edges.iter().map(|(id,_)|*id).collect();
        let mut stable=false;
        for _ in 0..1024{
            let mut changed=false;
            for (id,e) in &edges{
                let add=abstract_refs(e,&env,&s.heap,&s.dynamic);
                let dest=env.entry(*id).or_default();let n=dest.len();dest.extend(add);changed|=dest.len()!=n;
            }
            if !changed{stable=true;break;}
        }
        if !stable{return err("loop alias fixed point budget exceeded");}
        env.retain(|id,ids|!self.reuse.contains_key(id)&&assigned.contains(id)&&!ids.is_empty()&&s.vars.get(id).is_some_and(|b|self.candidates(b.value).is_ok()));
        Ok(env)
    }
    fn carry(&mut self,s:&State,out:&mut Vec<Inst>)->Carry{
        let mut slots=Vec::new();let mut refs=BTreeMap::new();
        for (&id,b) in &s.vars{
            if let Some(v)=b.value.scalar(){
                let slot=self.slot;self.slot+=1;out.push(Inst::SlotInit{slot,value:v});slots.push((id,slot,v.kind));
            }else{refs.insert(id,b.value);}
        }
        Carry{slots,refs,ref_slots:BTreeMap::new(),ref_domains:BTreeMap::new(),heap:s.heap.clone()}
    }
    fn end(&mut self,s:&mut State,out:&mut Vec<Inst>,end:&End)->Res<()>{
        match end{
            End::Return(_)=>err("reachable function exit without explicit return"),
            End::Inline(needed)=>self.reclaim(s,needed,out),
            End::Loop(carry)|End::Join(carry)=>{
                for (id,slot,k) in &carry.slots{
                    let v=scalar(s.vars.get(id).ok_or("missing loop-carried binding")?.value)?;
                    if v.kind!=*k{return err("loop-carried scalar type changed");}
                    out.push(Inst::SlotStore{slot:*slot,value:v});
                }
                for (id,v) in &carry.refs{
                    let actual=s.vars.get(id).ok_or("missing carried reference")?.value;
                    if let Some(slot)=carry.ref_slots.get(id){
                        let actual_ids=self.candidates(actual)?;
                        if actual_ids.iter().any(|i|*i!=NULL_REF&&!carry.heap.contains_key(i)){return err("branch-local reference escapes guarded join or loop");}
                        if let Some(domain)=carry.ref_domains.get(id){if !actual_ids.is_subset(domain){return err("loop backedge alias outside inferred fixed point");}}
                        let value=self.tag(actual,out)?;out.push(Inst::SlotStore{slot:*slot,value});
                    }else if actual!=*v{return err("reference identity changes across control-flow boundary");}
                }
                self.reclaim(s,&carry.refs.keys().copied().collect(),out)?;
                if !cir::same_shape(&s.heap,&carry.heap){return err("heap topology changes across control-flow boundary");}
                if matches!(end,End::Loop(_)){out.push(Inst::Continue);}Ok(())
            }
        }
    }
    fn refine_null(&mut self,cond:&Expr,truth:bool,s:&mut State){
        let Expr::Binary{operator,left,right}=cond else{return;};
        if !matches!(operator.as_str(),"==="|"!=="){return;}
        let id=match (left.as_ref(),right.as_ref()){
            (Expr::Var{id},Expr::Null)|(Expr::Null,Expr::Var{id})=>*id,_=>return,
        };
        let Some(b)=s.vars.get_mut(&id) else{return;};
        let Value::Choice{reg,set}=b.value else{return;};
        let mut domain=self.choices[set].clone();
        let nonnull=(operator=="!==")==truth;
        if nonnull{domain.remove(&NULL_REF);}else{domain.retain(|i|*i==NULL_REF);}
        if domain.is_empty(){return;}
        b.value=if domain.len()==1{
            let object=*domain.iter().next().unwrap();if object==NULL_REF{Value::Null}else{Value::Ref{object}}
        }else{let set=self.choices.len();self.choices.push(domain);Value::Choice{reg,set}};
    }
    fn needed(rest:&[Stmt],end:&End)->BTreeSet<u32>{
        let mut needed=BTreeSet::new();collect_stmts(rest,&mut needed);
        if let End::Inline(ids)=end{needed.extend(ids.iter().copied());}
        if let End::Loop(c)|End::Join(c)=end{needed.extend(c.slots.iter().map(|(id,_,_)|*id));needed.extend(c.refs.keys().copied());}
        needed
    }
    fn list(&mut self,stmts:&[Stmt],s:&mut State,out:&mut Vec<Inst>,end:&End)->Res<()>{
        // Iterative on linear sequences, recursive only at structured control flow.
        let mut i=0;
        while i<stmts.len(){
            let st=&stmts[i];let rest=&stmts[i+1..];
            let result=self.statement(st,rest,s,out,end);
            match result.map_err(|e|format!("{}: {}",st.span,e))?{
                true=>return Ok(()),false=>{}
            }
            i+=1;
        }
        self.end(s,out,end)
    }
    // true = this statement already emitted the continuation/terminator.
    fn statement(&mut self,st:&Stmt,rest:&[Stmt],s:&mut State,out:&mut Vec<Inst>,end:&End)->Res<bool>{
        match &st.node{
            Statement::Block{body}=>{
                let seq:Vec<_>=body.iter().chain(rest).cloned().collect();self.list(&seq,s,out,end)?;return Ok(true);
            }
            Statement::If{cond,yes,no}=>{
                let v=self.expr(cond,s,out)?;let c=scalar(v)?;
                if c.kind!=Kind::Bool{return err("if condition must be boolean");}
                if let Value::Bool{constant:Some(b),..}=v{
                    let seq:Vec<_>=(if b{yes}else{no}).iter().chain(rest).cloned().collect();
                    self.list(&seq,s,out,end)?;return Ok(true);
                }
                // Non-escaping branch-local heaps and scalar live-outs use a
                // shared continuation. The verifier checks both fallthrough heaps.
                if falls_through(yes)&&falls_through(no){
                    let ye=crate::effects::region(yes,&self.effects);let ne=crate::effects::region(no,&self.effects);
                    let mut fields=ye.writes;fields.extend(ne.writes);
                    let mut nullable=ye.nullable_writes;nullable.extend(ne.nullable_writes);
                    let combined:Vec<_>=yes.iter().chain(no).cloned().collect();let targets=self.effect_targets(s,&combined);
                    // Try the invariant-preserving join first; on failure use
                    // the existing path-specialized lowering. No speculative
                    // instructions are committed until both branches succeed.
                    let checkpoint=(self.reg,self.obj,self.slot,self.branches);let choices=self.choices.len();
                    let needed=Self::needed(rest,end);
                    let mut prefix=Vec::new();
                    let mut base=s.clone();self.widen_edges(&mut base,&fields,&nullable,&targets,&mut prefix)?;
                    let mut carry=self.carry(&base,&mut prefix);
                    for (&id,&v) in &carry.refs{
                        if matches!(v,Value::Ref{..}|Value::Choice{..}|Value::Null){
                            let slot=self.slot;self.slot+=1;let value=self.tag(v,&mut prefix)?;
                            prefix.push(Inst::SlotInit{slot,value});carry.ref_slots.insert(id,slot);
                        }
                    }
                    let join=End::Join(carry.clone());
                    let mut a=base.clone();let mut b=base.clone();
                    self.refine_null(cond,true,&mut a);self.refine_null(cond,false,&mut b);
                    a.pinned.extend(base.heap.keys().copied());b.pinned.extend(base.heap.keys().copied());
                    let mut ai=Vec::new();let mut bi=Vec::new();
                    if self.list(yes,&mut a,&mut ai,&join).is_ok()&&self.list(no,&mut b,&mut bi,&join).is_ok(){
                        *s=base;out.extend(prefix);out.push(Inst::Join{cond:c,yes:ai,no:bi});
                        for (id,slot,k) in carry.slots{let dst=self.new_reg(k);out.push(Inst::SlotLoad{slot,dst});s.vars.get_mut(&id).unwrap().value=Value::from_scalar(dst);}
                        let mut assignments=Vec::new();assignment_edges(yes,&mut assignments);assignment_edges(no,&mut assignments);
                        let assigned:BTreeSet<_>=assignments.iter().map(|(id,_)|*id).collect();
                        for (id,slot) in carry.ref_slots{
                            let av=a.vars[&id].value;let bv=b.vars[&id].value;
                            let mut candidates=self.candidates(av)?;candidates.extend(self.candidates(bv)?);
                            let old=s.vars[&id].value;
                            let value=if !assigned.contains(&id)||av==old&&bv==old{old}else if candidates.len()==1{
                                let object=*candidates.iter().next().unwrap();if object==NULL_REF{Value::Null}else{Value::Ref{object}}
                            }else{
                                let dst=self.new_reg(Kind::Num);out.push(Inst::SlotLoad{slot,dst});
                                let set=self.choices.len();self.choices.push(candidates);Value::Choice{reg:dst.reg,set}
                            };
                            s.vars.get_mut(&id).unwrap().value=value;
                        }
                        self.reclaim(s,&needed,out)?;
                        return Ok(false);
                    }
                    (self.reg,self.obj,self.slot,self.branches)=checkpoint;self.choices.truncate(choices);
                }
                if matches!(end,End::Join(_)|End::Inline(_)){return err("path-specialized terminator cannot enter a shared continuation");}
                self.branches+=1;if self.branches>self.budget{return err("path specialization budget exceeded");}
                let mut a=s.clone();let mut b=s.clone();let mut ai=Vec::new();let mut bi=Vec::new();
                self.refine_null(cond,true,&mut a);self.refine_null(cond,false,&mut b);
                let y:Vec<_>=yes.iter().chain(rest).cloned().collect();let n:Vec<_>=no.iter().chain(rest).cloned().collect();
                self.list(&y,&mut a,&mut ai,end)?;self.list(&n,&mut b,&mut bi,end)?;
                out.push(Inst::If{cond:c,yes:ai,no:bi});return Ok(true);
            }
            Statement::While{cond,body}=>{
                // Inductive shape invariant: identities, reference edges
                // and field kinds are unchanged at the loop backedge.
                let region:Vec<_>=std::iter::once(Stmt{span:st.span.clone(),node:Statement::Eval{value:cond.clone()}}).chain(body.iter().cloned()).collect();
                let effects=crate::effects::region(&region,&self.effects);
                let targets=self.effect_targets(s,&region);
                self.widen_edges(s,&effects.writes,&effects.nullable_writes,&targets,out)?;
                let mut carry=self.carry(s,out);
                carry.ref_domains=self.loop_domains(s,body)?;
                for (&id,_) in &carry.ref_domains{
                    let slot=self.slot;self.slot+=1;
                    let value=self.tag(carry.refs[&id],out)?;
                    out.push(Inst::SlotInit{slot,value});carry.ref_slots.insert(id,slot);
                }
                let mut hs=s.clone();let mut header=Vec::new();
                hs.pinned.extend(s.heap.keys().copied());
                for (&id,&slot) in &carry.ref_slots{
                    let dst=self.new_reg(Kind::Num);header.push(Inst::SlotLoad{slot,dst});
                    let set=self.choices.len();self.choices.push(carry.ref_domains[&id].clone());
                    hs.vars.get_mut(&id).unwrap().value=Value::Choice{reg:dst.reg,set};
                }
                for (id,slot,k) in &carry.slots{let dst=self.new_reg(*k);header.push(Inst::SlotLoad{slot:*slot,dst});hs.vars.get_mut(id).unwrap().value=Value::from_scalar(dst);}
                let c=scalar(self.expr(cond,&mut hs,&mut header)?)?;
                if c.kind!=Kind::Bool||!cir::same_shape(&hs.heap,&carry.heap){return err("loop condition must preserve heap topology");}
                let mut bi=Vec::new();self.list(body,&mut hs,&mut bi,&End::Loop(carry.clone()))?;
                out.push(Inst::Loop{header,cond:c,body:bi});
                for (id,slot,k) in carry.slots{let dst=self.new_reg(k);out.push(Inst::SlotLoad{slot,dst});s.vars.get_mut(&id).unwrap().value=Value::from_scalar(dst);}
                for (id,slot) in carry.ref_slots{
                    let dst=self.new_reg(Kind::Num);out.push(Inst::SlotLoad{slot,dst});
                    let set=self.choices.len();self.choices.push(carry.ref_domains[&id].clone());
                    s.vars.get_mut(&id).unwrap().value=Value::Choice{reg:dst.reg,set};
                }
            }
            Statement::Let{id,mutable,value}=>{
                if s.vars.contains_key(id){return err("duplicate local id");}
                let v=self.expr(value,s,out)?;s.vars.insert(*id,Binding{value:v,mutable:*mutable});
            }
            Statement::Assign{id,value}=>{
                if !s.vars.get(id).is_some_and(|b|b.mutable){return err("assignment to unknown or immutable local");}
                if self.reuse.contains_key(id){
                    let Value::Ref{object}=s.vars[id].value else{return err("identity-erased record must have static identity");};
                    let Expr::Object{fields}=value else{return err("invalid identity-erased assignment");};
                    let old=s.heap.get(&object).ok_or("dead reused record")?;
                    if old.len()!=fields.len()||old.values().any(|v|v.scalar().is_none()){return err("identity erasure requires scalar record shape");}
                    let mut vals=Vec::new();
                    // Evaluate all initializer expressions before touching the old record.
                    for f in fields{
                        let v=self.expr(&f.value,s,out)?;
                        if v.scalar().is_none()||s.heap[&object].get(&f.name).and_then(|v|v.scalar()).map(|x|x.kind)!=v.scalar().map(|x|x.kind){return err("identity-erased field kind changed");}
                        vals.push((f.name.clone(),v));
                    }
                    for (field,value) in vals{s.heap.get_mut(&object).unwrap().insert(field.clone(),value);out.push(Inst::Store{object,field,value});}
                }else{
                    let v=self.expr(value,s,out)?;s.vars.get_mut(id).unwrap().value=v;
                }
            }
            Statement::Set{object,field,value}=>self.set_field(object,field,value,s,out)?,
            Statement::SetIndex{object,index,value}=>self.set_field(object,&format!("$axs${index}"),value,s,out)?,
            Statement::SetDynamicIndex{object,index,value}=>self.dynamic_set(object,index,value,s,out)?,
            Statement::UpdateField{object,field,operator,value}=>self.update_field(object,field,operator,value,s,out)?,
            Statement::Eval{value}=>{self.expr(value,s,out)?;}
            Statement::Break|Statement::Continue=>{
                if !matches!(end,End::Loop(_)){return err("loop exit requires loop boundary");}
                self.end(s,out,end)?;
                if matches!(&st.node,Statement::Break){*out.last_mut().ok_or("missing loop terminator")?=Inst::Break;}
                return Ok(true);
            }
            Statement::Return{value}=>{
                let End::Return(k)=end else{return err("return from loop requires future control-flow support");};
                let v=scalar(self.expr(value,s,out)?)?;
                if v.kind!=*k{return err("return type mismatch");}
                self.reclaim(s,&BTreeSet::new(),out)?;out.push(Inst::Return{value:v});return Ok(true);
            }
        }
        let needed=Self::needed(rest,end);self.reclaim(s,&needed,out)?;
        Ok(false)
    }
}
fn valid_name(n:&str)->bool{
    let mut c=n.bytes();c.next().is_some_and(|b|b.is_ascii_alphabetic()||b==b'_')
        &&c.all(|b|b.is_ascii_alphanumeric()||b==b'_')&&!n.starts_with("axs_")&&n!="main"&&n!="memory"
}
pub fn lower(m:&hir::Module,budget:usize)->Res<cir::Module>{
    lower_with_cache(m,budget,&mut crate::pac::Cache::default())
}
pub fn lower_with_cache(m:&hir::Module,budget:usize,cache:&mut crate::pac::Cache)->Res<cir::Module>{
    if m.version!=1||m.functions.is_empty()||m.functions.len()>1024||!(1..=4096).contains(&budget){return err("invalid HIR version or compilation budget");}
    let mut signatures=BTreeMap::new();
    for f in &m.functions{
        if matches!(f.ret,Kind::Buffer|Kind::ByteBuffer){return err("borrowed buffer cannot escape as a return value");}
        if !valid_name(&f.name)||signatures.insert(f.name.clone(),(f.params.iter().map(|p|p.kind).collect(),f.ret)).is_some(){return err("invalid or duplicate function name");}
    }
    let mut inline=BTreeMap::new();
    for f in &m.inline_functions{if !valid_name(&f.name)||signatures.contains_key(&f.name)||inline.insert(f.name.clone(),f.clone()).is_some(){return err("invalid inline helper name");}}
    let mut l=Lower{cache,query_scope:String::new(),query_index:0,inline,active:BTreeSet::new(),choices:Vec::new(),effects:crate::effects::summarize(m)?,reuse:BTreeMap::new(),signatures,reg:0,obj:0,slot:0,branches:0,budget};
    let mut functions=Vec::new();
    for f in &m.functions{
        l.branches=1;l.query_scope=f.name.clone();l.query_index=0;l.reuse=crate::reuse::analyze(&f.body);
        let mut s=State::default();let mut params=Vec::new();
        for p in &f.params{
            let v=l.new_reg(p.kind);
            if s.vars.insert(p.id,Binding{value:Value::from_scalar(v),mutable:true}).is_some(){return err("duplicate parameter");}
            params.push(v);
        }
        let mut body=Vec::new();l.list(&f.body,&mut s,&mut body,&End::Return(f.ret)).map_err(|e|format!("{}: {}",f.name,e))?;
        functions.push(cir::Function{name:f.name.clone(),exported:f.exported,params,ret:f.ret,body});
    }
    if !functions.iter().any(|f|f.exported){return err("no exported functions");}
    Ok(cir::Module{version:1,functions})
}
