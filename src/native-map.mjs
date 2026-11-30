// Nonescaping numeric Map: open addressing, SameValueZero key normalization,
// tombstone reuse, checked capacity growth, deterministic scope cleanup.
// Native values are IEEE binary64, not JS heap objects.
export const nativeMapC=String.raw`
typedef struct {uint64_t key;double value;unsigned char state;} AXSMapSlot;
typedef struct {AXSMapSlot *slots;size_t cap,live,used;} AXSMap;
static uint64_t axs_map_key(double x){uint64_t b;if(x==0.0)return 0;if(isnan(x))return UINT64_C(0x7ff8000000000000);memcpy(&b,&x,8);return b;}
static size_t axs_map_hash(uint64_t b){b^=b>>30;b*=UINT64_C(0xbf58476d1ce4e5b9);b^=b>>27;b*=UINT64_C(0x94d049bb133111eb);b^=b>>31;return (size_t)b;}
static size_t axs_map_find(const AXSMap*m,uint64_t key,int *found){size_t first=SIZE_MAX,p=axs_map_hash(key)&(m->cap-1);*found=0;for(size_t i=0;i<m->cap;i++,p=(p+1)&(m->cap-1)){const AXSMapSlot*s=&m->slots[p];if(!s->state)return first==SIZE_MAX?p:first;if(s->state==2){if(first==SIZE_MAX)first=p;}else if(s->key==key){*found=1;return p;}}return first;}
static int axs_map_rehash(AXSMap*m,size_t cap){if(cap<16||cap>SIZE_MAX/sizeof(AXSMapSlot))return 0;AXSMap n={calloc(cap,sizeof(AXSMapSlot)),cap,0,0};if(!n.slots)return 0;for(size_t i=0;i<m->cap;i++)if(m->slots[i].state==1){int found;size_t j=axs_map_find(&n,m->slots[i].key,&found);if(j==SIZE_MAX||found){free(n.slots);return 0;}n.slots[j]=m->slots[i];n.used++;n.live++;}free(m->slots);*m=n;return 1;}
static void axs_map_reset(AXSMap*m){if(m->cap)memset(m->slots,0,m->cap*sizeof(AXSMapSlot));m->live=m->used=0;}
static int axs_map_get_key(const AXSMap*m,uint64_t key,double*out){if(!m->cap)return 0;int found;size_t i=axs_map_find(m,key,&found);if(!found)return 0;*out=m->slots[i].value;return 1;}
static int axs_map_set_key(AXSMap*m,uint64_t k,double value){int found=0;size_t i=SIZE_MAX;if(m->cap)i=axs_map_find(m,k,&found);if(found){m->slots[i].value=value;return 1;}if(!m->cap){if(!axs_map_rehash(m,16))return 0;}else if(m->used>=m->cap-m->cap/4){size_t cap=m->cap;if(m->live>=m->cap/2){if(cap>SIZE_MAX/2)return 0;cap*=2;}if(!axs_map_rehash(m,cap))return 0;}i=axs_map_find(m,k,&found);if(i==SIZE_MAX||found)return 0;if(!m->slots[i].state)m->used++;m->slots[i]=(AXSMapSlot){k,value,1};m->live++;return 1;}
static int axs_map_has_key(const AXSMap*m,uint64_t key){double v;return axs_map_get_key(m,key,&v);}
static int axs_map_delete_key(AXSMap*m,uint64_t key){if(!m->cap)return 0;int found;size_t i=axs_map_find(m,key,&found);if(found){m->slots[i].state=2;m->live--;}return found;}
// Canonical numeric NaNs all map to 0x7ff8000000000000; the next
// payload is a disjoint integer key reserved for the undefined tag.
static uint64_t axs_map_opt_key(AXSOptionalNum k){return k.present?axs_map_key(k.value):UINT64_C(0x7ff8000000000001);}
static int axs_map_get(const AXSMap*m,double k,double*out){return axs_map_get_key(m,axs_map_key(k),out);}
static int axs_map_set(AXSMap*m,double k,double v){return axs_map_set_key(m,axs_map_key(k),v);}
static int axs_map_has(const AXSMap*m,double k){return axs_map_has_key(m,axs_map_key(k));}
static int axs_map_delete(AXSMap*m,double k){return axs_map_delete_key(m,axs_map_key(k));}
`;
