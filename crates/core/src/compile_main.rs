use axs_core::{hir,cir,cir_verify,lower,llvm,symbolic,pac};
use std::io::{self,Read};
use serde_json::json;
fn run()->Result<(),String>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    let mut target=llvm::Target::Native;let mut budget=256usize;let mut verify_only=false;let mut cache_path:Option<std::path::PathBuf>=None;
    let mut i=0;
    while i<args.len(){match args[i].as_str(){
        "--target"=>{i+=1;target=match args.get(i).map(String::as_str){Some("native")=>llvm::Target::Native,Some("wasm")=>llvm::Target::Wasm,_=>return Err("invalid target".into())};}
        "--budget"=>{i+=1;budget=args.get(i).ok_or("missing budget")?.parse().map_err(|_|"invalid budget")?;}
        "--verify-cir"=>verify_only=true,
        "--proof-cache"=>{i+=1;cache_path=Some(std::path::PathBuf::from(args.get(i).ok_or("missing cache path")?));}
        _=>return Err("unknown option".into()),
    }i+=1;}
    let mut input=String::new();
    io::stdin().take(32*1024*1024+1).read_to_string(&mut input).map_err(|e|e.to_string())?;
    if input.len()>32*1024*1024{return Err("IR input too large".into());}
    if verify_only{
        let m:cir::Module=serde_json::from_str(&input).map_err(|e|e.to_string())?;
        cir_verify::verify(&m)?;
        symbolic::audit(&m).map_err(str::to_owned)?;
        println!("verified CIR structure, types and finite-path memory operations");
        return Ok(());
    }
    let h:hir::Module=serde_json::from_str(&input).map_err(|e|e.to_string())?;
    let mut cache=match cache_path.as_deref(){Some(p)=>pac::Cache::load(p)?,None=>pac::Cache::default()};
    let c=lower::lower_with_cache(&h,budget,&mut cache)?;
    let v=cir_verify::verify(&c)?;
    let audit=symbolic::audit(&c).map_err(str::to_owned)?;
    let code=llvm::emit(v,target);
    let exports=c.functions.iter().filter(|f|f.exported).map(|f|json!({"name":f.name,"ret":f.ret,"params":f.params.iter().map(|x|x.kind).collect::<Vec<_>>() })).collect::<Vec<_>>();
    if let Some(p)=cache_path.as_deref(){cache.save(p)?;}
    println!("{}",json!({"version":1,"llvm":code,"cir":c,"exports":exports,"proof_audit":audit,"pac":cache.stats()}));
    Ok(())
}
fn main(){if let Err(e)=run(){eprintln!("AXS compile: {e}");std::process::exit(1);}}
