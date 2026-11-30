# Scene-driven native development / milestone contract

The G18–G29 / R2 work remains in force. The 2026-11-30 user decision moves the Scene Engine workload into continuous development; it no longer needs to wait for G28. Independent G4/G9 and native shard remain frozen and must not be tuned to. G29 full acceptance stays unchanged.

## Milestones
- Scene restoration: freeze production modules, callable units, public operations, behavioral assertions, host boundaries and workload scenarios. Report compile/link acceptance separately; only differential native execution counts toward behavioral restoration. A host adapter may provide browser/Canvas capabilities, never execute missing engine business logic. No cherry-picking. 50/70/90/100% milestones require the corresponding restoration threshold and throughput progress on the same agreed scope. Throughput progress is measured against the original minimum 0.60× V8, hence 0.30/0.42/0.54/0.60× as intermediate floors; 0.80× remains the stretch goal. Missing operations remain missing, not zero-cost benchmark omissions.
- Real-source semantic milestones 50/70/90%: fixed independent real-source denominator with successful native differential execution, no silent fallback; current G4/G9 external 4/36, shard external 1/3 (do not pool as unique projects). Expand holdout without excluding failures. Compile-only numbers cannot satisfy this gate.
- Major performance progress: same-source, same workload, repeated matched comparison, independently checked correctness and no coverage/safety regression. Investigate closure/control/numeric rather than relying on owned-array outliers.
- Keep strict no tracing GC, runtime RC, interpreter, Aevia-specific lowering, source rewrites, or weakened memory checks. Research triggered by real barriers, independently verified.

## First baseline
Pinned Aevia main 8e2f00bab647c07805552da520f13e227a0a7707, same commit as prior eraseGeometry benchmark. Freeze all 17 production TS files in apps/frontend/src/scene plus existing tests by Git blob SHA. Run original upstream tests in V8 as an oracle inventory; the compiler project census records all callables and import edges, then attempts original top-level callable entries (including internal ones) with current strict compiler, without modifying sources. This is diagnostic infrastructure, not an end-to-end SDK or a milestone claim. Full-module/class/method, persistent state and browser boundaries remain explicit unmet work. No claim of a percentage of restoration until native behavior is measured.

Run: node benchmarks/project-audit/run.mjs benchmarks/aevia/scene-manifest.json <pinned-checkout> <out>

## First performance checkpoint (2026-11-30)

[Full report](G21-Scene-Performance-2026-11-30.md). Tested compiler ea7713e reached major V8 performance milestone: matched 84-case default versus disabled GM +64.9%, 72/72 specialized faster, all exact checks passed. G4/G9 coverage unchanged. Scene census 4→9/70 links, 312 total callables, 6 separately validated original-source kernels (12512/12512), original V8 oracle 87/87. Neither Scene restoration nor real-source 50% gate met. Next focus is fresh aggregate/tuple ABI, math and persistent object state. All five named acceptance runs completed; continue with unchanged source/denominator.
