// All allocations belong to this call's bounded monotonic region. Pointees
// never move; growing tables copy only into the same region. No reclamation
// except the region exit, and no reference is retained by the runtime.
#define REGION_BYTES (32u*1024u*1024u)
#define RESULT_BYTES (16u*1024u*1024u)
#define RO_OOM 5
#define RO_CLONE 6
struct RN {uint32_t tag,len,cap;RV *values,*keys;unsigned seen;};
static void *region_alloc(RC*c,size_t n){
 if(c->status)return NULL;
 size_t start=(c->cursor+15u)&~(size_t)15u;
 if(start>c->capacity||n>c->capacity-start){fault(c,RO_OOM);return NULL;}
 void*p=c->arena+start;c->cursor=start+n;return p;
}
static void copy_rv(RV*d,const RV*s,uint32_t n){for(uint32_t i=0;i<n;i++)d[i]=s[i];}
static RN *owned_node(RC*c,RV v){
 uint32_t i=v.id&~OWNED_ID;
 if(!(v.id&OWNED_ID)||i>=c->count||!c->owned[i]||c->owned[i]->tag!=v.tag){fault(c,RO_TYPE);return NULL;}
 return c->owned[i];
}
static RV template_append(RC*c,RV prefix,RV value,int numeric,const unsigned char*tail,uint32_t tail_len){
 if(prefix.tag!=STR)return fault(c,RO_TYPE);
 unsigned char digits[48];uint32_t dn=0;
 if(numeric){
  if(value.tag!=NUM||!(value.num>=-9007199254740991.0&&value.num<=9007199254740991.0))return fault(c,RO_TYPE);
  int64_t q=(int64_t)value.num;if((double)q!=value.num)return fault(c,RO_TYPE);
  uint64_t mag;if(q<0){digits[dn++]='-';mag=(uint64_t)(-(q+1))+1u;}else mag=(uint64_t)q;
  unsigned char rev[32];uint32_t rn=0;do{rev[rn++]=(unsigned char)('0'+mag%10u);mag/=10u;}while(mag);
  while(rn)digits[dn++]=rev[--rn];
 }else{
  if(value.tag!=STR)return fault(c,RO_TYPE);
 }
 uint32_t middle=numeric?dn:value.len;
 uint64_t total=(uint64_t)prefix.len+middle+tail_len;if(total>RO_MAX_BYTES/2u)return fault(c,RO_OOM);
 unsigned char*out=region_alloc(c,(size_t)total*2u);if(!out)return undef();
 uint32_t pos=0;
 for(uint32_t i=0;i<prefix.len;i++){out[2u*pos]=prefix.text[2u*i];out[2u*pos+1]=prefix.text[2u*i+1];pos++;}
 if(numeric)for(uint32_t i=0;i<dn;i++){out[2u*pos]=digits[i];out[2u*pos+1]=0;pos++;}
 else for(uint32_t i=0;i<value.len;i++){out[2u*pos]=value.text[2u*i];out[2u*pos+1]=value.text[2u*i+1];pos++;}
 for(uint32_t i=0;i<tail_len;i++){out[2u*pos]=tail[2u*i];out[2u*pos+1]=tail[2u*i+1];pos++;}
 return string(out,(uint32_t)total);
}
static RV allocate_node(RC*c,uint32_t tag){
 if(c->count>=RO_MAX_NODES)return fault(c,RO_OOM);
 if(c->count==c->slots){
  uint32_t cap=c->slots?c->slots*2u:64u;
  RN **p=region_alloc(c,(size_t)cap*sizeof(*p));if(!p)return undef();
  for(uint32_t i=0;i<c->count;i++)p[i]=c->owned[i];
  c->owned=p;c->slots=cap;
 }
 RN*n=region_alloc(c,sizeof(*n));if(!n)return undef();*n=(RN){.tag=tag};
 uint32_t i=c->count++;c->owned[i]=n;return (RV){.tag=tag,.id=OWNED_ID|i};
}
static int reserve_node(RC*c,RN*n,uint32_t count){
 if(count>RO_MAX_NODES){fault(c,RO_OOM);return 0;}
 if(count<=n->cap)return 1;
 uint32_t cap=n->cap?n->cap:4u;while(cap<count)cap*=2u;
 RV*v=region_alloc(c,(size_t)cap*sizeof(RV));if(!v)return 0;copy_rv(v,n->values,n->len);
 RV*k=NULL;if(n->tag==OBJ||n->tag==MAP||n->tag==SET){
  k=region_alloc(c,(size_t)cap*sizeof(RV));if(!k)return 0;copy_rv(k,n->keys,n->len);
 }
 n->values=v;n->keys=k;n->cap=cap;return 1;
}
static int append(RC*c,RV owner,RV key,RV value);
static RV borrowed_shadow_value(RC*c,RV a,int create){
 if(a.tag!=OBJ||a.id&OWNED_ID||a.id>=c->nodes)return fault(c,RO_TYPE);
 if(!c->borrowed_shadow){
  if(!create)return undef();
  c->borrowed_shadow=region_alloc(c,(size_t)c->nodes*sizeof(uint32_t));if(!c->borrowed_shadow)return undef();
  for(uint32_t i=0;i<c->nodes;i++)c->borrowed_shadow[i]=0;
 }
 if(c->borrowed_shadow[a.id])return (RV){.tag=OBJ,.id=OWNED_ID|(c->borrowed_shadow[a.id]-1u)};
 if(!create)return undef();
 RV out=allocate_node(c,OBJ);if(c->status)return undef();
 const unsigned char*e=entry(c,a.id),*p=c->data+u32(e+8);
 for(uint32_t i=0;i<a.len;i++){
  const unsigned char*f=p+12u*i;RV k=string(c->data+u32(f),u32(f+4)),v=node(c,u32(f+8));
  if(c->status||!append(c,out,k,v))return undef();
 }
 c->borrowed_shadow[a.id]=(out.id&~OWNED_ID)+1u;return out;
}
static uint32_t length(RC*c,RV a){
 if(a.tag==OBJ&&!(a.id&OWNED_ID)&&c->borrowed_shadow&&a.id<c->nodes&&c->borrowed_shadow[a.id])a=borrowed_shadow_value(c,a,0);
 if(a.id&OWNED_ID){RN*n=owned_node(c,a);return n?n->len:0;}return a.len;
}
static RV owned_index(RC*c,RV a,uint32_t i){
 RN*n=owned_node(c,a);if(!n||n->tag!=ARR)return fault(c,RO_TYPE);return i<n->len?n->values[i]:undef();
}
static int name_is(const unsigned char*p,uint32_t len,const char*s){
 uint32_t i=0;for(;s[i];i++)if(i>=len||p[2u*i]!=(unsigned char)s[i]||p[2u*i+1])return 0;return i==len;
}
static RV owned_get(RC*c,RV a,const unsigned char*key,uint32_t len){
 RN*n=owned_node(c,a);if(!n)return undef();
 if(n->tag==ARR&&name_is(key,len,"length"))return number(n->len);
 if((n->tag==MAP||n->tag==SET)&&name_is(key,len,"size"))return number(n->len);
 if(n->tag!=OBJ)return fault(c,RO_ACCESS);
 for(uint32_t i=0;i<n->len;i++)if(equal(n->keys[i],string(key,len)))return n->values[i];
 return undef();
}
static int append(RC*c,RV owner,RV key,RV value){
 RN*n=owned_node(c,owner);if(!n||!reserve_node(c,n,n->len+1u))return 0;
 if(n->keys)n->keys[n->len]=key;n->values[n->len++]=value;return 1;
}
static RV array_at(RC*c,RV a,uint32_t i){
 if(a.tag!=ARR)return fault(c,RO_TYPE);return indexv(c,a,number(i));
}
static uint32_t array_length(RC*c,RV a){
 if(a.tag!=ARR){fault(c,RO_TYPE);return 0;}return length(c,a);
}
static int same_key(RV a,RV b){return equal(a,b)||(a.tag==NUM&&b.tag==NUM&&a.num!=a.num&&b.num!=b.num);}
static int find_key(RN*n,RV key){for(uint32_t i=0;i<n->len;i++)if(same_key(n->keys[i],key))return (int)i;return -1;}
static RV lookup(RC*c,RV owner,RV key,int has){
 RN*n=owned_node(c,owner);if(!n||(n->tag!=MAP&&n->tag!=SET)||(!has&&n->tag!=MAP))return fault(c,RO_TYPE);
 int i=find_key(n,key);return has?boolean(i>=0):i<0?undef():n->values[i];
}
static int mutate(RC*c,RV owner,int mode,RV key,RV value){
 RN*n=owned_node(c,owner);if(!n)return 0;
 if(mode==0&&n->tag==ARR)return append(c,owner,undef(),key);
 if((mode==1&&n->tag==MAP)||(mode==2&&n->tag==SET)){
  int i=find_key(n,key);if(i>=0){if(mode==1)n->values[i]=value;return 1;}return append(c,owner,key,mode==1?value:undef());
 }
 if(mode==3&&(n->tag==MAP||n->tag==SET)){
  int i=find_key(n,key);if(i>=0){for(uint32_t j=(uint32_t)i+1u;j<n->len;j++){n->keys[j-1]=n->keys[j];n->values[j-1]=n->values[j];}n->len--;}return 1;
 }
 fault(c,RO_TYPE);return 0;
}
static RV collection(RC*c,uint32_t tag,RV items,int present){
 RV out=allocate_node(c,tag);if(c->status||!present||nullish(items))return out;
 uint32_t n=array_length(c,items);if(c->status)return undef();
 for(uint32_t i=0;i<n;i++){
  RV e=array_at(c,items,i);if(c->status)return undef();
  if(tag==MAP){if(e.tag!=ARR||array_length(c,e)<2)return fault(c,RO_TYPE);RV k=array_at(c,e,0),v=array_at(c,e,1);if(c->status||!mutate(c,out,1,k,v))return undef();}
  else if(!mutate(c,out,2,e,undef()))return undef();
 }
 return out;
}
static RV minmax(RC*c,RV a,int ismax){
 uint32_t n=array_length(c,a);if(c->status)return undef();
 double result=dbits(ismax?UINT64_C(0xfff0000000000000):UINT64_C(0x7ff0000000000000));
 for(uint32_t i=0;i<n;i++){
  RV v=array_at(c,a,i);if(v.tag!=NUM)return fault(c,RO_TYPE);
  if(v.num!=v.num)return v;
  if(ismax?v.num>result:v.num<result)result=v.num;
  else if(v.num==0.0&&result==0.0){
   union{double d;uint64_t u;}x={.d=v.num},y={.d=result};
   result=dbits(ismax?x.u&y.u:x.u|y.u);
  }
 }
 return number(result);
}
static RV object_key(RC*c,RV a,uint32_t i){
 if(a.tag!=OBJ)return fault(c,RO_TYPE);
 if(!(a.id&OWNED_ID)&&c->borrowed_shadow&&a.id<c->nodes&&c->borrowed_shadow[a.id])a=borrowed_shadow_value(c,a,0);
 if(a.id&OWNED_ID){RN*n=owned_node(c,a);if(!n||i>=n->len)return fault(c,RO_ACCESS);return n->keys[i];}
 if(i>=a.len)return fault(c,RO_ACCESS);
 const unsigned char*f=c->data+u32(entry(c,a.id)+8)+12u*i;return string(c->data+u32(f),u32(f+4));
}
static RV object_value(RC*c,RV a,uint32_t i){
 if(a.tag!=OBJ)return fault(c,RO_TYPE);
 if(!(a.id&OWNED_ID)&&c->borrowed_shadow&&a.id<c->nodes&&c->borrowed_shadow[a.id])a=borrowed_shadow_value(c,a,0);
 if(a.id&OWNED_ID){RN*n=owned_node(c,a);if(!n||i>=n->len)return fault(c,RO_ACCESS);return n->values[i];}
 if(i>=a.len)return fault(c,RO_ACCESS);
 return node(c,u32(c->data+u32(entry(c,a.id)+8)+12u*i+8));
}
// Deep clone the supported data-graph subset, preserving internal sharing
// and cycles. Memo entries are local to this clone, never global identities.
static RV clone_walk(RC*c,RV a,uint32_t*borrowed,uint32_t*owned,uint32_t oldcount,uint32_t depth){
 if(c->status)return undef();
 if(a.tag<=STR)return a;
 if(a.tag!=OBJ&&a.tag!=ARR)return fault(c,RO_CLONE);
 uint32_t i=a.id&~OWNED_ID;int own=!!(a.id&OWNED_ID);
 if(i>=(own?oldcount:c->nodes))return fault(c,RO_CLONE);
 uint32_t*slot=(own?owned:borrowed)+i;
 if(*slot)return (RV){.tag=a.tag,.id=OWNED_ID|(*slot-1u)};
 if(depth>=128)return fault(c,RO_CLONE);
 RV out=allocate_node(c,a.tag);if(c->status)return undef();*slot=(out.id&~OWNED_ID)+1u;
 uint32_t n=length(c,a);
 for(uint32_t j=0;j<n;j++){
  RV key=a.tag==OBJ?object_key(c,a,j):undef();
  RV child=a.tag==OBJ?object_value(c,a,j):array_at(c,a,j);
  RV v=clone_walk(c,child,borrowed,owned,oldcount,depth+1u);
  if(c->status||!append(c,out,key,v))return undef();
 }
 return out;
}
static RV clone_value(RC*c,RV a){
 if(a.tag<=STR)return a;
 uint32_t old=c->count;
 uint32_t *b=region_alloc(c,(size_t)c->nodes*sizeof(uint32_t)),*o=region_alloc(c,(size_t)old*sizeof(uint32_t));if(c->status)return undef();
 for(uint32_t i=0;i<c->nodes;i++)b[i]=0;for(uint32_t i=0;i<old;i++)o[i]=0;
 return clone_walk(c,a,b,o,old,0);
}
// Result packet materializes only the reachable result. Borrowed records and
// arrays are sent as input node IDs; newly owned objects get backreferences.
typedef struct{unsigned char *data;uint32_t size,cap;} Packet;
static int put(RC*c,Packet*p,const unsigned char*b,uint32_t n){
 if(n>p->cap-p->size){fault(c,RO_OOM);return 0;}for(uint32_t i=0;i<n;i++)p->data[p->size+i]=b[i];p->size+=n;return 1;
}
static int put8(RC*c,Packet*p,uint32_t x){unsigned char v=(unsigned char)x;return put(c,p,&v,1);}
static int put32(RC*c,Packet*p,uint32_t x){unsigned char b[4];for(int i=0;i<4;i++)b[i]=(unsigned char)(x>>(8*i));return put(c,p,b,4);}
static int put64(RC*c,Packet*p,uint64_t x){return put32(c,p,(uint32_t)x)&&put32(c,p,(uint32_t)(x>>32));}
static int put_string(RC*c,Packet*p,RV a){return put32(c,p,a.len)&&put(c,p,a.text,2u*a.len);}
static int materialize(RC*c,Packet*p,RV a,uint32_t depth){
 if(c->status)return 0;
 if(a.tag==UNDEF||a.tag==NIL)return put8(c,p,a.tag);
 if(a.tag==NUM){union{double d;uint64_t u;}x={.d=a.num};return put8(c,p,NUM)&&put64(c,p,x.u);}
 if(a.tag==BOOL)return put8(c,p,BOOL)&&put8(c,p,a.num!=0);
 if(a.tag==STR)return put8(c,p,STR)&&put_string(c,p,a);
 if(a.tag!=ARR&&a.tag!=OBJ){fault(c,RO_RESULT);return 0;}
 if(!(a.id&OWNED_ID))return put8(c,p,7)&&put32(c,p,a.id);
 RN*n=owned_node(c,a);if(!n)return 0;
 uint32_t i=a.id&~OWNED_ID;
 if(n->seen)return put8(c,p,8)&&put32(c,p,i);
 if(depth>=128){fault(c,RO_RESULT);return 0;}
 n->seen=1;
 if(!put8(c,p,a.tag)||!put32(c,p,i)||!put32(c,p,n->len))return 0;
 for(uint32_t j=0;j<n->len;j++){
  if(a.tag==OBJ&&!put_string(c,p,n->keys[j]))return 0;
  if(!materialize(c,p,n->values[j],depth+1u))return 0;
 }
 return 1;
}
static int record_write(RC*c,RV owner,RV key,RV v){
 if(owner.tag==OBJ&&!(owner.id&OWNED_ID)){
#ifdef AXS_CALL_REGION_INOUT
  owner=borrowed_shadow_value(c,owner,1);
#else
  fault(c,RO_TYPE);return 0;
#endif
 }
 RN*n=owned_node(c,owner);if(!n||n->tag!=OBJ||key.tag!=STR){fault(c,RO_TYPE);return 0;}
 for(uint32_t i=0;i<n->len;i++)if(equal(n->keys[i],key)){n->values[i]=v;return 1;}
 return append(c,owner,key,v);
}
static int materialize_mutations(RC*c,Packet*p){
 if(!c->borrowed_shadow)return 1;
 uint32_t count=0;for(uint32_t i=0;i<c->nodes;i++)if(c->borrowed_shadow[i])count++;
 if(!count)return 1;
 if(!put8(c,p,9)||!put32(c,p,count))return 0;
 for(uint32_t i=0;i<c->nodes;i++)if(c->borrowed_shadow[i]){
  RV shadow=(RV){.tag=OBJ,.id=OWNED_ID|(c->borrowed_shadow[i]-1u)};
  if(!put32(c,p,i)||!materialize(c,p,shadow,0))return 0;
 }
 return 1;
}
static int record_spread(RC*c,RV dst,RV src){
 if(nullish(src))return 1;
 if(src.tag!=OBJ){fault(c,RO_TYPE);return 0;}
 uint32_t n=length(c,src);for(uint32_t i=0;i<n;i++){
  RV k=object_key(c,src,i),v=object_value(c,src,i);
  if(c->status||!record_write(c,dst,k,v))return 0;
 }return 1;
}
static RV mathv(RC*c,int op,RV a,RV b){
 if(c->status||a.tag!=NUM||((op<2||op==8)&&b.tag!=NUM))return fault(c,RO_TYPE);
 double x=a.num,y=b.num;
 if(op<2){
  if(x!=x)return a;if(y!=y)return b;
  if(x==0&&y==0){union{double d;uint64_t u;}p={.d=x},q={.d=y};return number(dbits(op==0?p.u|q.u:p.u&q.u));}
  return number(op==0?(x<y?x:y):(x>y?x:y));
 }
 if(op==2)return number(__builtin_trunc(x));
 if(op==3){if(x==0||x!=x||__builtin_isinf(x))return a;double f=__builtin_floor(x),r=x-f>=0.5?f+1:f;return number(r==0?__builtin_copysign(0.0,x):r);}
 if(op==4)return number(__builtin_floor(x));
 if(op==5)return number(__builtin_ceil(x));
 if(op==6)return number(__builtin_fabs(x));
 if(op==7)return number(__builtin_sqrt(x));
 if(op==8){
  x=__builtin_fabs(x);y=__builtin_fabs(y);
  if(__builtin_isinf(x)||__builtin_isinf(y))return number(dbits(UINT64_C(0x7ff0000000000000)));
  if(x!=x||y!=y)return number(dbits(UINT64_C(0x7ff8000000000000)));
  double m=x>y?x:y;if(m==0)return number(0);
  x/=m;y/=m;return number(__builtin_sqrt(x*x+y*y)*m);
 }
 return fault(c,RO_TYPE);
}

#ifdef AXS_REGION_HOST
// Host calls are explicitly scoped to a synchronous invocation; the C
// region never stores a host object or callback handle in an RV.
static int axs_region_host_invoke(void*,uint32_t,uint32_t,const double*,uint32_t,double*);
static RV invoke_host(RC*c,uint32_t slot,uint32_t n,const RV*args,uint32_t fields,const unsigned char**keys,const uint32_t*lens){
 double a[4]={0},out[16]={0};if(n>4||fields>16)return fault(c,RO_TYPE);
 for(uint32_t i=0;i<n;i++){if(args[i].tag!=NUM)return fault(c,RO_TYPE);a[i]=args[i].num;}
 if(!axs_region_host_invoke(c->host,slot,n,a,fields,out))return fault(c,RO_ACCESS);
 RV r=allocate_node(c,OBJ);if(c->status)return undef();
 for(uint32_t i=0;i<fields;i++)if(!record_write(c,r,string(keys[i],lens[i]),number(out[i])))return undef();
 return r;
}
#endif
