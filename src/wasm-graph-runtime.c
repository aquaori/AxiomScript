// Freestanding wasm32 scalar Graph runtime. Explicit malloc/free only.
// Memory never crosses a public call except for reusable capacity.
// A checked call owns all live blocks; internal calls share this heap.
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
extern unsigned char __heap_base;
typedef struct Block { size_t size; struct Block *prev,*next; unsigned free; } Block;
_Static_assert(sizeof(Block)==16,"wasm32 block ABI");
static Block *head,*tail;
static uintptr_t cursor;
static size_t live;
_Noreturn void abort(void){__builtin_trap();}
void *memcpy(void *d,const void *s,size_t n){unsigned char *a=d;const unsigned char *b=s;for(size_t i=0;i<n;i++)a[i]=b[i];return d;}
void *memmove(void *d,const void *s,size_t n){unsigned char *a=d;const unsigned char *b=s;if((uintptr_t)a<=(uintptr_t)b){for(size_t i=0;i<n;i++)a[i]=b[i];}else{while(n){--n;a[n]=b[n];}}return d;}
void *memset(void *d,int c,size_t n){unsigned char *a=d;for(size_t i=0;i<n;i++)a[i]=(unsigned char)c;return d;}
static uintptr_t base(void){return ((uintptr_t)&__heap_base+15u)&~(uintptr_t)15u;}
static int reserve(uintptr_t end){
 size_t pages=__builtin_wasm_memory_size(0),needed=(end+65535u)/65536u;
 if(needed<=pages)return 1;
 return __builtin_wasm_memory_grow(0,needed-pages)!=(size_t)-1;
}
static size_t align16(size_t n){return (n+15u)&~(size_t)15u;}
static void split(Block *b,size_t n){
 if(b->size-n<sizeof(Block)+16u)return;
 Block *r=(Block*)((unsigned char*)(b+1)+n);
 *r=(Block){b->size-n-sizeof(Block),b,b->next,1};
 if(r->next)r->next->prev=r;else tail=r;
 b->next=r;b->size=n;
}
static void merge_next(Block *b){
 Block *r=b->next;if(!r||!r->free)return;
 b->size+=sizeof(Block)+r->size;b->next=r->next;
 if(b->next)b->next->prev=b;else tail=b;
}
void *malloc(size_t n){
 if(n>0x07ffffe0u)return NULL;n=align16(n?n:1);
 for(Block *b=head;b;b=b->next)if(b->free&&b->size>=n){split(b,n);b->free=0;live++;return b+1;}
 if(!cursor)cursor=base();
 if(cursor>0x08000000u-sizeof(Block)-n)return NULL;
 uintptr_t end=cursor+sizeof(Block)+n;if(!reserve(end))return NULL;
 Block *b=(Block*)cursor;*b=(Block){n,tail,NULL,0};
 if(tail)tail->next=b;else head=b;tail=b;cursor=end;live++;return b+1;
}
void free(void *p){
 if(!p)return;Block *b=(Block*)p-1;if(b->free||!live)abort();
 b->free=1;live--;merge_next(b);
 if(b->prev&&b->prev->free){b=b->prev;merge_next(b);}
 if(b==tail){cursor=(uintptr_t)b;tail=b->prev;if(tail)tail->next=NULL;else head=NULL;}
}
void *calloc(size_t n,size_t width){if(width&&n>SIZE_MAX/width)return NULL;size_t bytes=n*width;void *p=malloc(bytes);if(p)memset(p,0,bytes);return p;}
void *realloc(void *p,size_t n){
 if(!p)return malloc(n);if(!n){free(p);return NULL;}
 if(n>0x07ffffe0u)return NULL;n=align16(n);
 Block *b=(Block*)p-1;if(b->free)abort();
 if(b->size>=n)return p;
 if(b->next&&b->next->free&&b->size+sizeof(Block)+b->next->size>=n){merge_next(b);split(b,n);return p;}
 if(b==tail&&cursor<=0x08000000u-(n-b->size)&&reserve(cursor+n-b->size)){cursor+=n-b->size;b->size=n;return p;}
 void *q=malloc(n);if(!q)return NULL;memcpy(q,p,b->size);free(p);return q;
}
// No sweeping: reject a backend lifetime leak instead of hiding it.
void axs_graph_heap_boundary(void){if(live||head||tail)abort();cursor=base();}

// State ownership has an exact live-allocation census, derived from the
// verified layout and its private collection descriptors. No raw handle
// crosses the public boundary. This catches leaked temporary regions.
void axs_graph_heap_owned_boundary(size_t expected){if(live!=expected)abort();if(!expected)axs_graph_heap_boundary();}
