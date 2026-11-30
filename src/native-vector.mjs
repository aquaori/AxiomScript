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
`;
