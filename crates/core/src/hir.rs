//! Versioned, deliberately restricted TypeScript semantic interchange.
use serde::{Deserialize,Serialize};
#[derive(Debug,Clone,Copy,PartialEq,Eq,PartialOrd,Ord,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Kind { Num, Bool }
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Module {pub version:u32,pub functions:Vec<Function>}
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
    Object{fields:Vec<Field>}, Get{object:Box<Expr>,field:String},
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
    Set{object:Expr,field:String,value:Expr},
    If{cond:Expr,yes:Vec<Stmt>,no:Vec<Stmt>},
    While{cond:Expr,body:Vec<Stmt>},
    Block{body:Vec<Stmt>}, Return{value:Expr}, Eval{value:Expr},
}
