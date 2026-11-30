export const nativeVectorC=String.raw`
typedef struct {double *data;size_t len,cap;} AXSVector;
static int axs_vec_reserve(AXSVector *v,size_t want){
 if(want>UINT32_MAX||want>SIZE_MAX/sizeof(double))return 0;
 if(want<=v->cap)return 1;
 size_t cap=v->cap?v->cap:16;
 while(cap<want){if(cap>UINT32_MAX/2u){cap=want;break;}cap*=2;}
 if(cap>SIZE_MAX/sizeof(double))return 0;
 double *p=realloc(v->data,cap*sizeof(double));if(!p)return 0;v->data=p;v->cap=cap;return 1;
}
static int axs_vec_push(AXSVector *v,double value){
 if(v->len>=UINT32_MAX||!axs_vec_reserve(v,v->len+1))return 0;
 v->data[v->len++]=value;return 1;
}
static int axs_vec_get(const AXSVector *v,double i,double *out){
 if(!(i>=0 && i<(double)v->len) || trunc(i)!=i)return 0;*out=v->data[(size_t)i];return 1;
}
static int axs_vec_pop(AXSVector *v,double *out){if(!v->len)return 0;*out=v->data[--v->len];return 1;}
// ToIntegerOrInfinity and relative index normalization, with no
// float-to-integer conversion until the value is inside the vector.
static size_t axs_vec_start(size_t len,double start){
 if(isnan(start))return 0;
 start=trunc(start);
 if(start<0){if(start<=-(double)len)return 0;return (size_t)((double)len+start);}
 if(start>=(double)len)return len;
 return (size_t)start;
}
static double axs_vec_search(const AXSVector *v,double value,double start,int sameValueZero){
 for(size_t i=axs_vec_start(v->len,start);i<v->len;i++){
  double x=v->data[i];if(x==value||(sameValueZero&&isnan(x)&&isnan(value)))return (double)i;
 }
 return -1;
}
static void axs_vec_splice(AXSVector *v,double start,double count){
 size_t i=axs_vec_start(v->len,start),remaining=v->len-i;
 if(isnan(count)||count<=0||!remaining)return;
 count=trunc(count);size_t n=count>=(double)remaining?remaining:(size_t)count;
 if(!n)return;
 if(remaining>n)memmove(v->data+i,v->data+i+n,(remaining-n)*sizeof(double));
 v->len-=n;
}
// Insertion/deletion with all source arguments evaluated before mutation.
static int axs_vec_replace(AXSVector *v,double start,double count,const double *items,size_t n){
 size_t i=axs_vec_start(v->len,start),remaining=v->len-i,del=0;
 if(!isnan(count)&&count>0){count=trunc(count);del=count>=(double)remaining?remaining:(size_t)count;}
 size_t base=v->len-del;if(n>UINT32_MAX-base||!axs_vec_reserve(v,base+n))return 0;
 if(remaining>del&&n!=del)memmove(v->data+i+n,v->data+i+del,(remaining-del)*sizeof(double));
 if(n)memcpy(v->data+i,items,n*sizeof(double));v->len=base+n;return 1;
}
// Each row exclusively owns its data. Index aliases never store a pointer
// across append/reallocation. Clear invalidates all row indices at once.
typedef struct {AXSVector *rows;size_t len,cap;} AXSGrid;
static void axs_grid_clear(AXSGrid *g){
 for(size_t i=0;i<g->len;i++)free(g->rows[i].data);g->len=0;
}
static void axs_grid_destroy(AXSGrid *g){axs_grid_clear(g);free(g->rows);g->rows=NULL;g->cap=0;}
static int axs_grid_append(AXSGrid *g,const double *items,size_t n){
 if(g->len>=UINT32_MAX)return 0;
 if(g->len==g->cap){
  size_t cap=g->cap?(g->cap>UINT32_MAX/2u?UINT32_MAX:g->cap*2):16;
  if(cap>SIZE_MAX/sizeof(AXSVector))return 0;
  AXSVector *p=realloc(g->rows,cap*sizeof(AXSVector));if(!p)return 0;g->rows=p;g->cap=cap;
 }
 AXSVector v={0};if(!axs_vec_reserve(&v,n))return 0;
 if(n)memcpy(v.data,items,n*sizeof(double));v.len=n;g->rows[g->len++]=v;return 1;
}
static int axs_grid_index(const AXSGrid *g,double x,size_t *out){
 if(!(x>=0&&x<(double)g->len)||trunc(x)!=x)return 0;*out=(size_t)x;return 1;
}
// Stable numeric order. NaN breaks comparator consistency for a-b;
// explicitly reject this domain instead of silently choosing V8-specific
// ordering. +/-Inf and signed zero retain standard stable equality.
static int axs_vec_sort(AXSVector *v,int desc,int32_t *status){
 size_t n=v->len;if(n<2)return 1;
 for(size_t i=0;i<n;i++)if(isnan(v->data[i])){*status=4;return 0;}
 if(n<=32){for(size_t i=1;i<n;i++){double x=v->data[i];size_t j=i;while(j&&(desc?x>v->data[j-1]:x<v->data[j-1])){v->data[j]=v->data[j-1];j--;}v->data[j]=x;}return 1;}
 if(n>SIZE_MAX/sizeof(double)){*status=2;return 0;}
 double *buf=malloc(n*sizeof(double));if(!buf){*status=2;return 0;}
 double *src=v->data,*dst=buf;
 for(size_t width=1;width<n;){
  size_t lo=0;
  while(lo<n){size_t mid=lo+(width<n-lo?width:n-lo),hi=mid+(width<n-mid?width:n-mid),a=lo,b=mid,k=lo;
   while(a<mid&&b<hi){double x=src[a],y=src[b];dst[k++]=(desc?y>x:y<x)?src[b++]:src[a++];}
   while(a<mid)dst[k++]=src[a++];while(b<hi)dst[k++]=src[b++];lo=hi;
  }
  double *swap=src;src=dst;dst=swap;if(width>n/2)break;width*=2;
 }
 if(src!=v->data)memcpy(v->data,src,n*sizeof(double));free(buf);return 1;
}
`;
