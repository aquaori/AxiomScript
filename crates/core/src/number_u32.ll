; Exact JS ToUint32; double-to-i64 truncation only for |x|<2^63.
; The remaining finite exponent interval [63,83] has integral values,
; so the low 32 bits are a bounded mantissa shift. >=2^84 has no low bits.
; NaN/infinities also land in zero. No FP exceptions or invalid shifts.
define internal i32 @axs_to_uint32(double %x) alwaysinline {
entry:
  %bits = bitcast double %x to i64
  %exp0 = lshr i64 %bits, 52
  %exp = and i64 %exp0, 2047
  %fast = icmp ult i64 %exp, 1086
  br i1 %fast, label %small, label %large
small:
  %wide = fptosi double %x to i64
  %low = trunc i64 %wide to i32
  ret i32 %low
large:
  %zero = icmp uge i64 %exp, 1107
  br i1 %zero, label %end_zero, label %shift
shift:
  %k0 = sub i64 %exp, 1075
  %k = trunc i64 %k0 to i32
  %m = trunc i64 %bits to i32
  %r = shl i32 %m, %k
  %neg = icmp slt i64 %bits, 0
  %n = sub i32 0, %r
  %out = select i1 %neg, i32 %n, i32 %r
  ret i32 %out
end_zero:
  ret i32 0
}
