#ifndef AXS_WASM_MATH_H
#define AXS_WASM_MATH_H
#define NAN __builtin_nan("")
#define INFINITY __builtin_inf()
#define isnan(x) __builtin_isnan(x)
#define isinf(x) __builtin_isinf(x)
#define isfinite(x) __builtin_isfinite(x)
#define signbit(x) __builtin_signbit(x)
#define fabs(x) __builtin_fabs(x)
#define sqrt(x) __builtin_sqrt(x)
#define floor(x) __builtin_floor(x)
#define ceil(x) __builtin_ceil(x)
#define trunc(x) __builtin_trunc(x)
#define copysign(x,y) __builtin_copysign(x,y)
double fmod(double,double);
double hypot(double,double); /* deliberately unresolved until supported */
#endif
