#include <stdint.h>
#include <stddef.h>
#include <math.h>
static double jsmin(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==b)return signbit(a)?a:b;return a<b?a:b;}
static double jsmax(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==b)return signbit(a)?b:a;return a>b?a:b;}
double axs_fn_distanceToSegmentSquared(double px,double py,double ax,double ay,double bx,double by){
  double dx=bx-ax,dy=by-ay;
  if(dx==0&&dy==0)return (px-ax)*(px-ax)+(py-ay)*(py-ay);
  double t=jsmax(0,jsmin(1,((px-ax)*dx+(py-ay)*dy)/(dx*dx+dy*dy)));
  double x=ax+t*dx,y=ay+t*dy;
  return (px-x)*(px-x)+(py-y)*(py-y);
}
int axs_batch_distanceToSegmentSquared(const double *a,double *out,uint32_t n){
  if(n>10000000)return 1;
  for(uint32_t i=0;i<n;i++){const double *p=a+(size_t)i*6;out[i]=axs_fn_distanceToSegmentSquared(p[0],p[1],p[2],p[3],p[4],p[5]);}
  return 0;
}
