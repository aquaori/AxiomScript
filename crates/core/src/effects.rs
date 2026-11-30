//! Conservative transitive HIR effects; guides lowering, not a safety certificate.
use crate::hir::{self,Expr,Statement,Stmt};
use serde::Serialize;
use std::collections::{BTreeMap,BTreeSet};
#[derive(Clone,Debug,Default,PartialEq,Eq,Serialize)]
pub struct Effect{
    pub parameter_reads:Targets,pub parameter_writes:Targets,
    pub reads:BTreeSet<String>,pub writes:BTreeSet<String>,pub nullable_writes:BTreeSet<String>,
    pub calls:BTreeSet<String>,pub allocates:bool,pub indexed_read:bool,pub indexed_write:bool,
}
impl Effect{
    fn merge(&mut self,e:&Self){
        merge_targets(&mut self.parameter_reads,&e.parameter_reads);merge_targets(&mut self.parameter_writes,&e.parameter_writes);
        self.reads.extend(e.reads.iter().cloned());self.writes.extend(e.writes.iter().cloned());self.nullable_writes.extend(e.nullable_writes.iter().cloned());
        self.calls.extend(e.calls.iter().cloned());self.allocates|=e.allocates;
        self.indexed_read|=e.indexed_read;self.indexed_write|=e.indexed_write;
    }
}
fn expr(x:&Expr,e:&mut Effect){
    match x{
        Expr::Object{fields}=>{e.allocates=true;for f in fields{expr(&f.value,e);}}
        Expr::Array{items}|Expr::TypedArray{items,..}=>{e.allocates=true;for x in items{expr(x,e);}}
        Expr::OwnedArray{length}=>{e.allocates=true;expr(length,e);}
        Expr::Get{object,field}=>{e.reads.insert(field.clone());expr(object,e);}
        Expr::GetIndex{object,index}=>{e.indexed_read=true;e.reads.insert(format!("{}{}", "$axs$",index));expr(object,e);}
        Expr::RecordLoad{buffer,index,..}=>{e.indexed_read=true;expr(buffer,e);expr(index,e);}
        Expr::IndexOr{object,index,fallback}=>{e.indexed_read=true;expr(object,e);expr(index,e);expr(fallback,e);}
        Expr::Unary{value,..}=>expr(value,e),
        Expr::Binary{left,right,..}=>{expr(left,e);expr(right,e);}
        Expr::Conditional{cond,yes,no}=>{expr(cond,e);expr(yes,e);expr(no,e);}
        Expr::Call{function,args}=>{e.calls.insert(function.clone());for a in args{expr(a,e);}}
        Expr::Num{..}|Expr::Bool{..}|Expr::Null|Expr::Var{..}=>{}
    }
}
fn explicit_null(e:&Expr)->bool{match e{
    Expr::Null=>true,Expr::Conditional{yes,no,..}=>explicit_null(yes)||explicit_null(no),_=>false
}}
pub fn local(xs:&[Stmt])->Effect{
    let mut e=Effect::default();
    for s in xs{match &s.node{
        Statement::Let{value,..}|Statement::Assign{value,..}|Statement::Return{value}|Statement::Eval{value}=>expr(value,&mut e),
        Statement::Set{object,field,value}=>{e.writes.insert(field.clone());if explicit_null(value){e.nullable_writes.insert(field.clone());}expr(object,&mut e);expr(value,&mut e);}
        Statement::UpdateField{object,field,value,..}=>{e.reads.insert(field.clone());e.writes.insert(field.clone());expr(object,&mut e);expr(value,&mut e);}
        Statement::SetIndex{object,index,value}=>{e.indexed_write=true;let f=format!("{}{}", "$axs$",index);if explicit_null(value){e.nullable_writes.insert(f.clone());}e.writes.insert(f);expr(object,&mut e);expr(value,&mut e);}
        Statement::SetDynamicIndex{object,index,value}=>{e.indexed_write=true;expr(object,&mut e);expr(index,&mut e);expr(value,&mut e);}
        Statement::If{cond,yes,no}=>{expr(cond,&mut e);e.merge(&local(yes));e.merge(&local(no));}
        Statement::While{cond,body}=>{expr(cond,&mut e);e.merge(&local(body));}
        Statement::Block{body}=>e.merge(&local(body)),
        Statement::Break|Statement::Continue=>{},
    }}
    e
}
pub fn summarize(m:&hir::Module)->Result<BTreeMap<String,Effect>,String>{
    let mut result=BTreeMap::new();
    for (name,body) in m.functions.iter().map(|f|(&f.name,&f.body)).chain(m.inline_functions.iter().map(|f|(&f.name,&f.body))){
        if result.insert(name.clone(),local(body)).is_some(){return Err("duplicate effect function".into());}
    }
    let direct=result.clone();
    for (name,out) in &mut result{
        let mut seen=BTreeSet::new();let mut todo=vec![name.clone()];
        while let Some(f)=todo.pop(){
            if !seen.insert(f.clone()){continue;}
            let e=direct.get(&f).ok_or_else(||format!("unknown effect target {f}"))?;
            out.merge(e);todo.extend(e.calls.iter().cloned());
        }
    }
    infer_parameter_effects(m,&mut result);
    Ok(result)
}
pub fn region(xs:&[Stmt],summaries:&BTreeMap<String,Effect>)->Effect{
    let mut e=local(xs);
    for callee in e.calls.clone(){if let Some(f)=summaries.get(&callee){e.merge(f);}}
    e
}


