// Experimental direct V8 scalar boundary for verified persistent CIR.
// The source heap is explicitly owned; ObjectWrap is used solely for the
// existing host object finalization contract, never Ref()/Unref().
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {validateMultiPersistent} from './multi-persistent-facade.mjs';
import {emitSnapshot} from './static-facade.mjs';
const ident=x=>typeof x==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(x);
const bits=x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return b.toString('hex');};
function specFor(r){
 const p=r.hir?.persistent_abi;validateMultiPersistent(p,r.exports);
 if(!ident(p.className)||p.headerLength>4096||p.methods.some(m=>!ident(m.name)||!ident(m.exportName)||m.params.some(q=>q.kind==='record'&&(!q.fields.length||q.fields.length>32||q.fields.some(f=>typeof f.name!=='string'||!['num','bool'].includes(f.kind))))))throw Error('invalid V8 state ABI');
 return p;
}
export function v8StateSource(r,{fast=false}={}){
 const p=specFor(r),vs=p.vectors,n=vs.length,h=p.headerLength,symbol=r.checked_native?'axs_checked_':'axs_fn_';
 const c=['#include <node.h>','#include <node_object_wrap.h>','#include <stdint.h>','#include <stdlib.h>','#include <string.h>','#include <new>',
 ...(fast?['#include <v8-fast-api-calls.h>']:[]),
 'using namespace v8; using Info=FunctionCallbackInfo<Value>;',
 'static Local<String> str(Isolate*i,const char*s){return String::NewFromUtf8(i,s,NewStringType::kInternalized).ToLocalChecked();}',
 'static void type(const Info&a,const char*s){a.GetIsolate()->ThrowException(Exception::TypeError(str(a.GetIsolate(),s)));}',
 'static void err(const Info&a,const char*s){a.GetIsolate()->ThrowException(Exception::Error(str(a.GetIsolate(),s)));}',
 'static void range(const Info&a,const char*s){a.GetIsolate()->ThrowException(Exception::RangeError(str(a.GetIsolate(),s)));}',
 'static const uint32_t widths['+n+']={'+vs.map(v=>v.width)+'},maxima['+n+']={'+vs.map(v=>v.maxElements)+'},counts['+n+']={'+vs.map(v=>v.countOffset)+'};'];
 for(const m of p.methods){
  const lanes=m.params.flatMap(q=>q.kind==='record'?q.fields.map(f=>f.kind):[q.kind]);
  c.push('extern "C" double '+symbol+m.exportName+'('+[...(r.checked_native?['int32_t*']:[]),'double*','uint32_t',...vs.flatMap(()=>['double*','uint32_t']),...lanes.map(k=>k==='num'?'double':'int'),...(m.kind==='records'?['double*','uint32_t']:[])].join(',')+');');
 }
 c.push('class State final: public node::ObjectWrap {public:',
 'double header['+h+']={};double* data['+n+']={};uint32_t cap['+n+']={};',
 '~State() override {clear();}',
 'void clear(){for(unsigned i=0;i<'+n+';i++){free(data[i]);data[i]=nullptr;cap[i]=0;}}',
 'bool init(){for(unsigned i=0;i<'+n+';i++){cap[i]=4;data[i]=(double*)calloc((size_t)4*widths[i],8);if(!data[i])return false;}',
 ...p.fields.map(f=>'{uint64_t b=UINT64_C(0x'+bits(f.initial)+');memcpy(&header['+f.offset+'],&b,8);}'),
 'return true;}',
 'bool len(unsigned i,uint32_t&v){double x=header[counts[i]];if(!(x>=0&&x<=cap[i]))return false;v=(uint32_t)x;return x==v;}',
 'bool reserve(unsigned i,uint32_t need){if(need<=cap[i])return true;uint32_t next=cap[i]*2;if(next<need)next=need;if(next>maxima[i])next=maxima[i];size_t a=(size_t)cap[i]*widths[i],b=(size_t)next*widths[i];double*p=(double*)realloc(data[i],b*8);if(!p)return false;memset(p+a,0,(b-a)*8);data[i]=p;cap[i]=next;return true;}',
 'static State* get(const Info&a){if(a.This()->InternalFieldCount()!=1){type(a,"AXS foreign state receiver");return nullptr;}State*s=node::ObjectWrap::Unwrap<State>(a.This());if(!s||!s->data[0]){err(a,"AXS state disposed");return nullptr;}return s;}',
 'static void create(const Info&a){if(!a.IsConstructCall()||a.Length()!=0){type(a,"AXS constructor arity");return;}State*s=new(std::nothrow) State();if(!s){err(a,"AXS state allocation");return;}if(!s->init()){delete s;err(a,"AXS state allocation");return;}s->Wrap(a.This());a.GetReturnValue().Set(a.This());}',
 'static void dispose(const Info&a){if(a.Length()!=0){type(a,"AXS state disposal arity");return;}if(a.This()->InternalFieldCount()!=1){type(a,"AXS foreign state receiver");return;}State*s=node::ObjectWrap::Unwrap<State>(a.This());if(!s){type(a,"AXS foreign state receiver");return;}s->clear();}');
 for(const [i,m] of p.methods.entries()){
  const lanes=m.params.flatMap(q=>q.kind==='record'?q.fields.map(f=>f.kind):[q.kind]),args=['s->header',h+'u',...vs.flatMap((v,j)=>['s->data['+j+']','s->cap['+j+']*'+v.width+'u'])];
  c.push('static void call'+i+'(const Info&a){if(a.Length()!='+lanes.length+'){type(a,"AXS state method arity");return;}State*s=get(a);if(!s)return;');
  for(const [j,k] of lanes.entries()){c.push('if(!a['+j+']->'+(k==='num'?'IsNumber':'IsBoolean')+'()){type(a,"AXS state scalar argument");return;}'+(k==='num'?'double':'int')+' x'+j+'=a['+j+'].As<'+(k==='num'?'Number':'Boolean')+'>()->Value();');args.push('x'+j);}
  for(const [j,b] of m.appendBounds.entries())if(n>1||b||m.kind==='records'&&m.resultVector===j){c.push('uint32_t l'+j+';if(!s->len('+j+',l'+j+')){s->clear();err(a,"AXS state invariant");return;}');if(b)c.push('if(l'+j+'>'+vs[j].maxElements+'u-'+b+'u){range(a,"AXS state capacity");return;}if(!s->reserve('+j+',l'+j+'+'+b+'u)){err(a,"AXS state allocation");return;}');}
  if(m.kind==='records'){const j=m.resultVector,v=vs[j];c.push('size_t slots=(size_t)l'+j+'*'+v.width+'u;auto ab=ArrayBuffer::New(a.GetIsolate(),slots*8);auto out=Float64Array::New(ab,0,slots);');args.push('(double*)ab->Data()','(uint32_t)slots');}
  if(r.checked_native)c.push('int32_t status=0;');
  c.push('double ret='+symbol+m.exportName+'('+[...(r.checked_native?['&status']:[]),...args].join(',')+');if('+(r.checked_native?'status||':'')+(m.kind==='records'?'ret!=(double)l'+m.resultVector:m.kind==='bool'?'(ret!=0&&ret!=1)':'ret!=1')+'){s->clear();err(a,"AXS native state contract");return;}');
  if(m.kind==='records')c.push('a.GetReturnValue().Set(out);');if(m.kind==='bool')c.push('a.GetReturnValue().Set(ret==1);');c.push('}');
  if(fast&&m.kind!=='records'){
   const scalarArgs=lanes.map((k,j)=>(k==='num'?'double':'int')+' x'+j);
   const values=['s->header',h+'u',...vs.flatMap((v,j)=>['s->data['+j+']','s->cap['+j+']*'+v.width+'u']),...lanes.map((_,j)=>'x'+j)];
   c.push('static int32_t transition'+i+'(State*s'+(scalarArgs.length?','+scalarArgs.join(','):'')+'){if(!s||!s->data[0])return -4;');
   for(const [j,b] of m.appendBounds.entries())if(n>1||b){
    c.push('uint32_t l'+j+';if(!s->len('+j+',l'+j+')){s->clear();return -3;}');
    if(b)c.push('if(l'+j+'>'+vs[j].maxElements+'u-'+b+'u)return -2;if(!s->reserve('+j+',l'+j+'+'+b+'u))return -5;');
   }
   if(r.checked_native)c.push('int32_t status=0;');
   c.push('double ret='+symbol+m.exportName+'('+[...(r.checked_native?['&status']:[]),...values].join(',')+');if('+(r.checked_native?'status||':'')+(m.kind==='bool'?'(ret!=0&&ret!=1)':'ret!=1')+'){s->clear();return -3;}return '+(m.kind==='bool'?'(int32_t)ret':'0')+';}');
   c.push('static void status'+i+'(const Info&a){if(a.Length()!='+lanes.length+'){type(a,"AXS state method arity");return;}State*s=get(a);if(!s)return;');
   for(const [j,k] of lanes.entries())c.push('if(!a['+j+']->'+(k==='num'?'IsNumber':'IsBoolean')+'()){type(a,"AXS state scalar argument");return;}'+(k==='num'?'double':'int')+' x'+j+'=a['+j+'].As<'+(k==='num'?'Number':'Boolean')+'>()->Value();');
   c.push('a.GetReturnValue().Set(transition'+i+'(s'+lanes.map((_,j)=>',x'+j).join('')+'));}');
   // V8 authenticates the receiver via the same signature as the slow
   // callback. Explicit type checks retain the strict raw scalar contract.
   // Fallback is requested only before any CIR transition.
   c.push('static int32_t fast'+i+'(Local<Object> receiver'+lanes.map((_,j)=>',Local<Value> a'+j).join('')+',FastApiCallbackOptions&opts){if(receiver->InternalFieldCount()!=1){opts.fallback=true;return 0;}State*s=node::ObjectWrap::Unwrap<State>(receiver);');
   for(const [j,k] of lanes.entries())c.push('if(!a'+j+'->'+(k==='num'?'IsNumber':'IsBoolean')+'()){opts.fallback=true;return 0;}'+(k==='num'?'double':'int')+' x'+j+'=a'+j+'.As<'+(k==='num'?'Number':'Boolean')+'>()->Value();');
   c.push('return transition'+i+'(s'+lanes.map((_,j)=>',x'+j).join('')+');}');
  }

 }
 c.push('};','NODE_MODULE_INIT(){Isolate*i=context->GetIsolate();auto t=FunctionTemplate::New(i,State::create);t->SetClassName(str(i,"AXSState"));t->InstanceTemplate()->SetInternalFieldCount(1);auto sig=Signature::New(i,t);',
 't->PrototypeTemplate()->Set(str(i,"dispose"),FunctionTemplate::New(i,State::dispose,Local<Value>(),sig));',
 ...p.methods.map((m,i)=>'t->PrototypeTemplate()->Set(str(i,"'+m.name+'"),FunctionTemplate::New(i,State::call'+i+',Local<Value>(),sig));'),
 ...(fast?p.methods.flatMap((m,i)=>m.kind==='records'?[]:['static const CFunction f'+i+'=CFunction::Make(State::fast'+i+');','t->PrototypeTemplate()->Set(str(i,"__axs_fast_'+i+'"),FunctionTemplate::New(i,State::status'+i+',Local<Value>(),sig,'+m.params.flatMap(q=>q.kind==='record'?q.fields:[q]).length+',ConstructorBehavior::kThrow,SideEffectType::kHasSideEffect,&f'+i+'));']):[]),

 'exports->Set(context,str(i,"State"),t->GetFunction(context).ToLocalChecked()).Check();}');
 return c.join('\n')+'\n';
}
export function linkV8State(r,out,{opt='3',lookup=false,fastHeader}={}){
 const p=specFor(r);
 if(process.platform!=='linux'||!['x64','arm64'].includes(process.arch)||!/^[0-3]$/.test(opt))throw Error('unsupported V8 state build');
 const headers=path.resolve(path.dirname(process.execPath),'../include/node');if(!fs.existsSync(path.join(headers,'node_object_wrap.h')))throw Error('matching Node headers missing');
 const fast=!!fastHeader;if(fast&&(process.version!=='v22.23.5'||process.versions.v8!=='12.4.254.21-node.57'||createHash('sha256').update(fs.readFileSync(fastHeader)).digest('hex')!=='f76b4fa7d7af6968f9a3bee4e947cb4d181a7d1b6a116c21b11e5cb54c66ec6c'))throw Error('V8 Fast API experiment requires the exact pinned release header');
 out=path.resolve(out);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out+'.ll',r.llvm);fs.writeFileSync(out+'.cc',v8StateSource(r,{fast}));
 const compile=spawnSync(process.env.CLANGXX||'clang++',['-std=c++17','-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-flto','-fuse-ld=lld','-Wl,-Bsymbolic-functions','-DNODE_GYP_MODULE_NAME=axs_v8_state','-I',headers,...(fast?['-I',path.dirname(path.resolve(fastHeader))]:[]),out+'.ll',out+'.cc','-o',out],{encoding:'utf8',timeout:120000});if(compile.status!==0||compile.error)throw Error(compile.error?.message||compile.stderr);
 const src=["import {createRequire} from 'node:module';import {types} from 'node:util';","const {State}=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");Object.freeze(State.prototype);","const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);","export class "+p.className+"{#raw;constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#raw=new State();}dispose(){if(this.#raw){this.#raw.dispose();this.#raw=null;}}"];
 for(const [i,m] of p.methods.entries()){
  const params=m.params.map((_,j)=>'a'+j),args=[],lines=[m.name+'('+params.join(',')+'){if(!this.#raw)throw Error("AXS persistent instance disposed");if(arguments.length>'+params.length+')throw new TypeError("AXS persistent method arity");'];
  for(const [j,q] of m.params.entries()){
   const a=params[j];if(Object.hasOwn(q,'default'))lines.push('if('+a+'===undefined)'+a+'='+ (q.kind==='num'?(Number.isNaN(q.default)?'NaN':Object.is(q.default,-0)?'-0':String(q.default)):String(q.default))+';');
   if(['num','bool'].includes(q.kind))lines.push('if(typeof '+a+'!=='+JSON.stringify(q.kind==='num'?'number':'boolean')+')throw new TypeError("AXS persistent scalar argument");');
   const s=emitSnapshot(q,a,'p'+j,{lookup});if(!s)throw Error('invalid V8 state parameter');lines.push(...s.lines);args.push(...s.args);
  }
  lines.push('const r=this.#raw.'+(fast&&m.kind!=='records'?'__axs_fast_'+i:m.name)+'('+args.join(',')+');');
  if(fast&&m.kind!=='records'){lines.push('if(r===-2)throw new RangeError("AXS state capacity");if(r===-5)throw Error("AXS state allocation");if(r<0){this.dispose();throw Error("AXS state contract violation");}');if(m.kind==='bool')lines.push('return r===1;');}else if(m.kind==='bool')lines.push('return r;');
  if(m.kind==='records'){const v=p.vectors[m.resultVector];lines.push('const len=r.length/'+v.width+',rows=new Array(len);for(let j=0;j<len;j++){const k=j*'+v.width+';rows[j]={'+v.fields.map((f,k)=>JSON.stringify(f.name)+':r[k+'+k+']').join(',')+'};}return rows;');}
  src.push(...lines,'}');
 }
 src.push('}');fs.writeFileSync(out+'.class.mjs',src.join('\n')+'\n');return out;
}
