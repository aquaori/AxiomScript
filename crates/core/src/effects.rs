//! Conservative transitive HIR effects; guides lowering, not a safety certificate.
use crate::hir::{self,Expr,Statement,Stmt};
use serde::Serialize;
use std::collections::{BTreeMap,BTreeSet};
#[derive(Clone,Debug,Default,PartialEq,Eq,Serialize)]
pub struct Effect{
    pub reads:BTreeSet<String>,pub writes:BTreeSet<String>,pub nullable_writes:BTreeSet<String>,
    pub calls:BTreeSet<String>,pub allocates:bool,pub indexed_read:bool,pub indexed_write:bool,
}
impl Effect{
    fn merge(&mut self,e:&Self){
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
    Ok(result)
}
pub fn region(xs:&[Stmt],summaries:&BTreeMap<String,Effect>)->Effect{
    let mut e=local(xs);
    for callee in e.calls.clone(){if let Some(f)=summaries.get(&callee){e.merge(f);}}
    e
}
