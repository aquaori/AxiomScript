//! Conservative identity-erasure analysis for mutable local record bindings.
//! Only field receiver uses are permitted. All replacement literals must
//! have the same field set; lowering additionally checks scalar kinds.
use crate::hir::{Expr,Statement,Stmt,Field};
use std::collections::{BTreeMap,BTreeSet};
pub type Candidates=BTreeMap<u32,BTreeSet<String>>;
fn fields(xs:&[Field])->BTreeSet<String>{xs.iter().map(|f|f.name.clone()).collect()}
fn discover(xs:&[Stmt],out:&mut Candidates){
    for st in xs{match &st.node{
        Statement::Let{id,mutable:true,value:Expr::Object{fields:fs}} if !fs.is_empty()=>{out.insert(*id,fields(fs));}
        Statement::If{yes,no,..}=>{discover(yes,out);discover(no,out);}
        Statement::While{body,..}|Statement::Block{body}=>discover(body,out),
        _=>{}
    }}
}
fn receiver(x:&Expr,bad:&mut BTreeSet<u32>){if !matches!(x,Expr::Var{..}){expr(x,bad);}}
fn expr(x:&Expr,bad:&mut BTreeSet<u32>){
    match x{
        Expr::Var{id}=>{bad.insert(*id);}
        Expr::Get{object,..}=>receiver(object,bad),
        Expr::GetIndex{object,..}=>expr(object,bad),
        Expr::RecordLoad{buffer,index,..}=>{expr(buffer,bad);expr(index,bad);}
        Expr::IndexOr{object,index,fallback}=>{expr(object,bad);expr(index,bad);expr(fallback,bad);}
        Expr::Object{fields}=>for f in fields{expr(&f.value,bad);},
        Expr::Array{items}|Expr::TypedArray{items,..}=>for x in items{expr(x,bad);},
        Expr::OwnedArray{length}=>expr(length,bad),
        Expr::Conditional{cond,yes,no}=>{expr(cond,bad);expr(yes,bad);expr(no,bad);}
        Expr::Unary{value,..}=>expr(value,bad),
        Expr::Binary{left,right,..}=>{expr(left,bad);expr(right,bad);}
        Expr::Call{args,..}=>for x in args{expr(x,bad);},
        Expr::Num{..}|Expr::Bool{..}|Expr::Null=>{}
    }
}
fn scan(xs:&[Stmt],c:&Candidates,bad:&mut BTreeSet<u32>,assigned:&mut BTreeSet<u32>){
    for st in xs{match &st.node{
        Statement::Let{value,..}|Statement::Eval{value}|Statement::Return{value}=>expr(value,bad),
        Statement::Assign{id,value}=>{
            assigned.insert(*id);
            if let Some(expected)=c.get(id){
                if !matches!(value,Expr::Object{fields:fs} if fields(fs)==*expected){bad.insert(*id);}
            }
            expr(value,bad);
        }
        Statement::Set{object,value,..}|Statement::UpdateField{object,value,..}=>{receiver(object,bad);expr(value,bad);}
        Statement::SetIndex{object,value,..}=>{expr(object,bad);expr(value,bad);}
        Statement::SetDynamicIndex{object,index,value}=>{expr(object,bad);expr(index,bad);expr(value,bad);}
        Statement::If{cond,yes,no}=>{expr(cond,bad);scan(yes,c,bad,assigned);scan(no,c,bad,assigned);}
        Statement::While{cond,body}=>{expr(cond,bad);scan(body,c,bad,assigned);}
        Statement::Block{body}=>scan(body,c,bad,assigned),
        Statement::Break|Statement::Continue=>{},
    }}
}
pub fn analyze(xs:&[Stmt])->Candidates{
    let mut c=Candidates::new();discover(xs,&mut c);
    let mut bad=BTreeSet::new();let mut assigned=BTreeSet::new();scan(xs,&c,&mut bad,&mut assigned);
    c.retain(|id,_|!bad.contains(id)&&assigned.contains(id));c
}
