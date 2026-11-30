
; IEEE-754 finite remainder, no libm or runtime import.
; Normalized mantissas are 53-bit nonzero integers, and exponent
; subtraction bounds exponent differences to 2097; 11-bit chunks
; require at most 191 reductions without integer overflow.
declare i64 @llvm.ctlz.i64(i64, i1 immarg)
define internal double @axs_number_rem(double %x, double %y) {
entry:
  %xb = bitcast double %x to i64
  %yb = bitcast double %y to i64
  %sign = and i64 %xb, -9223372036854775808
  %a = and i64 %xb, 9223372036854775807
  %b = and i64 %yb, 9223372036854775807
  %xz = icmp uge i64 %a, 9218868437227405312
  %yz = icmp ugt i64 %b, 9218868437227405312
  %bz = icmp eq i64 %b, 0
  %bad0 = or i1 %xz, %yz
  %bad = or i1 %bad0, %bz
  br i1 %bad, label %nan, label %order
nan:
  ret double 0x7FF8000000000000
order:
  %lt = icmp ult i64 %a, %b
  br i1 %lt, label %keep, label %equal
keep:
  ret double %x
equal:
  %eq = icmp eq i64 %a, %b
  br i1 %eq, label %zero, label %fast_check
zero:
  %z = bitcast i64 %sign to double
  ret double %z
fast_check:
  %ad = bitcast i64 %a to double
  %bd = bitcast i64 %b to double
  %small = fcmp ole double %ad, 0x4340000000000000
  %big = fcmp oge double %bd, 1.000000e+00
  %eligible = and i1 %small, %big
  br i1 %eligible, label %int_check, label %normalize
int_check:
  %ai = fptoui double %ad to i64
  %bi = fptoui double %bd to i64
  %ar = uitofp i64 %ai to double
  %br = uitofp i64 %bi to double
  %aeq = fcmp oeq double %ad, %ar
  %beq = fcmp oeq double %bd, %br
  %intok = and i1 %aeq, %beq
  br i1 %intok, label %int_rem, label %normalize
int_rem:
  %ir = urem i64 %ai, %bi
  %id = uitofp i64 %ir to double
  %ib = bitcast double %id to i64
  %is = or i64 %ib, %sign
  %iv = bitcast i64 %is to double
  ret double %iv
normalize:
  %ea0 = lshr i64 %a, 52
  %eb0 = lshr i64 %b, 52
  %af = and i64 %a, 4503599627370495
  %bf = and i64 %b, 4503599627370495
  %an = icmp ne i64 %ea0, 0
  %bn = icmp ne i64 %eb0, 0
  %ah = or i64 %af, 4503599627370496
  %bh = or i64 %bf, 4503599627370496
  %aclz = call i64 @llvm.ctlz.i64(i64 %a, i1 false)
  %bclz = call i64 @llvm.ctlz.i64(i64 %b, i1 false)
  %ash0 = sub i64 %aclz, 11
  %bsh0 = sub i64 %bclz, 11
  %ash = select i1 %an, i64 0, i64 %ash0
  %bsh = select i1 %bn, i64 0, i64 %bsh0
  %asub = shl i64 %af, %ash
  %bsub = shl i64 %bf, %bsh
  %am = select i1 %an, i64 %ah, i64 %asub
  %bm = select i1 %bn, i64 %bh, i64 %bsub
  %aexp0 = sub i64 1, %ash
  %bexp0 = sub i64 1, %bsh
  %ae = select i1 %an, i64 %ea0, i64 %aexp0
  %be = select i1 %bn, i64 %eb0, i64 %bexp0
  %diff = sub i64 %ae, %be
  %ge0 = icmp uge i64 %am, %bm
  %sub0 = sub i64 %am, %bm
  %r0 = select i1 %ge0, i64 %sub0, i64 %am
  br label %reduce
reduce:
  %r = phi i64 [ %r0, %normalize ], [ %rem, %advance ]
  %d = phi i64 [ %diff, %normalize ], [ %next, %advance ]
  %rz = icmp eq i64 %r, 0
  br i1 %rz, label %zero, label %check_end
check_end:
  %end = icmp eq i64 %d, 0
  br i1 %end, label %encode, label %advance
advance:
  ; r < bm < 2^53, so up to eleven shifts fit in unsigned i64.
  ; (r * 2^step) mod bm is equivalent to step single-bit reductions.
  %more = icmp ugt i64 %d, 11
  %step = select i1 %more, i64 11, i64 %d
  %shifted = shl i64 %r, %step
  %rem = urem i64 %shifted, %bm
  %next = sub i64 %d, %step
  br label %reduce
encode:
  %clz = call i64 @llvm.ctlz.i64(i64 %r, i1 false)
  %sh = sub i64 %clz, 11
  %rm = shl i64 %r, %sh
  %re = sub i64 %be, %sh
  %normal = icmp sgt i64 %re, 0
  br i1 %normal, label %encode_normal, label %encode_sub
encode_normal:
  %rf = and i64 %rm, 4503599627370495
  %reb = shl i64 %re, 52
  %rn = or i64 %rf, %reb
  br label %finish
encode_sub:
  %rsh = sub i64 1, %re
  %rs = lshr i64 %rm, %rsh
  br label %finish
finish:
  %rb = phi i64 [ %rn, %encode_normal ], [ %rs, %encode_sub ]
  %signed = or i64 %rb, %sign
  %result = bitcast i64 %signed to double
  ret double %result
}
