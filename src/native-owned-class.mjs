import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {lowerOwnedModuleGraph} from './owned-module-graph.mjs';
import {emitGraphChild} from './owned-graph-child.mjs';

const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const q=s=>JSON.stringify(s);
const u16lit=s=>'std::u16string({'+Array.from({length:s.length},(_,i)=>s.charCodeAt(i)).join(',')+'})';
const minArity=ps=>ps.reduce((n,p,i)=>!p.initializer&&!p.questionToken?i+1:n,0);
const sanitize=s=>'v_'+String(s).replace(/[^A-Za-z0-9_]/g,'_');
const fail=(sf,n,msg)=>{const p=sf.getLineAndCharacterOfPosition(n.getStart(sf));throw Error('AXS-OWNED '+sf.fileName+':'+(p.line+1)+':'+(p.character+1)+' '+msg);};

function runtime(){
return String.raw`
#include <stdint.h>
#include <stddef.h>
#ifndef AXS_WASM
#include <node_api.h>
#else
typedef uint32_t napi_env;
typedef uint32_t napi_value;
#endif
#include <math.h>
#include <stdlib.h>
#include <algorithm>
#include <cstring>
#include <deque>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>
#ifdef AXS_WASM
static int axs_wasm_status=0;
static void axs_fail_cleanup();
// A single private fault token uses WebAssembly's native EH unwinder.
// There is no general C++ exception ABI in this WASI sysroot. Only this
// checked sentinel can be caught; no user exception object or RTTI crosses it.
static char axs_fault_token;
extern "C" void* __cxa_begin_catch(void*p) noexcept{if(p!=&axs_fault_token)__builtin_trap();return p;}
extern "C" void __cxa_end_catch(){}
[[noreturn]] __attribute__((noinline)) static void axs_fail(){axs_wasm_status=1;__builtin_wasm_throw(0,&axs_fault_token);}
void* operator new(size_t n){void*p=malloc(n?n:1);if(!p)axs_fail();return p;}
void* operator new[](size_t n){void*p=malloc(n?n:1);if(!p)axs_fail();return p;}
void operator delete(void*p) noexcept{free(p);}
void operator delete[](void*p) noexcept{free(p);}
void operator delete(void*p,size_t) noexcept{free(p);}
void operator delete[](void*p,size_t) noexcept{free(p);}
void* operator new(size_t n,const std::nothrow_t&) noexcept{return malloc(n?n:1);}
void* operator new[](size_t n,const std::nothrow_t&) noexcept{return malloc(n?n:1);}
void operator delete(void*p,const std::nothrow_t&) noexcept{free(p);}
void operator delete[](void*p,const std::nothrow_t&) noexcept{free(p);}
static void* axs_aligned(size_t n,std::align_val_t a){size_t x=(size_t)a;if(!x||(x&(x-1))||n>SIZE_MAX-(x-1))return nullptr;size_t padded=((n?n:1)+x-1)&~(x-1);return aligned_alloc(x,padded);}
void* operator new(size_t n,std::align_val_t a){void*p=axs_aligned(n,a);if(!p)axs_fail();return p;}
void* operator new[](size_t n,std::align_val_t a){void*p=axs_aligned(n,a);if(!p)axs_fail();return p;}
void* operator new(size_t n,std::align_val_t a,const std::nothrow_t&) noexcept{return axs_aligned(n,a);}
void* operator new[](size_t n,std::align_val_t a,const std::nothrow_t&) noexcept{return axs_aligned(n,a);}
void operator delete(void*p,std::align_val_t) noexcept{free(p);}
void operator delete[](void*p,std::align_val_t) noexcept{free(p);}
void operator delete(void*p,size_t,std::align_val_t) noexcept{free(p);}
void operator delete[](void*p,size_t,std::align_val_t) noexcept{free(p);}
void operator delete(void*p,std::align_val_t,const std::nothrow_t&) noexcept{free(p);}
void operator delete[](void*p,std::align_val_t,const std::nothrow_t&) noexcept{free(p);}

namespace std{[[noreturn]] void terminate() noexcept{__builtin_trap();}inline namespace __2{[[noreturn]] void __libcpp_verbose_abort(const char*,...){axs_fail();}}}
#endif

struct V; struct Arr; struct Obj; struct MapV; struct SetV; struct U32; struct Str;
enum class K:uint8_t{Undef,Num,Bool,Str,Arr,Obj,Map,Set,U32,Callback,Null};
struct V{
  K k=K::Undef; double n=0; bool b=false; bool perm=false; void*p=nullptr; napi_value cb={};
  static V null(){V v;v.k=K::Null;return v;}
  static V num(double x){V v;v.k=K::Num;v.n=x;return v;}
  static V boolean(bool x){V v;v.k=K::Bool;v.b=x;return v;}
  static V str(Str*x,bool p=false){V v;v.k=K::Str;v.p=x;v.perm=p;return v;}
  static V arr(Arr*x,bool p=false){V v;v.k=K::Arr;v.p=x;v.perm=p;return v;}
  static V obj(Obj*x,bool p=false){V v;v.k=K::Obj;v.p=x;v.perm=p;return v;}
  static V map(MapV*x,bool p=false){V v;v.k=K::Map;v.p=x;v.perm=p;return v;}
  static V set(SetV*x,bool p=false){V v;v.k=K::Set;v.p=x;v.perm=p;return v;}
  static V u32(U32*x,bool p=false){V v;v.k=K::U32;v.p=x;v.perm=p;return v;}
  static V callback(napi_value x){V v;v.k=K::Callback;v.cb=x;return v;}
};
struct Str{bool permanent=false;std::u16string s;};
struct Arr{bool permanent=false;std::vector<V> a;};
struct Key{
  std::vector<char> b;
  Key()=default;Key(const char*s){size_t n=strlen(s);b.assign(s,s+n);b.push_back(0);}Key(const char*s,size_t n){b.assign(s,s+n);b.push_back(0);}
  const char*c_str()const{return b.empty()?"":b.data();}size_t size()const{return b.empty()?0:b.size()-1;}
  bool operator==(const Key&o)const{return size()==o.size()&&!memcmp(c_str(),o.c_str(),size());}
};
struct Owned;
struct GraphLink {
 void*state=nullptr;void(*destroy)(void*)=nullptr;size_t(*live)(void*)=nullptr;Owned*parent=nullptr;
 V(*read)(Owned*,double)=nullptr;std::vector<std::pair<const char*,K>>fields;
 struct Cursor{uint32_t id;void(*close)(void*,uint32_t);};
 std::vector<Cursor> cursors;
 void close_cursor(uint32_t id,void(*fn)(void*,uint32_t)){fn(state,id);auto i=std::find_if(cursors.begin(),cursors.end(),[&](const Cursor&c){return c.id==id&&c.close==fn;});if(i!=cursors.end())cursors.erase(i);}
 void close_all(){for(auto&c:cursors)c.close(state,c.id);cursors.clear();}

 ~GraphLink(){if(state&&destroy){close_all();destroy(state);}}
};
// Stack cursors close on every normal/exceptional native exit. WASM trap
// cleanup closes the same registered cursors without relying on C++ unwinding.
struct GraphCursor {
 GraphLink*g;uint32_t id=0;int(*nextfn)(void*,uint32_t,double*);void(*closefn)(void*,uint32_t);
 GraphCursor(GraphLink*link,uint32_t(*open)(void*),int(*next)(void*,uint32_t,double*),void(*close)(void*,uint32_t)):g(link),nextfn(next),closefn(close){
  if(!g||!g->state)throw std::runtime_error("graph cursor owner");
  g->cursors.reserve(g->cursors.size()+1);id=open(g->state);if(!id)throw std::runtime_error("graph cursor allocation");g->cursors.push_back({id,closefn});
 }
 GraphCursor(const GraphCursor&)=delete;GraphCursor&operator=(const GraphCursor&)=delete;
 ~GraphCursor(){if(id)g->close_cursor(id,closefn);}
 bool next(V&out){double x;int status=nextfn(g->state,id,&x);if(status<0)throw std::runtime_error("graph cursor failed");if(status==0)return false;out=V::num(x);return true;}
};
struct Obj{bool permanent=false;uint32_t ownerTag=0;std::unique_ptr<GraphLink> graph;
  std::vector<std::pair<Key,V>> f;
  V get(const char*k)const{Key q(k);for(const auto&x:f)if(x.first==q)return x.second;return V{};}
  V& ref(const char*k){Key q(k);for(auto&x:f)if(x.first==q)return x.second;f.push_back({q,V{}});return f.back().second;}
  V& ref(const Key&q){for(auto&x:f)if(x.first==q)return x.second;f.push_back({q,V{}});return f.back().second;}
};
struct MapKey{
 bool string=false;std::u16string s;uint64_t n=0;
 bool operator==(const MapKey&x)const{return string==x.string&&(string?s==x.s:n==x.n);}
};
struct MapEntry{MapKey key;V value;uint64_t id;};
struct MapV{bool permanent=false;
 std::vector<MapEntry> entries;uint64_t next=0;
 static uint64_t nk(double x){if(isnan(x))return UINT64_C(0x7ff8000000000000);if(x==0)x=0;uint64_t u;memcpy(&u,&x,8);return u;}
 auto find(const MapKey&k){return std::find_if(entries.begin(),entries.end(),[&](const MapEntry&e){return e.key==k;});}
 bool has(const MapKey&k){return find(k)!=entries.end();}
 V get(const MapKey&k){auto i=find(k);return i==entries.end()?V{}:i->value;}
 void set(const MapKey&k,V v){auto i=find(k);if(i!=entries.end()){i->value=v;return;}if(next==UINT64_MAX)throw std::runtime_error("collection sequence exhausted");entries.push_back({k,v,++next});}
 bool erase(const MapKey&k){auto i=find(k);if(i==entries.end())return false;entries.erase(i);return true;}
 void clear(){entries.clear();}
};
struct SetV{bool permanent=false;MapV keys;};
struct U32{bool permanent=false;std::vector<uint32_t> a;};
struct Arena{
  bool permanent=false; explicit Arena(bool p=false):permanent(p){}
  std::vector<std::unique_ptr<Str>> strings;
  std::vector<std::unique_ptr<Arr>> arrays;
  std::vector<std::unique_ptr<Obj>> objects;
  std::vector<std::unique_ptr<MapV>> maps;
  std::vector<std::unique_ptr<SetV>> sets;
  std::vector<std::unique_ptr<U32>> u32s;
  V str(const std::u16string&s){auto p=std::make_unique<Str>();p->s=s;auto*r=p.get();r->permanent=permanent;strings.push_back(std::move(p));return V::str(r,permanent);}
  V arr(){auto p=std::make_unique<Arr>();auto*r=p.get();r->permanent=permanent;arrays.push_back(std::move(p));return V::arr(r,permanent);}
  V obj(){auto p=std::make_unique<Obj>();auto*r=p.get();r->permanent=permanent;objects.push_back(std::move(p));return V::obj(r,permanent);}
  V map(){auto p=std::make_unique<MapV>();auto*r=p.get();r->permanent=permanent;maps.push_back(std::move(p));return V::map(r,permanent);}
  V set(){auto p=std::make_unique<SetV>();auto*r=p.get();r->permanent=permanent;sets.push_back(std::move(p));return V::set(r,permanent);}
  V u32(size_t n){auto p=std::make_unique<U32>();p->a.assign(n,0);auto*r=p.get();r->permanent=permanent;u32s.push_back(std::move(p));return V::u32(r,permanent);}
  size_t blocks()const{return strings.size()+arrays.size()+objects.size()+maps.size()+sets.size()+u32s.size();}
};
struct OwnerStorage{Arena persistent{true};Arena scratch{false};Arena*current=&scratch;bool busy=false;};
struct Owned{
 std::unique_ptr<OwnerStorage> storage;
 std::vector<std::pair<Key,V>> rootFields;
 Arena&persistent;Arena&scratch;Arena*&current;std::vector<std::pair<Key,V>>&fields;bool&busy;
 Owned():storage(std::make_unique<OwnerStorage>()),persistent(storage->persistent),scratch(storage->scratch),current(storage->current),fields(rootFields),busy(storage->busy){}
 Owned(Owned*s,Obj*o):persistent(s->persistent),scratch(s->scratch),current(s->current),fields(o->f),busy(s->busy){}
};

static Arr* as_arr(V v){if(v.k!=K::Arr)throw std::runtime_error("array expected");return (Arr*)v.p;}
static Obj* as_obj(V v){if(v.k!=K::Obj)throw std::runtime_error("object expected");return (Obj*)v.p;}
static Obj* axs_owner(V v,uint32_t tag){Obj*o=as_obj(v);if(!tag||o->ownerTag!=tag)throw std::runtime_error("child owner type");return o;}
static MapV* as_map(V v){if(v.k!=K::Map)throw std::runtime_error("map expected");return (MapV*)v.p;}
static SetV* as_set(V v){if(v.k!=K::Set)throw std::runtime_error("set expected");return (SetV*)v.p;}
static U32* as_u32(V v){if(v.k!=K::U32)throw std::runtime_error("Uint32Array expected");return (U32*)v.p;}
static double num(V v){if(v.k!=K::Num)throw std::runtime_error("number expected");return v.n;}
static bool truth(V v){if(v.k==K::Bool)return v.b;if(v.k==K::Num)return v.n!=0&&!isnan(v.n);if(v.k==K::Undef||v.k==K::Null)return false;if(v.k==K::Str)return !((Str*)v.p)->s.empty();return true;}
static const std::u16string& strv(V v){if(v.k!=K::Str)throw std::runtime_error("string expected");return ((Str*)v.p)->s;}
static MapKey axs_key(V v){if(v.k==K::Str)return {true,strv(v),0};if(v.k==K::Num)return {false,{},MapV::nk(v.n)};throw std::runtime_error("collection key type");}
static V axs_key_value(Owned*s,const MapKey&k){if(k.string)return s->current->str(k.s);double d;memcpy(&d,&k.n,8);return V::num(d);}
static bool strict_equal(V a,V b){if(a.k!=b.k)return false;switch(a.k){case K::Undef:case K::Null:return true;case K::Num:return a.n==b.n;case K::Bool:return a.b==b.b;case K::Str:return strv(a)==strv(b);default:return a.p==b.p;}}
static bool same_zero(V a,V b){if(a.k!=b.k)return false;if(a.k==K::Num)return a.n==b.n||(isnan(a.n)&&isnan(b.n));return strict_equal(a,b);}
static size_t axs_graph_live(Owned*s){size_t n=0;for(const auto&o:s->persistent.objects)if(o->graph&&o->graph->state&&o->graph->live)n+=o->graph->live(o->graph->state);return n;}
static size_t axs_graph_cursors(Owned*s){size_t n=0;for(const auto&o:s->persistent.objects)if(o->graph)n+=o->graph->cursors.size();return n;}
static V axs_field(Owned*s,const char*k){Key q(k);for(const auto&x:s->fields)if(x.first==q)return x.second;return V{};}
// Region membership follows the stable allocation, not the copied value.
static bool axs_permanent(V v){
 switch(v.k){case K::Str:return ((Str*)v.p)->permanent;case K::Arr:return ((Arr*)v.p)->permanent;case K::Obj:return ((Obj*)v.p)->permanent;case K::Map:return ((MapV*)v.p)->permanent;case K::Set:return ((SetV*)v.p)->permanent;case K::U32:return ((U32*)v.p)->permanent;default:return false;}
}
static V axs_persist(Owned*s,V v);
static void axs_set_field(Owned*s,const char*k,V v){Key q(k);for(auto&x:s->fields)if(x.first==q){x.second=axs_persist(s,v);return;}s->fields.push_back({q,axs_persist(s,v)});}
static V axs_prop(V o,const char*k){
 if(o.k==K::Undef||o.k==K::Null)throw std::runtime_error("nullish property access");
 if(o.k==K::Obj){auto*p=as_obj(o);if(p->ownerTag)throw std::runtime_error("child owner escape");return p->get(k);}
 if(!strcmp(k,"size")){
  if(o.k==K::Map)return V::num((double)as_map(o)->entries.size());
  if(o.k==K::Set)return V::num((double)as_set(o)->keys.entries.size());
 }
 if(!strcmp(k,"length")){
  if(o.k==K::Arr)return V::num((double)as_arr(o)->a.size());
  if(o.k==K::U32)return V::num((double)as_u32(o)->a.size());
  if(o.k==K::Str)return V::num((double)strv(o).size());
 }
 throw std::runtime_error("property access unsupported");
}
static void axs_set_prop(Owned*s,V o,const char*k,V v){Obj*p=as_obj(o);if(p->ownerTag)throw std::runtime_error("child owner escape");p->ref(k)=axs_permanent(o)?axs_persist(s,v):v;}
static V axs_index(V o,V i){
 double d=num(i);if(!isfinite(d)||d<0||floor(d)!=d||d>4294967294.0)return V{};size_t n=(size_t)d;
 if(o.k==K::Arr){auto&a=as_arr(o)->a;return n<a.size()?a[n]:V{};}
 if(o.k==K::U32){auto&a=as_u32(o)->a;return n<a.size()?V::num(a[n]):V{};}
 throw std::runtime_error("index unsupported");
}
static uint32_t axs_u32(double x){if(!isfinite(x)||x==0)return 0;double y=fmod(trunc(x),4294967296.0);if(y<0)y+=4294967296.0;return (uint32_t)y;}
// Internal Graph record ABI: every record belongs to the enclosing scratch
// call region, and no host JS callback is used for this closure.
static V axs_graph_prop(V v,const char*k){if(v.k!=K::Obj||as_obj(v)->ownerTag)return V{};return as_obj(v)->get(k);}
static V axs_graph_index(V v,double d){if(v.k!=K::Arr||!isfinite(d)||d<0||floor(d)!=d||d>4294967294.0)return V{};auto&a=as_arr(v)->a;return d<(double)a.size()?a[(size_t)d]:V{};}
static double axs_graph_bits(uint64_t u){double d;memcpy(&d,&u,8);return d;}
static int axs_graph_bool(V v){if(v.k!=K::Bool)throw std::runtime_error("boolean expected");return v.b;}
static uintptr_t axs_graph_read(uintptr_t raw,double ref){
 auto*g=(GraphLink*)raw;if(!g||!g->parent||!g->read)return 0;
 V key=g->read(g->parent,ref);if(key.k!=K::Obj||as_obj(key)->ownerTag)return 0;
 V r=g->parent->scratch.arr();for(const auto&f:g->fields){V v=axs_graph_prop(key,f.first);if(v.k!=f.second)return 0;as_arr(r)->a.push_back(v);}return (uintptr_t)as_arr(r);
}
extern "C" uintptr_t axs_host_callback_call(uintptr_t raw,double ref){
#ifndef AXS_WASM
 try{return axs_graph_read(raw,ref);}catch(...){return 0;}
#else
 return axs_graph_read(raw,ref);
#endif
}
extern "C" double axs_host_callback_num(uintptr_t raw,uint32_t field){
 auto*r=(Arr*)raw;if(!r||field>=r->a.size())return 0;V v=r->a[field];return v.k==K::Bool?(v.b?1.0:0.0):v.k==K::Num?v.n:0;
}
static uint32_t axs_codepoint(const std::u16string&s,size_t&i){
 uint32_t x=s[i++];if(x>=0xd800&&x<=0xdbff){if(i<s.size()&&s[i]>=0xdc00&&s[i]<=0xdfff)return 0x10000+((x-0xd800)<<10)+(s[i++]-0xdc00);return 0xfffd;}return x>=0xdc00&&x<=0xdfff?0xfffd:x;
}
extern "C" int axs_host_callback_str_cmp(uintptr_t la,uint32_t lf,uintptr_t ra,uint32_t rf){
 auto*l=(Arr*)la;auto*r=(Arr*)ra;if(!l||!r||lf>=l->a.size()||rf>=r->a.size()||l->a[lf].k!=K::Str||r->a[rf].k!=K::Str)return 0;
 const auto&a=strv(l->a[lf]);const auto&b=strv(r->a[rf]);size_t i=0,j=0;while(i<a.size()&&j<b.size()){uint32_t x=axs_codepoint(a,i),y=axs_codepoint(b,j);if(x!=y)return x<y?-1:1;}return i<a.size()?1:j<b.size()?-1:0;
}
static void axs_set_index(Owned*s,V o,V i,V x){
 double d=num(i);if(!isfinite(d)||d<0||floor(d)!=d||d>4294967294.0)throw std::runtime_error("index");size_t n=(size_t)d;
 if(o.k==K::Arr){auto&a=as_arr(o)->a;if(n>=a.size())a.resize(n+1);a[n]=axs_permanent(o)?axs_persist(s,x):x;return;}
 if(o.k==K::U32){auto&a=as_u32(o)->a;if(n>=a.size())throw std::runtime_error("typed index");a[n]=axs_u32(num(x));return;}
 throw std::runtime_error("index write unsupported");
}
static void axs_set_length(V o,V x){
 double d=num(x);if(!isfinite(d)||d<0||floor(d)!=d||d>4294967295.0)throw std::runtime_error("length");
 size_t n=(size_t)d;if(o.k==K::Arr){as_arr(o)->a.resize(n);return;}throw std::runtime_error("length write unsupported");
}

template<class T>static void axs_move_region(std::vector<std::unique_ptr<T>>&src,std::vector<std::unique_ptr<T>>&dst,T*p){
 auto i=std::find_if(src.begin(),src.end(),[p](const auto&x){return x.get()==p;});
 if(i==src.end())throw std::runtime_error("invalid region transfer");
 dst.reserve(dst.size()+1);
 dst.push_back(std::move(*i));src.erase(i);p->permanent=true;
}
static V axs_persist(Owned*s,V v);
static void axs_check_transfer(V v,std::vector<void*>&seen){
 if(v.k==K::Callback)throw std::runtime_error("callback cannot persist");
 if(v.k==K::Undef||v.k==K::Null||v.k==K::Num||v.k==K::Bool||axs_permanent(v))return;
 if(std::find(seen.begin(),seen.end(),v.p)!=seen.end())throw std::runtime_error("cyclic scratch transfer unsupported");
 if(seen.size()>128)throw std::runtime_error("transfer depth");
 seen.push_back(v.p);
 if(v.k==K::Arr)for(V x:as_arr(v)->a)axs_check_transfer(x,seen);
 if(v.k==K::Obj)for(auto&kv:as_obj(v)->f)axs_check_transfer(kv.second,seen);
 if(v.k==K::Map)for(auto&kv:as_map(v)->entries)axs_check_transfer(kv.value,seen);
 seen.pop_back();
}
static void axs_transfer(Owned*s,V v){
 if(v.k==K::Undef||v.k==K::Null||v.k==K::Num||v.k==K::Bool||axs_permanent(v))return;
 // Move children before the container, using a prevalidated acyclic graph.
 switch(v.k){
 case K::Str:axs_move_region(s->scratch.strings,s->persistent.strings,(Str*)v.p);break;
 case K::Arr:for(V x:as_arr(v)->a)axs_transfer(s,x);axs_move_region(s->scratch.arrays,s->persistent.arrays,as_arr(v));break;
 case K::Obj:for(auto&kv:as_obj(v)->f)axs_transfer(s,kv.second);axs_move_region(s->scratch.objects,s->persistent.objects,as_obj(v));break;
 case K::Map:for(auto&kv:as_map(v)->entries)axs_transfer(s,kv.value);axs_move_region(s->scratch.maps,s->persistent.maps,as_map(v));break;
 case K::Set:axs_move_region(s->scratch.sets,s->persistent.sets,as_set(v));break;
 case K::U32:axs_move_region(s->scratch.u32s,s->persistent.u32s,as_u32(v));break;
 default:throw std::runtime_error("callback cannot persist");
 }
}
static V axs_persist(Owned*s,V v){
 if(v.k==K::Undef||v.k==K::Null||v.k==K::Num||v.k==K::Bool||axs_permanent(v))return v;
 std::vector<void*> seen;axs_check_transfer(v,seen);
 axs_transfer(s,v);return v;
}
static V axs_empty_copy(Arena&next,V v,std::vector<std::pair<V,V>>&identities){
 if(v.p){auto i=std::find_if(identities.begin(),identities.end(),[v](const auto&x){return x.first.k==v.k&&x.first.p==v.p;});if(i!=identities.end())return i->second;}
 V w;
 switch(v.k){
 case K::Num:case K::Bool:case K::Undef:case K::Null:return v;
 case K::Str:w=next.str(strv(v));break;
 case K::Map:if(!as_map(v)->entries.empty())throw std::runtime_error("reset map not empty");w=next.map();break;
 case K::Set:if(!as_set(v)->keys.entries.empty())throw std::runtime_error("reset set not empty");w=next.set();break;
 case K::U32:for(auto x:as_u32(v)->a)if(x)throw std::runtime_error("reset typed array not zero");w=next.u32(as_u32(v)->a.size());break;
 case K::Arr:
  w=next.arr();identities.push_back({v,w});
  for(V row:as_arr(v)->a){if(row.k!=K::Arr||!as_arr(row)->a.empty())throw std::runtime_error("reset row not empty");as_arr(w)->a.push_back(axs_empty_copy(next,row,identities));}
  return w;
 case K::Obj:
  if(!as_obj(v)->ownerTag)throw std::runtime_error("reset non-owner object");
  if(as_obj(v)->graph&&!as_obj(v)->graph->cursors.empty())throw std::runtime_error("reset with live child cursor");
  w=next.obj();as_obj(w)->ownerTag=as_obj(v)->ownerTag;identities.push_back({v,w});
  for(const auto&kv:as_obj(v)->f)as_obj(w)->f.push_back({kv.first,axs_empty_copy(next,kv.second,identities)});
  return w;
 default:throw std::runtime_error("reset field unsupported");
 }
 if(v.p)identities.push_back({v,w});return w;
}
static void axs_owner_reset(Owned*self,napi_env){
 if(!self->storage)throw std::runtime_error("reset requires root owner");
 Arena next(true);std::vector<std::pair<Key,V>> fields;std::vector<std::pair<V,V>> identities;
 for(const auto&kv:self->fields)fields.push_back({kv.first,axs_empty_copy(next,kv.second,identities)});
 // Preflight allocation and shape checks above are complete. Move uniquely-owned
 // graph links without allocating or changing their root receiver identity.
 for(const auto&pair:identities)if(pair.first.k==K::Obj&&as_obj(pair.first)->graph)as_obj(pair.second)->graph=std::move(as_obj(pair.first)->graph);
 self->fields=std::move(fields);self->persistent=std::move(next);self->current=&self->scratch;
}
static V axs_unary(const char*op,V a){
 if(!strcmp(op,"!"))return V::boolean(!truth(a));
 if(!strcmp(op,"-"))return V::num(-num(a));
 if(!strcmp(op,"+"))return V::num(num(a));
 throw std::runtime_error("unary unsupported");
}
static V axs_bin(const char*op,V a,V b){

 if(!strcmp(op,"==="))return V::boolean(strict_equal(a,b));
 if(!strcmp(op,"!=="))return V::boolean(!strict_equal(a,b));
 if(!strcmp(op,"+")){if(a.k==K::Str||b.k==K::Str)throw std::runtime_error("string concat unsupported");return V::num(num(a)+num(b));}
 if(!strcmp(op,"-"))return V::num(num(a)-num(b));
 if(!strcmp(op,"*"))return V::num(num(a)*num(b));
 if(!strcmp(op,"/"))return V::num(num(a)/num(b));
 if(!strcmp(op,"<"))return V::boolean(num(a)<num(b));
 if(!strcmp(op,"<="))return V::boolean(num(a)<=num(b));
 if(!strcmp(op,">"))return V::boolean(num(a)>num(b));
 if(!strcmp(op,">="))return V::boolean(num(a)>=num(b));
 throw std::runtime_error(std::string("binary unsupported ")+op);
}
// Scoped collection cursors contain only a sequence ID, never an iterator into
// relocatable storage. Delete and clear preserve the monotonic sequence.
static bool axs_next(Owned*s,V v,int mode,uint64_t&cursor,V&out){
 if(v.k==K::Arr&&mode==0){auto&a=as_arr(v)->a;if(cursor>=a.size())return false;out=a[cursor++];return true;}
 MapV*m=nullptr;
 if(v.k==K::Set&&(mode==0||mode==1||mode==2))m=&as_set(v)->keys;
 else if(v.k==K::Map&&(mode==1||mode==2))m=as_map(v);
 else throw std::runtime_error("collection iteration unsupported");
 auto i=std::upper_bound(m->entries.begin(),m->entries.end(),cursor,[](uint64_t id,const MapEntry&e){return id<e.id;});
 if(i==m->entries.end())return false;cursor=i->id;
 out=(v.k==K::Map&&mode==2)?i->value:axs_key_value(s,i->key);return true;
}
static std::vector<V> axs_iter(Owned*s,V v){std::vector<V> out;uint64_t cursor=0;V x;while(axs_next(s,v,0,cursor,x))out.push_back(x);return out;}
static V axs_new_arr(Owned*s,bool perm,std::initializer_list<V> xs={}){V v=(perm?s->persistent:*s->current).arr();for(V x:xs)as_arr(v)->a.push_back(axs_permanent(v)?axs_persist(s,x):x);return v;}
static V axs_object_spread(Owned*s,V dest,V src){
 Obj*d=as_obj(dest);if(d->ownerTag)throw std::runtime_error("child owner spread");
 if(src.k==K::Null||src.k==K::Undef)return dest;
 Obj*o=as_obj(src);if(o->ownerTag)throw std::runtime_error("child owner spread");
 for(const auto&kv:o->f)d->ref(kv.first)=axs_permanent(dest)?axs_persist(s,kv.second):kv.second;
 return dest;
}
static V axs_new_obj(Owned*s,bool perm,std::initializer_list<std::pair<const char*,V>> xs){
 V v=(perm?s->persistent:*s->current).obj();for(auto&x:xs)as_obj(v)->ref(x.first)=axs_permanent(v)?axs_persist(s,x.second):x.second;return v;
}
template<class F>static V axs_reduce(V in,V acc,F fn){
 Arr*a=as_arr(in);const size_t n=a->a.size();for(size_t i=0;i<n;i++){if(i>=a->a.size())continue;V x=a->a[i];acc=fn(acc,x);}return acc;
}
template<class F>static V axs_filter(Owned*s,bool perm,V in,F fn){V o=(perm?s->persistent:*s->current).arr();for(size_t i=0,n=as_arr(in)->a.size();i<n;i++){if(i>=as_arr(in)->a.size())continue;V x=as_arr(in)->a[i];if(truth(fn(x)))as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,x):x);}return o;}
template<class F>static V axs_map_array(Owned*s,bool perm,V in,F fn){V o=(perm?s->persistent:*s->current).arr();for(size_t i=0,n=as_arr(in)->a.size();i<n;i++){if(i>=as_arr(in)->a.size())throw std::runtime_error("sparse map result unsupported");V x=as_arr(in)->a[i];V y=fn(x);as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,y):y);}return o;}
template<class F>static V axs_flatmap(Owned*s,bool perm,V in,F fn){V o=(perm?s->persistent:*s->current).arr();for(size_t i=0,n=as_arr(in)->a.size();i<n;i++){if(i>=as_arr(in)->a.size())continue;V x=as_arr(in)->a[i];V y=fn(x);if(y.k!=K::Arr){as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,y):y);continue;}for(V z:as_arr(y)->a)as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,z):z);}return o;}
template<class F>static V axs_array_from_len(Owned*s,bool perm,size_t n,F fn){V o=(perm?s->persistent:*s->current).arr();for(size_t i=0;i<n;i++){V y=fn();as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,y):y);}return o;}
static V axs_array_from(Owned*s,bool perm,V in){V o=(perm?s->persistent:*s->current).arr();for(V x:axs_iter(s,in))as_arr(o)->a.push_back(axs_permanent(o)?axs_persist(s,x):x);return o;}

static V axs_method(Owned*s,V recv,const char*m,std::initializer_list<V> args){
 auto a=std::vector<V>(args);
 if(!strcmp(m,"push")){Arr*r=as_arr(recv);for(V x:a)r->a.push_back(axs_permanent(recv)?axs_persist(s,x):x);return V::num((double)r->a.size());}
 if(!strcmp(m,"includes")){if(a.size()!=1)throw std::runtime_error("includes arity");Arr*r=as_arr(recv);for(V x:r->a)if(same_zero(x,a[0]))return V::boolean(true);return V::boolean(false);}
 if(!strcmp(m,"indexOf")){if(a.size()!=1)throw std::runtime_error("indexOf arity");Arr*r=as_arr(recv);for(size_t i=0;i<r->a.size();i++)if(strict_equal(r->a[i],a[0]))return V::num((double)i);return V::num(-1);}
 if(!strcmp(m,"splice")){
  Arr*r=as_arr(recv);const size_t len=r->a.size();size_t st=0,cnt=0;
  if(a.size()){
   double raw=num(a[0]),d=isnan(raw)?0:trunc(raw);
   st=d<0?(d<=-(double)len?0:(size_t)((double)len+d)):(d>=(double)len?len:(size_t)d);
   if(a.size()==1)cnt=len-st;
   else{raw=num(a[1]);d=isnan(raw)?0:trunc(raw);cnt=d<=0?0:d>=(double)(len-st)?len-st:(size_t)d;}
  }
  V result=s->current->arr();auto&removed=as_arr(result)->a;removed.assign(r->a.begin()+st,r->a.begin()+st+cnt);
  std::vector<V> inserted;for(size_t i=2;i<a.size();i++)inserted.push_back(axs_permanent(recv)?axs_persist(s,a[i]):a[i]);
  r->a.erase(r->a.begin()+st,r->a.begin()+st+cnt);r->a.insert(r->a.begin()+st,inserted.begin(),inserted.end());return result;
 }
 if(!strcmp(m,"clear")){if(a.size())throw std::runtime_error("clear arity");if(recv.k==K::Map){as_map(recv)->clear();return V{};}if(recv.k==K::Set){as_set(recv)->keys.clear();return V{};}throw std::runtime_error("clear unsupported");}
 if(!strcmp(m,"get")){if(a.size()!=1)throw std::runtime_error("get arity");return as_map(recv)->get(axs_key(a[0]));}
 if(!strcmp(m,"set")){if(a.size()!=2)throw std::runtime_error("set arity");MapV*r=as_map(recv);auto k=axs_key(a[0]);V v=axs_permanent(recv)?axs_persist(s,a[1]):a[1];r->set(k,v);return recv;}
 if(!strcmp(m,"add")){if(a.size()!=1)throw std::runtime_error("add arity");as_set(recv)->keys.set(axs_key(a[0]),V{});return recv;}
 if(!strcmp(m,"has")||!strcmp(m,"delete")){if(a.size()!=1)throw std::runtime_error("collection arity");MapV*r=recv.k==K::Set?&as_set(recv)->keys:as_map(recv);auto k=axs_key(a[0]);return V::boolean(!strcmp(m,"has")?r->has(k):r->erase(k));}
 if(!strcmp(m,"fill")){if(a.size()!=1)throw std::runtime_error("fill arity");if(recv.k==K::U32){uint32_t x=axs_u32(num(a[0]));std::fill(as_u32(recv)->a.begin(),as_u32(recv)->a.end(),x);return recv;}throw std::runtime_error("fill unsupported");}
 if(!strcmp(m,"setTyped")){if(a.size()!=1)throw std::runtime_error("typed set arity");U32*r=as_u32(recv);U32*q=as_u32(a[0]);if(r->a.size()<q->a.size())throw std::runtime_error("typed set");std::copy(q->a.begin(),q->a.end(),r->a.begin());return V{};}
 throw std::runtime_error(std::string("method unsupported ")+m);
}
static double axs_js_min(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==0&&b==0)return signbit(a)||signbit(b)?-0.0:0.0;return a<b?a:b;}
static double axs_js_max(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==0&&b==0)return signbit(a)&&signbit(b)?-0.0:0.0;return a>b?a:b;}
static size_t axs_checked_length(V v,bool typed){double x=num(v);if(isnan(x))return 0;x=trunc(x);if(x<0){if(typed)throw std::runtime_error("typed length");return 0;}if(!isfinite(x)||x>1000000)throw std::runtime_error("allocation length capacity");return (size_t)x;}
static V axs_math(const char*m,V a,V b=V{}){
 if(!strcmp(m,"floor"))return V::num(floor(num(a)));
 if(!strcmp(m,"min"))return V::num(axs_js_min(num(a),num(b)));
 if(!strcmp(m,"max"))return V::num(axs_js_max(num(a),num(b)));
 throw std::runtime_error("Math method");
}
static V axs_call_cb(napi_env env,Owned*s,V cb,V arg);

#ifndef AXS_WASM
static V from_js(napi_env env,Owned*s,napi_value x,int depth=0){
 if(depth>8)throw std::runtime_error("input nesting");
 napi_valuetype t;if(napi_typeof(env,x,&t)!=napi_ok)throw std::runtime_error("typeof");
 if(t==napi_undefined)return V{};if(t==napi_null)return V::null();
 if(t==napi_number){double d;if(napi_get_value_double(env,x,&d)!=napi_ok)throw std::runtime_error("number");return V::num(d);}
 if(t==napi_boolean){bool b;if(napi_get_value_bool(env,x,&b)!=napi_ok)throw std::runtime_error("bool");return V::boolean(b);}
 if(t==napi_string){size_t n=0;if(napi_get_value_string_utf16(env,x,nullptr,0,&n)!=napi_ok)throw std::runtime_error("string");std::u16string z(n,u'\0');if(napi_get_value_string_utf16(env,x,(char16_t*)z.data(),n+1,&n)!=napi_ok)throw std::runtime_error("string");return s->current->str(z);}
 if(t==napi_function)return V::callback(x);
 if(t!=napi_object)throw std::runtime_error("unsupported input type");
 bool arr=false;if(napi_is_array(env,x,&arr)!=napi_ok)throw std::runtime_error("array probe");
 if(arr){uint32_t n=0;if(napi_get_array_length(env,x,&n)!=napi_ok||n>1000000)throw std::runtime_error("array length");V a=s->current->arr();for(uint32_t i=0;i<n;i++){napi_value y;if(napi_get_element(env,x,i,&y)!=napi_ok)throw std::runtime_error("array element");as_arr(a)->a.push_back(from_js(env,s,y,depth+1));}return a;}
 napi_value keys;if(napi_get_property_names(env,x,&keys)!=napi_ok)throw std::runtime_error("object keys");uint32_t n=0;if(napi_get_array_length(env,keys,&n)!=napi_ok||n>256)throw std::runtime_error("object size");
 V o=s->current->obj();for(uint32_t i=0;i<n;i++){napi_value k,y;size_t len=0;if(napi_get_element(env,keys,i,&k)!=napi_ok||napi_get_value_string_utf8(env,k,nullptr,0,&len)!=napi_ok)throw std::runtime_error("object key");std::string z(len,'\0');if(napi_get_value_string_utf8(env,k,z.data(),len+1,&len)!=napi_ok||napi_get_property(env,x,k,&y)!=napi_ok)throw std::runtime_error("object property");as_obj(o)->ref(Key(z.data(),z.size()))=from_js(env,s,y,depth+1);}return o;
}
static napi_value to_js(napi_env env,V v,int depth=0){
 if(depth>12)throw std::runtime_error("output nesting");napi_value r;
 switch(v.k){
  case K::Undef: if(napi_get_undefined(env,&r)!=napi_ok)throw std::runtime_error("undefined");return r;
  case K::Null: if(napi_get_null(env,&r)!=napi_ok)throw std::runtime_error("null");return r;
  case K::Num: if(napi_create_double(env,v.n,&r)!=napi_ok)throw std::runtime_error("number output");return r;
  case K::Bool: if(napi_get_boolean(env,v.b,&r)!=napi_ok)throw std::runtime_error("bool output");return r;
  case K::Str:{auto&s=((Str*)v.p)->s;if(napi_create_string_utf16(env,(const char16_t*)s.data(),s.size(),&r)!=napi_ok)throw std::runtime_error("string output");return r;}
  case K::Arr:{auto*a=as_arr(v);if(napi_create_array_with_length(env,a->a.size(),&r)!=napi_ok)throw std::runtime_error("array output");for(size_t i=0;i<a->a.size();i++){napi_value x=to_js(env,a->a[i],depth+1);if(napi_set_element(env,r,(uint32_t)i,x)!=napi_ok)throw std::runtime_error("array output");}return r;}
  case K::Obj:{auto*o=as_obj(v);if(o->ownerTag)throw std::runtime_error("child owner escape");if(napi_create_object(env,&r)!=napi_ok)throw std::runtime_error("object output");for(auto&kv:o->f){napi_value x=to_js(env,kv.second,depth+1);if(napi_set_named_property(env,r,kv.first.c_str(),x)!=napi_ok)throw std::runtime_error("object output");}return r;}
  default: throw std::runtime_error("non-public output");
 }
}
static V axs_call_cb(napi_env env,Owned*s,V cb,V arg){
 if(cb.k!=K::Callback)throw std::runtime_error("callback expected");napi_value global,argv[1],out;if(napi_get_global(env,&global)!=napi_ok)throw std::runtime_error("global");argv[0]=to_js(env,arg);if(napi_call_function(env,global,cb.cb,1,argv,&out)!=napi_ok)throw std::runtime_error("callback threw");return from_js(env,s,out);
}
#else
struct AXSRead{const uint8_t*p;const uint8_t*e;};
struct AXSWrite{uint8_t*p;uint8_t*e;};
static uint8_t rd8(AXSRead&r){if(r.p>=r.e)throw std::runtime_error("abi eof");return *r.p++;}
static uint32_t rd32(AXSRead&r){if((size_t)(r.e-r.p)<4)throw std::runtime_error("abi eof");uint32_t x=(uint32_t)r.p[0]|((uint32_t)r.p[1]<<8)|((uint32_t)r.p[2]<<16)|((uint32_t)r.p[3]<<24);r.p+=4;return x;}
static double rd64(AXSRead&r){if((size_t)(r.e-r.p)<8)throw std::runtime_error("abi eof");double x;memcpy(&x,r.p,8);r.p+=8;return x;}
static void wr8(AXSWrite&w,uint8_t x){if(w.p>=w.e)throw std::runtime_error("abi overflow");*w.p++=x;}
static void wr32(AXSWrite&w,uint32_t x){if((size_t)(w.e-w.p)<4)throw std::runtime_error("abi overflow");w.p[0]=x;w.p[1]=x>>8;w.p[2]=x>>16;w.p[3]=x>>24;w.p+=4;}
static void wr64(AXSWrite&w,double x){if((size_t)(w.e-w.p)<8)throw std::runtime_error("abi overflow");memcpy(w.p,&x,8);w.p+=8;}
static V axs_decode(Owned*s,AXSRead&r,int depth=0){
 if(depth>12)throw std::runtime_error("abi depth");uint8_t t=rd8(r);
 if(t==0)return V{};if(t==7)return V::null();if(t==1)return V::num(rd64(r));if(t==2){uint8_t b=rd8(r);if(b>1)throw std::runtime_error("abi bool");return V::boolean(b!=0);}
 if(t==3){uint32_t n=rd32(r);if(n>1000000||(size_t)(r.e-r.p)<(size_t)n*2)throw std::runtime_error("abi string");std::u16string z;z.resize(n);for(uint32_t i=0;i<n;i++){z[i]=(char16_t)((uint16_t)r.p[0]|((uint16_t)r.p[1]<<8));r.p+=2;}return s->current->str(z);}
 if(t==4){uint32_t n=rd32(r);if(n>1000000)throw std::runtime_error("abi array");V a=s->current->arr();for(uint32_t i=0;i<n;i++)as_arr(a)->a.push_back(axs_decode(s,r,depth+1));return a;}
 if(t==5){uint32_t n=rd32(r);if(n>1024)throw std::runtime_error("abi object");V o=s->current->obj();for(uint32_t i=0;i<n;i++){uint32_t k=rd32(r);if(k>4096||(size_t)(r.e-r.p)<k)throw std::runtime_error("abi key");Key key((const char*)r.p,k);r.p+=k;as_obj(o)->ref(key)=axs_decode(s,r,depth+1);}return o;}
 if(t==6)return V::callback(rd32(r));
 throw std::runtime_error("abi tag");
}
static void axs_encode(AXSWrite&w,V v,int depth=0){
 if(depth>12)throw std::runtime_error("abi depth");
 switch(v.k){
  case K::Undef:wr8(w,0);return;
  case K::Null:wr8(w,7);return;
  case K::Num:wr8(w,1);wr64(w,v.n);return;
  case K::Bool:wr8(w,2);wr8(w,v.b?1:0);return;
  case K::Str:{wr8(w,3);auto&z=strv(v);wr32(w,(uint32_t)z.size());for(char16_t c:z){if((size_t)(w.e-w.p)<2)throw std::runtime_error("abi overflow");*w.p++=(uint8_t)c;*w.p++=(uint8_t)(c>>8);}return;}
  case K::Arr:{wr8(w,4);auto*a=as_arr(v);wr32(w,(uint32_t)a->a.size());for(V x:a->a)axs_encode(w,x,depth+1);return;}
  case K::Obj:{auto*o=as_obj(v);if(o->ownerTag)throw std::runtime_error("child owner escape");wr8(w,5);wr32(w,(uint32_t)o->f.size());for(auto&kv:o->f){wr32(w,(uint32_t)kv.first.size());if((size_t)(w.e-w.p)<kv.first.size())throw std::runtime_error("abi overflow");memcpy(w.p,kv.first.c_str(),kv.first.size());w.p+=kv.first.size();axs_encode(w,kv.second,depth+1);}return;}
  default:throw std::runtime_error("abi public type");
 }
}
extern "C" __attribute__((import_module("env"),import_name("axs_callback"))) uint32_t axs_host_callback(uint32_t,uint32_t,uint32_t,uint32_t,uint32_t);
static uint8_t axs_cb_in[65536],axs_cb_out[65536];
static V axs_call_cb(napi_env,Owned*s,V cb,V arg){
 if(cb.k!=K::Callback)throw std::runtime_error("callback expected");
 AXSWrite w{axs_cb_in,axs_cb_in+sizeof(axs_cb_in)};axs_encode(w,arg);uint32_t inlen=(uint32_t)(w.p-axs_cb_in);
 uint32_t outlen=axs_host_callback((uint32_t)cb.cb,(uint32_t)(uintptr_t)axs_cb_in,inlen,(uint32_t)(uintptr_t)axs_cb_out,sizeof(axs_cb_out));
 if(!outlen||outlen>sizeof(axs_cb_out))throw std::runtime_error("callback failed");
 AXSRead r{axs_cb_out,axs_cb_out+outlen};V out=axs_decode(s,r);if(r.p!=r.e)throw std::runtime_error("callback trailing");return out;
}
#endif
`;
}

