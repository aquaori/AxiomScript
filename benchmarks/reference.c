double axs_fn_numeric(double n) {
  double s=0;
  for(double i=0;i<n;i=i+1) s=s+(i*0.25+1)/(i+2);
  return s;
}
double axs_fn_graph(double n) {
  double s=0;
  for(double i=0;i<n;i=i+1) s=s+(i+1)+i;
  return s;
}
