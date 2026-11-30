export const nativeVectorC=String.raw`
typedef struct {double *data;size_t len,cap;} AXSVector;
static int axs_vec_push(AXSVector *v,double value){
 if(v->len>=UINT32_MAX)return 0;
 if(v->len==v->cap){if(v->cap>SIZE_MAX/2)return 0;size_t cap=v->cap?v->cap*2:16;if(cap>UINT32_MAX)cap=UINT32_MAX;if(cap>SIZE_MAX/sizeof(double))return 0;double *p=realloc(v->data,cap*sizeof(double));if(!p)return 0;v->data=p;v->cap=cap;}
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