class Generator{
 constructor(sf,className,methods,persistentSites=new Set(),loops=new Map(),children=new Map(),childUses=new Map()){this.children=children;this.childUses=childUses;this.loops=loops;this.sf=sf;this.className=className;this.selected=new Set(methods);this.persistentSites=persistentSites;this.constants=new Map();this.helpers=new Map();this.methodDecls=new Map();this.fields=[];this.tmp=0;}
 loc(n,m){fail(this.sf,n,m);}
 collect(){
  let cls=null;
  for(const st of this.sf.statements){
   if(ts.isVariableStatement(st)){
    for(const d of st.declarationList.declarations)if(ts.isIdentifier(d.name)&&d.initializer){
     if(ts.isArrowFunction(d.initializer))this.helpers.set(d.name.text,d.initializer);
     else if(ts.isNumericLiteral(d.initializer)||d.initializer.kind===ts.SyntaxKind.TrueKeyword||d.initializer.kind===ts.SyntaxKind.FalseKeyword)this.constants.set(d.name.text,d.initializer);
    }
   }else if(ts.isClassDeclaration(st)&&st.name?.text===this.className)cls=st;
  }
  if(!cls||cls.typeParameters||cls.heritageClauses?.length)this.loc(cls??this.sf,'closed owned class required');
  for(const m of cls.members){
   if(ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name)&&m.initializer)this.fields.push(m);
   else if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.body)this.methodDecls.set(m.name.text,m);
   else if(ts.isConstructorDeclaration(m)){if(m.parameters.length||m.body?.statements.length)this.loc(m,'owned constructor must be empty');}
   else this.loc(m,'unsupported class member');
  }
  for(const name of this.selected)if(!this.methodDecls.has(name))throw Error('AXS-OWNED missing selected method '+name);
  return cls;
 }
 name(n){return sanitize(n.text);}
 op(k){
  const m=new Map([
   [ts.SyntaxKind.PlusToken,'+'],[ts.SyntaxKind.MinusToken,'-'],[ts.SyntaxKind.AsteriskToken,'*'],[ts.SyntaxKind.SlashToken,'/'],
   [ts.SyntaxKind.LessThanToken,'<'],[ts.SyntaxKind.LessThanEqualsToken,'<='],[ts.SyntaxKind.GreaterThanToken,'>'],[ts.SyntaxKind.GreaterThanEqualsToken,'>='],
   [ts.SyntaxKind.EqualsEqualsEqualsToken,'==='],[ts.SyntaxKind.ExclamationEqualsEqualsToken,'!=='],[ts.SyntaxKind.AmpersandAmpersandToken,'&&'],[ts.SyntaxKind.BarBarToken,'||'],[ts.SyntaxKind.QuestionQuestionToken,'??']
  ]);return m.get(k);
 }
 expr(n,env=new Set()){
  const site=n.getStart(this.sf),perm=this.persistentSites.has(site)?'true':'false';
  while(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isTypeAssertionExpression(n)||ts.isSatisfiesExpression(n)||ts.isNonNullExpression(n))n=n.expression;
  if(ts.isNumericLiteral(n))return 'V::num('+Number(n.text)+')';
  if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))return 'self->current->str('+u16lit(n.text)+')';
  if(n.kind===ts.SyntaxKind.NullKeyword)return "V::null()";
  if(n.kind===ts.SyntaxKind.TrueKeyword)return 'V::boolean(true)';
  if(n.kind===ts.SyntaxKind.FalseKeyword)return 'V::boolean(false)';
  if(ts.isIdentifier(n)){
   if(n.text==='undefined')return 'V{}';
   if(env.has(n.text))return this.name(n);
   if(this.constants.has(n.text))return this.expr(this.constants.get(n.text),env);
   this.loc(n,'unbound identifier '+n.text);
  }
  if(n.kind===ts.SyntaxKind.ThisKeyword)this.loc(n,'bare receiver identity unsupported');
  if(ts.isArrayLiteralExpression(n))return 'axs_new_arr(self,'+perm+',{'+n.elements.map(x=>this.expr(x,env)).join(',')+'})';
  if(ts.isObjectLiteralExpression(n)){
   if(n.properties.some(ts.isSpreadAssignment)){
    const t='axs_spread_'+this.tmp++,out=['([&]()->V{V '+t+'=('+perm+'?self->persistent:*self->current).obj();'];
    for(const p of n.properties){
     if(ts.isSpreadAssignment(p)){out.push('axs_object_spread(self,'+t+','+this.expr(p.expression,env)+');');continue;}
     const name=ts.isPropertyAssignment(p)||ts.isShorthandPropertyAssignment(p)?p.name:null;
     if(!name||!(ts.isIdentifier(name)||ts.isStringLiteral(name)))this.loc(p,'spread object property');
     out.push('axs_set_prop(self,'+t+','+q(name.text)+','+this.expr(ts.isPropertyAssignment(p)?p.initializer:p.name,env)+');');
    }
    return out.join('')+'return '+t+';}())';
   }
   const ps=[];
   for(const p of n.properties){
    if(ts.isPropertyAssignment(p)){const k=ts.isIdentifier(p.name)||ts.isStringLiteral(p.name)?p.name.text:null;if(!k)this.loc(p,'computed object key');ps.push('{'+q(k)+','+this.expr(p.initializer,env)+'}');}
    else if(ts.isShorthandPropertyAssignment(p))ps.push('{'+q(p.name.text)+','+this.expr(p.name,env)+'}');
    else this.loc(p,'object spread unsupported');
   }
   return 'axs_new_obj(self,'+perm+',{'+ps.join(',')+'})';
  }
  if(ts.isPropertyAccessExpression(n)){
   if(ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&this.children.has(n.expression.name.text)){
    const field=n.expression.name.text,child=this.children.get(field),use=this.childUses.get(n.getStart(this.sf));
    if(!child.graph||!use?.accessor||use.field!==field||use.method!==n.name.text)this.loc(n,'missing graph child accessor proof');
    return 'axs_unit_'+child.unit+'::m_'+sanitize(n.name.text)+'(self,axs_owner(axs_field(self,'+q(field)+'),'+child.unit+'),env)';
   }
   if(n.expression.kind===ts.SyntaxKind.ThisKeyword){
    if(this.children.has(n.name.text))this.loc(n,'child owner cannot escape');
    return 'axs_field(self,'+q(n.name.text)+')';
   }
   if(ts.isPropertyAccessChain(n)){
    if(!n.questionDotToken)this.loc(n,'optional chain continuation unsupported');
    const t='axs_optional_'+this.tmp++;
    return '([&]()->V{V '+t+'='+this.expr(n.expression,env)+';return ('+t+'.k==K::Undef||'+t+'.k==K::Null)?V{}:axs_prop('+t+','+q(n.name.text)+');}())';
   }
   return 'axs_prop('+this.expr(n.expression,env)+','+q(n.name.text)+')';
  }
  if(ts.isElementAccessExpression(n)){
   const t='axs_index_recv_'+this.tmp++,recv=this.expr(n.expression,env),index=this.expr(n.argumentExpression,env);
   if(ts.isElementAccessChain(n)){
    if(!n.questionDotToken)this.loc(n,'optional chain continuation unsupported');
    return '([&]()->V{V '+t+'='+recv+';if('+t+'.k==K::Undef||'+t+'.k==K::Null)return V{};return axs_index('+t+','+index+');}())';
   }
   return '([&]()->V{V '+t+'='+recv+';return axs_index('+t+','+index+');}())';
  }
  if(ts.isPrefixUnaryExpression(n)){
   const op=n.operator===ts.SyntaxKind.ExclamationToken?'!':n.operator===ts.SyntaxKind.MinusToken?'-':n.operator===ts.SyntaxKind.PlusToken?'+':null;
   if(!op)this.loc(n,'prefix op unsupported');return 'axs_unary('+q(op)+','+this.expr(n.operand,env)+')';
  }
  if(ts.isBinaryExpression(n)){
   const op=this.op(n.operatorToken.kind);
   if(op){
    const l=this.expr(n.left,env),r=this.expr(n.right,env),tmp='axs_l_'+this.tmp++;
    if(['&&','||','??'].includes(op)){
     const condition=op==='??'?'('+tmp+'.k==K::Undef||'+tmp+'.k==K::Null)':op==='&&'?'truth('+tmp+')':'!truth('+tmp+')';
     return '([&]()->V{V '+tmp+'='+l+';return '+condition+'?'+r+':'+tmp+';}())';
    }
    return '([&]()->V{V '+tmp+'='+l+';V axs_rhs='+r+';return axs_bin('+q(op)+','+tmp+',axs_rhs);}())';
   }
   this.loc(n,'binary expression unsupported');
  }
  if(ts.isConditionalExpression(n))return '(truth('+this.expr(n.condition,env)+')?'+this.expr(n.whenTrue,env)+':'+this.expr(n.whenFalse,env)+')';
  if(ts.isNewExpression(n)){
   if(ts.isIdentifier(n.expression)&&n.expression.text==='Map'&&!n.arguments?.length)return '('+perm+'?self->persistent:*self->current).map()';
   if(ts.isIdentifier(n.expression)&&n.expression.text==='Set'&&!n.arguments?.length)return '('+perm+'?self->persistent:*self->current).set()';
   if(ts.isIdentifier(n.expression)&&n.expression.text==='Uint32Array'&&n.arguments?.length===1)return '('+perm+'?self->persistent:*self->current).u32(axs_checked_length('+this.expr(n.arguments[0],env)+',true))';
   this.loc(n,'new expression unsupported');
  }
  if(ts.isCallExpression(n))return this.call(n,env);
  this.loc(n,'expression unsupported '+ts.SyntaxKind[n.kind]);
 }
 arrowLambda(a,env){
  if(a.parameters.length>2||a.parameters.some(p=>!ts.isIdentifier(p.name)))this.loc(a,'arrow shape unsupported');
  const e=new Set(env),params=[];
  for(const p of a.parameters){e.add(p.name.text);params.push('V '+this.name(p.name));}
  if(ts.isBlock(a.body))return '[&]('+params.join(',')+')->V{'+this.stmtAsBody(a.body,e,'  ').join('\n')+'return V{};}';
  return '[&]('+params.join(',')+')->V{return '+this.expr(a.body,e)+';}';
 }
 call(n,env){
  if(ts.isIdentifier(n.expression)){
   const name=n.expression.text;
   if(this.helpers.has(name))return 'h_'+sanitize(name)+'(self,env'+n.arguments.map(a=>','+this.expr(a,env)).join('')+')';
   if(env.has(name))return 'axs_call_cb(env,self,'+this.expr(n.expression,env)+','+(n.arguments.length?this.expr(n.arguments[0],env):'V{}')+')';
  }
  if(ts.isPropertyAccessExpression(n.expression)){
   const p=n.expression,method=p.name.text;
   if(ts.isIdentifier(p.expression)&&p.expression.text==='Math'){
    if(n.arguments.length<1||n.arguments.length>2)this.loc(n,'Math arity');
    return 'axs_math('+q(method)+','+this.expr(n.arguments[0],env)+(n.arguments[1]?','+this.expr(n.arguments[1],env):'')+')';
   }
   if(ts.isIdentifier(p.expression)&&p.expression.text==='Array'&&method==='from'){
    if(n.arguments.length===1)return 'axs_array_from(self,'+(this.persistentSites.has(n.getStart(this.sf))?'true':'false')+','+this.expr(n.arguments[0],env)+')';
    if(n.arguments.length===2&&ts.isObjectLiteralExpression(n.arguments[0])&&ts.isArrowFunction(n.arguments[1])){
     const prop=n.arguments[0].properties[0];if(n.arguments[0].properties.length!==1||!ts.isPropertyAssignment(prop)||!ts.isIdentifier(prop.name)||prop.name.text!=='length')this.loc(n,'Array.from shape');
     if(n.arguments[1].parameters.length)this.loc(n,'Array.from mapper parameters unsupported');
     return 'axs_array_from_len(self,'+(this.persistentSites.has(n.getStart(this.sf))?'true':'false')+',axs_checked_length('+this.expr(prop.initializer,env)+',false),'+this.arrowLambda(n.arguments[1],env)+')';
    }
    this.loc(n,'Array.from unsupported');
   }
   if(ts.isPropertyAccessExpression(p.expression)&&p.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&this.children.has(p.expression.name.text)){
    const field=p.expression.name.text,child=this.children.get(field),use=this.childUses.get(n.getStart(this.sf));
    if(!use||use.field!==field||use.method!==method||use.argc!==n.arguments.length)this.loc(n,'missing child call proof');
    const signature=child.methods.find(m=>m.name===method);
    if(signature.projection==='grid_iterator')this.loc(n,'graph iterator escape');
    if(signature.projection==='grid_for_each'){
     if(use.consume!=='visitor')this.loc(n,'missing visitor proof');
     const t='axs_visit_'+this.tmp++,fn=this.arrowLambda(n.arguments[0],env);
     return '([&]()->V{auto '+t+'=axs_unit_'+child.unit+'::cursor_'+sanitize(method)+'(axs_owner(axs_field(self,'+q(field)+'),'+child.unit+'));auto visitor='+fn+';V x;while('+t+'.next(x))(void)visitor(x);return V{};}())';
    }
    const t='axs_child_'+this.tmp++,args=Array.from({length:signature.arity},(_,i)=>({name:t+'_'+i,code:n.arguments[i]?this.expr(n.arguments[i],env):'V{}'}));
    if(child.graph)return '([&]()->V{Obj*'+t+'=axs_owner(axs_field(self,'+q(field)+'),'+child.unit+');'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return axs_unit_'+child.unit+'::m_'+sanitize(method)+'(self,'+t+',env'+args.map(a=>','+a.name).join('')+');}())';
    return '([&]()->V{Owned '+t+'(self,axs_owner(axs_field(self,'+q(field)+'),'+child.unit+'));'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return axs_unit_'+child.unit+'::m_'+sanitize(method)+'(&'+t+',env'+args.map(a=>','+a.name).join('')+');}())';
   }
   if(p.expression.kind===ts.SyntaxKind.ThisKeyword&&this.methodDecls.has(method)){
    const ps=this.methodDecls.get(method).parameters;
    if(n.arguments.length<minArity(ps)||n.arguments.length>ps.length)this.loc(n,'method arity');
    const t='axs_arg_'+this.tmp++,args=Array.from({length:ps.length},(_,i)=>({name:t+'_'+i,code:n.arguments[i]?this.expr(n.arguments[i],env):'V{}'}));
    return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return m_'+sanitize(method)+'(self,env'+args.map(a=>','+a.name).join('')+');}())';
   }
   const recv=this.expr(p.expression,env);
   if(method==='reduce'){
    if(n.arguments.length!==2||!ts.isArrowFunction(n.arguments[0])||n.arguments[0].parameters.length!==2)this.loc(n,'reduce callback shape');
    const t='axs_reduce_recv_'+this.tmp++;
    return '([&]()->V{V '+t+'='+recv+';V initial='+this.expr(n.arguments[1],env)+';return axs_reduce('+t+',initial,'+this.arrowLambda(n.arguments[0],env)+');}())';
   }
   if(['filter','map','flatMap'].includes(method)){
    if(n.arguments.length!==1||!ts.isArrowFunction(n.arguments[0])||n.arguments[0].parameters.length!==1)this.loc(n,'array callback');
    const fn=this.arrowLambda(n.arguments[0],env);
    return (method==='filter'?'axs_filter':method==='map'?'axs_map_array':'axs_flatmap')+'(self,'+(this.persistentSites.has(n.getStart(this.sf))?'true':'false')+','+recv+','+fn+')';
   }
   if(method==='set'&&n.arguments.length===1){
    // Map.set requires two args; one-arg set is Uint32Array.set in this subset.
    return 'axs_method(self,'+recv+',"setTyped",{'+this.expr(n.arguments[0],env)+'})';
   }
   return 'axs_method(self,'+recv+','+q(method)+',{'+n.arguments.map(a=>this.expr(a,env)).join(',')+'})';
  }
  this.loc(n,'call target unsupported');
 }
 lvalue(n,env){
  while(ts.isParenthesizedExpression(n)||ts.isNonNullExpression(n))n=n.expression;
  if(ts.isIdentifier(n)&&env.has(n.text))return {kind:'ref',code:this.name(n)};
  if(ts.isPropertyAccessExpression(n)){
   if(n.expression.kind===ts.SyntaxKind.ThisKeyword){if(this.children.has(n.name.text))this.loc(n,'child owner is immutable');return {kind:'field',key:q(n.name.text)};}
   if(n.name.text==='length')return {kind:'length',recv:this.expr(n.expression,env)};
   return {kind:'prop',recv:this.expr(n.expression,env),key:q(n.name.text)};
  }
  if(ts.isElementAccessExpression(n))return {kind:'index',recv:this.expr(n.expression,env),index:this.expr(n.argumentExpression,env)};
  this.loc(n,'assignment target unsupported');
 }
 assignExpr(n,env){
  const lv=this.lvalue(n.left,env),k=n.operatorToken.kind,r=this.expr(n.right,env);
  const set=v=>lv.kind==='ref'?lv.code+'='+v:lv.kind==='field'?'axs_set_field(self,'+lv.key+','+v+')':lv.kind==='prop'?'axs_set_prop(self,'+lv.recv+','+lv.key+','+v+')':lv.kind==='length'?'axs_set_length('+lv.recv+','+v+')':'axs_set_index(self,'+lv.recv+','+lv.index+','+v+')';
  if(k===ts.SyntaxKind.EqualsToken)return set(r);
  const op=k===ts.SyntaxKind.PlusEqualsToken?'+':k===ts.SyntaxKind.MinusEqualsToken?'-':null;if(!op)this.loc(n,'assignment op unsupported');
  const cur=lv.kind==='ref'?lv.code:lv.kind==='field'?'axs_field(self,'+lv.key+')':lv.kind==='prop'?'axs_prop('+lv.recv+','+lv.key+')':lv.kind==='length'?'axs_prop('+lv.recv+',"length")':'axs_index('+lv.recv+','+lv.index+')';
  return set('axs_bin('+q(op)+','+cur+','+r+')');
 }
 stmt(n,env,indent='  '){
  if(ts.isBlock(n)){const x=['{'];for(const s of n.statements)x.push(...this.stmt(s,new Set(env),indent+'  '));x.push(indent.slice(2)+'}');return x;}
  if(ts.isVariableStatement(n)){
   const out=[];for(const d of n.declarationList.declarations){if(!ts.isIdentifier(d.name)||!d.initializer)this.loc(d,'variable declaration unsupported');env.add(d.name.text);out.push(indent+'V '+this.name(d.name)+'='+this.expr(d.initializer,env)+';');}return out;
  }
  if(ts.isExpressionStatement(n)){
   const e=n.expression;
   if(ts.isBinaryExpression(e)&&e.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&e.operatorToken.kind<=ts.SyntaxKind.LastAssignment)return [indent+this.assignExpr(e,env)+';'];
   if(ts.isPostfixUnaryExpression(e)||ts.isPrefixUnaryExpression(e)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(e.operator)){
    const lv=this.lvalue(e.operand,env),op=e.operator===ts.SyntaxKind.MinusMinusToken?'-':'+';const cur=lv.kind==='ref'?lv.code:lv.kind==='field'?'axs_field(self,'+lv.key+')':lv.kind==='prop'?'axs_prop('+lv.recv+','+lv.key+')':lv.kind==='length'?'axs_prop('+lv.recv+',"length")':'axs_index('+lv.recv+','+lv.index+')';const set=lv.kind==='ref'?lv.code+'=':null;if(!set)this.loc(e,'update target');return [indent+set+'axs_bin('+q(op)+','+cur+',V::num(1));'];
   }
   return [indent+'(void)'+this.expr(e,env)+';'];
  }
  if(ts.isReturnStatement(n))return [indent+'return '+(n.expression?this.expr(n.expression,env):'V{}')+';'];
  if(ts.isIfStatement(n)){
   const out=[indent+'if(truth('+this.expr(n.expression,env)+')){'];out.push(...this.stmtAsBody(n.thenStatement,new Set(env),indent+'  '));out.push(indent+'}');
   if(n.elseStatement){out[out.length-1]+='else{';out.push(...this.stmtAsBody(n.elseStatement,new Set(env),indent+'  '));out.push(indent+'}');}
   return out;
  }
  if(ts.isForOfStatement(n)){
   if(!ts.isVariableDeclarationList(n.initializer)||n.initializer.declarations.length!==1||!ts.isIdentifier(n.initializer.declarations[0].name))this.loc(n,'for-of binder');
   if(n.awaitModifier)this.loc(n,'async iteration unsupported');
   const id=n.initializer.declarations[0].name,e=new Set(env);e.add(id.text);
   let recv=n.expression,mode=0;
   if(ts.isCallExpression(recv)&&ts.isPropertyAccessExpression(recv.expression)&&['keys','values'].includes(recv.expression.name.text)&&recv.arguments.length===0){mode=recv.expression.name.text==='keys'?1:2;recv=recv.expression.expression;}
   const proof=this.loops.get(n.getStart(this.sf));
   if(!proof||proof.receiver!==recv.getStart(this.sf)||proof.mode!==['direct','keys','values'][mode])this.loc(n,'missing independently verified collection cursor');
   if(proof.kind==='graph'){
    const use=this.childUses.get(recv.getStart(this.sf)),child=this.children.get(use?.field);
    if(!child?.graph||use.consume!=='for_of'||proof.cursor!=='stable_child')this.loc(n,'missing graph cursor proof');
    const t='axs_graph_cursor_'+this.tmp++,item=t+'_item';
    const out=[indent+'{auto '+t+'=axs_unit_'+child.unit+'::cursor_'+sanitize(use.method)+'(axs_owner(axs_field(self,'+q(use.field)+'),'+child.unit+'));V '+item+';',indent+'while('+t+'.next('+item+')){',indent+'  V '+this.name(id)+'='+item+';'];
    out.push(...this.stmtAsBody(n.statement,e,indent+'  '));out.push(indent+'}}');return out;
   }
   const i=this.tmp++,collection='axs_collection_'+i,cursor='axs_cursor_'+i,item='axs_item_'+i;
   const out=[indent+'{V '+collection+'='+this.expr(recv,env)+';uint64_t '+cursor+'=0;V '+item+';',indent+'while(axs_next(self,'+collection+','+mode+','+cursor+','+item+')){',indent+'  V '+this.name(id)+'='+item+';'];
   out.push(...this.stmtAsBody(n.statement,e,indent+'  '));out.push(indent+'}}');return out;
  }
  if(ts.isForStatement(n)){
   if(!n.initializer||!ts.isVariableDeclarationList(n.initializer)||n.initializer.declarations.length!==1||!ts.isIdentifier(n.initializer.declarations[0].name)||!n.initializer.declarations[0].initializer||!n.condition||!n.incrementor)this.loc(n,'for shape');
   const d=n.initializer.declarations[0],e=new Set(env);e.add(d.name.text);
   let inc;
   if(ts.isBinaryExpression(n.incrementor))inc=this.assignExpr(n.incrementor,e);
   else if(ts.isPostfixUnaryExpression(n.incrementor)||ts.isPrefixUnaryExpression(n.incrementor)){const lv=this.lvalue(n.incrementor.operand,e),op=n.incrementor.operator===ts.SyntaxKind.MinusMinusToken?'-':'+';inc=lv.code+'=axs_bin('+q(op)+','+lv.code+',V::num(1))';}
   else this.loc(n.incrementor,'for increment');
   const out=[indent+'for(V '+this.name(d.name)+'='+this.expr(d.initializer,env)+';truth('+this.expr(n.condition,e)+');'+inc+'){'];out.push(...this.stmtAsBody(n.statement,e,indent+'  '));out.push(indent+'}');return out;
  }
  if(ts.isContinueStatement(n)&&!n.label)return [indent+'continue;'];
  if(ts.isBreakStatement(n)&&!n.label)return [indent+'break;'];
  this.loc(n,'statement unsupported '+ts.SyntaxKind[n.kind]);
 }
 stmtAsBody(n,env,indent){if(ts.isBlock(n)){const out=[];for(const s of n.statements)out.push(...this.stmt(s,env,indent));return out;}return this.stmt(n,env,indent);}
 functionCode(prefix,name,node,isMethod){
  const params=node.parameters.map(p=>{if(!ts.isIdentifier(p.name))this.loc(p,'parameter');return p.name.text;});
  const env=new Set(params);
  const sig='static V '+prefix+sanitize(name)+'(Owned*self,napi_env env'+params.map(x=>',V '+sanitize(x)).join('')+')';
  const out=[sig+'{'];
  for(const p of node.parameters){
   if(p.dotDotDotToken)this.loc(p,'rest parameter unsupported in owned class');
   if(p.initializer){
    const x=p.initializer;if(!ts.isNumericLiteral(x)&&!ts.isStringLiteral(x)&&![ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(x.kind))this.loc(p,'default parameter must be scalar literal');
    const id=this.name(p.name);out.push('  if('+id+'.k==K::Undef)'+id+'='+this.expr(x,env)+';');
   }
  }
  for(const s of node.body.statements)out.push(...this.stmt(s,env,'  '));out.push('  return V{};','}');return out.join('\n');
 }
 generate(includeRuntime=true){
  this.collect();
  const helperDefs=[],helperDecls=[],methodDefs=[],methodDecls=[];
  for(const [name,a] of this.helpers){const ps=a.parameters.map(p=>{if(!ts.isIdentifier(p.name))this.loc(p,'helper parameter');return p.name.text;});helperDecls.push('static V h_'+sanitize(name)+'(Owned*,napi_env'+ps.map(()=>',V').join('')+');');const fake={parameters:a.parameters,body:ts.isBlock(a.body)?a.body:ts.factory.createBlock([ts.factory.createReturnStatement(a.body)],true)};methodDefs.push(this.functionCode('h_',name,fake,false));}
  for(const [name,m] of this.methodDecls){const ps=m.parameters.map(p=>{if(!ts.isIdentifier(p.name))this.loc(p,'method parameter');return p.name.text;});methodDecls.push('static V m_'+sanitize(name)+'(Owned*,napi_env'+ps.map(()=>',V').join('')+');');methodDefs.push(this.functionCode('m_',name,m,true));}
  const init=['static void axs_init(Owned*self,napi_env env){self->current=&self->persistent;'];
  for(const f of this.fields){
   const child=this.children.get(f.name.text);
   if(child){
    if(child.site!==f.initializer.getStart(this.sf))this.loc(f,'child initializer proof');
    const t='axs_child_init_'+this.tmp++;
    if(child.graph)init.push('  {V '+t+'=self->persistent.obj();as_obj('+t+')->ownerTag='+child.unit+';axs_set_field(self,'+q(f.name.text)+','+t+');axs_unit_'+child.unit+'::init(self,as_obj('+t+'));}');
    else init.push('  {V '+t+'=self->persistent.obj();as_obj('+t+')->ownerTag='+child.unit+';axs_set_field(self,'+q(f.name.text)+','+t+');Owned view(self,as_obj('+t+'));axs_unit_'+child.unit+'::axs_init(&view,env);self->current=&self->persistent;}');
   }else init.push('  axs_set_field(self,'+q(f.name.text)+','+this.expr(f.initializer,new Set())+');');
  }
  init.push('  self->current=&self->scratch;','}');
  return {cpp:(includeRuntime?runtime()+'\n':'')+helperDecls.concat(methodDecls).join('\n')+'\n'+init.join('\n')+'\n'+methodDefs.join('\n\n')+'\n',methods:[...this.selected].map(name=>this.methodDecls.get(name))};
 }
}

