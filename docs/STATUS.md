# Research status

Bounded research compiler. No claim of complete TypeScript compatibility or end-to-end formal correctness.

## Acceptance

- [CI 46326184172](https://github.com/aquaori/AxiomScript/actions/runs/46326184172), commit bd85571: Linux native/WASM, Windows and Lean all passed.
- Dynamic finite heap-edge domains: 36 differential cases.
- Runtime-owned Float64Array: 40 differential cases; explicit native allocation/free and bounded WASM capacity.
- Transitive effects and structured reference helpers: 10 differential cases.
- Nullable finite aliases and heap edges: 10 differential cases.
- Unique scalar-record replacement: six differential cases, one allocation across 100 iterations; escaping identity remains rejected.
- Nested break/continue: 16 differential cases with release accounting.
- PAC contextual query index, hotness-aware JRRS budget selection and bounded Agent verifier feedback covered by full regression.
- New formal may-edge and tag-dispatch lemmas passed Lean.
- Scalar early return through nested loops: 10 differential cases, full CI passed.

## Remaining research gates

| Area | Implemented | Open |
|---|---|---|
| P0 / PRF | shared continuation, finite alias domains including null, conservative mutable heap edges, stable-topology loop invariants, unique record reuse, break/continue | arbitrary dynamically growing heap, escaping per-iteration identity, precise predicate edge/root correlation, general CFG/SSA and proof of abstraction |
| P1 | fixed arrays, borrowed buffers, runtime-sized owned Float64Array, relative modules, structured internal reference helpers and transitive field effects | arbitrary owned collections, generic reference ABI, parameter-sensitive effect summaries, exceptions, unrestricted reference returns |
| JRRS | bounded release/layout search, region reuse, identity-erasure optimization, static hotness-aware frame budget | calibrated cost models, general dynamic regions, SIMD/SoA transformations, scalable solver |
| PAC | exact graph witness reuse/repair and persisted query-to-witness index | full dependency-aware incremental compiler, proof amortization scaling measurements |
| Formal | graph, heap transition, region, loop, index and conservative reachability specification lemmas | executable TS semantics and refinement proofs for actual lowering/checker/LLVM |
| Agent | verified candidate search and bounded diagnostic feedback | real external provider evaluation, generalized rewrite learning |
| Toolchain | native/WASM/addon, ABI manifests and checked WASM handles | packaging, Windows addon, Electron validation, IDE/debugging |
| Evaluation | Aevia initial geometry benchmark and independent differential tests | full Aevia module benchmark, representative corpus, allocation/GC/RSS and compile scaling |

## Safety and semantic boundary

Finite reference domains are overapproximations; runtime tags retain identity. The cut checker verifies conservative graph safety, not correctness of source-to-tag lowering. Objects escaping a loop with newly allocated identity are rejected except for identity-erased scalar records. The owned Float64Array implementation supports lengths after truncation from 0 to 4096 (NaN maps to zero); unsupported lengths trap in generated code, including native process termination, rather than reproducing JavaScript RangeError handling. This is an experimental bounded contract, not a general-purpose addon API. WASM reserves 32768 logical bytes per owned site; the reported frame budget does not include all stack overhead. Native raw callers must obey allocation extent contracts. Host buffers cannot escape. No general GC is emitted.

The frontend, lowering, verifier, symbolic audit, memory planner/checker, backend, linker and host interface remain trusted. Lean theorems establish abstract obligations and are not an end-to-end refinement proof. Completion percentages are subjective and not acceptance tests. P0/P1 remain incomplete. See [DEVLOG.md](DEVLOG.md) for cross-session history and acceptance checkpoints.
