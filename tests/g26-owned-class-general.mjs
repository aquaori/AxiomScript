import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {pathToFileURL} from "node:url";
import {compileOwnedClass} from "../src/native-owned-class.mjs";
const source=`export class OwnerProbe{
 private rows=Array.from({length:4},()=>[] as number[]);private ids=new Map<string,number[]>();private seen=new Uint32Array(4);private generation=1;
 add(key:string,n:number){const ids=this.ids.get(key)??[];ids.push(n);this.ids.set(key,ids);this.rows[n]!.push(n+10);this.seen[n]=this.generation;}
 values(key:string){return (this.ids.get(key)??[]).flatMap((n)=>this.rows[n]??[]);}
 rewrite(key:string,cb:(n:number)=>{x:number}){for(const n of this.ids.get(key)??[])this.seen[n]=cb(n).x;}
 read(n:number){return this.seen[n];}
 clear(){for(const row of this.rows)row.length=0;this.ids.clear();this.seen.fill(0);this.generation=1;}
}`;
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"axs-owner-probe-"));
try{
 const file=path.join(dir,"probe.ts"),out=path.join(dir,"probe.node");fs.writeFileSync(file,source);
 compileOwnedClass(file,{className:"OwnerProbe",methods:["add","values","rewrite","read","clear"],out,opt:"0"});
 const {OwnerProbe}=await import(pathToFileURL(out+".mjs").href);const x=new OwnerProbe();
 x.add("a",1);x.add("a",2);assert.deepEqual(x.values("a"),[11,12]);
 let calls=0;x.rewrite("a",n=>{calls++;return {x:n*7}});assert.equal(calls,2);assert.equal(x.read(1),7);assert.equal(x.read(2),14);
 x.clear();assert.deepEqual(x.values("a"),[]);assert.equal(x.read(1),0);x.dispose();assert.throws(()=>x.read(1),/disposed/);
 const meta=JSON.parse(fs.readFileSync(out+".owned.json","utf8"));assert.equal(meta.backend,"aot-native-owned-arena");assert.equal(meta.gc,false);assert.equal(meta.rc,false);
 console.log("G26_OWNED_GENERAL "+JSON.stringify({mapString:true,nestedArrays:true,typedArray:true,callback:true,dispose:true}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
