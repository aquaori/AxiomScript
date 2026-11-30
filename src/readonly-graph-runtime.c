// Immutable invocation snapshot, no allocation, no retained pointers.
// Graph references are integer node IDs. Every address and child is bounded
// before access; the same checked code is used in Native and wasm32.
#include <stdint.h>
#include <stddef.h>
enum { UNDEF=0, NIL=1, NUM=2, BOOL=3, STR=4, ARR=5, OBJ=6 };
enum { RO_BAD=1, RO_TYPE=2, RO_ACCESS=3, RO_RESULT=4 };
#define RO_MAX_BYTES (16u*1024u*1024u)
#define RO_MAX_NODES 262144u
typedef struct RN RN;
typedef struct {const unsigned char *data;uint32_t bytes,nodes,roots,payload;int status;
#ifdef AXS_CALL_REGION
 unsigned char *arena;size_t cursor,capacity;RN **owned;uint32_t count,slots;uint32_t *borrowed_shadow;
#ifdef AXS_REGION_HOST
 void *host;
#endif
#endif
} RC;
typedef struct {uint32_t tag,id,len;double num;const unsigned char *text;} RV;
static uint32_t u32(const unsigned char*p){return (uint32_t)p[0]|(uint32_t)p[1]<<8|(uint32_t)p[2]<<16|(uint32_t)p[3]<<24;}
static uint64_t u64(const unsigned char*p){return (uint64_t)u32(p)|((uint64_t)u32(p+4)<<32);}
static double dbits(uint64_t x){union {uint64_t u;double d;} v;v.u=x;return v.d;}
static RV undef(void){return (RV){0};}
static RV nil(void){return (RV){.tag=NIL};}
static RV number(double n){return (RV){.tag=NUM,.num=n};}
static RV boolean(int b){return (RV){.tag=BOOL,.num=!!b};}
static RV string(const unsigned char *p,uint32_t n){return (RV){.tag=STR,.text=p,.len=n};}
static RV fault(RC*c,int code){if(!c->status)c->status=code;return undef();}
static int range(RC*c,uint32_t off,uint64_t n){return off>=c->payload&&off<=c->bytes&&n<=(uint64_t)(c->bytes-off);}
static const unsigned char *entry(RC*c,uint32_t i){return c->data+16u+c->roots*4u+i*24u;}
static int bytes_equal(const unsigned char*a,const unsigned char*b,uint32_t n){for(uint32_t i=0;i<n;i++)if(a[i]!=b[i])return 0;return 1;}
static int validate(RC*c,const unsigned char*p,size_t n,uint32_t roots){
 if(n<16||n>RO_MAX_BYTES||!p||u32(p)!=0x31584752u||u32(p+12)!=n)return 0;
 uint32_t count=u32(p+4),nr=u32(p+8);
 uint64_t base=16ull+4ull*nr+24ull*count;
 if(nr!=roots||nr>64||count>RO_MAX_NODES||base>n)return 0;
 *c=(RC){.data=p,.bytes=(uint32_t)n,.nodes=count,.roots=nr,.payload=(uint32_t)base};
 for(uint32_t j=0;j<nr;j++)if(u32(p+16u+4u*j)>=count)return 0;
 for(uint32_t i=0;i<count;i++){
  const unsigned char*e=entry(c,i);uint32_t tag=u32(e),k=u32(e+4),off=u32(e+8);
  if(u32(e+12)!=0)return 0;
  if(tag<=BOOL){if(k||off||(tag!=NUM&&(tag==BOOL?u64(e+16)>1:u64(e+16)!=0)))return 0;}
  else if(tag==STR){if(u64(e+16)||!range(c,off,2ull*k))return 0;}
  else if(tag==ARR){if(u64(e+16)||!range(c,off,4ull*k))return 0;for(uint32_t j=0;j<k;j++)if(u32(p+off+4u*j)>=count)return 0;}
  else if(tag==OBJ){
   if(u64(e+16)||k>1024||!range(c,off,12ull*k))return 0;
   for(uint32_t j=0;j<k;j++){
    const unsigned char*f=p+off+12u*j;uint32_t key=u32(f),len=u32(f+4);
    if(len>1024||!range(c,key,2ull*len)||u32(f+8)>=count)return 0;
    for(uint32_t z=0;z<j;z++){const unsigned char*g=p+off+12u*z;if(u32(g+4)==len&&bytes_equal(p+u32(g),p+key,2u*len))return 0;}
   }
  }else return 0;
 }
 return 1;
}
static RV node(RC*c,uint32_t i){
 if(i>=c->nodes)return fault(c,RO_BAD);
 const unsigned char*e=entry(c,i);uint32_t k=u32(e);
 switch(k){
  case UNDEF:return undef();case NIL:return nil();case NUM:return number(dbits(u64(e+16)));case BOOL:return boolean((int)u64(e+16));
  case STR:return string(c->data+u32(e+8),u32(e+4));case ARR:case OBJ:return (RV){.tag=k,.id=i,.len=u32(e+4)};
  default:return fault(c,RO_BAD);
 }
}
static int truth(RV v){switch(v.tag){case UNDEF:case NIL:return 0;case NUM:return v.num!=0&&v.num==v.num;case BOOL:return v.num!=0;case STR:return v.len!=0;default:return 1;}}
static int equal(RV a,RV b){
 if(a.tag!=b.tag)return 0;
 switch(a.tag){case UNDEF:case NIL:return 1;case BOOL:case NUM:return a.num==b.num;case STR:return a.len==b.len&&bytes_equal(a.text,b.text,2u*a.len);case ARR:case OBJ:return a.id==b.id;
#ifdef AXS_CALL_REGION
 case 7:case 8:return a.id==b.id;
#endif
default:return 0;}
}
static int nullish(RV a){return a.tag==UNDEF||a.tag==NIL;}
#ifdef AXS_CALL_REGION
#define OWNED_ID 0x80000000u
enum {MAP=7,SET=8};
static RV owned_get(RC*,RV,const unsigned char*,uint32_t);
static RV owned_index(RC*,RV,uint32_t);
static uint32_t length(RC*,RV);
static RV borrowed_shadow_value(RC*,RV,int);
#endif
static RV get(RC*c,RV a,const unsigned char*key,uint32_t len,int optional){
 if(c->status)return undef();
 if(optional&&nullish(a))return undef();
#ifdef AXS_CALL_REGION
 if(a.id&OWNED_ID)return owned_get(c,a,key,len);
 if(a.tag==OBJ&&c->borrowed_shadow&&a.id<c->nodes&&c->borrowed_shadow[a.id])return owned_get(c,borrowed_shadow_value(c,a,0),key,len);
#endif
 if(a.tag==ARR||a.tag==STR){
  static const unsigned char length[]={108,0,101,0,110,0,103,0,116,0,104,0};
  if(len==6&&bytes_equal(key,length,12))return number(a.len);
  return fault(c,RO_ACCESS);
 }
 if(a.tag!=OBJ)return fault(c,RO_ACCESS);
 const unsigned char*e=entry(c,a.id),*p=c->data+u32(e+8);
 for(uint32_t i=0;i<a.len;i++){const unsigned char*f=p+12u*i;if(u32(f+4)==len&&bytes_equal(c->data+u32(f),key,2u*len))return node(c,u32(f+8));}
 return undef();
}
static RV indexv(RC*c,RV a,RV b){
 if(c->status)return undef();
 if(b.tag!=NUM)return fault(c,RO_TYPE);
 if(a.tag!=ARR&&a.tag!=STR)return fault(c,RO_ACCESS);
 // Check range before conversion, including NaN and infinities.
 uint32_t len=a.len;
#ifdef AXS_CALL_REGION
 if(a.id&OWNED_ID)len=length(c,a);
#endif
 if(!(b.num>=0&&b.num<(double)len))return undef();
 uint32_t i=(uint32_t)b.num;if((double)i!=b.num)return undef();
 if(a.tag==STR)return string(a.text+2u*i,1);
#ifdef AXS_CALL_REGION
 if(a.id&OWNED_ID)return owned_index(c,a,i);
#endif
 return node(c,u32(c->data+u32(entry(c,a.id)+8)+4u*i));
}
static RV unary(RC*c,int op,RV a){
 if(c->status)return undef();if(op==0)return boolean(!truth(a));
 if(a.tag!=NUM)return fault(c,RO_TYPE);return number(op==1?-a.num:a.num);
}
static RV binary(RC*c,int op,RV a,RV b){
 if(c->status)return undef();if(op==0||op==1)return boolean(op==0?equal(a,b):!equal(a,b));
 if(a.tag!=NUM||b.tag!=NUM)return fault(c,RO_TYPE);
 switch(op){case 2:return boolean(a.num<b.num);case 3:return boolean(a.num<=b.num);case 4:return boolean(a.num>b.num);case 5:return boolean(a.num>=b.num);case 6:return number(a.num+b.num);case 7:return number(a.num-b.num);case 8:return number(a.num*b.num);case 9:return number(a.num/b.num);default:return fault(c,RO_TYPE);}
}

#if defined(__wasm__) && !defined(AXS_RESIDENT_LINK)
void *memcpy(void*d,const void*s,size_t n){unsigned char*a=d;const unsigned char*b=s;for(size_t i=0;i<n;i++)a[i]=b[i];return d;}
void *memset(void*d,int v,size_t n){unsigned char*a=d;for(size_t i=0;i<n;i++)a[i]=(unsigned char)v;return d;}
#endif
