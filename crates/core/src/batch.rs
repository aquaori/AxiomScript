//! Generate a bulk ABI for independently checked scalar numeric functions.
//! The caller owns disjoint, initialized input/output buffers, with respectively
//! rows*arity and rows doubles. The ABI checks row count; host wrappers check
//! actual buffer lengths, alignment, detach state and overlap before entry.
//! This is borrowed buffer interoperability, not general TS array semantics.
use crate::{cir_verify::Verified,cir::Inst,hir::Kind,llvm::Target};
use serde::Serialize;
use std::fmt::Write;
pub const MAX_ROWS:u32=10_000_000;
#[derive(Serialize,Debug)]
pub struct Export{pub name:String,pub arity:usize,pub max_rows:u32,pub buffers:usize,pub ret:Kind,pub soa:bool}
pub fn emit(m:&Verified<'_>,target:Target,checked:bool)->(String,Vec<Export>){
    let mut out=String::new();let mut exports=Vec::new();
    for f in &m.module().functions{
        if !f.exported||f.ret==Kind::Buffer||f.params.is_empty()||f.params.len()>32||f.params.iter().any(|p|matches!(p.kind,Kind::Bool|Kind::ByteBuffer)){continue;}
        let vector_safe=!m.module().functions.iter().any(|g|g.name==format!("soa_{}",f.name)||g.name==format!("{}_soa",f.name))&&f.ret==Kind::Num&&f.params.iter().all(|p|p.kind==Kind::Num)&&f.body.iter().all(|i|matches!(i,Inst::Number{..}|Inst::Boolean{..}|Inst::Unary{..}|Inst::Binary{..}|Inst::Select{..}|Inst::Return{..}))&&!checked;
        let n=f.params.iter().filter(|p|p.kind==Kind::Num).count();
        if n==0{continue;}
        let buffers=f.params.len()-n;let name=&f.name;
        let shared=(0..buffers).map(|i|format!(", ptr %shared{i}, i32 %length{i}")).collect::<String>();
        let ret=if f.ret==Kind::Num{"double"}else{"i32"};
        let attr=if target==Target::Wasm{format!(" \"wasm-export-name\"=\"{name}_batch\"")}else{String::new()};
        let alias=if vector_safe{" noalias"}else{""};
        let _=writeln!(out,"define i32 @axs_batch_{name}(ptr{alias} %input, ptr{alias} %output, i32 %rows{shared}){attr} {{");
        let status=if checked{"  %status = alloca i32, align 4\n  store i32 0, ptr %status, align 4\n"}else{""};
        let tail=if checked{"store"}else{"body"};
        let _=writeln!(out,"entry:\n{status}  %valid = icmp ule i32 %rows, {MAX_ROWS}\n  br i1 %valid, label %setup, label %invalid\ninvalid:\n  ret i32 1\nsetup:\n  br label %loop\nloop:\n  %i = phi i32 [ 0, %setup ], [ %next, %{tail} ]\n  %more = icmp ult i32 %i, %rows\n  br i1 %more, label %body, label %done\nbody:\n  %base = mul i32 %i, {n}");
        let index=if target==Target::Native{"i64"}else{"i32"};
        for j in 0..n{
            let _=writeln!(out,"  %off{j} = add i32 %base, {j}");
            let ix=if target==Target::Native{let _=writeln!(out,"  %wide{j} = zext i32 %off{j} to i64");format!("%wide{j}")}else{format!("%off{j}")};
            let _=writeln!(out,"  %p{j} = getelementptr double, ptr %input, {index} {ix}\n  %v{j} = load double, ptr %p{j}, align 8");
        }
        let mut j=0;let mut b=0;
        let args=f.params.iter().map(|p|if p.kind==Kind::Num{let a=format!("double %v{j}");j+=1;a}else{let a=format!("ptr %shared{b}, i32 %length{b}");b+=1;a}).collect::<Vec<_>>().join(", ");
        let result=if f.ret==Kind::Num{"%v"}else{"%boolean"};
        if checked{
            let _=writeln!(out,"  {result} = call {ret} @axs_checked_{name}(ptr %status, {args})\n  %code = load i32, ptr %status, align 4\n  %failed = icmp ne i32 %code, 0\n  br i1 %failed, label %error, label %store\nerror:\n  %errorcode = add i32 %code, 1\n  ret i32 %errorcode\nstore:");
        }else{let inline=if vector_safe{" alwaysinline"}else{""};
            let _=writeln!(out,"  {result} = call {ret} @axs_fn_{name}({args}){inline}");}
        if f.ret==Kind::Bool{let _=writeln!(out,"  %v = uitofp i32 %boolean to double");}
        let ix=if target==Target::Native{let _=writeln!(out,"  %wideout = zext i32 %i to i64");"%wideout"}else{"%i"};
        let _=writeln!(out,"  %pout = getelementptr double, ptr %output, {index} {ix}\n  store double %v, ptr %pout, align 8\n  %next = add i32 %i, 1\n  br label %loop\ndone:\n  ret i32 0\n}}\n");
        // Separate columnar batch ABI for pure pointwise kernels.
        // Each input column may alias another input; no input may alias
        // output. Independent iterations allow strict FP SIMD without
        // reassociating any reduction or using fast-math.
        if vector_safe{
            let columns=(0..n).map(|j|format!("ptr readonly %col{j}")).collect::<Vec<_>>().join(", ");
            let attr=if target==Target::Wasm{format!(" \"wasm-export-name\"=\"{name}_soa\"")}else{String::new()};
            let _=writeln!(out,"define i32 @axs_batch_soa_{name}({columns}, ptr noalias %output, i32 %rows){attr} {{\nentry:\n  %valid = icmp ule i32 %rows, {MAX_ROWS}\n  br i1 %valid, label %setup, label %invalid\ninvalid:\n  ret i32 1\nsetup:\n  br label %loop\nloop:\n  %i = phi i32 [ 0, %setup ], [ %next, %body ]\n  %more = icmp ult i32 %i, %rows\n  br i1 %more, label %body, label %done\nbody:");
            let ix=if target==Target::Native{let _=writeln!(out,"  %wide = zext i32 %i to i64");"%wide"}else{"%i"};
            for j in 0..n{
                let _=writeln!(out,"  %p{j} = getelementptr double, ptr %col{j}, {index} {ix}\n  %v{j} = load double, ptr %p{j}, align 8");
            }
            let args=(0..n).map(|j|format!("double %v{j}")).collect::<Vec<_>>().join(", ");
            let _=writeln!(out,"  %v = call double @axs_fn_{name}({args}) alwaysinline\n  %pout = getelementptr double, ptr %output, {index} {ix}\n  store double %v, ptr %pout, align 8\n  %next = add i32 %i, 1\n  br label %loop\ndone:\n  ret i32 0\n}}\n");
        }
        exports.push(Export{name:name.clone(),arity:n,max_rows:MAX_ROWS,buffers,ret:f.ret,soa:vector_safe});
    }
    (out,exports)
}
