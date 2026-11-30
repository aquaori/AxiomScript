# G5–G9 / PGO — initial research results (2026-11-30)

Compiler checkpoint 319a3fe; matched-host benchmark 823f22c. No API credentials or AI calls. No merge/release.

## Implementation and verification
- G5: explicit .ts extensions, checked JS/JSDoc/default imports, contextual scalar signatures; pinned @thi.ng/api@8.12.28. Strict diagnostics retained. Real dynamic JS and arbitrary top-level effects remain unsupported.
- G6: optional exact integer storage in Graph, bounded by binary64 exact integer range and signed-zero facts; mixed/unknown arithmetic stays double.
- G7: optional i32 entry guard with generic fallback; no general deopt or JIT. Mutable parameters do not acquire guard-derived facts.
- G8: optional nonescaping bounded numeric Map lowering in CIR, using owned value/occupancy arrays and size counter; finite nonnegative keys proven from literals or canonical induction modulo, capacity <=4096. Not general Map/GC.
- Native PGO: optional Clang IR instrumentation, llvm-profdata merge, profile use, training output equivalence and independent testing. No fast-math. Profile not enabled by default.
- CLI --optimization conservative|balanced|aggressive with --opt override; --pgo-train JSON is separate. Default existing behavior preserved.
- G9: 72 frozen tasks, 60 new seeded generated cases (same template families), 12 non-overlapping upstream paths. Not a representative population or fully independent generator. G4 unchanged.
- Tests: 484 exact differential checks, four negative Map cases, ASan/UBSan, guard fallback and PGO holdout; verify jobs 141649587559 and 141650388104 passed.

## Joint measurements
All ratios V8 time / AXS time; each case measured against V8 on same runner, but different configurations may run on different machines. Primary CIR-first rule fixed. All unsupported cases retained.

| Corpus and mode | Correct / total | Wins / total | Geomean matched | Runner |
|---|---:|---:|---:|---|
| G4 initial frozen baseline 46355090839 | 48/99 | 24/99 | 1.391 | Xeon 8573C |
| G4 G5 updated baseline 141649587315 | 49/99 | 23/99 | 1.171 | EPYC 7763 |
| G4 aggressive 141649864452 | 55/99 | 33/99 | 1.626 | EPYC 9V45 |
| G4 PGO+aggressive 141649864461 | 55/99 | 36/99 | 1.719 | Xeon 6975P-C |
| G9 baseline 141649864430 | 50/72 | 21/72 | 1.091 | EPYC 9V74 |
| G9 aggressive 141649864593 | 56/72 | 26/72 | 1.417 | EPYC 7763 |
| G9 PGO+aggressive 141649864459 | 56/72 | 36/72 | 1.502 | Xeon 8573C |

G4 safeDiv and G9 clamp/step now correct from unchanged real TypeScript sources, but slower than V8. All 15 Octane V8 baselines now execute, no matched AXS full-suite scores. All six generated Map cases accepted in aggressive/PGo modes; six exception cases remain unsupported.

## Same-host isolated ablation
Job 141650388104, EPYC 9V74, 10 cases, 63 engine/config results. Bitwise: Graph 0.8198 ms -> integer 0.1111 ms, V8 0.0971 ms, 7.382x improvement; bounded Map: 0.4764 ms vs V8 1.0198 ms. Integer control case regresses (0.8166 -> 1.4479 ms), guard recovers to 0.8319 ms. CIR PGO relative to O3: numeric 1.009x, alias 1.010x, closure 1.008x, control 1.052x, owned array 0.629x. Graph PGO cross-generation 1.114x, bitwise 1.064x. No evidence for default-on PGO; same-host ablation more probative than cross-runner aggregate. PGO training inputs separate from test inputs. No AI optimization claim.

## Reproduction
```sh
node src/axs.mjs graph example.ts --entry run --optimization aggressive --out build/graph
node src/axs.mjs build example.ts --entry run --optimization aggressive --out build/native --pgo-train train.json
```
`train.json`: {"version":1,"args":[["137"],["4093"],["8191"],["16381"]]}

Workflow [46358987725](https://github.com/aquaori/AxiomScript/actions/runs/46358987725), [matched-host ablation and latest repeat 46359239357](https://github.com/aquaori/AxiomScript/actions/runs/46359239357). Some matrix reruns remained in progress when recorded. G5–G9 are preliminary experiments, not full implementation of general dynamic JS or a universal speed claim.
