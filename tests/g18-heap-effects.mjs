import assert from 'node:assert/strict';import {analyzeSemanticHIR} from '../src/semantic.mjs';
const v=id=>({op:'var',id}),n={op:'num',bits:'3ff0000000000000'},call=(f,...args)=>({op:'call',function:f,args}),r=value=>({op:'return',value}),letv=(id,value)=>({op:'let',id,mutable:true,value}),obj=()=>({op:'object',fields:[{name:'x',value:n}]}),write=(object,value)=>({op:'set',object,field:'x',value});
const hir={version:1,functions:[{name:'run',exported:true,params:[{id:1,kind:'num'}],ret:'num',body:[letv(2,obj()),letv(3,obj()),letv(4,v(2)),{op:'if',cond:{op:'binary',operator:'>',left:v(1),right:n},yes:[{op:'assign',id:4,value:v(3)}],no:[]},letv(5,call('relay',v(4),v(2))),{op:'while',cond:{op:'bool',value:false},body:[{op:'assign',id:4,value:v(3)},{op:'eval',value:call('mutate',v(4),v(2))}]},r(n)]}],inline_functions:[
 {name:'relay',params:[10,11],body:[{op:'eval',value:call('mutate',v(10),v(11))},r(v(10))]},
 {name:'mutate',params:[12,13],body:[write(v(12),v(13)),r(v(12))]},
 {name:'recursive',params:[14],body:[{op:'if',cond:{op:'bool',value:true},yes:[r(v(14))],no:[r(call('recursive',v(14)))]}]}
]};
const rep=analyzeSemanticHIR(hir),get=n=>rep.heapEffects.functions.find(f=>f.name===n),run=get('run'),relay=get('relay'),rec=get('recursive');
const a='a:run:body.0.value',b='a:run:body.1.value';
assert.deepEqual(relay.returns,['p:0']);assert(relay.writes.some(x=>x[0]==='p:0'&&x[1]==='x'));assert(relay.stores.some(x=>x[0]==='p:0'&&x[2]==='p:1'));
assert(run.writes.some(x=>x[0]===a));assert(run.writes.some(x=>x[0]===b));assert(run.stores.some(x=>x[0]===b&&x[2]===a));assert.deepEqual(rec.returns,['p:0']);
assert.deepEqual(analyzeSemanticHIR(hir).heapEffects,rep.heapEffects);
assert(run.allocations.includes(a)&&run.allocations.includes(b));assert(run.calls.includes('relay')&&run.calls.includes('mutate'));
console.log('G18_HTE '+JSON.stringify({checks:10,rounds:rep.heapEffects.rounds,work:rep.heapEffects.work,scope:rep.heapEffects.scope}));