// Some(i) denotes a parameter position in a function summary, or an existing
// object site in a region query. None is the conservative unknown receiver.
// Paths through fields and call results are deliberately unknown: heap writes
// can change their targets, so resolving them against the entry heap is unsafe.
pub type Domain=BTreeSet<Option<usize>>;
pub type Targets=BTreeMap<String,Domain>;
type Env=BTreeMap<u32,Domain>;
fn unknown()->Domain{BTreeSet::from([None])}
fn merge_targets(a:&mut Targets,b:&Targets){for (f,ds) in b{a.entry(f.clone()).or_default().extend(ds);}}
fn origin(x:&Expr,env:&Env)->Domain{
    match x{
        Expr::Var{id}=>env.get(id).cloned().unwrap_or_default(),
        Expr::Conditional{yes,no,..}=>{let mut a=origin(yes,env);a.extend(origin(no,env));a}
        _=>unknown(),
    }
}
fn domain(x:&Expr,env:&Env)->Domain{let a=origin(x,env);if a.is_empty(){unknown()}else{a}}
fn assignments<'a>(xs:&'a [Stmt],out:&mut Vec<(u32,&'a Expr)>){
    for s in xs{match &s.node{
        Statement::Let{id,value,..}|Statement::Assign{id,value}=>out.push((*id,value)),
        Statement::If{yes,no,..}=>{assignments(yes,out);assignments(no,out);}
        Statement::While{body,..}|Statement::Block{body}=>assignments(body,out),
        _=>{}
    }}
}
fn closure(xs:&[Stmt],seed:&Env)->Env{
    let mut env=seed.clone();let mut edges=Vec::new();assignments(xs,&mut edges);
    // Flow-insensitive union is valid for every statement and loop iteration.
    // If a dependency chain exceeds the budget, give every binding unknown.
    for _ in 0..1024{
        let mut changed=false;
        for (id,x) in &edges{
            let v=origin(x,&env);let d=env.entry(*id).or_default();
            let n=d.len();d.extend(v);changed|=d.len()!=n;
        }
        if !changed{return env;}
    }
    for d in env.values_mut(){d.insert(None);}
    env
}
fn access(out:&mut Targets,field:&str,receiver:&Expr,env:&Env){
    out.entry(field.into()).or_default().extend(domain(receiver,env));
}
fn instantiate(out:&mut Targets,summary:&Targets,args:&[Expr],env:&Env){
    for (field,ds) in summary{
        let d=out.entry(field.clone()).or_default();
        for root in ds{
            match root.and_then(|i|args.get(i)){
                Some(a)=>d.extend(domain(a,env)),
                None=>{d.insert(None);}
            }
        }
    }
}
fn targeted_expr(x:&Expr,env:&Env,sums:&BTreeMap<String,Effect>,reads:&mut Targets,writes:&mut Targets){
    match x{
        Expr::Get{object,field}=>{access(reads,field,object,env);targeted_expr(object,env,sums,reads,writes);}
        Expr::GetIndex{object,index}=>{access(reads,&format!("{}{}", "$axs$",index),object,env);targeted_expr(object,env,sums,reads,writes);}
        Expr::RecordLoad{buffer,index,..}=>for a in [buffer,index]{targeted_expr(a,env,sums,reads,writes);},
        Expr::IndexOr{object,index,fallback}=>for a in [object,index,fallback]{targeted_expr(a,env,sums,reads,writes);},
        Expr::Object{fields}=>for f in fields{targeted_expr(&f.value,env,sums,reads,writes);},
        Expr::Array{items}|Expr::TypedArray{items,..}=>for a in items{targeted_expr(a,env,sums,reads,writes);},
        Expr::OwnedArray{length}=>targeted_expr(length,env,sums,reads,writes),
        Expr::Unary{value,..}=>targeted_expr(value,env,sums,reads,writes),
        Expr::Binary{left,right,..}=>for a in [left,right]{targeted_expr(a,env,sums,reads,writes);},
        Expr::Conditional{cond,yes,no}=>for a in [cond,yes,no]{targeted_expr(a,env,sums,reads,writes);},
        Expr::Call{function,args}=>{
            for a in args{targeted_expr(a,env,sums,reads,writes);}
            if let Some(e)=sums.get(function){
                instantiate(reads,&e.parameter_reads,args,env);
                instantiate(writes,&e.parameter_writes,args,env);
            }
        }
        _=>{}
    }
}
fn targeted_stmts(xs:&[Stmt],env:&Env,sums:&BTreeMap<String,Effect>,reads:&mut Targets,writes:&mut Targets){
    for s in xs{match &s.node{
        Statement::Let{value,..}|Statement::Assign{value,..}|Statement::Return{value}|Statement::Eval{value}=>targeted_expr(value,env,sums,reads,writes),
        Statement::Set{object,field,value}|Statement::UpdateField{object,field,value,..}=>{
            access(writes,field,object,env);
            if matches!(&s.node,Statement::UpdateField{..}){access(reads,field,object,env);}
            targeted_expr(object,env,sums,reads,writes);targeted_expr(value,env,sums,reads,writes);
        }
        Statement::SetIndex{object,index,value}=>{
            access(writes,&format!("{}{}", "$axs$",index),object,env);
            targeted_expr(object,env,sums,reads,writes);targeted_expr(value,env,sums,reads,writes);
        }
        Statement::SetDynamicIndex{object,index,value}=>for a in [object,index,value]{targeted_expr(a,env,sums,reads,writes);},
        Statement::If{cond,yes,no}=>{targeted_expr(cond,env,sums,reads,writes);targeted_stmts(yes,env,sums,reads,writes);targeted_stmts(no,env,sums,reads,writes);}
        Statement::While{cond,body}=>{targeted_expr(cond,env,sums,reads,writes);targeted_stmts(body,env,sums,reads,writes);}
        Statement::Block{body}=>targeted_stmts(body,env,sums,reads,writes),
        _=>{}
    }}
}
pub fn region_targets(xs:&[Stmt],seed:&Env,sums:&BTreeMap<String,Effect>)->(Targets,Targets){
    let env=closure(xs,seed);let mut reads=Targets::new();let mut writes=Targets::new();
    targeted_stmts(xs,&env,sums,&mut reads,&mut writes);(reads,writes)
}
fn infer_parameter_effects(m:&hir::Module,result:&mut BTreeMap<String,Effect>){
    let mut bodies:Vec<(&String,&Vec<Stmt>,Vec<u32>)>=m.functions.iter().map(|f|(&f.name,&f.body,f.params.iter().map(|p|p.id).collect())).collect();
    bodies.extend(m.inline_functions.iter().map(|f|(&f.name,&f.body,f.params.clone())));
    for _ in 0..1024{
        let old=result.clone();let mut changed=false;
        for (name,body,params) in &bodies{
            let seed=params.iter().enumerate().map(|(i,id)|(*id,BTreeSet::from([Some(i)]))).collect();
            let (reads,writes)=region_targets(body,&seed,&old);
            let e=result.get_mut(*name).unwrap();
            let before=(e.parameter_reads.clone(),e.parameter_writes.clone());
            merge_targets(&mut e.parameter_reads,&reads);merge_targets(&mut e.parameter_writes,&writes);
            changed|=before!=(e.parameter_reads.clone(),e.parameter_writes.clone());
        }
        if !changed{return;}
    }
    // Terminate with the already-computed transitive field overapproximation.
    for e in result.values_mut(){
        for f in &e.reads{e.parameter_reads.entry(f.clone()).or_default().insert(None);}
        for f in &e.writes{e.parameter_writes.entry(f.clone()).or_default().insert(None);}
    }
}