function wrapper(className,methods,resetMethods=new Set(),tagSeed=''){
 const selected=methods.map(m=>({name:m.name.text,argc:m.parameters.length,min:minArity(m.parameters),reset:resetMethods.has(m.name.text)}));
 const digest=createHash('sha256').update(tagSeed).digest('hex'),tag='0x'+digest.slice(0,16)+'ULL,0x'+digest.slice(16,32)+'ULL';
 const out=[String.raw`
static const napi_type_tag axs_owned_tag={${tag}};
struct Handle{Owned*s;};
static void fin(napi_env,void*d,void*){Handle*h=(Handle*)d;if(h){delete h->s;delete h;}}
static Handle* geth(napi_env env,napi_value x){bool ok=false;void*p=nullptr;if(napi_check_object_type_tag(env,x,&axs_owned_tag,&ok)!=napi_ok||!ok||napi_unwrap(env,x,&p)!=napi_ok||!p){napi_throw_type_error(env,nullptr,"AXS foreign owned handle");return nullptr;}Handle*h=(Handle*)p;if(!h->s){napi_throw_error(env,nullptr,"AXS owned disposed");return nullptr;}return h;}
static napi_value w_create(napi_env env,napi_callback_info info){size_t argc=1;napi_value a[1],o;if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc){napi_throw_type_error(env,nullptr,"AXS owned constructor arity");return nullptr;}try{auto state=std::make_unique<Owned>();axs_init(state.get(),env);auto handle=std::make_unique<Handle>(Handle{state.get()});Handle*h=handle.get();if(napi_create_object(env,&o)!=napi_ok||napi_type_tag_object(env,o,&axs_owned_tag)!=napi_ok||napi_wrap(env,o,h,fin,nullptr,nullptr)!=napi_ok){throw std::runtime_error("handle");}state.release();handle.release();return o;}catch(const std::exception&e){napi_throw_error(env,nullptr,e.what());return nullptr;}}
static napi_value w_dispose(napi_env env,napi_callback_info info){size_t argc=2;napi_value a[2],r;if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc!=1){napi_throw_type_error(env,nullptr,"AXS owned dispose arity");return nullptr;}bool ok=false;void*p=nullptr;if(napi_check_object_type_tag(env,a[0],&axs_owned_tag,&ok)!=napi_ok||!ok||napi_unwrap(env,a[0],&p)!=napi_ok||!p){napi_throw_type_error(env,nullptr,"AXS foreign owned handle");return nullptr;}Handle*h=(Handle*)p;if(h->s&&h->s->busy){napi_throw_error(env,nullptr,"AXS owned reentrant dispose");return nullptr;}delete h->s;h->s=nullptr;napi_get_undefined(env,&r);return r;}
static napi_value w_graph_debug(napi_env env,napi_callback_info info){size_t argc=2;napi_value a[2],r,x;if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc!=1){napi_throw_type_error(env,nullptr,"AXS graph debug arity");return nullptr;}Handle*h=geth(env,a[0]);if(!h)return nullptr;if(napi_create_array_with_length(env,2,&r)!=napi_ok)return nullptr;napi_create_double(env,(double)axs_graph_live(h->s),&x);napi_set_element(env,r,0,x);napi_create_double(env,(double)axs_graph_cursors(h->s),&x);napi_set_element(env,r,1,x);return r;}
static napi_value w_debug(napi_env env,napi_callback_info info){size_t argc=2;napi_value a[2],r,x;if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc!=1){napi_throw_type_error(env,nullptr,"AXS owned debug arity");return nullptr;}Handle*h=geth(env,a[0]);if(!h)return nullptr;if(napi_create_array_with_length(env,3,&r)!=napi_ok)return nullptr;napi_create_double(env,(double)h->s->persistent.blocks(),&x);napi_set_element(env,r,0,x);napi_create_double(env,(double)h->s->scratch.blocks(),&x);napi_set_element(env,r,1,x);napi_get_boolean(env,h->s->busy,&x);napi_set_element(env,r,2,x);return r;}
`];
 selected.forEach((m,i)=>out.push('static napi_value w_'+i+'(napi_env env,napi_callback_info info){size_t argc='+String(m.argc+2)+';napi_value a['+String(m.argc+2)+'];if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc<'+String(m.min+1)+'||argc>'+String(m.argc+1)+'){napi_throw_type_error(env,nullptr,"AXS owned method arity");return nullptr;}Handle*h=geth(env,a[0]);if(!h)return nullptr;if(h->s->busy){napi_throw_error(env,nullptr,"AXS owned reentrant call");return nullptr;}h->s->busy=true;h->s->scratch=Arena(false);h->s->current=&h->s->scratch;try{std::vector<V> x;for(size_t i=1;i<argc;i++)x.push_back(from_js(env,h->s,a[i]));x.resize('+m.argc+');V r=m_'+sanitize(m.name)+'(h->s,env'+Array.from({length:m.argc},(_,j)=>',x['+j+']').join('')+');'+(m.reset?'axs_owner_reset(h->s,env);':'')+'napi_value out=to_js(env,r);h->s->scratch=Arena(false);h->s->current=&h->s->scratch;h->s->busy=false;return out;}catch(const std::exception&e){h->s->scratch=Arena(false);h->s->current=&h->s->scratch;h->s->busy=false;bool pending=false;napi_is_exception_pending(env,&pending);if(!pending)napi_throw_error(env,nullptr,e.what());return nullptr;}}'));
 out.push('static napi_value init(napi_env env,napi_value exports){napi_value f;');
 out.push('napi_create_function(env,"__axs_owned_create",NAPI_AUTO_LENGTH,w_create,nullptr,&f);napi_set_named_property(env,exports,"__axs_owned_create",f);');
 out.push('napi_create_function(env,"__axs_owned_dispose",NAPI_AUTO_LENGTH,w_dispose,nullptr,&f);napi_set_named_property(env,exports,"__axs_owned_dispose",f);');
 out.push('napi_create_function(env,"__axs_owned_debug_graph",NAPI_AUTO_LENGTH,w_graph_debug,nullptr,&f);napi_set_named_property(env,exports,"__axs_owned_debug_graph",f);');
 out.push('napi_create_function(env,"__axs_owned_debug_counts",NAPI_AUTO_LENGTH,w_debug,nullptr,&f);napi_set_named_property(env,exports,"__axs_owned_debug_counts",f);');
 selected.forEach((m,i)=>out.push('napi_create_function(env,"__axs_owned_call_'+m.name+'",NAPI_AUTO_LENGTH,w_'+i+',nullptr,&f);napi_set_named_property(env,exports,"__axs_owned_call_'+m.name+'",f);'));
 out.push('return exports;}','NAPI_MODULE(axs_owned,init)');
 return out.join('\n')+'\n';
}

