# Implementation and research status

The archived HTML uses the old OwnerScript name. AxiomScript (AXS) is the same project.

- Bootstrap: TypeScript Compiler API, path-specialized C emitter, native/WASM, differential and sanitizer suite.
- Rust finite-world PRF: masks for at most 64 explicitly supplied worlds, monotone delta propagation, separate closure checker. No symbolic TS-to-world extraction or loop abstraction yet.
- Minimum cut: fixed single-world potential graph, additive proof costs; bounded reference implementation.
- JRRS: exact subset partition optimizer for at most 14 objects with externally established single-instance lifetimes. It optimizes a synthetic additive allocation/retention objective; not yet connected to emitted code.
- PAC: in-memory canonical graph cache, verification on hit. Not a persistent source-level incremental compiler.
- Lean: basic reachability/cut theorem, not a proof of the compiler or Rust implementation.
- AI: candidate synthesis remains future work; no unverified LLM output may become native code.
- Current trusted boundary: TS subset extraction, object graph/liveness, lowering, Clang, host ABI. Independent Rust checks only supplied certificates.

## Acceptance gates
1. Build and execute real native and WASM outputs with JS differential results.
2. Reject unsupported language constructs and forged certificates.
3. Test finite-world propagation against independent per-world reachability.
4. Compare minimum-cut costs against exhaustive small cuts.
5. Verify every region plan against its lifetime/capacity constraints.
6. Run the Lean theorem and explicitly separate it from implementation correctness.

Until the remote Rust and Lean CI runs pass, their implementation status is unverified. No full TS compatibility, memory safety theorem for generated binaries or C-equivalent performance is claimed.
