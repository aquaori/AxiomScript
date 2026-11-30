import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {lowerOwnedModuleGraph} from './owned-module-graph.mjs';
import {emitGraphChild} from './owned-graph-child.mjs';
import {emitOwnedCallChild} from './owned-call-child.mjs';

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
#include <charconv>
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

static void axs_check_transfer(V,std::vector<void*>&);
// Internal owned-call-graph snapshot bridge. The byte format is the same
// bounded region ABI used by standalone verified call graphs, but encoding,
// imported identity mapping, result materialization and inout writeback all
// happen inside the parent owner runtime.
static void axs_put32(std::vector<uint8_t>&b,uint32_t x){b.push_back((uint8_t)x);b.push_back((uint8_t)(x>>8));b.push_back((uint8_t)(x>>16));b.push_back((uint8_t)(x>>24));}
static void axs_put64(std::vector<uint8_t>&b,uint64_t x){axs_put32(b,(uint32_t)x);axs_put32(b,(uint32_t)(x>>32));}
static void axs_patch32(std::vector<uint8_t>&b,size_t p,uint32_t x){if(p+4>b.size())throw std::runtime_error("call snapshot patch");for(int i=0;i<4;i++)b[p+i]=(uint8_t)(x>>(8*i));}
static std::u16string axs_utf8_u16(const Key&k){
 std::u16string out;const unsigned char*p=(const unsigned char*)k.c_str();size_t n=k.size();
 for(size_t i=0;i<n;){uint32_t cp;unsigned char c=p[i++];if(c<0x80)cp=c;else if((c&0xe0)==0xc0&&i<n){cp=((uint32_t)(c&31)<<6)|(p[i++]&63);if(cp<0x80)throw std::runtime_error("call key utf8");}else if((c&0xf0)==0xe0&&i+1<n){cp=((uint32_t)(c&15)<<12)|((uint32_t)(p[i]&63)<<6)|(p[i+1]&63);i+=2;if(cp<0x800||cp>=0xd800&&cp<=0xdfff)throw std::runtime_error("call key utf8");}else if((c&0xf8)==0xf0&&i+2<n){cp=((uint32_t)(c&7)<<18)|((uint32_t)(p[i]&63)<<12)|((uint32_t)(p[i+1]&63)<<6)|(p[i+2]&63);i+=3;if(cp<0x10000||cp>0x10ffff)throw std::runtime_error("call key utf8");}else throw std::runtime_error("call key utf8");
  if(cp<=0xffff)out.push_back((char16_t)cp);else{cp-=0x10000;out.push_back((char16_t)(0xd800+(cp>>10)));out.push_back((char16_t)(0xdc00+(cp&1023)));}}
 return out;
}
static Key axs_u16_key(const std::u16string&s){
 Key out;for(size_t i=0;i<s.size();){uint32_t cp=s[i++];if(cp>=0xd800&&cp<=0xdbff){if(i<s.size()&&s[i]>=0xdc00&&s[i]<=0xdfff)cp=0x10000+((cp-0xd800)<<10)+(s[i++]-0xdc00);else throw std::runtime_error("call key surrogate");}else if(cp>=0xdc00&&cp<=0xdfff)throw std::runtime_error("call key surrogate");
  if(cp<0x80)out.b.push_back((char)cp);else if(cp<0x800){out.b.push_back((char)(0xc0|(cp>>6)));out.b.push_back((char)(0x80|(cp&63)));}else if(cp<0x10000){out.b.push_back((char)(0xe0|(cp>>12)));out.b.push_back((char)(0x80|((cp>>6)&63)));out.b.push_back((char)(0x80|(cp&63)));}else{out.b.push_back((char)(0xf0|(cp>>18)));out.b.push_back((char)(0x80|((cp>>12)&63)));out.b.push_back((char)(0x80|((cp>>6)&63)));out.b.push_back((char)(0x80|(cp&63)));}}
 out.b.push_back(0);return out;
}
struct AXSCallNode{V source;uint32_t tag=0;std::u16string text;std::vector<uint32_t> items;std::vector<std::pair<std::u16string,uint32_t>> fields;};
struct AXSCallSnapshot{std::vector<uint8_t> bytes;std::vector<V> refs;};
static uint32_t axs_call_intern(std::vector<AXSCallNode>&nodes,V v){
 if(v.k==K::Arr||v.k==K::Obj){for(uint32_t i=0;i<nodes.size();i++)if(nodes[i].source.k==v.k&&nodes[i].source.p==v.p)return i;}
 if(nodes.size()>=262144u)throw std::runtime_error("call snapshot node capacity");
 AXSCallNode n;n.source=v;
 switch(v.k){case K::Undef:n.tag=0;break;case K::Null:n.tag=1;break;case K::Num:n.tag=2;break;case K::Bool:n.tag=3;break;case K::Str:n.tag=4;n.text=strv(v);break;case K::Arr:n.tag=5;break;case K::Obj:if(as_obj(v)->ownerTag)throw std::runtime_error("call child owner escape");n.tag=6;break;default:throw std::runtime_error("call snapshot value type");}
 nodes.push_back(std::move(n));return (uint32_t)nodes.size()-1;
}
static AXSCallSnapshot axs_call_snapshot(const std::vector<V>&args){
 if(args.size()>64)throw std::runtime_error("call snapshot roots");
 std::vector<AXSCallNode> nodes;std::vector<uint32_t> roots;roots.reserve(args.size());for(V v:args)roots.push_back(axs_call_intern(nodes,v));
 for(size_t i=0;i<nodes.size();i++){
  V v=nodes[i].source;
  if(v.k==K::Arr){std::vector<uint32_t> items;for(V x:as_arr(v)->a)items.push_back(axs_call_intern(nodes,x));nodes[i].items=std::move(items);}
  else if(v.k==K::Obj){std::vector<std::pair<std::u16string,uint32_t>> fields;for(const auto&kv:as_obj(v)->f)fields.push_back({axs_utf8_u16(kv.first),axs_call_intern(nodes,kv.second)});nodes[i].fields=std::move(fields);}
 }
 uint64_t base=16ull+4ull*roots.size()+24ull*nodes.size();if(base>16u*1024u*1024u)throw std::runtime_error("call snapshot capacity");
 std::vector<uint8_t>b((size_t)base,0);axs_patch32(b,0,0x31584752u);axs_patch32(b,4,(uint32_t)nodes.size());axs_patch32(b,8,(uint32_t)roots.size());
 for(size_t i=0;i<roots.size();i++)axs_patch32(b,16+4*i,roots[i]);
 auto append16=[&](const std::u16string&z){uint32_t off=(uint32_t)b.size();if((uint64_t)b.size()+2ull*z.size()>16u*1024u*1024u)throw std::runtime_error("call snapshot capacity");for(char16_t c:z){b.push_back((uint8_t)c);b.push_back((uint8_t)(c>>8));}return off;};
 auto append32=[&](const std::vector<uint32_t>&xs){uint32_t off=(uint32_t)b.size();if((uint64_t)b.size()+4ull*xs.size()>16u*1024u*1024u)throw std::runtime_error("call snapshot capacity");for(uint32_t x:xs)axs_put32(b,x);return off;};
 for(size_t i=0;i<nodes.size();i++){auto&n=nodes[i];size_t at=16+4*roots.size()+24*i;axs_patch32(b,at,n.tag);
  if(n.tag==2){uint64_t bits;memcpy(&bits,&n.source.n,8);for(int j=0;j<8;j++)b[at+16+j]=(uint8_t)(bits>>(8*j));}
  else if(n.tag==3)b[at+16]=n.source.b?1:0;
  else if(n.tag==4){uint32_t off=append16(n.text);axs_patch32(b,at+4,(uint32_t)n.text.size());axs_patch32(b,at+8,off);}
  else if(n.tag==5){uint32_t off=append32(n.items);axs_patch32(b,at+4,(uint32_t)n.items.size());axs_patch32(b,at+8,off);}
  else if(n.tag==6){std::vector<uint32_t> keyoff;for(auto&f:n.fields)keyoff.push_back(append16(f.first));uint32_t off=(uint32_t)b.size();if((uint64_t)b.size()+12ull*n.fields.size()>16u*1024u*1024u)throw std::runtime_error("call snapshot capacity");for(size_t j=0;j<n.fields.size();j++){axs_put32(b,keyoff[j]);axs_put32(b,(uint32_t)n.fields[j].first.size());axs_put32(b,n.fields[j].second);}axs_patch32(b,at+4,(uint32_t)n.fields.size());axs_patch32(b,at+8,off);}
 }
 axs_patch32(b,12,(uint32_t)b.size());AXSCallSnapshot out;out.bytes=std::move(b);out.refs.resize(nodes.size());for(size_t i=0;i<nodes.size();i++)if(nodes[i].tag==5||nodes[i].tag==6)out.refs[i]=nodes[i].source;return out;
}
struct AXSCallResultReader{
 const uint8_t*p,*e;Owned*self;const std::vector<V>&refs;std::vector<std::pair<uint32_t,V>>owned;
 uint8_t rd8(){if(p>=e)throw std::runtime_error("call result eof");return *p++;}
 uint32_t rd32(){if((size_t)(e-p)<4)throw std::runtime_error("call result eof");uint32_t x=(uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);p+=4;return x;}
 double rd64(){if((size_t)(e-p)<8)throw std::runtime_error("call result eof");double x;memcpy(&x,p,8);p+=8;return x;}
 std::u16string text(){uint32_t n=rd32();if((uint64_t)n*2>(uint64_t)(e-p))throw std::runtime_error("call result string");std::u16string z;z.resize(n);for(uint32_t i=0;i<n;i++){z[i]=(char16_t)((uint16_t)p[0]|((uint16_t)p[1]<<8));p+=2;}return z;}
 V find(uint32_t id){for(auto&x:owned)if(x.first==id)return x.second;throw std::runtime_error("call result backref");}
 V read(unsigned depth=0){
  if(depth>128)throw std::runtime_error("call result depth");uint8_t t=rd8();if(t==0)return V{};if(t==1)return V::null();if(t==2)return V::num(rd64());if(t==3){uint8_t b=rd8();if(b>1)throw std::runtime_error("call result bool");return V::boolean(b!=0);}if(t==4)return self->current->str(text());
  if(t==7){uint32_t id=rd32();if(id>=refs.size()||!(refs[id].k==K::Arr||refs[id].k==K::Obj))throw std::runtime_error("call imported identity");return refs[id];}
  if(t==8)return find(rd32());
  if(t!=5&&t!=6)throw std::runtime_error("call result tag");uint32_t id=rd32(),n=rd32();if(id>=262144u||n>262144u)throw std::runtime_error("call result capacity");for(auto&x:owned)if(x.first==id)throw std::runtime_error("call duplicate result id");
  V out=t==5?self->current->arr():self->current->obj();owned.push_back({id,out});
  if(t==5){for(uint32_t i=0;i<n;i++)as_arr(out)->a.push_back(read(depth+1));}
  else for(uint32_t i=0;i<n;i++){Key k=axs_u16_key(text());if(std::any_of(as_obj(out)->f.begin(),as_obj(out)->f.end(),[&](const auto&x){return x.first==k;}))throw std::runtime_error("call duplicate result key");as_obj(out)->ref(k)=read(depth+1);}
  return out;
 }
};
using AXSCallEval=int(*)(const unsigned char*,size_t,uint32_t,unsigned char*,unsigned char*,uint32_t*);
static V axs_call_region_child(Owned*self,AXSCallEval eval,size_t regionBytes,size_t resultBytes,uint32_t which,const std::vector<V>&args){
 if(!eval||!regionBytes||regionBytes>64u*1024u*1024u||!resultBytes||resultBytes>32u*1024u*1024u)throw std::runtime_error("call child capacities");
 AXSCallSnapshot snap=axs_call_snapshot(args);std::vector<unsigned char> arena(regionBytes),result(resultBytes);uint32_t n=0;
 int status=eval(snap.bytes.data(),snap.bytes.size(),which,arena.data(),result.data(),&n);if(status||!n||n>result.size())throw std::runtime_error(std::string("call child evaluation ")+std::to_string(status));
 AXSCallResultReader r{result.data(),result.data()+n,self,snap.refs,{}};V value=r.read();
 struct Patch{V target;V value;};std::vector<Patch>patches;
 if(r.p<r.e){if(r.rd8()!=9)throw std::runtime_error("call mutation packet");uint32_t count=r.rd32();if(count>1024)throw std::runtime_error("call mutation count");for(uint32_t i=0;i<count;i++){uint32_t id=r.rd32();if(id>=snap.refs.size()||snap.refs[id].k!=K::Obj||as_obj(snap.refs[id])->ownerTag||std::any_of(patches.begin(),patches.end(),[&](const Patch&p){return p.target.p==snap.refs[id].p;}))throw std::runtime_error("call mutation target");if(r.p>=r.e||*r.p!=6)throw std::runtime_error("call mutation requires fresh record");V patch=r.read();if(patch.k!=K::Obj||as_obj(patch)->ownerTag)throw std::runtime_error("call mutation record");patches.push_back({snap.refs[id],patch});}}
 if(r.p!=r.e)throw std::runtime_error("call result trailing");
 // Preflight persistence before any writeback so a cyclic fresh graph cannot
 // partially mutate parent state.
 for(auto&patch:patches)if(axs_permanent(patch.target))for(auto&kv:as_obj(patch.value)->f){std::vector<void*>seen;axs_check_transfer(kv.second,seen);}
 // Reserve target field capacity and transfer all values before changing any
 // target field. Copy Key objects into the plan so writeback cannot truncate NUL keys.
 struct Write{Obj*target;Key key;V value;};std::vector<Write>writes;
 for(auto&patch:patches){auto*target=as_obj(patch.target);target->f.reserve(target->f.size()+as_obj(patch.value)->f.size());for(auto&kv:as_obj(patch.value)->f)writes.push_back({target,kv.first,kv.second});}
 for(auto&w:writes)if(w.target->permanent)w.value=axs_persist(self,w.value);
 for(auto&w:writes){auto i=std::find_if(w.target->f.begin(),w.target->f.end(),[&](const auto&x){return x.first==w.key;});if(i==w.target->f.end())w.target->f.push_back({std::move(w.key),w.value});else i->second=w.value;}
 return value;
}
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
static V axs_clone_rec(Owned*s,V v,std::vector<std::pair<V,V>>&seen,unsigned depth=0){
 if(depth>128||seen.size()>100000)throw std::runtime_error("structuredClone bound");
 if(v.k==K::Undef||v.k==K::Null||v.k==K::Num||v.k==K::Bool)return v;
 if(v.k==K::Callback)throw std::runtime_error("structuredClone callback unsupported");
 if(v.p){auto i=std::find_if(seen.begin(),seen.end(),[&](const auto&x){return x.first.k==v.k&&x.first.p==v.p;});if(i!=seen.end())return i->second;}
 if(v.k==K::Str)return s->current->str(strv(v));
 V out;
 if(v.k==K::Arr){out=s->current->arr();seen.push_back({v,out});for(V x:as_arr(v)->a)as_arr(out)->a.push_back(axs_clone_rec(s,x,seen,depth+1));return out;}
 if(v.k==K::Obj){Obj*src=as_obj(v);if(src->ownerTag)throw std::runtime_error("structuredClone child owner unsupported");out=s->current->obj();seen.push_back({v,out});for(const auto&kv:src->f)as_obj(out)->f.push_back({kv.first,axs_clone_rec(s,kv.second,seen,depth+1)});return out;}
 if(v.k==K::Map){out=s->current->map();seen.push_back({v,out});MapV*d=as_map(out);for(const auto&e:as_map(v)->entries){d->entries.push_back({e.key,axs_clone_rec(s,e.value,seen,depth+1),e.id});d->next=std::max(d->next,e.id);}return out;}
 if(v.k==K::Set){out=s->current->set();seen.push_back({v,out});as_set(out)->keys=as_set(v)->keys;return out;}
 if(v.k==K::U32){out=s->current->u32(as_u32(v)->a.size());seen.push_back({v,out});as_u32(out)->a=as_u32(v)->a;return out;}
 throw std::runtime_error("structuredClone value unsupported");
}
static V axs_structured_clone(Owned*s,V v){std::vector<std::pair<V,V>> seen;return axs_clone_rec(s,v,seen);}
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
static std::u16string axs_to_u16(V v){
 if(v.k==K::Str)return strv(v);
 if(v.k==K::Undef)return u"undefined";
 if(v.k==K::Null)return u"null";
 if(v.k==K::Bool)return v.b?u"true":u"false";
 if(v.k==K::Num){
  double x=v.n;if(isnan(x))return u"NaN";if(isinf(x))return signbit(x)?u"-Infinity":u"Infinity";if(x==0)return u"0";
  char buf[128];double a=fabs(x);auto fmt=(a>=1e-6&&a<1e21)?std::chars_format::fixed:std::chars_format::scientific;auto r=std::to_chars(buf,buf+sizeof(buf),x,fmt);if(r.ec!=std::errc())throw std::runtime_error("number stringify");std::string z(buf,r.ptr);
  auto e=z.find('e');if(e!=std::string::npos){size_t p=e+1;if(p<z.size()&&(z[p]=='+'||z[p]=='-'))p++;while(p+1<z.size()&&z[p]=='0')z.erase(p,1);}
  std::u16string out;out.reserve(z.size());for(unsigned char c:z)out.push_back((char16_t)c);return out;
 }
 throw std::runtime_error("template interpolation type");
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
static void axs_collection_assert(V v,K expected){if(v.k!=expected)throw std::runtime_error("typed collection receiver");}
static bool axs_next(Owned*s,V v,int mode,uint64_t&cursor,V&out){
 if(v.k==K::Arr&&mode==0){auto&a=as_arr(v)->a;if(cursor>=a.size())return false;out=a[cursor++];return true;}
 MapV*m=nullptr;
 if(v.k==K::Set&&(mode==0||mode==1||mode==2))m=&as_set(v)->keys;
 else if(v.k==K::Map&&(mode==0||mode==1||mode==2))m=as_map(v);
 else throw std::runtime_error("collection iteration unsupported");
 auto i=std::upper_bound(m->entries.begin(),m->entries.end(),cursor,[](uint64_t id,const MapEntry&e){return id<e.id;});
 if(i==m->entries.end())return false;cursor=i->id;
 if(v.k==K::Map&&mode==0){out=s->current->arr();as_arr(out)->a.push_back(axs_key_value(s,i->key));as_arr(out)->a.push_back(i->value);return true;}
 out=(v.k==K::Map&&mode==2)?i->value:axs_key_value(s,i->key);return true;
}
static std::vector<V> axs_iter(Owned*s,V v){std::vector<V> out;uint64_t cursor=0;V x;while(axs_next(s,v,0,cursor,x))out.push_back(x);return out;}
static void axs_array_spread(Owned*s,V dest,V src,int mode){uint64_t cursor=0;V x;while(axs_next(s,src,mode,cursor,x))as_arr(dest)->a.push_back(axs_permanent(dest)?axs_persist(s,x):x);}
static void axs_args_spread(Owned*s,std::vector<V>&dest,V src,int mode){uint64_t cursor=0;V x;while(axs_next(s,src,mode,cursor,x))dest.push_back(x);}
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

// All key fields are checked before sorting. Comparator IR is a verified
// finite numeric / UTF-8 lexicographic order; comparison cannot mutate owners.
template<class F,class C>static V axs_order_sort(V in,F key,C cmp){
 axs_collection_assert(in,K::Arr);auto&a=as_arr(in)->a;
 if(a.size()>32768)throw std::runtime_error("sort bound");
 std::vector<std::pair<V,V>> work;work.reserve(a.size());
 for(V x:a)work.push_back({x,key(x)});
 std::stable_sort(work.begin(),work.end(),[&](const auto&x,const auto&y){double d=num(cmp(x.second,y.second));if(isnan(d))throw std::runtime_error("invalid comparator result");return d<0;});
 for(size_t i=0;i<work.size();i++)a[i]=work[i].first;
 return in;
}
static V axs_set_from(Owned*s,bool perm,V in,K kind){axs_collection_assert(in,kind);V o=(perm?s->persistent:*s->current).set();uint64_t cursor=0;V x;while(axs_next(s,in,0,cursor,x))as_set(o)->keys.set(axs_key(x),V{});return o;}
static V axs_method_vec(Owned*s,V recv,const char*m,const std::vector<V>&a){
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
static V axs_method(Owned*s,V recv,const char*m,std::initializer_list<V> args){return axs_method_vec(s,recv,m,std::vector<V>(args));}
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
 napi_value global,setCtor;bool isSet=false;
 if(napi_get_global(env,&global)==napi_ok&&napi_get_named_property(env,global,"Set",&setCtor)==napi_ok){napi_valuetype st;if(napi_typeof(env,setCtor,&st)==napi_ok&&st==napi_function&&napi_instanceof(env,x,setCtor,&isSet)==napi_ok&&isSet){
  napi_value proto,valuesFn,iter,nextFn,actualProto,ownKeys;bool same=false;uint32_t ownCount=0;
  if(napi_get_named_property(env,setCtor,"prototype",&proto)!=napi_ok||napi_get_prototype(env,x,&actualProto)!=napi_ok||napi_strict_equals(env,proto,actualProto,&same)!=napi_ok||!same||napi_get_all_property_names(env,x,napi_key_own_only,napi_key_all_properties,napi_key_numbers_to_strings,&ownKeys)!=napi_ok||napi_get_array_length(env,ownKeys,&ownCount)!=napi_ok||ownCount)throw std::runtime_error("only ordinary Set input");
  if(napi_get_named_property(env,setCtor,"prototype",&proto)!=napi_ok||napi_get_named_property(env,proto,"values",&valuesFn)!=napi_ok||napi_call_function(env,x,valuesFn,0,nullptr,&iter)!=napi_ok||napi_get_named_property(env,iter,"next",&nextFn)!=napi_ok)throw std::runtime_error("set input");
  V out=s->current->set();uint32_t count=0;
  for(;;){if(++count>1000001)throw std::runtime_error("set size");napi_value step,done,value;if(napi_call_function(env,iter,nextFn,0,nullptr,&step)!=napi_ok||napi_get_named_property(env,step,"done",&done)!=napi_ok)throw std::runtime_error("set iterator");bool d=false;if(napi_get_value_bool(env,done,&d)!=napi_ok)throw std::runtime_error("set done");if(d)break;if(napi_get_named_property(env,step,"value",&value)!=napi_ok)throw std::runtime_error("set value");V v=from_js(env,s,value,depth+1);as_set(out)->keys.set(axs_key(v),V{});}
  return out;
 }}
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
static V axs_host_epoch(napi_env env,Owned*s){
 napi_value global,crypto,fn,out;
 auto check=[](napi_status status){if(status!=napi_ok)throw std::runtime_error("host epoch access");};
 auto type=[&](napi_value x){napi_valuetype t;check(napi_typeof(env,x,&t));return t;};
 auto nullish=[&](napi_value x){auto t=type(x);return t==napi_null||t==napi_undefined;};
 auto checkedString=[&](napi_value x){if(type(x)!=napi_string)throw std::runtime_error("host epoch result");size_t n;check(napi_get_value_string_utf16(env,x,nullptr,0,&n));if(n>2048)throw std::runtime_error("host epoch result");return from_js(env,s,x);};
 check(napi_get_global(env,&global));check(napi_get_named_property(env,global,"crypto",&crypto));
 if(!nullish(crypto)){
  napi_value obj;check(napi_coerce_to_object(env,crypto,&obj));check(napi_get_named_property(env,obj,"randomUUID",&fn));
  if(!nullish(fn)){if(type(fn)!=napi_function)throw std::runtime_error("randomUUID not callable");check(napi_call_function(env,crypto,fn,0,nullptr,&out));if(!nullish(out))return checkedString(out);}
 }
 napi_value dateObj,dateFn,nowv,mathObj,randFn,randv,nowStr,randStr;
 check(napi_get_named_property(env,global,"Date",&dateObj));check(napi_get_named_property(env,dateObj,"now",&dateFn));check(napi_call_function(env,dateObj,dateFn,0,nullptr,&nowv));check(napi_coerce_to_string(env,nowv,&nowStr));
 check(napi_get_named_property(env,global,"Math",&mathObj));check(napi_get_named_property(env,mathObj,"random",&randFn));check(napi_call_function(env,mathObj,randFn,0,nullptr,&randv));check(napi_coerce_to_string(env,randv,&randStr));
 V a=checkedString(nowStr),b=checkedString(randStr);if(strv(a).size()+strv(b).size()+1>2048)throw std::runtime_error("host epoch result");return s->current->str(strv(a)+std::u16string(1,u'-')+strv(b));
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
 if(t==8){uint32_t n=rd32(r);if(n>1000000)throw std::runtime_error("abi set");V o=s->current->set();for(uint32_t i=0;i<n;i++){V v=axs_decode(s,r,depth+1);as_set(o)->keys.set(axs_key(v),V{});}return o;}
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
extern "C" __attribute__((import_module("env"),import_name("axs_host_epoch"))) uint32_t axs_host_epoch_fill(uint32_t,uint32_t);
static uint8_t axs_cb_in[65536],axs_cb_out[65536];
static char16_t axs_epoch_buf[2048];
static V axs_host_epoch(napi_env,Owned*s){uint32_t n=axs_host_epoch_fill((uint32_t)(uintptr_t)axs_epoch_buf,2048);if(!n||n>2049)throw std::runtime_error("host epoch");return s->current->str(std::u16string(axs_epoch_buf,axs_epoch_buf+n-1));}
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
 constructor(sf,className,methods,persistentSites=new Set(),loops=new Map(),children=new Map(),childUses=new Map(),callChildren=new Map(),callUses=new Map(),hostSites=new Map(),spreads=new Map(),hierarchy=null,semantic={}){this.sorts=semantic.sorts??new Map();this.generators=semantic.generators??new Map();this.builtins=semantic.builtins??new Map();this.iterableCtors=semantic.iterableCtors??new Map();this.yieldVisitor=null;this.hierarchy=hierarchy;this.spreads=spreads;this.hostSites=hostSites;this.ctor=null;this.children=children;this.childUses=childUses;this.callChildren=callChildren;this.callUses=callUses;this.loops=loops;this.sf=sf;this.className=className;this.selected=new Set(methods);this.persistentSites=persistentSites;this.constants=new Map();this.helpers=new Map();this.methodDecls=new Map();this.fields=[];this.tmp=0;}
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
  if(!cls||cls.typeParameters||cls.heritageClauses?.some(h=>h.token!==ts.SyntaxKind.ImplementsKeyword&&!(this.hierarchy?.role==='derived'&&h.token===ts.SyntaxKind.ExtendsKeyword)))this.loc(cls??this.sf,'closed owned class required');
  for(const m of cls.members){
   if(ts.isPropertyDeclaration(m)&&ts.isIdentifier(m.name))this.fields.push(m);
   else if(ts.isMethodDeclaration(m)&&ts.isIdentifier(m.name)&&m.body)this.methodDecls.set(m.name.text,m);
   else if(ts.isConstructorDeclaration(m)){
    if(this.ctor)this.loc(m,'duplicate owned constructor');
    if(m.parameters.some(p=>!ts.isIdentifier(p.name)||p.dotDotDotToken||p.initializer))this.loc(m,'owned constructor parameter shape');
    const names=new Set(m.parameters.map(p=>p.name.text));
    for(const st of m.body?.statements??[]){
     const e=ts.isExpressionStatement(st)?st.expression:null;
     if(this.hierarchy?.role==='derived'&&e&&ts.isCallExpression(e)&&e.expression.kind===ts.SyntaxKind.SuperKeyword)continue;
     if(!e||!ts.isBinaryExpression(e)||e.operatorToken.kind!==ts.SyntaxKind.EqualsToken||!ts.isPropertyAccessExpression(e.left)||e.left.expression.kind!==ts.SyntaxKind.ThisKeyword||!ts.isIdentifier(e.right)||!names.has(e.right.text))this.loc(st,'owned constructor must assign parameters directly to fields');
    }
    this.ctor=m;
   }
   else if(ts.isGetAccessorDeclaration(m)||ts.isSetAccessorDeclaration(m))continue;
   else this.loc(m,'unsupported class member');
  }
  for(const name of this.selected)if(!this.methodDecls.has(name))throw Error('AXS-OWNED missing selected method '+name);
  const reachableMethods=new Set(this.selected),reachableHelpers=new Set(),queue=[...this.selected].map(name=>['method',name]);
  while(queue.length){
   const [kind,name]=queue.shift(),fn=kind==='method'?this.methodDecls.get(name):this.helpers.get(name);
   if(!fn)continue;
   const refs=n=>{
    if(ts.isCallExpression(n)){
     if(ts.isPropertyAccessExpression(n.expression)&&n.expression.expression.kind===ts.SyntaxKind.ThisKeyword&&this.methodDecls.has(n.expression.name.text)&&!reachableMethods.has(n.expression.name.text)){reachableMethods.add(n.expression.name.text);queue.push(['method',n.expression.name.text]);}
     if(ts.isIdentifier(n.expression)&&this.helpers.has(n.expression.text)&&!reachableHelpers.has(n.expression.text)){reachableHelpers.add(n.expression.text);queue.push(['helper',n.expression.text]);}
    }
    ts.forEachChild(n,refs);
   };
   refs(fn.body);
  }
  this.helpers=new Map([...this.helpers].filter(([name])=>reachableHelpers.has(name)));
  this.methodDecls=new Map([...this.methodDecls].filter(([name])=>reachableMethods.has(name)));
  return cls;
 }
 name(n){return sanitize(n.text);}
 updateExpr(n,env,prefix){
  const lv=this.lvalue(n.operand,env),op=n.operator===ts.SyntaxKind.MinusMinusToken?'-':'+',old='axs_update_old_'+this.tmp++,next='axs_update_next_'+this.tmp++;
  if(lv.kind==='ref')return '([&]()->V{V '+old+'='+lv.code+';V '+next+'=axs_bin('+q(op)+',V::num(num('+old+')),V::num(1));'+lv.code+'='+next+';return '+(prefix?next:old)+';}())';
  if(lv.kind==='field')return '([&]()->V{V '+old+'=axs_field(self,'+lv.key+');V '+next+'=axs_bin('+q(op)+',V::num(num('+old+')),V::num(1));axs_set_field(self,'+lv.key+','+next+');return '+(prefix?next:old)+';}())';
  if(lv.kind==='prop'){const r='axs_update_recv_'+this.tmp++;return '([&]()->V{V '+r+'='+lv.recv+';V '+old+'=axs_prop('+r+','+lv.key+');V '+next+'=axs_bin('+q(op)+',V::num(num('+old+')),V::num(1));axs_set_prop(self,'+r+','+lv.key+','+next+');return '+(prefix?next:old)+';}())';}
  if(lv.kind==='index'){const r='axs_update_recv_'+this.tmp++,i='axs_update_index_'+this.tmp++;return '([&]()->V{V '+r+'='+lv.recv+';V '+i+'='+lv.index+';V '+old+'=axs_index('+r+','+i+');V '+next+'=axs_bin('+q(op)+',V::num(num('+old+')),V::num(1));axs_set_index(self,'+r+','+i+','+next+');return '+(prefix?next:old)+';}())';}
  if(lv.kind==='length'){const r='axs_update_recv_'+this.tmp++;return '([&]()->V{V '+r+'='+lv.recv+';V '+old+'=axs_prop('+r+',"length");V '+next+'=axs_bin('+q(op)+',V::num(num('+old+')),V::num(1));axs_set_length('+r+','+next+');return '+(prefix?next:old)+';}())';}
  this.loc(n,'update target unsupported');
 }
 spreadArgs(args,env){
  const v='axs_args_'+this.tmp++,out=['std::vector<V> '+v+';'];
  for(const a of args){
   if(!ts.isSpreadElement(a)){out.push(v+'.push_back('+this.expr(a,env)+');');continue;}
   let recv=a.expression,mode=0;
   if(ts.isCallExpression(recv)&&ts.isPropertyAccessExpression(recv.expression)&&recv.arguments.length===0&&['keys','values'].includes(recv.expression.name.text)){mode=recv.expression.name.text==='keys'?1:2;recv=recv.expression.expression;}
   const proof=this.spreads.get(a.getStart(this.sf)),kind={array:'Arr',map:'Map',set:'Set'}[proof?.kind];
   if(!kind||proof.context!=='call'||proof.receiver!==recv.getStart(this.sf)||proof.mode!==['direct','keys','values'][mode])this.loc(a,'missing independently verified call spread');
   const item=v+'_src_'+this.tmp++;out.push('V '+item+'='+this.expr(recv,env)+';axs_collection_assert('+item+',K::'+kind+');axs_args_spread(self,'+v+','+item+','+mode+');');
  }
  return {name:v,code:out.join('')};
 }
 op(k){
  const m=new Map([
   [ts.SyntaxKind.PlusToken,'+'],[ts.SyntaxKind.MinusToken,'-'],[ts.SyntaxKind.AsteriskToken,'*'],[ts.SyntaxKind.SlashToken,'/'],
   [ts.SyntaxKind.LessThanToken,'<'],[ts.SyntaxKind.LessThanEqualsToken,'<='],[ts.SyntaxKind.GreaterThanToken,'>'],[ts.SyntaxKind.GreaterThanEqualsToken,'>='],
   [ts.SyntaxKind.EqualsEqualsEqualsToken,'==='],[ts.SyntaxKind.ExclamationEqualsEqualsToken,'!=='],[ts.SyntaxKind.AmpersandAmpersandToken,'&&'],[ts.SyntaxKind.BarBarToken,'||'],[ts.SyntaxKind.QuestionQuestionToken,'??']
  ]);return m.get(k);
 }
 expr(n,env=new Set()){
  const site=n.getStart(this.sf),perm=this.persistentSites.has(site)?'true':'false';
  if(this.hostSites.get(site)==='uuid-or-time-random')return 'axs_host_epoch(env,self)';
  while(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isTypeAssertionExpression(n)||ts.isSatisfiesExpression(n)||ts.isNonNullExpression(n))n=n.expression;
  if(ts.isNumericLiteral(n))return 'V::num('+Number(n.text)+')';
  if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))return 'self->current->str('+u16lit(n.text)+')';
  if(ts.isTemplateExpression(n)){
   const t='axs_template_'+this.tmp++,out=['([&]()->V{std::u16string '+t+'='+u16lit(n.head.text)+';'];
   for(const span of n.templateSpans){out.push(t+'+=axs_to_u16('+this.expr(span.expression,env)+');');out.push(t+'+='+u16lit(span.literal.text)+';');}
   return out.join('')+'return self->current->str('+t+');}())';
  }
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
  if(ts.isArrayLiteralExpression(n)){
   if(!n.elements.some(ts.isSpreadElement))return 'axs_new_arr(self,'+perm+',{'+n.elements.map(x=>this.expr(x,env)).join(',')+'})';
   const t='axs_array_spread_'+this.tmp++,out=['([&]()->V{V '+t+'=axs_new_arr(self,'+perm+');'];
   for(const e of n.elements){
    if(!ts.isSpreadElement(e)){out.push('as_arr('+t+')->a.push_back('+ (perm==='true'?'axs_persist(self,'+this.expr(e,env)+')':this.expr(e,env)) +');');continue;}
    let recv=e.expression,mode=0;
    if(ts.isCallExpression(recv)&&ts.isPropertyAccessExpression(recv.expression)&&recv.arguments.length===0&&['keys','values'].includes(recv.expression.name.text)){mode=recv.expression.name.text==='keys'?1:2;recv=recv.expression.expression;}
    const proof=this.spreads.get(e.getStart(this.sf)),kind={array:'Arr',map:'Map',set:'Set'}[proof?.kind];
    if(!kind||proof.receiver!==recv.getStart(this.sf)||proof.mode!==['direct','keys','values'][mode])this.loc(e,'missing independently verified array spread');
    const item=t+'_src_'+this.tmp++;
    out.push('V '+item+'='+this.expr(recv,env)+';axs_collection_assert('+item+',K::'+kind+');axs_array_spread(self,'+t+','+item+','+mode+');');
   }
   return out.join('')+'return '+t+';}())';
  }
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
  if(ts.isPropertyAccessExpression(n)&&n.name.text==='value'&&ts.isCallExpression(n.expression)&&ts.isPropertyAccessExpression(n.expression.expression)){
   const call=n.expression.expression.expression,plan=ts.isCallExpression(call)?this.generators.get(call.getStart(this.sf)):null;
   if(plan?.consume==='first_value'){
    const ps=this.methodDecls.get(plan.generator)?.parameters,t='axs_first_'+this.tmp++;
    if(!ps||call.arguments.length<minArity(ps)||call.arguments.length>ps.length)this.loc(n,'first generator arity');
    const args=Array.from({length:ps.length},(_,i)=>({name:t+'_'+i,code:call.arguments[i]?this.expr(call.arguments[i],env):'V{}'}));
    return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'V '+t+';iter_'+sanitize(plan.generator)+'(self,env,[&](V x){'+t+'=x;return false;}'+args.map(a=>','+a.name).join('')+');return '+t+';}())';
   }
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
   if([ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator))return this.updateExpr(n,env,true);
   const op=n.operator===ts.SyntaxKind.ExclamationToken?'!':n.operator===ts.SyntaxKind.MinusToken?'-':n.operator===ts.SyntaxKind.PlusToken?'+':null;
   if(!op)this.loc(n,'prefix op unsupported');return 'axs_unary('+q(op)+','+this.expr(n.operand,env)+')';
  }
  if(ts.isPostfixUnaryExpression(n)&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator))return this.updateExpr(n,env,false);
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
   if(ts.isIdentifier(n.expression)&&n.expression.text==='Set'){
    if(!n.arguments?.length)return '('+perm+'?self->persistent:*self->current).set()';
    const proof=this.iterableCtors.get(n.getStart(this.sf));if(n.arguments?.length===1&&proof?.target==='set')return 'axs_set_from(self,'+perm+','+this.expr(n.arguments[0],env)+',K::'+(proof.sourceKind==='array'?'Arr':'Set')+')';
   }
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
   const name=n.expression.text,builtin=this.builtins.get(n.getStart(this.sf));
   if(builtin?.kind==='structuredClone')return 'axs_structured_clone(self,'+this.expr(n.arguments[0],env)+')';
   if(this.helpers.has(name))return 'h_'+sanitize(name)+'(self,env'+n.arguments.map(a=>','+this.expr(a,env)).join('')+')';
   if(env.has(name))return 'axs_call_cb(env,self,'+this.expr(n.expression,env)+','+(n.arguments.length?this.expr(n.arguments[0],env):'V{}')+')';
   const use=this.callUses.get(n.getStart(this.sf));
   if(use){
    const child=this.callChildren.get(use.unit),signature=child?.exports.find(e=>e.name===use.name);
    if(!child||!signature||n.arguments.length<signature.min||n.arguments.length>signature.arity)this.loc(n,'missing call child proof');
    const defaultSlots=new Set((use.implicitDefaults??[]).map(p=>p.slot));
    const t='axs_call_'+this.tmp++,args=Array.from({length:signature.arity},(_,i)=>({name:t+'_'+i,code:n.arguments[i]&&!defaultSlots.has(i)?this.expr(n.arguments[i],env):'V{}'}));
    return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return axs_unit_'+use.unit+'::m_'+sanitize(use.name)+'(self,env'+args.map(a=>','+a.name).join('')+');}())';
   }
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
   if(this.hierarchy&&(p.expression.kind===ts.SyntaxKind.SuperKeyword||p.expression.kind===ts.SyntaxKind.ThisKeyword)){
    const h=this.hierarchy,superCall=p.expression.kind===ts.SyntaxKind.SuperKeyword;
    let signature=null,target=null;
    if(superCall&&h.role==='derived'){signature=h.plan.baseCalls.find(x=>x.name===method);target='axs_unit_'+h.baseId+'::m_'+sanitize(method);}
    else if(!superCall&&h.role==='base'){signature=h.plan.virtual.find(x=>x.name===method);target='::axs_virtual_'+sanitize(method);}
    else if(!superCall&&h.role==='derived'&&!this.methodDecls.has(method)){signature=h.plan.baseCalls.find(x=>x.name===method);target='axs_unit_'+h.baseId+'::m_'+sanitize(method);}
    if(superCall&&!signature)this.loc(n,'unverified super dispatch');
    if(signature){
     if(n.arguments.length<signature.min||n.arguments.length>signature.arity)this.loc(n,'hierarchy call arity');
     const t='axs_dispatch_'+this.tmp++,args=Array.from({length:signature.arity},(_,i)=>({name:t+'_'+i,code:n.arguments[i]?this.expr(n.arguments[i],env):'V{}'}));
     return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return '+target+'(self,env'+args.map(a=>','+a.name).join('')+');}())';
    }
   }
   if(p.expression.kind===ts.SyntaxKind.ThisKeyword&&this.methodDecls.get(method)?.asteriskToken){
    const plan=this.generators.get(n.getStart(this.sf));
    if(plan?.consume!=='array_from')this.loc(n,'unverified generator call');
    const ps=this.methodDecls.get(method).parameters,t='axs_iter_'+this.tmp++;
    if(n.arguments.length<minArity(ps)||n.arguments.length>ps.length)this.loc(n,'generator arity');
    const args=Array.from({length:ps.length},(_,i)=>({name:t+'_'+i,code:n.arguments[i]?this.expr(n.arguments[i],env):'V{}'}));
    return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'V '+t+'=self->current->arr();iter_'+sanitize(method)+'(self,env,[&](V x){as_arr('+t+')->a.push_back(x);return true;}'+args.map(a=>','+a.name).join('')+');return '+t+';}())';
   }
   if(p.expression.kind===ts.SyntaxKind.ThisKeyword&&this.methodDecls.has(method)){
    const ps=this.methodDecls.get(method).parameters;
    if(n.arguments.length<minArity(ps)||n.arguments.length>ps.length)this.loc(n,'method arity');
    const t='axs_arg_'+this.tmp++,args=Array.from({length:ps.length},(_,i)=>({name:t+'_'+i,code:n.arguments[i]?this.expr(n.arguments[i],env):'V{}'}));
    return '([&]()->V{'+args.map(a=>'V '+a.name+'='+a.code+';').join('')+'return m_'+sanitize(method)+'(self,env'+args.map(a=>','+a.name).join('')+');}())';
   }
   // Preserve the continuous optional chain's short circuit, rather than
   // interpreting a legitimate undefined property value as a short circuit.
   if(n.questionDotToken)this.loc(n,'optional callable unsupported');
   const chain=[];
   const capture=x=>{const t='axs_chain_'+this.tmp++;chain.push('V '+t+'='+x+';');return t;};
   const guard=x=>chain.push('if('+x+'.k==K::Undef||'+x+'.k==K::Null)return V{};');
   const chainValue=x=>{
    if(ts.isPropertyAccessChain(x)){const base=chainValue(x.expression);if(x.questionDotToken)guard(base);return capture('axs_prop('+base+','+q(x.name.text)+')');}
    if(ts.isElementAccessChain(x)){const base=chainValue(x.expression);if(x.questionDotToken)guard(base);return capture('axs_index('+base+','+this.expr(x.argumentExpression,env)+')');}
    if(ts.isCallChain(x))this.loc(x,'nested optional call chain unsupported');
    return capture(this.expr(x,env));
   };
   let recv;
   if(ts.isPropertyAccessChain(p)){recv=chainValue(p.expression);if(p.questionDotToken)guard(recv);}else recv=this.expr(p.expression,env);
   const finish=x=>chain.length?'([&]()->V{'+chain.join('')+'return '+x+';}())':x;
   if(method==='sort'){
    const plan=this.sorts.get(n.getStart(this.sf));if(!plan)this.loc(n,'missing sort proof');
    let key=plan.projection[0]==='param'?'x':null;
    for(const step of plan.projection.slice(1)){
     if(step.startsWith('field:'))key=key===null?'axs_field(self,'+q(step.slice(6))+')':'axs_prop('+key+','+q(step.slice(6))+')';
     else if(step==='index:param'&&key!==null)key='axs_index('+key+',x)';
     else this.loc(n,'invalid key projection');
    }
    if(key===null)this.loc(n,'invalid sort key');
    const validate=plan.fields.map(f=>'{V v=axs_prop(k,'+q(f.field)+');if(v.k!=K::'+(f.kind==='number'?'Num||!isfinite(v.n)':'Str')+')throw std::runtime_error("sort key type");}').join('');
    return finish('axs_order_sort('+recv+',[&](V x){V k='+key+';'+validate+'return k;},[&](V a,V b){return axs_unit_'+plan.unit+'::m_'+sanitize(plan.name)+'(self,env,'+(plan.reverse?'b,a':'a,b')+');})');
   }
   if(method==='reduce'){
    if(n.arguments.length!==2||!ts.isArrowFunction(n.arguments[0])||n.arguments[0].parameters.length!==2)this.loc(n,'reduce callback shape');
    const t='axs_reduce_recv_'+this.tmp++;
    return finish('([&]()->V{V '+t+'='+recv+';V initial='+this.expr(n.arguments[1],env)+';return axs_reduce('+t+',initial,'+this.arrowLambda(n.arguments[0],env)+');}())');
   }
   if(['filter','map','flatMap'].includes(method)){
    if(n.arguments.length!==1||!ts.isArrowFunction(n.arguments[0])||n.arguments[0].parameters.length!==1)this.loc(n,'array callback');
    const fn=this.arrowLambda(n.arguments[0],env);
    return finish((method==='filter'?'axs_filter':method==='map'?'axs_map_array':'axs_flatmap')+'(self,'+(this.persistentSites.has(n.getStart(this.sf))?'true':'false')+','+recv+','+fn+')');
   }
   if(method==='set'&&n.arguments.length===1&&!n.arguments.some(ts.isSpreadElement)){
    // Map.set requires two args; one-arg set is Uint32Array.set in this subset.
    return finish('axs_method(self,'+recv+',"setTyped",{'+this.expr(n.arguments[0],env)+'})');
   }
   if(n.arguments.some(ts.isSpreadElement)){const a=this.spreadArgs(n.arguments,env);return finish('([&]()->V{V recv_once='+recv+';'+a.code+'return axs_method_vec(self,recv_once,'+q(method)+','+a.name+');}())');}
   return finish('axs_method(self,'+recv+','+q(method)+',{'+n.arguments.map(a=>this.expr(a,env)).join(',')+'})');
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
   if(ts.isYieldExpression(e)){if(!this.yieldVisitor||e.asteriskToken||!e.expression)this.loc(e,'unverified yield');return [indent+'if(!'+this.yieldVisitor+'('+this.expr(e.expression,env)+'))return V{};'];}
   if(ts.isBinaryExpression(e)&&e.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&e.operatorToken.kind<=ts.SyntaxKind.LastAssignment)return [indent+this.assignExpr(e,env)+';'];
   if((ts.isPostfixUnaryExpression(e)||ts.isPrefixUnaryExpression(e))&&[ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(e.operator))return [indent+'(void)'+this.updateExpr(e,env,ts.isPrefixUnaryExpression(e))+';'];
   return [indent+'(void)'+this.expr(e,env)+';'];
  }
  if(ts.isReturnStatement(n))return [indent+'return '+(n.expression?this.expr(n.expression,env):'V{}')+';'];
  if(ts.isIfStatement(n)){
   const out=[indent+'if(truth('+this.expr(n.expression,env)+')){'];out.push(...this.stmtAsBody(n.thenStatement,new Set(env),indent+'  '));out.push(indent+'}');
   if(n.elseStatement){out[out.length-1]+='else{';out.push(...this.stmtAsBody(n.elseStatement,new Set(env),indent+'  '));out.push(indent+'}');}
   return out;
  }
  if(ts.isForOfStatement(n)){
   if(!ts.isVariableDeclarationList(n.initializer)||n.initializer.declarations.length!==1)this.loc(n,'for-of binder');
   if(n.awaitModifier)this.loc(n,'async iteration unsupported');
   const binding=n.initializer.declarations[0].name,e=new Set(env),bound=[];
   if(ts.isIdentifier(binding)){bound.push({name:binding.text,index:null});e.add(binding.text);}
   else if(ts.isArrayBindingPattern(binding)){
    for(let i=0;i<binding.elements.length;i++){const b=binding.elements[i];if(ts.isOmittedExpression(b))continue;if(!ts.isBindingElement(b)||b.dotDotDotToken||b.initializer||!ts.isIdentifier(b.name))this.loc(b,'for-of array binder');bound.push({name:b.name.text,index:i});e.add(b.name.text);}
   }else this.loc(binding,'for-of binder');
   const bind=item=>bound.map(b=>'V '+sanitize(b.name)+'='+(b.index===null?item:'axs_index('+item+',V::num('+b.index+'))')+';');
   let recv=n.expression,mode=0;
   if(ts.isCallExpression(recv)&&ts.isPropertyAccessExpression(recv.expression)&&['keys','values'].includes(recv.expression.name.text)&&recv.arguments.length===0){mode=recv.expression.name.text==='keys'?1:2;recv=recv.expression.expression;}
   const proof=this.loops.get(n.getStart(this.sf));
   if(!proof||proof.receiver!==recv.getStart(this.sf)||proof.mode!==['direct','keys','values'][mode])this.loc(n,'missing independently verified collection cursor');
   if(proof.kind==='generator'){
    const plan=this.generators.get(recv.getStart(this.sf)),m=this.methodDecls.get(plan?.generator);
    if(!m?.asteriskToken||plan.consume!=='for_of_visitor'||!ts.isCallExpression(recv))this.loc(n,'missing generator visitor proof');
    const ps=m.parameters,t='axs_gen_'+this.tmp++,item=t+'_item';
    if(recv.arguments.length<minArity(ps)||recv.arguments.length>ps.length)this.loc(n,'generator arity');
    const args=Array.from({length:ps.length},(_,i)=>({name:t+'_'+i,code:recv.arguments[i]?this.expr(recv.arguments[i],env):'V{}'}));
    const out=[indent+'{',...args.map(a=>indent+'V '+a.name+'='+a.code+';'),indent+'iter_'+sanitize(plan.generator)+'(self,env,[&](V '+item+'){',...bind(item).map(x=>indent+'  '+x)];
    out.push(...this.stmtAsBody(n.statement,e,indent+'  '));out.push(indent+'return true;}'+args.map(a=>','+a.name).join('')+');}');return out;
   }
   if(proof.kind==='graph'){
    const use=this.childUses.get(recv.getStart(this.sf)),child=this.children.get(use?.field);
    if(!child?.graph||use.consume!=='for_of'||proof.cursor!=='stable_child')this.loc(n,'missing graph cursor proof');
    const t='axs_graph_cursor_'+this.tmp++,item=t+'_item';
    const out=[indent+'{auto '+t+'=axs_unit_'+child.unit+'::cursor_'+sanitize(use.method)+'(axs_owner(axs_field(self,'+q(use.field)+'),'+child.unit+'));V '+item+';',indent+'while('+t+'.next('+item+')){',...bind(item).map(x=>indent+'  '+x)];
    out.push(...this.stmtAsBody(n.statement,e,indent+'  '));out.push(indent+'}}');return out;
   }
   const kind={array:'Arr',map:'Map',set:'Set'}[proof.kind];if(!kind)this.loc(n,'invalid collection cursor kind');
   const i=this.tmp++,collection='axs_collection_'+i,cursor='axs_cursor_'+i,item='axs_item_'+i;
   const out=[indent+'{V '+collection+'='+this.expr(recv,env)+';axs_collection_assert('+collection+',K::'+kind+');uint64_t '+cursor+'=0;V '+item+';',indent+'while(axs_next(self,'+collection+','+mode+','+cursor+','+item+')){',...bind(item).map(x=>indent+'  '+x)];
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
  const env=new Set(params),generator=isMethod&&!!node.asteriskToken,prior=this.yieldVisitor;
  this.yieldVisitor=generator?'axs_yield':null;
  const sig=(generator?'template<class F> static V iter_':'static V '+prefix)+sanitize(name)+'(Owned*self,napi_env env'+(generator?',F axs_yield':'')+params.map(x=>',V '+sanitize(x)).join('')+')';
  const out=[sig+'{'];
  for(const p of node.parameters){
   if(p.dotDotDotToken)this.loc(p,'rest parameter unsupported in owned class');
   if(p.initializer){
    const x=p.initializer,empty=this.builtins.get(x.getStart(this.sf))?.kind;if(!['emptySet','emptyMap'].includes(empty)&&!ts.isNumericLiteral(x)&&!ts.isStringLiteral(x)&&![ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(x.kind)&&!(ts.isPropertyAccessExpression(x)&&x.expression.kind===ts.SyntaxKind.ThisKeyword))this.loc(p,'default parameter must be scalar literal or receiver field');
    const id=this.name(p.name);out.push('  if('+id+'.k==K::Undef)'+id+'='+this.expr(x,env)+';');
   }
  }
  for(const s of node.body.statements)out.push(...this.stmt(s,env,'  '));out.push('  return V{};','}');this.yieldVisitor=prior;return out.join('\n');
 }
 generate(includeRuntime=true){
  this.collect();
  const helperDefs=[],helperDecls=[],methodDefs=[],methodDecls=[];
  for(const [name,a] of this.helpers){const ps=a.parameters.map(p=>{if(!ts.isIdentifier(p.name))this.loc(p,'helper parameter');return p.name.text;});helperDecls.push('static V h_'+sanitize(name)+'(Owned*,napi_env'+ps.map(()=>',V').join('')+');');const fake={parameters:a.parameters,body:ts.isBlock(a.body)?a.body:ts.factory.createBlock([ts.factory.createReturnStatement(a.body)],true)};methodDefs.push(this.functionCode('h_',name,fake,false));}
  for(const [name,m] of this.methodDecls){const ps=m.parameters.map(p=>{if(!ts.isIdentifier(p.name))this.loc(p,'method parameter');return p.name.text;});methodDecls.push((m.asteriskToken?'template<class F> static V iter_':'static V m_')+sanitize(name)+'(Owned*,napi_env'+(m.asteriskToken?',F':'')+ps.map(()=>',V').join('')+');');methodDefs.push(this.functionCode('m_',name,m,true));}
  const ctorParams=this.ctor?.parameters.map(p=>p.name.text)??[],ctorEnv=new Set(ctorParams);
  const init=['static void axs_init(Owned*self,napi_env env'+ctorParams.map(x=>',V '+sanitize(x)).join('')+'){self->current=&self->persistent;'];
  for(const p of this.ctor?.parameters??[]){
   const kinds=new Map([[ts.SyntaxKind.NumberKeyword,'Num'],[ts.SyntaxKind.StringKeyword,'Str'],[ts.SyntaxKind.BooleanKeyword,'Bool'],[ts.SyntaxKind.FunctionType,'Callback']]);
   const kind=kinds.get(p.type?.kind);if(!kind)this.loc(p,'unsupported constructor parameter type');
   const id=this.name(p.name);
   init.push('  if('+id+'.k!=K::'+kind+(p.questionToken?'&&'+id+'.k!=K::Undef':'')+')throw std::runtime_error("constructor parameter type");');
  }
  if(this.hierarchy?.role==='derived'){
   const h=this.hierarchy,call=this.ctor?.body?.statements[0]?.expression;
   if(!call||!ts.isCallExpression(call)||call.expression.kind!==ts.SyntaxKind.SuperKeyword)this.loc(this.ctor,'missing verified super constructor');
   const args=h.plan.superArgs.map(a=>a.kind==='literal'?this.expr(call.arguments[a.slot],ctorEnv):'V{}');
   init.push('  axs_unit_'+h.baseId+'::axs_init(self,env'+args.map(x=>','+x).join('')+');self->current=&self->persistent;');
  }
  for(const f of this.fields){
   const child=this.children.get(f.name.text);
   if(child){
    if(!f.initializer||child.site!==f.initializer.getStart(this.sf))this.loc(f,'child initializer proof');
    const t='axs_child_init_'+this.tmp++;
    if(child.graph)init.push('  {V '+t+'=self->persistent.obj();as_obj('+t+')->ownerTag='+child.unit+';axs_set_field(self,'+q(f.name.text)+','+t+');axs_unit_'+child.unit+'::init(self,as_obj('+t+'));}');
    else init.push('  {V '+t+'=self->persistent.obj();as_obj('+t+')->ownerTag='+child.unit+';axs_set_field(self,'+q(f.name.text)+','+t+');Owned view(self,as_obj('+t+'));axs_unit_'+child.unit+'::axs_init(&view,env);self->current=&self->persistent;}');
   }else if(f.initializer)init.push('  axs_set_field(self,'+q(f.name.text)+','+this.expr(f.initializer,new Set())+');');
   else init.push('  axs_set_field(self,'+q(f.name.text)+',V{});');
  }
  if(this.ctor)for(const st of this.ctor.body?.statements??[]){
   const e=ts.isExpressionStatement(st)?st.expression:null;if(this.hierarchy?.role==='derived'&&e&&ts.isCallExpression(e)&&e.expression.kind===ts.SyntaxKind.SuperKeyword)continue;
   const param=e&&ts.isBinaryExpression(e)&&ts.isIdentifier(e.right)?this.ctor.parameters.find(p=>ts.isIdentifier(p.name)&&p.name.text===e.right.text):null;
   if(param&&ts.isFunctionTypeNode(param.type))continue;
   init.push(...this.stmt(st,ctorEnv,'  '));
  }
  init.push('  self->current=&self->scratch;','}');
  return {cpp:(includeRuntime?runtime()+'\n':'')+helperDecls.concat(methodDecls).join('\n')+'\n'+init.join('\n')+'\n'+methodDefs.join('\n\n')+'\n',methods:[...this.selected].map(name=>this.methodDecls.get(name)),ctor:this.ctor};
 }
}