function facade(className,methods,binary){
 return `import {createRequire} from 'node:module';const raw=createRequire(import.meta.url)(${q('./'+path.basename(binary))});export class ${className}{#h=raw.__axs_owned_create();constructor(){if(arguments.length)throw new TypeError('AXS owned constructor arity');}dispose(){if(this.#h){raw.__axs_owned_dispose(this.#h);this.#h=null;}}${methods.map(m=>`${m.name.text}(...a){if(!this.#h)throw new Error('AXS owned disposed');if(a.length<${minArity(m.parameters)}||a.length>${m.parameters.length})throw new TypeError('AXS owned method arity');return raw[${q('__axs_owned_call_'+m.name.text)}](this.#h,...a);}`).join('')}}\n`;
}

function generateOwnedGraph(file,className,methods){
 const graph=lowerOwnedModuleGraph(file,{className,methods});const fragments=[runtime()],cUnits=[];let gen;
 for(const unit of graph.units){
  if(unit.graph){const part=emitGraphChild(unit);cUnits.push(part.c);fragments.push(part.cpp);continue;}
  const {lowered,proof}=unit;
  const g=new Generator(lowered.sf,lowered.hir.className,lowered.hir.publicMethods,proof.persistentSites,proof.loops,proof.children,proof.childUses);
  const part=g.generate(false);
  if(unit===graph.root){gen=part;fragments.push(part.cpp);}
  else fragments.push('namespace axs_unit_'+unit.id+' {\n'+part.cpp+'\n}');
 }
 return {lowered:graph.root.lowered,proof:graph.root.proof,gen:{...gen,cpp:fragments.join('\n')},cUnits,units:graph.units.map(u=>u.graph?{id:u.id,source:u.source,sourceSha256:u.sourceSha256,hirDigest:createHash('sha256').update(JSON.stringify(u.result.hir)).digest('hex'),className:u.className,backend:'graph-c'}:({id:u.id,source:u.lowered.hir.source,sourceSha256:u.lowered.hir.sourceSha256,hirDigest:u.proof.digest,className:u.lowered.hir.className}))};
}
function compileChildObjects(cUnits,out,opt,flags=[]){
 const clang=process.env.CLANG??(process.env.CXX?.includes('clang++-')?process.env.CXX.replace('clang++-','clang-'):'clang');
 return cUnits.map((c,i)=>{const f=out+'.child'+i+'.c',o=f+'.o';fs.writeFileSync(f,c);const r=spawnSync(clang,['-std=c11','-O'+opt,'-ffp-contract=off','-fno-fast-math',...flags,'-c',f,'-o',o],{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'graph child C compile failed');return o;});
}
export function compileOwnedClass(file,{className,methods,out,opt='2',sanitize=false}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(x=>!ident(x)))throw Error('invalid owned class selection');
 if(!/^[0-3]$/.test(String(opt))||![false,true,'address,undefined'].includes(sanitize))throw Error('invalid opt');
 const {lowered,proof,gen,units,cUnits}=generateOwnedGraph(file,className,methods);
 out=path.resolve(out);if(!out.endsWith('.node'))throw Error('owned output must be .node');fs.mkdirSync(path.dirname(out),{recursive:true});
 const cpp=out+'.cpp';fs.writeFileSync(cpp,gen.cpp+'\n'+wrapper(className,gen.methods,proof.resetMethods,out+proof.digest));
 const include=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(x=>fs.existsSync(path.join(x,'node_api.h')));if(!include)throw Error('Node-API headers missing');const args=['-std=c++20','-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',include];if(sanitize)args.push('-fsanitize=address,undefined','-fno-sanitize=vptr','-fno-omit-frame-pointer');args.push(cpp,...compileChildObjects(cUnits,out,opt,['-fPIC',...(sanitize?['-fsanitize=address,undefined']:[])]),'-o',out);
 const r=spawnSync(process.env.CXX||'clang++',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'owned clang failed');
 fs.writeFileSync(out+'.mjs',facade(className,gen.methods,out));
 fs.writeFileSync(out+'.owned.json',JSON.stringify({className,methods,source:path.resolve(file),sourceSha256:lowered.hir.sourceSha256,hirDigest:proof.digest,units,backend:'aot-native-owned-arena',gc:false,rc:false,resetMethods:[...proof.resetMethods],sanitize:Boolean(sanitize)},null,2)+'\n');
 return out;
}

function wasmWrapper(methods,resetMethods=new Set()){
 const selected=methods.map(m=>({name:m.name.text,argc:m.parameters.length,min:minArity(m.parameters),reset:resetMethods.has(m.name.text)}));
 const out=[String.raw`
#ifdef AXS_WASM
static Owned* axs_wasm_state=nullptr;
static void axs_fail_cleanup(){if(axs_wasm_state){for(auto&o:axs_wasm_state->persistent.objects)if(o->graph)o->graph->close_all();axs_wasm_state->scratch=Arena(false);axs_wasm_state->current=&axs_wasm_state->scratch;axs_wasm_state->busy=false;}}
static uint8_t axs_wasm_in[1048576];
static uint8_t axs_wasm_out[4194304];
extern "C" __attribute__((export_name("__axs_owned_input"))) uint32_t axs_owned_input_ptr(){return (uint32_t)(uintptr_t)axs_wasm_in;}
extern "C" __attribute__((export_name("__axs_owned_input_capacity"))) uint32_t axs_owned_input_capacity(){return (uint32_t)sizeof(axs_wasm_in);}
extern "C" __attribute__((export_name("__axs_owned_output"))) uint32_t axs_owned_output_ptr(){return (uint32_t)(uintptr_t)axs_wasm_out;}
extern "C" __attribute__((export_name("__axs_owned_output_capacity"))) uint32_t axs_owned_output_capacity(){return (uint32_t)sizeof(axs_wasm_out);}
extern "C" __attribute__((export_name("__axs_owned_status"))) int axs_owned_status(){return axs_wasm_status;}
extern "C" __attribute__((export_name("__axs_owned_busy"))) int axs_owned_busy(){return axs_wasm_state&&axs_wasm_state->busy?1:0;}
extern "C" __attribute__((export_name("__axs_owned_create"),noinline,optnone)) int axs_owned_create(){
 if(axs_wasm_state&&axs_wasm_state->busy){axs_wasm_status=2;return 0;}
 try{auto state=std::make_unique<Owned>();axs_init(state.get(),0);delete axs_wasm_state;axs_wasm_state=state.release();axs_wasm_status=0;return 1;}catch(...){axs_wasm_status=1;return 0;}
}
extern "C" __attribute__((export_name("__axs_owned_dispose"))) int axs_owned_dispose(){
 if(!axs_wasm_state){axs_wasm_status=0;return 1;}
 if(axs_wasm_state->busy){axs_wasm_status=2;return 0;}
 delete axs_wasm_state;axs_wasm_state=nullptr;axs_wasm_status=0;return 1;
}
extern "C" __attribute__((export_name("__axs_owned_debug_persistent"))) uint32_t axs_owned_debug_persistent(){return axs_wasm_state?(uint32_t)axs_wasm_state->persistent.blocks():0;}
extern "C" __attribute__((export_name("__axs_owned_debug_scratch"))) uint32_t axs_owned_debug_scratch(){return axs_wasm_state?(uint32_t)axs_wasm_state->scratch.blocks():0;}
extern "C" __attribute__((export_name("__axs_owned_debug_graph_live"))) uint32_t axs_owned_debug_graph_live(){return axs_wasm_state?(uint32_t)axs_graph_live(axs_wasm_state):0;}
extern "C" __attribute__((export_name("__axs_owned_debug_graph_cursors"))) uint32_t axs_owned_debug_graph_cursors(){return axs_wasm_state?(uint32_t)axs_graph_cursors(axs_wasm_state):0;}
`];
 for(const m of selected){
  const args=Array.from({length:m.argc},(_,i)=>'a->a['+i+']').join(',');
  out.push('extern "C" __attribute__((noinline,optnone)) uint32_t axs_owned_call_inner_'+sanitize(m.name)+'(uint32_t len){'+
   'if(!axs_wasm_state||axs_wasm_state->busy||len>sizeof(axs_wasm_in)){axs_wasm_status=2;return 0;}axs_wasm_status=0;axs_wasm_state->busy=true;try{axs_wasm_state->scratch=Arena(false);axs_wasm_state->current=&axs_wasm_state->scratch;'+
   'AXSRead rd{axs_wasm_in,axs_wasm_in+len};V av=axs_decode(axs_wasm_state,rd);if(rd.p!=rd.e||av.k!=K::Arr)axs_fail();Arr*a=as_arr(av);if(a->a.size()<'+m.min+'u||a->a.size()>'+m.argc+'u)axs_fail();a->a.resize('+m.argc+'u);'+
   'V r=m_'+sanitize(m.name)+'(axs_wasm_state,0'+(args?','+args:'')+');'+(m.reset?'axs_owner_reset(axs_wasm_state,0);':'')+
   'AXSWrite wr{axs_wasm_out,axs_wasm_out+sizeof(axs_wasm_out)};axs_encode(wr,r);uint32_t n=(uint32_t)(wr.p-axs_wasm_out);axs_wasm_state->scratch=Arena(false);axs_wasm_state->current=&axs_wasm_state->scratch;axs_wasm_state->busy=false;axs_wasm_status=0;return n;}catch(...){axs_fail_cleanup();return 0;}}');
 }
 out.push('#endif');
 return out.join('\n')+'\n';
}

// Preserve the raw trap ABI only *after* the inner call has unwound and
// restored its stack. The assembly entry has no linear-memory stack frame.
function wasmTrapEntries(methods){
 const out=['.text','.functype axs_owned_status () -> (i32)'];
 for(const m of methods){
  const name=m.name.text,sym='axs_owned_call_'+sanitize(name),inner='axs_owned_call_inner_'+sanitize(name);
  out.push('.functype '+inner+' (i32) -> (i32)','.globl '+sym,'.type '+sym+',@function','.export_name '+sym+', __axs_owned_call_'+name,sym+':','.functype '+sym+' (i32) -> (i32)','block','local.get 0','call '+inner,'local.tee 0','br_if 0','call axs_owned_status','i32.const 1','i32.ne','br_if 0','unreachable','end_block','local.get 0','end_function','.no_dead_strip '+sym);
 }
 return out.join('\n')+'\n';
}

function wasmFacade(className,methods,binary){
 const specs=methods.map(m=>({name:m.name.text,argc:m.parameters.length,min:minArity(m.parameters)}));
 return `import fs from "node:fs";
const module=new WebAssembly.Module(fs.readFileSync(new URL("./${path.basename(binary)}",import.meta.url)));
const te=new TextEncoder(),td=new TextDecoder();
const specs=${JSON.stringify(specs)};
class Writer{
 constructor(view,start,cap,callbacks){this.u=view;this.p=start;this.e=start+cap;this.callbacks=callbacks;}
 b(x){if(this.p>=this.e)throw new RangeError("AXS WASM ABI overflow");this.u[this.p++]=x;}
 u32(x){if(this.p+4>this.e)throw new RangeError("AXS WASM ABI overflow");new DataView(this.u.buffer).setUint32(this.p,x,true);this.p+=4;}
 f64(x){if(this.p+8>this.e)throw new RangeError("AXS WASM ABI overflow");new DataView(this.u.buffer).setFloat64(this.p,x,true);this.p+=8;}
 value(v,d=0){if(d>12)throw new RangeError("AXS WASM ABI depth");if(v===undefined){this.b(0);return;}if(v===null){this.b(7);return;}if(typeof v==="number"){this.b(1);this.f64(v);return;}if(typeof v==="boolean"){this.b(2);this.b(v?1:0);return;}if(typeof v==="string"){this.b(3);this.u32(v.length);for(let i=0;i<v.length;i++){const c=v.charCodeAt(i);this.b(c);this.b(c>>>8);}return;}if(typeof v==="function"){this.b(6);this.u32(this.callbacks.push(v)-1);return;}if(Array.isArray(v)){this.b(4);this.u32(v.length);for(const x of v)this.value(x,d+1);return;}if(typeof v==="object"){const keys=Object.keys(v);this.b(5);this.u32(keys.length);for(const k of keys){const kb=te.encode(k);this.u32(kb.length);if(this.p+kb.length>this.e)throw new RangeError("AXS WASM ABI overflow");this.u.set(kb,this.p);this.p+=kb.length;this.value(v[k],d+1);}return;}throw new TypeError("AXS WASM ABI input");}
}
class Reader{
 constructor(view,start,len){this.u=view;this.p=start;this.e=start+len;}
 b(){if(this.p>=this.e)throw new Error("AXS WASM ABI eof");return this.u[this.p++];}
 u32(){if(this.p+4>this.e)throw new Error("AXS WASM ABI eof");const x=new DataView(this.u.buffer).getUint32(this.p,true);this.p+=4;return x;}
 f64(){if(this.p+8>this.e)throw new Error("AXS WASM ABI eof");const x=new DataView(this.u.buffer).getFloat64(this.p,true);this.p+=8;return x;}
 value(d=0){if(d>12)throw new Error("AXS WASM ABI depth");const t=this.b();if(t===0)return undefined;if(t===7)return null;if(t===1)return this.f64();if(t===2){const b=this.b();if(b>1)throw new Error("AXS WASM ABI bool");return !!b;}if(t===3){const n=this.u32();let s="";for(let i=0;i<n;i++){const lo=this.b(),hi=this.b();s+=String.fromCharCode(lo|(hi<<8));}return s;}if(t===4){const n=this.u32(),a=new Array(n);for(let i=0;i<n;i++)a[i]=this.value(d+1);return a;}if(t===5){const n=this.u32(),o={};for(let i=0;i<n;i++){const klen=this.u32();if(this.p+klen>this.e)throw new Error("AXS WASM ABI key");const k=td.decode(this.u.subarray(this.p,this.p+klen));this.p+=klen;o[k]=this.value(d+1);}return o;}throw new Error("AXS WASM ABI tag");}
}
function makeRuntime(){
 let instance=null,busy=false,callbacks=[],callbackError=null;
 const env={axs_callback(id,inPtr,inLen,outPtr,outCap){try{const mem=new Uint8Array(instance.exports.memory.buffer),r=new Reader(mem,inPtr,inLen),arg=r.value();if(r.p!==r.e)throw new Error("AXS WASM callback trailing");const fn=callbacks[id];if(typeof fn!=="function")throw new TypeError("AXS WASM callback id");const value=fn(arg),w=new Writer(mem,outPtr,outCap,callbacks);w.value(value);return w.p-outPtr;}catch(e){callbackError=e;try{const mem=new Uint8Array(instance.exports.memory.buffer),w=new Writer(mem,outPtr,outCap,callbacks);w.value(undefined);return w.p-outPtr;}catch{return 0;}}}};
 const imports={env};instance=new WebAssembly.Instance(module,imports);
 instance.exports.__wasm_call_ctors?.();
 if(instance.exports.__axs_owned_create()!==1||instance.exports.__axs_owned_status())throw new Error("AXS WASM owner create");
 const call=(spec,args)=>{if(!instance)throw new Error("AXS WASM owner unavailable");if(busy)throw new Error("AXS owned reentrant call");if(args.length<spec.min||args.length>spec.argc)throw new TypeError("AXS owned method arity");busy=true;callbacks=[];callbackError=null;try{let mem=new Uint8Array(instance.exports.memory.buffer),ptr=instance.exports.__axs_owned_input(),cap=instance.exports.__axs_owned_input_capacity(),w=new Writer(mem,ptr,cap,callbacks);w.value(args);let n;try{n=instance.exports["__axs_owned_call_"+spec.name](w.p-ptr);}catch(e){const status=instance.exports.__axs_owned_status();if(status!==1||instance.exports.__axs_owned_busy())instance=null;if(callbackError)throw callbackError;throw new Error("AXS WASM owned trap "+status,{cause:e});}if(callbackError)throw callbackError;const status=instance.exports.__axs_owned_status();if(status||!n)throw new Error("AXS WASM owned state error "+status);mem=new Uint8Array(instance.exports.memory.buffer);const r=new Reader(mem,instance.exports.__axs_owned_output(),n),value=r.value();if(r.p!==r.e)throw new Error("AXS WASM ABI trailing");return value;}finally{busy=false;callbacks=[];}};
 return {get instance(){return instance;},call,get busy(){return busy;},dispose(){if(busy)throw new Error("AXS owned reentrant dispose");if(instance){const ok=instance.exports.__axs_owned_dispose();if(!ok||instance.exports.__axs_owned_status())throw new Error("AXS WASM owned dispose");instance=null;}}};
}
export class ${className}{
 #rt;constructor(){if(arguments.length)throw new TypeError("AXS owned constructor arity");this.#rt=makeRuntime();}
 dispose(){if(this.#rt){this.#rt.dispose();this.#rt=null;}}
 ${specs.map((s,i)=>`${s.name}(...a){if(!this.#rt)throw new Error("AXS owned disposed");return this.#rt.call(specs[${i}],a);}`).join("\n ")}
}
`;
}

export function compileOwnedClassWasm(file,{className,methods,out,opt='2',sysroot=process.env.AXS_WASI_SYSROOT}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(x=>!ident(x)))throw Error('invalid owned class selection');
 if(!/^[0-3]$/.test(String(opt)))throw Error('invalid opt');
 const {lowered,proof,gen,units,cUnits}=generateOwnedGraph(file,className,methods);
 out=path.resolve(out);if(!out.endsWith('.wasm'))throw Error('owned WASM output must be .wasm');if(!sysroot)throw Error('AXS WASI sysroot required');sysroot=path.resolve(sysroot);
 const cpp=out+'.cpp',entryAsm=out+'.entry.s';fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(entryAsm,wasmTrapEntries(gen.methods));let wasmCore=gen.cpp.replace(/throw std::runtime_error\([^;]*\);/g,'axs_fail();');fs.writeFileSync(cpp,wasmCore+'\n'+wasmWrapper(gen.methods,proof.resetMethods));
 const cxxInclude=path.join(sysroot,'lib/llvm-18/include/wasm32-wasi/c++/v1'),libCxx=path.join(sysroot,'lib/llvm-18/lib/wasm32-wasi'),libC=path.join(sysroot,'lib/wasm32-wasi');
 const childObjects=compileChildObjects(cUnits,out,opt,['--target=wasm32-wasi','--sysroot='+sysroot,'-isystem',path.join(sysroot,'include/wasm32-wasi')]);
 const args=['--target=wasm32-wasi','--sysroot='+sysroot,'-std=c++20','-stdlib=libc++','-DAXS_WASM','-O'+opt,'-fno-fast-math','-ffp-contract=off','-fwasm-exceptions','-fexceptions','-D_LIBCPP_HAS_NO_EXCEPTIONS','-nostdinc','-isystem',cxxInclude,'-isystem','/usr/lib/llvm-18/lib/clang/18/include','-isystem',path.join(sysroot,'include/wasm32-wasi'),cpp,entryAsm,...childObjects,'-nostdlib','-Wl,--no-entry','-Wl,--export-memory','-Wl,--export=__wasm_call_ctors','-Wl,--allow-undefined-file='+out+'.allowed','-L',libCxx,'-L',libC,'-lc++','-lc++abi','-lc','-lm',path.join(sysroot,'lib/llvm-18/lib/clang/18/lib/wasi/libclang_rt.builtins-wasm32.a'),'-o',out];
 fs.writeFileSync(out+'.allowed','axs_callback\n');const r=spawnSync(process.env.CXX||'clang++',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'owned wasm clang failed');
 const mod=new WebAssembly.Module(fs.readFileSync(out)),imports=WebAssembly.Module.imports(mod),exports=new Set(WebAssembly.Module.exports(mod).map(x=>x.name));if(imports.some(x=>x.module!=='env'||x.name!=='axs_callback'||x.kind!=='function'))throw Error('owned WASM unexpected import '+JSON.stringify(imports));
 for(const name of ['memory','__axs_owned_create','__axs_owned_dispose','__axs_owned_status','__axs_owned_busy','__axs_owned_input','__axs_owned_output',...methods.map(x=>'__axs_owned_call_'+x)])if(!exports.has(name))throw Error('owned WASM missing export '+name);
 fs.writeFileSync(out+'.mjs',wasmFacade(className,gen.methods,out));
 fs.writeFileSync(out+'.owned.json',JSON.stringify({className,methods,source:path.resolve(file),sourceSha256:lowered.hir.sourceSha256,hirDigest:proof.digest,units,backend:'aot-wasm-owned-arena',gc:false,rc:false,resetMethods:[...proof.resetMethods],imports},null,2)+'\n');
 return out;
}
