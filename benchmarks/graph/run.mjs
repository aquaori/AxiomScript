import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {ts} from '../../src/compiler.mjs';import {compileRegionGraph} from '../../src/region-graph.mjs';
const dir=path.resolve('build/feasibility/graph');fs.mkdirSync(dir,{recursive:true});
const root=path.resolve('benchmarks/graph'),provenance=JSON.parse(fs.readFileSync(path.join(root,'upstream/provenance.json'),'utf8'));
const original=fs.readFileSync(path.join(root,'upstream/dirtyRenderQueue.ts'));
assert.equal(createHash('sha1').update('blob '+original.length+'\0').update(original).digest('hex'),provenance.blob);
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const jsImport=s=>import('data:text/javascript;base64,'+Buffer.from(s).toString('base64'));
let raf;
globalThis.requestAnimationFrame=f=>{raf=f;return 1;};globalThis.cancelAnimationFrame=()=>{raf=undefined;};
const stubs='const reRenderDirtyRect=()=>{};const labEnabled=()=>false;const labMark=()=>{};const labSpanEnd=()=>{};const labSpanStart=()=>{};const LAB_MARK_FRAME_COMMIT="",LAB_SPAN_RENDER_FRAME="";\n';
const originalModule=await jsImport(stubs+transpile(original.toString()).replace(/^import .*;\s*$/gm,''));
function originalDirty(n){
 let total=0,dense=false,fullFrames=0,batchFrames=0;
 const add=r=>total+=r.minX+r.minY+r.maxX+r.maxY+r.width+r.height;
 const q=originalModule.createDirtyRenderQueue(add,()=>{total+=1000000;fullFrames++;},rs=>{batchFrames++;rs.forEach(add);});
 for(let frame=0;frame<n;frame++){
  dense=!dense;let x=0,y=0;
  for(let i=0;i<24;i++){x+=3;if(x>20){x=0;y+=3;}if(y>12)y=0;
   let maxX=x+2,maxY=y+2;if(dense){maxX+=8;maxY+=8;}else if(i>12){maxX+=3;maxY+=3;}
   q.enqueue({minX:x,minY:y,maxX,maxY,width:maxX-x,height:maxY-y});
  }
  const f=raf;raf=undefined;assert.equal(typeof f,'function');f();
 }
 return {total,fullFrames,batchFrames};
}
const cases=[
 {name:'cycle',n:50000,ts:'interface Link{x:number;next:Link|null} export function run(n:number):number{let first:Link|null=null;let tail:Link|null=null;for(let i=0;i<n;i++){const node:Link={x:i,next:null};if(tail!==null){tail.next=node;}else{first=node;}tail=node;}if(tail!==null){tail.next=first;}let s=0;let cur=first;for(let i=0;i<n*4;i++){if(cur!==null){s+=cur.x;cur=cur.next;}}if(cur===first){s+=1;}return s;}',c:'typedef struct N{double x;struct N*next;} N; double run(double n){size_t len=(size_t)n;N*a=malloc((len?len:1)*sizeof(N));if(!a)abort();for(size_t i=0;i<len;i++){a[i].x=i;a[i].next=&a[(i+1==len)?0:i+1];}N*p=a;double s=0;for(size_t i=0;i<len*4;i++){s+=p->x;p=p->next;}free(a);return s+1;}'},
 {name:'wide',n:50000,ts:'interface Node{x:number;a:number;b:number;c:number;d:number;next:Node|null} export function run(n:number):number{let h:Node|null=null;for(let i=0;i<n;i++){const a:Node={x:i,a:i+1,b:i+2,c:i+3,d:i+4,next:h};h=a;}let s=0;for(let pass=0;pass<5;pass++){let cur=h;while(cur!==null){s+=cur.x;cur=cur.next;}}return s;}',c:'typedef struct N{double x,a,b,c,d;struct N*next;} N;double run(double n){size_t len=(size_t)n;N*a=malloc((len?len:1)*sizeof(N));if(!a)abort();for(size_t i=0;i<len;i++){a[i]=(N){i,i+1,i+2,i+3,i+4,i?&a[i-1]:NULL};}double s=0;for(int pass=0;pass<5;pass++)for(N*p=len?&a[len-1]:NULL;p;p=p->next)s+=p->x;free(a);return s;}'},
 {name:'dirty',n:2000,ts:fs.readFileSync(path.join(root,'dirty-rect.ts'),'utf8'),c:'typedef struct R{double minX,minY,maxX,maxY;struct R*next;} R;double run(double n){double total=0;int dense=0;for(double frame=0;frame<n;frame++){R a[24],*head=NULL;int count=0,full=0;double x=0,y=0;dense=!dense;for(int i=0;i<24;i++){x+=3;if(x>20){x=0;y+=3;}if(y>12)y=0;double minX=x,minY=y,maxX=x+2,maxY=y+2;if(dense){maxX+=8;maxY+=8;}else if(i>12){maxX+=3;maxY+=3;}R*prev=NULL,*cur=head;while(cur){R*next=cur->next;if(maxX<cur->minX||minX>cur->maxX||maxY<cur->minY||minY>cur->maxY){prev=cur;cur=next;continue;}minX=fmin(cur->minX,minX);minY=fmin(cur->minY,minY);maxX=fmax(cur->maxX,maxX);maxY=fmax(cur->maxY,maxY);if(!prev)head=next;else prev->next=next;count--;cur=next;}a[i]=(R){minX,minY,maxX,maxY,head};head=&a[i];count++;if(count>8)full=1;}if(full)total+=1000000;else for(R*c=head;c;c=c->next)total+=c->minX+c->minY+c->maxX+c->maxY+(c->maxX-c->minX)+(c->maxY-c->minY);}return total;}'}
];
const clang=process.env.CLANG||'clang',flags=['-O3','-fno-fast-math','-ffp-contract=off'];
function cmd(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||r.stdout);return r.stdout.trim();}
function version(b){try{return cmd(b,['--version']).split('\n')[0];}catch{return null;}}
const versions={node:process.version,clang:version(clang),bun:version('bun'),scriptc:version('scriptc')};
const write=(n,s)=>{const p=path.join(dir,n);fs.writeFileSync(p,s);return p;};
const driver=write('driver.c','#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double run(double n);\nstatic double now(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char **argv){if(argc!=4)return 2;double n=atof(argv[1]);int warm=atoi(argv[2]),samples=atoi(argv[3]);for(int j=0;j<warm+samples;j++){double t=now();double v=run(n+j%7);printf("%.17g %.9g\\n",v,now()-t);}return 0;}');
const jsDriver='const [n,warm,samples]=process.argv.slice(2).map(Number);for(let j=0;j<warm+samples;j++){let t=performance.now();let v=run(n+j%7);console.log(v+" "+(performance.now()-t));}';
const tsDriver='import { performance } from "node:perf_hooks";\nconst n=Number(process.argv[2] ?? "0");const warm=Number(process.argv[3] ?? "0");const samples=Number(process.argv[4] ?? "1");for(let j=0;j<warm+samples;j++){const t=performance.now();const v=run(n+j%7);console.log(v+" "+(performance.now()-t));}';
function stats(x){const s=[...x].sort((a,b)=>a-b);return {medianMs:(s[Math.floor((s.length-1)/2)]+s[Math.ceil((s.length-1)/2)])/2,p95Ms:s[Math.ceil(s.length*.95)-1],p99Ms:s[Math.ceil(s.length*.99)-1],samples:x};}
const rows=[];
for(const c of cases){
 const src=write(c.name+'.ts',c.ts),js=transpile(c.ts),oracleModule=await jsImport(js);
 if(c.name==='dirty')for(const n of [0,1,2,3,4,17,100,2000])assert.equal(oracleModule.run(n),originalDirty(n).total,'original Aevia queue oracle '+n);
 const oracle=Array.from({length:7},(_,i)=>oracleModule.run(c.n+i));
 const engines={},missing={},plans={};
 const attempt=(name,fn)=>{try{engines[name]=fn();}catch(e){missing[name]=String(e).slice(-1600);}};
 engines.v8=[process.execPath,write(c.name+'.mjs',js+'\n'+jsDriver)];
 attempt('c',()=>{const bin=path.join(dir,c.name+'-c');cmd(clang,[...flags,write(c.name+'.c','#include <stddef.h>\n#include <stdlib.h>\n#include <math.h>\n'+c.c),driver,'-lm','-o',bin]);return [bin];});
 for(const [label,layout,prune] of [['auto','auto',true],['aos','aos',true],['soa','soa',true],['aos-full','aos',false],['soa-full','soa',false]])attempt('axs-'+label,()=>{
  const result=compileRegionGraph(src,{layout,prune});plans[label]=result.functions;
  const bin=path.join(dir,c.name+'-'+label),p=write(c.name+'-'+label+'.c',result.c+'\ndouble run(double n){return axs_graph_run(n);}');
  cmd(clang,[...flags,p,driver,'-lm','-o',bin]);return [bin];
 });
 if(versions.bun)attempt('bun-aot',()=>{const bin=path.join(dir,c.name+'-bun');cmd('bun',['build','--compile','--aot',engines.v8[1],'--outfile',bin]);return [bin];});
 if(versions.scriptc)attempt('scriptc',()=>{const bin=path.join(dir,c.name+'-scriptc');cmd('scriptc',['build',write(c.name+'.scriptc.ts',c.ts+'\n'+tsDriver),'--optimization=speed','-o',bin]);return [bin];});
 const required=['v8','c','axs-auto','axs-aos','axs-soa','axs-aos-full','axs-soa-full'];for(const k of required)assert(engines[k],k+' '+missing[k]);
 const raw=Object.fromEntries(Object.keys(engines).map(k=>[k,[]]));
 for(let round=0;round<3;round++)for(let j=0;j<Object.keys(engines).length;j++){
  const names=Object.keys(engines),name=names[(round+j)%names.length],[bin,...args]=engines[name];
  const out=cmd(bin,[...args,String(c.n),'8','20']).split('\n').map(s=>s.trim().split(/\s+/).map(Number));
  assert.equal(out.length,28,name);for(let i=0;i<out.length;i++){assert.equal(out[i][0],oracle[i%7],name+' checksum');assert(Number.isFinite(out[i][1])&&out[i][1]>=0);}
  raw[name].push(out.slice(8).map(x=>x[1]));
 }
 const results=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,stats(v.flat())]));
 for(const [k,[bin,...args]] of Object.entries(engines)){try{const file=path.join(dir,'rss.txt');cmd('/usr/bin/time',['-f','%M','-o',file,bin,...args,String(c.n),'0','1']);results[k].rssKiB=Number(fs.readFileSync(file,'utf8'));}catch{}}
 const row={name:c.name,n:c.n,plans,missing,results,oracle,original:c.name==='dirty'?originalDirty(c.n):null};
 rows.push(row);console.log('G2_GRAPH_CASE '+JSON.stringify({...row,results:Object.fromEntries(Object.entries(results).map(([k,{samples,...v}])=>[k,v]))}));
}
const report={cpu:os.cpus()[0]?.model,versions,provenance,method:'3 independent processes, 8 warmup + 20 timed calls; exact JS check each sample; optional scriptc/Bun failures recorded; C manual contiguous row allocation; Aevia adaptation validated by original queue with scheduler and renderer mocks, no UI measurement',rows};
write('report.json',JSON.stringify(report,null,2));console.log('G2_GRAPH_DONE '+JSON.stringify({cpu:report.cpu,versions,missing:rows.map(x=>({name:x.name,missing:x.missing}))}));
