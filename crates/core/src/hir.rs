//! Versioned, deliberately restricted TypeScript semantic interchange.
use serde::{Deserialize,Serialize};
#[derive(Debug,Clone,Copy,PartialEq,Eq,PartialOrd,Ord,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Kind { Num, Bool, Buffer, ByteBuffer }
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Module {pub version:u32,pub functions:Vec<Function>,#[serde(default)]pub inline_functions:Vec<InlineFunction>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct InlineFunction{pub name:String,pub params:Vec<u32>,pub body:Vec<Stmt>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Function {pub name:String,pub exported:bool,pub params:Vec<Param>,pub ret:Kind,pub body:Vec<Stmt>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Param {pub id:u32,pub kind:Kind}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Field {pub name:String,pub value:Expr}
#[derive(Debug,Clone,Serialize,Deserialize)]
#[serde(tag="op",rename_all="snake_case")]
pub enum Expr {
    Num{bits:String}, Bool{value:bool}, Null, Var{id:u32},
    Object{fields:Vec<Field>}, Array{items:Vec<Expr>}, TypedArray{items:Vec<Expr>,length:Option<u32>}, OwnedArray{length:Box<Expr>}, IndexOr{object:Box<Expr>,index:Box<Expr>,fallback:Box<Expr>}, Get{object:Box<Expr>,field:String}, GetIndex{object:Box<Expr>,index:u32},
    RecordLoad{buffer:Box<Expr>,index:Box<Expr>,stride:usize,field:usize},
    Conditional{cond:Box<Expr>,yes:Box<Expr>,no:Box<Expr>},
    Unary{operator:String,value:Box<Expr>},
    Binary{operator:String,left:Box<Expr>,right:Box<Expr>},
    Call{function:String,args:Vec<Expr>},
}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Stmt {pub span:String,#[serde(flatten)]pub node:Statement}
#[derive(Debug,Clone,Serialize,Deserialize)]
#[serde(tag="op",rename_all="snake_case")]
pub enum Statement {
    Let{id:u32,mutable:bool,value:Expr}, Assign{id:u32,value:Expr},
    Set{object:Expr,field:String,value:Expr}, SetIndex{object:Expr,index:u32,value:Expr}, SetDynamicIndex{object:Expr,index:Expr,value:Expr}, UpdateField{object:Expr,field:String,operator:String,value:Expr},
    If{cond:Expr,yes:Vec<Stmt>,no:Vec<Stmt>},
    While{cond:Expr,body:Vec<Stmt>},
    Block{body:Vec<Stmt>}, Return{value:Expr}, Eval{value:Expr}, Break, Continue,
}
