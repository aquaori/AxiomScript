#include <stdio.h>
#include <stdlib.h>
#include <time.h>
extern double axs_fn_numeric(double);
extern double axs_fn_graph(double);
int main(int argc,char **argv) {
  if(argc!=3)return 2;
  double (*fn)(double)=argv[1][0]=='n'?axs_fn_numeric:axs_fn_graph;
  int reps=atoi(argv[2]); if(reps<1)return 2;
  double sum=0; volatile double warm=fn(10000); (void)warm;
  clock_t start=clock();
  for(int i=0;i<reps;i++)sum+=fn(100000+(i%7));
  double elapsed=(double)(clock()-start)*1000/CLOCKS_PER_SEC;
  printf("%.17g %.9g\n",sum,elapsed);
  return 0;
}
