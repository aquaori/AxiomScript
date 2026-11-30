use axs_core::{hir,cir,cir_verify,lower,llvm,symbolic,pac,memory,batch,schedule};
use std::io::{self,Read};
use serde_json::json;
fn run()->Result<(),String>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    let mut target=llvm::Target::Native;let mut budget=256usize;let mut verify_only=false;let mut bulk=false;let mut joint=false;let mut induction=true;let mut zero_elision=true;let mut rem_specialization=true;let mut rem_proven_only=true;let mut cache_path:Option<std::path::PathBuf>=None;
    let mut mode=memory::Mode::Auto;let mut frame_budget=65536usize;let mut plan_path:Option<std::path::PathBuf>=None;
    let mut i=0;
    while i<args.len(){match args[i].as_str(){
        "--target"=>{i+=1;target=match args.get(i).map(String::as_str){Some("native")=>llvm::Target::Native,Some("wasm")=>llvm::Target::Wasm,_=>return Err("invalid target".into())};}
        "--budget"=>{i+=1;budget=args.get(i).ok_or("missing budget")?.parse().map_err(|_|"invalid budget")?;}
        "--verify-cir"=>verify_only=true,
        "--batch"=>bulk=true,
        "--joint"=>joint=true,
        "--no-induction"=>induction=false,
        "--no-zero-elision"=>zero_elision=false,
        "--no-rem-specialization"=>rem_specialization=false,
        "--rem-specialization"=>{rem_specialization=true;rem_proven_only=false;},
        "--rem-proven-only"=>{rem_specialization=true;rem_proven_only=true;},
        "--memory"=>{i+=1;mode=memory::Mode::parse(args.get(i).ok_or("missing memory mode")?)?;}
        "--frame-budget"=>{i+=1;frame_budget=args.get(i).ok_or("missing frame budget")?.parse().map_err(|_|"invalid frame budget")?;}
        "--memory-plan"=>{i+=1;plan_path=Some(std::path::PathBuf::from(args.get(i).ok_or("missing memory plan path")?));}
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
    let effects=axs_core::effects::summarize(&h)?;
    let c=lower::lower_with_cache(&h,budget,&mut cache)?;
    if joint&&plan_path.is_some(){return Err("joint search and external plan are mutually exclusive".into());}
    let (c,joint_plan,joint_report)=if joint{
        let (c,p,r)=schedule::optimize(c,target,mode,frame_budget,128)?;(c,Some(p),Some(r))
    }else{(c,None,None)};
    let v=cir_verify::verify(&c)?;
    let audit=symbolic::audit(&c).map_err(str::to_owned)?;
    let plan=if let Some(p)=joint_plan{p}else if let Some(path)=plan_path.as_deref(){
        let mut data=String::new();std::fs::File::open(path).map_err(|e|e.to_string())?.take(32*1024*1024+1).read_to_string(&mut data).map_err(|e|e.to_string())?;
        if data.len()>32*1024*1024{return Err("memory plan too large".into());}
        serde_json::from_str::<memory::ModulePlan>(&data).map_err(|e|e.to_string())?
    }else{memory::synthesize(&v,target,mode,frame_budget)?};
    let checked_native=llvm::checked_native(target,&plan,&c);
    let (bulk_code,batch_exports)=if bulk{batch::emit(&v,target,checked_native)}else{(String::new(),Vec::new())};
    let mut code=llvm::emit_config_with_rem(v,target,mode,frame_budget,&plan,induction,zero_elision,rem_specialization,rem_proven_only)?;code.push_str(&bulk_code);
    let exports=c.functions.iter().filter(|f|f.exported).map(|f|json!({"name":f.name,"ret":f.ret,"params":f.params.iter().map(|x|x.kind).collect::<Vec<_>>() })).collect::<Vec<_>>();
    if let Some(p)=cache_path.as_deref(){cache.save(p)?;}
    println!("{}",json!({"version":1,"llvm":code,"cir":c,"exports":exports,"proof_audit":audit,"pac":cache.stats(),"memory_plan":plan,"batch_exports":batch_exports,"checked_native":checked_native,"induction":induction,"zero_elision":zero_elision,"rem_specialization":rem_specialization,"rem_proven_only":rem_proven_only,"joint":joint_report,"effects":effects}));
    Ok(())
}
fn main(){if let Err(e)=run(){eprintln!("AXS compile: {e}");std::process::exit(1);}}