// R2 E3 (bounded first falsification experiment). A separate concrete
// interpreter executes structured HIR, with distinct allocation instances,
// actual branches and call stacks. It does not consume the abstract CFG or
// invoke summarizeHeapEffects. Compare observed root effects against the
// MAY summary; unknown is a wildcard, not evidence of precision.
function concrete(hir,args){
 const fs=new Map([...hir.functions,...hir.inline_functions??[]].map(f=>[f.name,f]));
 const log={reads:[],writes:[],stores:[],allocations:[],calls:[],returns:[]};
 const heap=new Map();let next=0,steps=0;
 const tick=()=>{if(++steps>10000)throw Error('concrete experiment step budget');};
 const origin=x=>x===null?'null':typeof x==='object'?heap.get(x.id).site:'scalar';
 function invoke(f,args){
  const env=new Map(f.params.map((p,i)=>[typeof p==='number'?p:p.id,args[i]]));
  function e(x,at){
   tick();const sub=(v,k)=>e(v,at+'.'+k);
   switch(x.op){
    case 'num':return Buffer.from(x.bits,'hex').readDoubleBE();
    case 'bool':return x.value;
    case 'null':return null;
    case 'var':assert(env.has(x.id));return env.get(x.id);
    case 'object':{
     const site='a:'+f.name+':'+at,id=next++,row={site,fields:new Map()},ref={id};
     heap.set(id,row);log.allocations.push(site);
     for(const [i,p] of x.fields.entries()){const val=sub(p.value,'fields.'+i);row.fields.set(p.name,val);log.stores.push([site,p.name,origin(val)]);}
     return ref;
    }
    case 'get':{const o=sub(x.object,'object'),row=heap.get(o.id);assert(row.fields.has(x.field));log.reads.push([row.site,x.field]);return row.fields.get(x.field);}
    case 'conditional':return sub(x.cond,'cond')?sub(x.yes,'yes'):sub(x.no,'no');
    case 'binary':{const a=sub(x.left,'left'),b=sub(x.right,'right');switch(x.operator){case '+':return a+b;case '<':return a<b;case '===':return a===b;default:throw Error('unsupported concrete binary');}}
    case 'call':{const a=x.args.map((v,i)=>sub(v,'args.'+i));log.calls.push(x.function);return invoke(fs.get(x.function),a);}
    default:throw Error('unsupported concrete expression '+x.op);
   }
  }
  function block(xs,at){
   for(const [i,s] of xs.entries()){
    tick();const loc=at+'.'+i,sub=(v,k)=>e(v,loc+'.'+k);
    switch(s.op){
     case 'let':case 'assign':env.set(s.id,sub(s.value,'value'));break;
     case 'set':{const o=sub(s.object,'object'),val=sub(s.value,'value'),row=heap.get(o.id);row.fields.set(s.field,val);log.writes.push([row.site,s.field]);log.stores.push([row.site,s.field,origin(val)]);break;}
     case 'eval':sub(s.value,'value');break;
     case 'if':{const k=sub(s.cond,'cond')?'yes':'no',r=block(s[k],loc+'.'+k);if(r)return r;break;}
     case 'while':while(sub(s.cond,'cond')){const r=block(s.body,loc+'.body');if(r?.kind==='return')return r;if(r?.kind==='break')break;}break;
     case 'break':case 'continue':return {kind:s.op};
     case 'return':return {kind:'return',value:sub(s.value,'value')};
     default:throw Error('unsupported concrete statement '+s.op);
    }
   }
  }
  const result=block(f.body,'body');assert.equal(result?.kind,'return');return result.value;
 }
 log.returns.push(origin(invoke(fs.get('run'),args)));
 return {...log,instances:next};
}
function covered(summary,trace){
 for(const k of ['allocations','calls','returns'])for(const fact of trace[k])assert(summary[k].includes(fact)||k==='returns'&&summary[k].includes('unknown'),'missing '+k+' '+fact);
 for(const k of ['reads','writes','stores'])for(const fact of trace[k])assert(summary[k].some(row=>row.length===fact.length&&row.every((v,i)=>v===fact[i]||i!==1&&v==='unknown')),'missing '+k+' '+JSON.stringify(fact));
}
const c=x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return {op:'num',bits:b.toString('hex')};};
const op=(operator,left,right)=>({op:'binary',operator,left,right});
const read=(object,field)=>({op:'get',object,field});
const record=value=>({op:'object',fields:[{name:'x',value}]});
let seed=0x39bba11d;const rnd=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
let programs=0,executions=0,instances=0,mutationDetected=0,observedFacts=0,unknownTargets=0;
for(let i=0;i<128;i++){
 const depth=1+rnd(4),limit=1+rnd(5),functions=[],inlines=[];
 // Generate varying chains, actual branch choices and aliases. Each helper
 // can mutate a parameter, read a reference field, allocate a fresh object,
 // and return a selected input or allocation to its caller.
 for(let j=depth-1;j>=0;j--){
  const a=100+j*10,b=a+1,flag=a+2,local=a+3,tmp=a+4;
  const body=[letv(local,record(v(rnd(2)?a:b))),
   {op:'if',cond:v(flag),yes:[write(v(a),v(local))],no:[write(v(b),v(a))]},
   letv(tmp,read(v(local),'x'))];
  if(j+1<depth)body.push({op:'assign',id:tmp,value:call('h'+(j+1),v(tmp),v(rnd(2)?a:b),v(flag))});
  body.push(r({op:'conditional',cond:v(flag),yes:v(rnd(2)?local:tmp),no:v(rnd(2)?a:b)}));
  inlines.push({name:'h'+j,params:[a,b,flag],body});
 }
 const body=[letv(2,record(c(0))),letv(3,record(c(1))),letv(4,v(2)),letv(5,c(0)),
 {op:'while',cond:op('<',v(5),c(limit)),body:[
   {op:'assign',id:4,value:call('h0',v(4),v(rnd(2)?2:3),v(0))},
   {op:'if',cond:v(1),yes:[write(v(3),v(4))],no:[write(v(2),v(4))]},
   {op:'assign',id:5,value:op('+',v(5),c(1))}
 ]},r(c(1))];
 functions.push({name:'run',exported:true,params:[{id:0,kind:'bool'},{id:1,kind:'bool'}],ret:'num',body});
 const module={version:1,functions,inline_functions:inlines};
 const summary=analyzeSemanticHIR(module).heapEffects.functions.find(f=>f.name==='run');programs++;
 for(const a of [false,true])for(const b of [false,true]){
  const trace=concrete(module,[a,b]);covered(summary,trace);executions++;instances+=trace.instances;
  observedFacts+=['reads','writes','stores','allocations','calls','returns'].reduce((n,k)=>n+trace[k].length,0);
  // Removing every write fact must make the independent test fail.
  assert.throws(()=>covered({...summary,writes:[]},trace),/missing writes/);mutationDetected++;
 }
 unknownTargets+=summary.writes.filter(x=>x[0]==='unknown').length;
}
console.log('G18_HTE_E3 '+JSON.stringify({programs,executions,instances,observedFacts,mutationDetected,unknownTargets,scope:'bounded concrete execution vs MAY summaries; no general soundness or reclamation proof; unknown matches conservatively'}));
