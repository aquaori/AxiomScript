# Research status

Verified bounded research prototype; not a production or fully compatible TS compiler.

## Acceptance baseline

Commit 6bb91be: [CI run 46303750248](https://github.com/aquaori/AxiomScript/actions/runs/46303750248), Linux native/WASM, Windows and Lean all passed.
21 Rust tests; 151 native, 599 WASM and 599 interpreter differential cases from the original IR/generated suites; additional suites cover 168 indexed cases, borrowed buffers, 24 branch decisions, 12 loop alias cases, module resolution and joint storage search. The joint example reduces logical object frame storage 16 to 8 bytes and retained site-steps 13 to 6. These are bounded test cases, not whole-program performance claims.

## Remaining research gates

| Area | Implemented | Open |
|---|---|---|
| P0 / PRF | shared scalar continuation, guarded non-null local aliases, stable heap topology, finite loop alias fixed point, BDD and independent replay | predicate-valued heap edges, nullable joins, escaping allocations and general CFG/SSA, abstraction/widening |
| P1 | fixed arrays, indexed numeric operations, borrowed Float64Array, named local modules, bounded reference helper inlining | owned runtime-sized collections, general object ABI and interprocedural effect summaries, early exits |
| JRRS | checked placement, weighted region reuse, bounded joint release/layout search | global optimization, scalable constraints, layout transformations, calibrated cache/SIMD costs |
| PAC | exact witness cache and repair over changed graphs, dependency manifests | incremental compiler query graph, amortization/scaling measurements |
| Formal | graph reachability, abstract heap transitions, regions, loop invariant and index bounds in Lean | executable TS semantics, refinement of actual Rust checker/lowering/backend |
| Toolchain | native/WASM/addon, ABI declarations, module graph and checked WASM handles | robust packaging, Windows addon, Electron integration, debugger/IDE |
| Evaluation | Aevia early geometry benchmark and generic differential tests | full application workloads, allocation/GC pressure, memory/time scaling, performance regression budgets |

## Trust boundary

Frontend, lowering, CIR verifier, symbolic coverage audit, layout checker,
LLVM emitter, linker and host ABI remain trusted. Formal specification lemmas
do not establish end-to-end compiler correctness. Alias domains are conservative;
the compiler does not represent arbitrary dynamically changing heap edges.
Borrowed buffers cannot escape into compiled objects or return values.
Native callers outside the checked addon must honor pointer/length contracts.
No unsupported syntax should be silently lowered to a different language meaning.

## Pending at documentation update

Lazy scalar conditional expressions and effectful boolean short-circuit lowering
were committed after the acceptance baseline. Their own CI must pass before
claiming acceptance. No P0/P1 completion or numerical maturity threshold is
claimed solely from the number of implemented features.
