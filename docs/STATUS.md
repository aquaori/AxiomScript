# Research status

This is a bounded executable prototype, not a completed research language.

| Research goal | Implemented | Remaining |
|---|---|---|
| TS frontend and native compiler | TS compiler API, Rust HIR/CIR, direct LLVM | Wider syntax, modular compilation, reference-valued ABI |
| PRF | exact path graph cuts, finite-world solver, BDD guarded solver and release audit | symbolic heap extraction at joins, scalable loop heap abstraction |
| JRRS | scalar replacement, elision, checked layouts, exact/greedy frame region reuse, explicit heap fallback | jointly search release frontier and layout, cost calibration, SMT, dynamic allocations |
| PAC | durable graph proof cache, exact witnesses checked on load/hit | semantic dependency graph, persistent incremental compilation, measurements isolating proof costs |
| Formal verification | abstract and guarded cut soundness in Lean | executable operational semantics and refinement theorems for all compiler passes |
| Agent | bounded opt-in layout proposals, checked by Rust; compile-validated source suggestion | real provider trials, counterexample feedback, verified generalized rewrite learning |
| Targets | native 64-bit, WASM; Node-API wrapper and Windows smoke CI | Electron integration, Windows addon, macOS validation, robust standalone distribution |
| Evaluation | finite-world exhaustive oracle, generated tests, differential tests, small benchmarks | representative application corpus, peak RSS, compilation scaling, GC pressure and statistical analysis |

## Trusted computing base

The TypeScript frontend, HIR lowering, CIR checker, BDD release audit, layout
checker, LLVM emission, linker and target runtime remain trusted. The formal
cut theorem establishes an abstract property only. The CIR interpreter provides
an executable testing oracle, not a proof of source equivalence. Model responses
are untrusted proposals. Unsupported input is rejected rather than emitted with
unchecked memory operations.

## Current bounded assumptions

Single module, no external or reference-valued calls. Fixed-field local objects
and statically distinguished sites. No loop-carried live heap, no exceptions,
no asynchronous or concurrent operations. Logical allocations and releases
are checked on represented paths; termination and recursion depth are not
established. A proof cache entry may be reused only after validation of the
current graph and ordered witness. Layout plans must pass independent replay.

## Next research gate

Extend CIR to control-flow joins with guarded alias sets, then prove that
abstract states soundly approximate an executable TS subset. Preserve identity
and mutation effects across joins and loop fixed points. Compare path cloning,
BDD and conservative join strategies on growing programs before adding
aggressive optimization. Keep the interpreter and differential tests as a
regression oracle. Only after this gate, expand interprocedural heap effects
and verify new release/representation synthesis strategies.
