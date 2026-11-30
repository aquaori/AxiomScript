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
