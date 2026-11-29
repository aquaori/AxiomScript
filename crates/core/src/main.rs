//! AXS proof batch protocol v1 (whitespace-separated integers).
//! count; for each certificate: n m; n allocation masks; n root masks;
//! m triples (from,to,mask); n keep masks; n drop masks; world mask.
//! No user-provided graph is trusted as a claim about source semantics.
use axs_core::{Graph,Edge,Certificate,verify};
use std::io::{self,Read};

fn parse<T:std::str::FromStr>(it:&mut std::str::SplitWhitespace<'_>)->Result<T,String>{
    it.next().ok_or_else(||"truncated proof".to_owned())?.parse().map_err(|_|"invalid integer".into())
}
fn run()->Result<(),String>{
    let mut input=String::new();
    io::stdin().take(64*1024*1024+1).read_to_string(&mut input).map_err(|e|e.to_string())?;
    if input.len()>64*1024*1024{return Err("proof input too large".into());}
    let mut it=input.split_whitespace();
    let count:usize=parse(&mut it)?;
    if count>100_000{return Err("too many certificates".into());}
    for _ in 0..count {
        let n:usize=parse(&mut it)?;let m:usize=parse(&mut it)?;
        if n>100_000||m>1_000_000{return Err("proof graph budget exceeded".into());}
        let allocated=(0..n).map(|_|parse(&mut it)).collect::<Result<Vec<u64>,_>>()?;
        let roots=(0..n).map(|_|parse(&mut it)).collect::<Result<Vec<u64>,_>>()?;
        let edges=(0..m).map(|_|Ok(Edge{from:parse(&mut it)?,to:parse(&mut it)?,when:parse(&mut it)?})).collect::<Result<Vec<_>,String>>()?;
        let keep=(0..n).map(|_|parse(&mut it)).collect::<Result<Vec<u64>,_>>()?;
        let drop=(0..n).map(|_|parse(&mut it)).collect::<Result<Vec<u64>,_>>()?;
        let worlds=parse(&mut it)?;
        verify(&Graph{worlds,allocated,roots,edges},&Certificate{keep,drop}).map_err(str::to_owned)?;
    }
    if it.next().is_some(){return Err("trailing proof input".into());}
    println!("verified {count} certificates");
    Ok(())
}
fn main(){if let Err(e)=run(){eprintln!("AXS proof: {e}");std::process::exit(1);}}
