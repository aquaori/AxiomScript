// Stable-identity nested arrays for the Graph native runtime.
//
// Integration contract: AXSVector must already be defined as
//   { double *data; size_t len, cap; }
// by native-vector.mjs. This runtime never retains an AXSVector* supplied by
// the caller. Rows live in stable numeric slots and logical order is separate.
export const nativeStableGridC=String.raw`
typedef struct { uint32_t slot; uint64_t epoch; } AXSStableRowRef;
typedef struct { AXSVector row; uint64_t epoch; unsigned occupied; } AXSStableSlot;
typedef struct {
 AXSStableSlot *slots;
 uint32_t *order;
 size_t slot_len,slot_cap,len,order_cap;
} AXSStableGrid;

enum {
 AXS_STABLE_OK=0,
 AXS_STABLE_RANGE=1,
 AXS_STABLE_OOM=2,
 AXS_STABLE_OVERFLOW=3,
 AXS_STABLE_INVALID=4,
 AXS_STABLE_STALE=5,
 AXS_STABLE_ALIAS=6
};

static int axs_stable_vec_valid(const AXSVector *v){
 if(!v||v->len>v->cap||v->cap>UINT32_MAX)return 0;
 if((v->data==NULL)!=(v->cap==0))return 0;
 return 1;
}
static int axs_stable_fresh_vec(const AXSVector *v){
 return v&&v->data==NULL&&v->len==0&&v->cap==0;
}
static int axs_stable_index(double x,size_t len,int allow_end,size_t *out){
 if(!out||!isfinite(x)||x<0.0||trunc(x)!=x)return 0;
 double hi=(double)len;
 if(allow_end?x>hi:x>=hi)return 0;
 *out=(size_t)x;return 1;
}
static int axs_stable_row_copy(const double *items,size_t n,AXSVector *out){
 if(!out||(n&&!items)||n>UINT32_MAX||n>SIZE_MAX/sizeof(double))return AXS_STABLE_OVERFLOW;
 *out=(AXSVector){0};
 if(!n)return AXS_STABLE_OK;
 double *p=(double*)malloc(n*sizeof(double));if(!p)return AXS_STABLE_OOM;
 memcpy(p,items,n*sizeof(double));out->data=p;out->len=n;out->cap=n;return AXS_STABLE_OK;
}
// Grow both backing tables transactionally. Successful capacity growth is an
// internal implementation detail; failure leaves every observable row/order
// value unchanged.
static int axs_stable_prepare(AXSStableGrid *g,size_t need_slots,size_t need_order){
 if(!g||need_slots>UINT32_MAX||need_order>UINT32_MAX)return AXS_STABLE_OVERFLOW;
 size_t sc=g->slot_cap,oc=g->order_cap;
 if(sc<need_slots){sc=sc?sc:16;while(sc<need_slots){if(sc>UINT32_MAX/2u){sc=need_slots;break;}sc*=2;}}
 if(oc<need_order){oc=oc?oc:16;while(oc<need_order){if(oc>UINT32_MAX/2u){oc=need_order;break;}oc*=2;}}
 if(sc>SIZE_MAX/sizeof(AXSStableSlot)||oc>SIZE_MAX/sizeof(uint32_t))return AXS_STABLE_OVERFLOW;
 AXSStableSlot *ns=NULL;uint32_t *no=NULL;
 if(sc!=g->slot_cap){
  ns=(AXSStableSlot*)calloc(sc,sizeof(AXSStableSlot));if(!ns)return AXS_STABLE_OOM;
  if(g->slot_len)memcpy(ns,g->slots,g->slot_len*sizeof(AXSStableSlot));
 }
 if(oc!=g->order_cap){
  no=(uint32_t*)malloc(oc*sizeof(uint32_t));if(!no){free(ns);return AXS_STABLE_OOM;}
  if(g->len)memcpy(no,g->order,g->len*sizeof(uint32_t));
 }
 if(ns){free(g->slots);g->slots=ns;g->slot_cap=sc;}
 if(no){free(g->order);g->order=no;g->order_cap=oc;}
 return AXS_STABLE_OK;
}
static int axs_stable_find_slot(const AXSStableGrid *g,uint32_t *slot,int *fresh){
 if(!g||!slot||!fresh)return AXS_STABLE_INVALID;
 for(size_t i=0;i<g->slot_len;i++)if(!g->slots[i].occupied&&g->slots[i].epoch!=UINT64_MAX){
  *slot=(uint32_t)i;*fresh=0;return AXS_STABLE_OK;
 }
 if(g->slot_len>=UINT32_MAX)return AXS_STABLE_OVERFLOW;
 *slot=(uint32_t)g->slot_len;*fresh=1;return AXS_STABLE_OK;
}
static int axs_stable_source_independent(const AXSStableGrid *g,const AXSVector *src){
 if(!g||!src)return 0;
 for(size_t i=0;i<g->slot_len;i++)if(g->slots[i].occupied){
  if(src==&g->slots[i].row)return 0;
  if(src->data&&src->data==g->slots[i].row.data)return 0;
 }
 return 1;
}
static int axs_stable_commit_insert(AXSStableGrid *g,size_t logical,uint32_t slot,int fresh,AXSVector row,AXSStableRowRef *out){
 AXSStableSlot *s=&g->slots[slot];
 if(fresh){s->epoch=1;g->slot_len++;}
 if(!s->epoch||s->epoch==UINT64_MAX||s->occupied)return AXS_STABLE_INVALID;
 s->row=row;s->occupied=1;
 if(logical<g->len)memmove(g->order+logical+1,g->order+logical,(g->len-logical)*sizeof(uint32_t));
 g->order[logical]=slot;g->len++;
 if(out)*out=(AXSStableRowRef){slot,s->epoch};
 return AXS_STABLE_OK;
}
static int axs_stable_grid_insert_copy(AXSStableGrid *g,double logical,const double *items,size_t n,AXSStableRowRef *out){
 size_t pos=0;if(!g||!out||!axs_stable_index(logical,g->len,1,&pos))return AXS_STABLE_RANGE;
 AXSVector row={0};int st=axs_stable_row_copy(items,n,&row);if(st)return st;
 uint32_t slot=0;int fresh=0;st=axs_stable_find_slot(g,&slot,&fresh);
 if(st){free(row.data);return st;}
 st=axs_stable_prepare(g,fresh?g->slot_len+1:g->slot_len,g->len+1);
 if(st){free(row.data);return st;}
 st=axs_stable_commit_insert(g,pos,slot,fresh,row,out);
 if(st)free(row.data);return st;
}
static int axs_stable_grid_append_copy(AXSStableGrid *g,const double *items,size_t n,AXSStableRowRef *out){
 if(!g)return AXS_STABLE_INVALID;
 return axs_stable_grid_insert_copy(g,(double)g->len,items,n,out);
}
// Ownership transfer from an independently-owned vector. src is zeroed only
// after all range/capacity/alias checks and allocations have succeeded.
static int axs_stable_grid_insert_move(AXSStableGrid *g,double logical,AXSVector *src,AXSStableRowRef *out){
 size_t pos=0;
 if(!g||!src||!out||!axs_stable_vec_valid(src))return AXS_STABLE_INVALID;
 if(!axs_stable_index(logical,g->len,1,&pos))return AXS_STABLE_RANGE;
 if(!axs_stable_source_independent(g,src))return AXS_STABLE_ALIAS;
 uint32_t slot=0;int fresh=0;int st=axs_stable_find_slot(g,&slot,&fresh);if(st)return st;
 st=axs_stable_prepare(g,fresh?g->slot_len+1:g->slot_len,g->len+1);if(st)return st;
 AXSVector row=*src;
 st=axs_stable_commit_insert(g,pos,slot,fresh,row,out);if(st)return st;
 *src=(AXSVector){0};return AXS_STABLE_OK;
}
static int axs_stable_grid_ref_at(const AXSStableGrid *g,double logical,AXSStableRowRef *out){
 size_t pos=0;if(!g||!out||!axs_stable_index(logical,g->len,0,&pos))return AXS_STABLE_RANGE;
 uint32_t slot=g->order[pos];if(slot>=g->slot_len)return AXS_STABLE_INVALID;
 const AXSStableSlot *s=&g->slots[slot];if(!s->occupied||!s->epoch)return AXS_STABLE_INVALID;
 *out=(AXSStableRowRef){slot,s->epoch};return AXS_STABLE_OK;
}
static int axs_stable_grid_row(AXSStableGrid *g,AXSStableRowRef ref,AXSVector **out){
 if(!g||!out||ref.slot>=g->slot_len||!ref.epoch)return AXS_STABLE_STALE;
 AXSStableSlot *s=&g->slots[ref.slot];
 if(!s->occupied||s->epoch!=ref.epoch)return AXS_STABLE_STALE;
 *out=&s->row;return AXS_STABLE_OK;
}
static int axs_stable_grid_row_const(const AXSStableGrid *g,AXSStableRowRef ref,const AXSVector **out){
 if(!g||!out||ref.slot>=g->slot_len||!ref.epoch)return AXS_STABLE_STALE;
 const AXSStableSlot *s=&g->slots[ref.slot];
 if(!s->occupied||s->epoch!=ref.epoch)return AXS_STABLE_STALE;
 *out=&s->row;return AXS_STABLE_OK;
}
// Move a suffix into a fresh output vector. start=0 transfers the whole row
// allocation without copying. Otherwise allocation/copy completes before the
// source length changes, so OOM is atomic.
static int axs_stable_grid_take_suffix(AXSStableGrid *g,AXSStableRowRef ref,double start,AXSVector *out){
 if(!axs_stable_fresh_vec(out))return AXS_STABLE_INVALID;
 AXSVector *src=NULL;int st=axs_stable_grid_row(g,ref,&src);if(st)return st;
 size_t pos=0;if(!axs_stable_index(start,src->len,1,&pos))return AXS_STABLE_RANGE;
 if(pos==src->len)return AXS_STABLE_OK;
 if(pos==0){*out=*src;*src=(AXSVector){0};return AXS_STABLE_OK;}
 size_t n=src->len-pos;if(n>SIZE_MAX/sizeof(double))return AXS_STABLE_OVERFLOW;
 double *p=(double*)malloc(n*sizeof(double));if(!p)return AXS_STABLE_OOM;
 memcpy(p,src->data+pos,n*sizeof(double));
 out->data=p;out->len=n;out->cap=n;src->len=pos;return AXS_STABLE_OK;
}
static void axs_stable_grid_clear(AXSStableGrid *g){
 if(!g)return;
 for(size_t i=0;i<g->slot_len;i++){
  AXSStableSlot *s=&g->slots[i];if(!s->occupied)continue;
  free(s->row.data);s->row=(AXSVector){0};s->occupied=0;
  if(s->epoch<UINT64_MAX)s->epoch++;
 }
 g->len=0;
}
static void axs_stable_grid_destroy(AXSStableGrid *g){
 if(!g)return;axs_stable_grid_clear(g);free(g->slots);free(g->order);*g=(AXSStableGrid){0};
}
// Optional WASM allocator census helper: number of malloc-owned blocks held
// by this grid (slot table + order table + each occupied row allocation).
static size_t axs_stable_grid_live_blocks(const AXSStableGrid *g){
 if(!g)return 0;size_t n=(g->slots?1u:0u)+(g->order?1u:0u);
 for(size_t i=0;i<g->slot_len;i++)if(g->slots[i].occupied&&g->slots[i].row.data)n++;
 return n;
}
`;