function wrapper(className,methods,resetMethods=new Set(),tagSeed='',ctor=null){
 const ctorParams=ctor?.parameters??[],ctorArgc=ctorParams.length,ctorMin=minArity(ctorParams);
 const selected=methods.map(m=>({name:m.name.text,argc:m.parameters.length,min:minArity(m.parameters),reset:resetMethods.has(m.name.text)}));
 const ctorChecks=ctorParams.map((p,i)=>{const types=new Map([[ts.SyntaxKind.NumberKeyword,'napi_number'],[ts.SyntaxKind.StringKeyword,'napi_string'],[ts.SyntaxKind.BooleanKeyword,'napi_boolean'],[ts.SyntaxKind.FunctionType,'napi_function']]);const type=types.get(p.type?.kind);if(!type)throw Error('unsupported constructor parameter type');return 'if(argc>'+i+'){napi_valuetype t;if(napi_typeof(env,a['+i+'],&t)!=napi_ok||(t!='+type+(p.questionToken?'&&t!=napi_undefined':'')+'))throw std::runtime_error("constructor parameter type");}';}).join('');
 const digest=createHash('sha256').update(tagSeed).digest('hex'),tag='0x'+digest.slice(0,16)+'ULL,0x'+digest.slice(16,32)+'ULL';
 const out=[String.raw`
static const napi_type_tag axs_owned_tag={${tag}};
struct Handle{Owned*s;};
static void fin(napi_env,void*d,void*){Handle*h=(Handle*)d;if(h){delete h->s;delete h;}}
static Handle* geth(napi_env env,napi_value x){bool ok=false;void*p=nullptr;if(napi_check_object_type_tag(env,x,&axs_owned_tag,&ok)!=napi_ok||!ok||napi_unwrap(env,x,&p)!=napi_ok||!p){napi_throw_type_error(env,nullptr,"AXS foreign owned handle");return nullptr;}Handle*h=(Handle*)p;if(!h->s){napi_throw_error(env,nullptr,"AXS owned disposed");return nullptr;}return h;}
static napi_value w_create(napi_env env,napi_callback_info info){size_t argc=${ctorArgc+1};napi_value a[${ctorArgc+1}],o;if(napi_get_cb_info(env,info,&argc,a,nullptr,nullptr)!=napi_ok||argc<${ctorMin}||argc>${ctorArgc}){napi_throw_type_error(env,nullptr,"AXS owned constructor arity");return nullptr;}try{auto state=std::make_unique<Owned>();state->current=&state->scratch;${ctorChecks}std::vector<V>x;for(size_t i=0;i<argc;i++)x.push_back(from_js(env,state.get(),a[i]));x.resize(${ctorArgc});axs_init(state.get(),env${ctorArgc?','+Array.from({length:ctorArgc},(_,i)=>'x['+i+']').join(','):''});state->scratch=Arena(false);state->current=&state->scratch;auto handle=std::make_unique<Handle>(Handle{state.get()});Handle*h=handle.get();if(napi_create_object(env,&o)!=napi_ok||napi_type_tag_object(env,o,&axs_owned_tag)!=napi_ok||napi_wrap(env,o,h,fin,nullptr,nullptr)!=napi_ok){throw std::runtime_error("handle");}state.release();handle.release();return o;}catch(const std::exception&e){bool pending=false;napi_is_exception_pending(env,&pending);if(!pending)napi_throw_error(env,nullptr,e.what());return nullptr;}}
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

function facade(className,methods,binary,ctor=null){
 const ctorParams=ctor?.parameters??[],ctorArgc=ctorParams.length,ctorMin=minArity(ctorParams),hostCtor=ctorParams.map((p,i)=>ts.isFunctionTypeNode(p.type)?i:-1).filter(i=>i>=0);
 return `import {createRequire} from 'node:module';const raw=createRequire(import.meta.url)(${q('./'+path.basename(binary))});export class ${className}{#h=null;#hostCtor=[];constructor(...a){if(a.length<${ctorMin}||a.length>${ctorArgc})throw new TypeError('AXS owned constructor arity');this.#hostCtor=${JSON.stringify(hostCtor)}.map(i=>a[i]);this.#h=raw.__axs_owned_create(...a);}dispose(){if(this.#h){raw.__axs_owned_dispose(this.#h);this.#h=null;this.#hostCtor=[];}}${methods.map(m=>`${m.name.text}(...a){if(!this.#h)throw new Error('AXS owned disposed');if(a.length<${minArity(m.parameters)}||a.length>${m.parameters.length})throw new TypeError('AXS owned method arity');return raw[${q('__axs_owned_call_'+m.name.text)}](this.#h,...a);}`).join('')}}\n`;
}

function generateOwnedGraph(file,className,methods){
 const graph=lowerOwnedModuleGraph(file,{className,methods});const fragments=[runtime()],cUnits=[];let gen,baseGen;const h=graph.hierarchy;
 if(h&&h.virtual.some(m=>graph.base.lowered.hir.generators.some(g=>g.generator===m.name)))throw Error('AXS virtual generator override unsupported');
 if(h)for(const m of h.virtual)fragments.push('static V axs_virtual_'+sanitize(m.name)+'(Owned*,napi_env'+Array.from({length:m.arity},()=>',V').join('')+');');
 for(const unit of graph.units){
  if(unit.graph){const part=emitGraphChild(unit);cUnits.push(part.c);fragments.push(part.cpp);continue;}
  if(unit.callGraph){const part=emitOwnedCallChild(unit);cUnits.push(part.c);fragments.push(part.cpp);continue;}
  const {lowered,proof}=unit;
  const g=new Generator(lowered.sf,lowered.hir.className,lowered.hir.publicMethods,proof.persistentSites,proof.loops,proof.children,proof.childUses,proof.callChildren,proof.callUses,new Map(lowered.hir.fields.filter(f=>f.hostBoundary).map(f=>[f.site,f.hostBoundary])),proof.spreads,h&&(unit===graph.root||unit===graph.base)?{role:unit===graph.root?'derived':'base',plan:h,baseId:graph.base.id}:null,proof);
  const part=g.generate(false);
  if(unit===graph.base)baseGen={part,g};
  if(unit===graph.root){gen={...part,g};fragments.push(part.cpp);}
  else fragments.push('namespace axs_unit_'+unit.id+' {\n'+part.cpp+'\n}');
 }
 let proof=graph.root.proof;
 if(h){
  for(const m of h.virtual){
   const params=Array.from({length:m.arity},(_,i)=>'V a'+i),args=Array.from({length:m.arity},(_,i)=>',a'+i).join('');
   fragments.push('static V axs_virtual_'+sanitize(m.name)+'(Owned*self,napi_env env'+params.map(p=>','+p).join('')+'){return m_'+sanitize(m.name)+'(self,env'+args+');}');
  }
  const exposed=[];
  for(const name of h.publicMethods){
   const own=gen.g.methodDecls.get(name);
   if(own){exposed.push(own);continue;}
   const m=h.baseCalls.find(x=>x.name===name),decl=baseGen?.g.methodDecls.get(name);
   if(!m||!decl)throw Error('AXS hierarchy missing inherited method');
   const params=Array.from({length:m.arity},(_,i)=>'V a'+i),args=Array.from({length:m.arity},(_,i)=>',a'+i).join('');
   fragments.push('static V m_'+sanitize(name)+'(Owned*self,napi_env env'+params.map(p=>','+p).join('')+'){return axs_unit_'+graph.base.id+'::m_'+sanitize(name)+'(self,env'+args+');}');
   exposed.push(decl);
  }
  gen.methods=exposed;
  // Both the base's aggregate-clear proof and the hierarchy's independently
  // checked scalar/virtual-effect proof are required for reclamation.
  proof={...proof,resetMethods:new Set([...graph.base.proof.resetMethods].filter(n=>h.barriers.includes(n)))};
 }
 if(gen.methods.some(m=>m.asteriskToken))throw Error('AXS generator cannot be exported');
 const hasHostEpoch=graph.units.some(u=>!u.graph&&!u.callGraph&&u.lowered.hir.fields.some(f=>f.hostBoundary));
 return {lowered:graph.root.lowered,proof,hasHostEpoch,gen:{...gen,cpp:fragments.join('\n')},cUnits,units:graph.units.map(u=>u.graph?{id:u.id,source:u.source,sourceSha256:u.sourceSha256,hirDigest:createHash('sha256').update(JSON.stringify(u.result.hir)).digest('hex'),className:u.className,backend:'graph-c'}:u.callGraph?{id:u.id,source:u.source,sourceSha256:u.sourceSha256,hirDigest:u.hirDigest,exports:u.exports,backend:'owned-call-region-c'}:({id:u.id,source:u.lowered.hir.source,sourceSha256:u.lowered.hir.sourceSha256,hirDigest:u.proof.digest,className:u.lowered.hir.className}))};
}
function compileChildObjects(cUnits,out,opt,flags=[]){
 const clang=process.env.CLANG??(process.env.CXX?.includes('clang++-')?process.env.CXX.replace('clang++-','clang-'):'clang');
 return cUnits.map((c,i)=>{const f=out+'.child'+i+'.c',o=f+'.o';fs.writeFileSync(f,c);const r=spawnSync(clang,['-std=c11','-O'+opt,'-ffp-contract=off','-fno-fast-math',...flags,'-c',f,'-o',o],{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'graph child C compile failed');return o;});
}
export function compileOwnedClass(file,{className,methods,out,opt='2',sanitize=false}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(x=>!ident(x)))throw Error('invalid owned class selection');
 if(!/^[0-3]$/.test(String(opt))||![false,true,'address,undefined'].includes(sanitize))throw Error('invalid opt');
 const {lowered,proof,gen,units,cUnits,hasHostEpoch}=generateOwnedGraph(file,className,methods);
 out=path.resolve(out);if(!out.endsWith('.node'))throw Error('owned output must be .node');fs.mkdirSync(path.dirname(out),{recursive:true});
 const cpp=out+'.cpp';fs.writeFileSync(cpp,gen.cpp+'\n'+wrapper(className,gen.methods,proof.resetMethods,out+proof.digest,gen.ctor));
 const include=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(x=>fs.existsSync(path.join(x,'node_api.h')));if(!include)throw Error('Node-API headers missing');const args=['-std=c++20','-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',include];if(sanitize)args.push('-fsanitize=address,undefined','-fno-sanitize=vptr','-fno-omit-frame-pointer');args.push(cpp,...compileChildObjects(cUnits,out,opt,['-fPIC',...(sanitize?['-fsanitize=address,undefined']:[])]),'-o',out);
 const r=spawnSync(process.env.CXX||'clang++',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'owned clang failed');
 fs.writeFileSync(out+'.mjs',facade(className,gen.methods,out,gen.ctor));
 fs.writeFileSync(out+'.owned.json',JSON.stringify({className,methods,source:path.resolve(file),sourceSha256:lowered.hir.sourceSha256,hirDigest:proof.digest,units,backend:'aot-native-owned-arena',gc:false,rc:false,resetMethods:[...proof.resetMethods],sanitize:Boolean(sanitize)},null,2)+'\n');
 return out;
}

function wasmWrapper(methods,resetMethods=new Set(),ctor=null){
 const ctorParams=ctor?.parameters??[],ctorArgc=ctorParams.length,ctorMin=minArity(ctorParams);
 const ctorArgs=Array.from({length:ctorArgc},(_,i)=>'a->a['+i+']').join(',');
 const selected=methods.map(m=>({name:m.name.text,argc:m.parameters.length,min:minArity(m.parameters),reset:resetMethods.has(m.name.text)}));
 const out=[String.raw`
#ifdef AXS_WASM
static Owned* axs_wasm_state=nullptr;
static bool axs_wasm_creating=false;
static void axs_fail_cleanup(){if(axs_wasm_state){for(auto&o:axs_wasm_state->persistent.objects)if(o->graph)o->graph->close_all();axs_wasm_state->scratch=Arena(false);axs_wasm_state->current=&axs_wasm_state->scratch;axs_wasm_state->busy=false;}}
static uint8_t axs_wasm_in[1048576];
static uint8_t axs_wasm_out[4194304];
extern "C" __attribute__((export_name("__axs_owned_input"))) uint32_t axs_owned_input_ptr(){return (uint32_t)(uintptr_t)axs_wasm_in;}
extern "C" __attribute__((export_name("__axs_owned_input_capacity"))) uint32_t axs_owned_input_capacity(){return (uint32_t)sizeof(axs_wasm_in);}
extern "C" __attribute__((export_name("__axs_owned_output"))) uint32_t axs_owned_output_ptr(){return (uint32_t)(uintptr_t)axs_wasm_out;}
extern "C" __attribute__((export_name("__axs_owned_output_capacity"))) uint32_t axs_owned_output_capacity(){return (uint32_t)sizeof(axs_wasm_out);}
extern "C" __attribute__((export_name("__axs_owned_status"))) int axs_owned_status(){return axs_wasm_status;}
extern "C" __attribute__((export_name("__axs_owned_busy"))) int axs_owned_busy(){return axs_wasm_creating||(axs_wasm_state&&axs_wasm_state->busy)?1:0;}
extern "C" __attribute__((export_name("__axs_owned_create"),noinline,optnone)) int axs_owned_create(uint32_t len){
 if(axs_wasm_creating||(axs_wasm_state&&axs_wasm_state->busy)||len>sizeof(axs_wasm_in)){axs_wasm_status=2;return 0;}
 axs_wasm_creating=true;try{auto state=std::make_unique<Owned>();state->current=&state->scratch;
 if(len==0&&${ctorArgc}u==0){axs_init(state.get(),0${ctorArgc?','+Array.from({length:ctorArgc},()=> 'V{}').join(','):''});}
 else{AXSRead rd{axs_wasm_in,axs_wasm_in+len};V av=axs_decode(state.get(),rd);if(rd.p!=rd.e||av.k!=K::Arr)axs_fail();Arr*a=as_arr(av);if(a->a.size()<${ctorMin}u||a->a.size()>${ctorArgc}u)axs_fail();a->a.resize(${ctorArgc}u);axs_init(state.get(),0${ctorArgs?','+ctorArgs:''});}
 state->scratch=Arena(false);state->current=&state->scratch;delete axs_wasm_state;axs_wasm_state=state.release();axs_wasm_creating=false;axs_wasm_status=0;return 1;}catch(...){axs_wasm_creating=false;axs_wasm_status=1;return 0;}
}
extern "C" __attribute__((export_name("__axs_owned_dispose"))) int axs_owned_dispose(){
 if(axs_wasm_creating){axs_wasm_status=2;return 0;}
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
   'if(axs_wasm_creating||!axs_wasm_state||axs_wasm_state->busy||len>sizeof(axs_wasm_in)){axs_wasm_status=2;return 0;}axs_wasm_status=0;axs_wasm_state->busy=true;try{axs_wasm_state->scratch=Arena(false);axs_wasm_state->current=&axs_wasm_state->scratch;'+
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

function wasmFacade(className,methods,binary,ctor=null){
 const ctorParams=ctor?.parameters??[],ctorArgc=ctorParams.length,ctorMin=minArity(ctorParams),hostCtor=ctorParams.map((p,i)=>ts.isFunctionTypeNode(p.type)?i:-1).filter(i=>i>=0);
 const ctorChecks=ctorParams.map((p,i)=>{const types=new Map([[ts.SyntaxKind.NumberKeyword,'number'],[ts.SyntaxKind.StringKeyword,'string'],[ts.SyntaxKind.BooleanKeyword,'boolean'],[ts.SyntaxKind.FunctionType,'function']]);const type=types.get(p.type?.kind);if(!type)throw Error('unsupported constructor parameter type');return 'if(typeof a['+i+']!=='+JSON.stringify(type)+(p.questionToken?'&&a['+i+']!==undefined':'')+')throw new TypeError("AXS constructor parameter type");';}).join('');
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
 value(v,d=0){if(d>12)throw new RangeError("AXS WASM ABI depth");if(v===undefined){this.b(0);return;}if(v===null){this.b(7);return;}if(typeof v==="number"){this.b(1);this.f64(v);return;}if(typeof v==="boolean"){this.b(2);this.b(v?1:0);return;}if(typeof v==="string"){this.b(3);this.u32(v.length);for(let i=0;i<v.length;i++){const c=v.charCodeAt(i);this.b(c);this.b(c>>>8);}return;}if(typeof v==="function"){this.b(6);this.u32(this.callbacks.push(v)-1);return;}if(Array.isArray(v)){this.b(4);this.u32(v.length);for(const x of v)this.value(x,d+1);return;}if(v instanceof Set){if(Object.getPrototypeOf(v)!==Set.prototype||Reflect.ownKeys(v).length||v.size>1000000)throw new TypeError("AXS ordinary Set input");this.b(8);this.u32(v.size);for(const x of Set.prototype.values.call(v)){if(typeof x!=="string"&&typeof x!=="number")throw new TypeError("AXS Set primitive key");this.value(x,d+1);}return;}if(typeof v==="object"){const keys=Object.keys(v);this.b(5);this.u32(keys.length);for(const k of keys){const kb=te.encode(k);this.u32(kb.length);if(this.p+kb.length>this.e)throw new RangeError("AXS WASM ABI overflow");this.u.set(kb,this.p);this.p+=kb.length;this.value(v[k],d+1);}return;}throw new TypeError("AXS WASM ABI input");}
}
class Reader{
 constructor(view,start,len){this.u=view;this.p=start;this.e=start+len;}
 b(){if(this.p>=this.e)throw new Error("AXS WASM ABI eof");return this.u[this.p++];}
 u32(){if(this.p+4>this.e)throw new Error("AXS WASM ABI eof");const x=new DataView(this.u.buffer).getUint32(this.p,true);this.p+=4;return x;}
 f64(){if(this.p+8>this.e)throw new Error("AXS WASM ABI eof");const x=new DataView(this.u.buffer).getFloat64(this.p,true);this.p+=8;return x;}
 value(d=0){if(d>12)throw new Error("AXS WASM ABI depth");const t=this.b();if(t===0)return undefined;if(t===7)return null;if(t===1)return this.f64();if(t===2){const b=this.b();if(b>1)throw new Error("AXS WASM ABI bool");return !!b;}if(t===3){const n=this.u32();let s="";for(let i=0;i<n;i++){const lo=this.b(),hi=this.b();s+=String.fromCharCode(lo|(hi<<8));}return s;}if(t===4){const n=this.u32(),a=new Array(n);for(let i=0;i<n;i++)a[i]=this.value(d+1);return a;}if(t===5){const n=this.u32(),o={};for(let i=0;i<n;i++){const klen=this.u32();if(this.p+klen>this.e)throw new Error("AXS WASM ABI key");const k=td.decode(this.u.subarray(this.p,this.p+klen));this.p+=klen;o[k]=this.value(d+1);}return o;}throw new Error("AXS WASM ABI tag");}
}
function makeRuntime(ctorArgs){
 let instance=null,busy=false,callbacks=[],callbackError=null;
 const env={axs_host_epoch(ptr,cap){try{const value=globalThis.crypto?.randomUUID?.() ?? \`\${Date.now()}-\${Math.random()}\`;if(typeof value!=="string"||value.length>cap)throw new RangeError("AXS host epoch result");const mem=new Uint16Array(instance.exports.memory.buffer);const start=ptr>>>1;for(let i=0;i<value.length;i++)mem[start+i]=value.charCodeAt(i);return value.length+1;}catch(e){callbackError=e;return 0;}},axs_callback(id,inPtr,inLen,outPtr,outCap){try{const mem=new Uint8Array(instance.exports.memory.buffer),r=new Reader(mem,inPtr,inLen),arg=r.value();if(r.p!==r.e)throw new Error("AXS WASM callback trailing");const fn=callbacks[id];if(typeof fn!=="function")throw new TypeError("AXS WASM callback id");const value=fn(arg),w=new Writer(mem,outPtr,outCap,callbacks);w.value(value);return w.p-outPtr;}catch(e){callbackError=e;try{const mem=new Uint8Array(instance.exports.memory.buffer),w=new Writer(mem,outPtr,outCap,callbacks);w.value(undefined);return w.p-outPtr;}catch{return 0;}}}};
 const imports={env};instance=new WebAssembly.Instance(module,imports);
 instance.exports.__wasm_call_ctors?.();
 {const mem=new Uint8Array(instance.exports.memory.buffer),ptr=instance.exports.__axs_owned_input(),cap=instance.exports.__axs_owned_input_capacity(),w=new Writer(mem,ptr,cap,callbacks);w.value(ctorArgs);const created=instance.exports.__axs_owned_create(w.p-ptr);if(callbackError)throw callbackError;if(created!==1||instance.exports.__axs_owned_status())throw new Error("AXS WASM owner create");callbacks=[];}
 const call=(spec,args)=>{if(!instance)throw new Error("AXS WASM owner unavailable");if(busy)throw new Error("AXS owned reentrant call");if(args.length<spec.min||args.length>spec.argc)throw new TypeError("AXS owned method arity");busy=true;callbacks=[];callbackError=null;try{let mem=new Uint8Array(instance.exports.memory.buffer),ptr=instance.exports.__axs_owned_input(),cap=instance.exports.__axs_owned_input_capacity(),w=new Writer(mem,ptr,cap,callbacks);w.value(args);let n;try{n=instance.exports["__axs_owned_call_"+spec.name](w.p-ptr);}catch(e){const status=instance.exports.__axs_owned_status();if(status!==1||instance.exports.__axs_owned_busy())instance=null;if(callbackError)throw callbackError;throw new Error("AXS WASM owned trap "+status,{cause:e});}if(callbackError)throw callbackError;const status=instance.exports.__axs_owned_status();if(status||!n)throw new Error("AXS WASM owned state error "+status);mem=new Uint8Array(instance.exports.memory.buffer);const r=new Reader(mem,instance.exports.__axs_owned_output(),n),value=r.value();if(r.p!==r.e)throw new Error("AXS WASM ABI trailing");return value;}finally{busy=false;callbacks=[];}};
 return {get instance(){return instance;},call,get busy(){return busy;},dispose(){if(busy)throw new Error("AXS owned reentrant dispose");if(instance){const ok=instance.exports.__axs_owned_dispose();if(!ok||instance.exports.__axs_owned_status())throw new Error("AXS WASM owned dispose");instance=null;}}};
}
export class ${className}{
 #rt;#hostCtor=[];constructor(...a){if(a.length<${ctorMin}||a.length>${ctorArgc})throw new TypeError("AXS owned constructor arity");${ctorChecks}this.#hostCtor=${JSON.stringify(hostCtor)}.map(i=>a[i]);this.#rt=makeRuntime(a);}
 dispose(){if(this.#rt){this.#rt.dispose();this.#rt=null;this.#hostCtor=[];}}
 ${specs.map((s,i)=>`${s.name}(...a){if(!this.#rt)throw new Error("AXS owned disposed");return this.#rt.call(specs[${i}],a);}`).join("\n ")}
}
`;
}

export function compileOwnedClassWasm(file,{className,methods,out,opt='2',sysroot=process.env.AXS_WASI_SYSROOT}={}){
 if(!ident(className)||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(x=>!ident(x)))throw Error('invalid owned class selection');
 if(!/^[0-3]$/.test(String(opt)))throw Error('invalid opt');
 const {lowered,proof,gen,units,cUnits,hasHostEpoch}=generateOwnedGraph(file,className,methods);
 out=path.resolve(out);if(!out.endsWith('.wasm'))throw Error('owned WASM output must be .wasm');if(!sysroot)throw Error('AXS WASI sysroot required');sysroot=path.resolve(sysroot);
 const cpp=out+'.cpp',entryAsm=out+'.entry.s';fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(entryAsm,wasmTrapEntries(gen.methods));let wasmCore=gen.cpp.replace(/throw std::runtime_error\([^;]*\);/g,'axs_fail();');fs.writeFileSync(cpp,wasmCore+'\n'+wasmWrapper(gen.methods,proof.resetMethods,gen.ctor));
 const cxxInclude=path.join(sysroot,'lib/llvm-18/include/wasm32-wasi/c++/v1'),libCxx=path.join(sysroot,'lib/llvm-18/lib/wasm32-wasi'),libC=path.join(sysroot,'lib/wasm32-wasi');
 const childObjects=compileChildObjects(cUnits,out,opt,['--target=wasm32-wasi','--sysroot='+sysroot,'-isystem',path.join(sysroot,'include/wasm32-wasi')]);
 const args=['--target=wasm32-wasi','--sysroot='+sysroot,'-std=c++20','-stdlib=libc++','-DAXS_WASM','-O'+opt,'-fno-fast-math','-ffp-contract=off','-fwasm-exceptions','-fexceptions','-D_LIBCPP_HAS_NO_EXCEPTIONS','-nostdinc','-isystem',cxxInclude,'-isystem','/usr/lib/llvm-18/lib/clang/18/include','-isystem',path.join(sysroot,'include/wasm32-wasi'),cpp,entryAsm,...childObjects,'-nostdlib','-Wl,--no-entry','-Wl,--export-memory','-Wl,--export=__wasm_call_ctors','-Wl,--allow-undefined-file='+out+'.allowed','-L',libCxx,'-L',libC,'-lc++','-lc++abi','-lc','-lm',path.join(sysroot,'lib/llvm-18/lib/clang/18/lib/wasi/libclang_rt.builtins-wasm32.a'),'-o',out];
 fs.writeFileSync(out+'.allowed','axs_callback\n'+(hasHostEpoch?'axs_host_epoch\n':''));const r=spawnSync(process.env.CXX||'clang++',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'owned wasm clang failed');
 const mod=new WebAssembly.Module(fs.readFileSync(out)),imports=WebAssembly.Module.imports(mod),exports=new Set(WebAssembly.Module.exports(mod).map(x=>x.name));if(imports.some(x=>x.module!=='env'||!(x.name==='axs_callback'||x.name==='axs_host_epoch'&&hasHostEpoch)||x.kind!=='function'))throw Error('owned WASM unexpected import '+JSON.stringify(imports));
 for(const name of ['memory','__axs_owned_create','__axs_owned_dispose','__axs_owned_status','__axs_owned_busy','__axs_owned_input','__axs_owned_output',...methods.map(x=>'__axs_owned_call_'+x)])if(!exports.has(name))throw Error('owned WASM missing export '+name);
 fs.writeFileSync(out+'.mjs',wasmFacade(className,gen.methods,out,gen.ctor));
 fs.writeFileSync(out+'.owned.json',JSON.stringify({className,methods,source:path.resolve(file),sourceSha256:lowered.hir.sourceSha256,hirDigest:proof.digest,units,backend:'aot-wasm-owned-arena',gc:false,rc:false,resetMethods:[...proof.resetMethods],imports},null,2)+'\n');
 return out;
}
