# AxiomScript (AXS) · bootstrap 0.0.1

A restricted TypeScript-to-native/WASM research compiler for statically scheduled reclamation. This is an executable experiment, not the final Rust implementation or a production compiler.

## Quick start

Requirements: Node.js 20+, TypeScript 5.8.3, Clang 17+ with wasm32 support and wasm-ld. The bootstrap can use a globally installed TypeScript if the local package is unavailable.

```sh
npm install --ignore-scripts
npm test
node src/cli.mjs analyze examples/graph.ts
node src/cli.mjs emit examples/graph.ts --target native
node src/cli.mjs build examples/graph.ts --entry cycle --out build/cycle
./build/cycle 5
node src/cli.mjs build examples/graph.ts --target wasm --out build/graph.wasm
```

Native output is an executable with scalar command-line parameters. Boolean inputs use 0/1; boolean results print 0/1. WASM exports each accepted function (boolean ABI is i32), with no imports in the sample. The emitted `.c` and `.proof.json` are saved alongside the binary. On Windows choose an `.exe` filename and use a working Clang native toolchain; Windows is not yet tested.

## What is implemented

- Real TypeScript AST and strict type checking through the TypeScript 5.8.3 compiler API.
- A deliberately bounded language: single file, exported non-generic synchronous functions, explicit scalar number/boolean parameters and returns, local let/const, plain fixed-field objects, null, assignments, property reads, arithmetic + - * /, comparisons, strict equality, blocks and if/else. No calls, loops, imports, arrays, exceptions, closures, FFI, prototypes, getters, or dynamic property access. Unsupported reachable code fails closed.
- Path specialization: branch continuations are cloned, reference-valued variables and object fields are tracked per feasible abstract path, and obvious reference identity/null tests are folded. Other conditions fork conservatively. A path budget prevents unbounded code duplication.
- Conservative suffix-based local liveness, concrete allocation identities within each acyclic path, and graph reachability from live roots. The compiler identifies dead subgraphs including cycles, constructs a cut certificate, and checks it before emitting releases.
- Native lowering emits ordinary C with malloc/free, then Clang compiles it to native machine code. LLVM may eliminate allocations that it proves unobservable. WASM lowering uses stack storage for the bounded object sites (not a general heap allocator); reclamation is a logical retirement marker, with physical stack storage reclaimed at function exit. No JS engine, tracing GC, or reference counting is linked into the generated target by AXS.
- Native/WASM differential tests against original TypeScript transpiled to JavaScript; native AddressSanitizer/UBSan tests on Linux; malformed certificate and unsupported-source rejection tests.

## Architecture and trust boundary

```
TS compiler API -> restricted semantic lowering / path-specific state
                -> roots + abstract heap -> reachability / cut certificate
                -> separate certificate checker -> C emission -> Clang / LLVM
                                                           -> native or WASM
```

A certificate contains `allocated`, `roots`, `edges`, `keep` and `drop`. The checker verifies that roots are retained, the sets partition live objects, and no retained edge crosses the cut. It does **not** prove that the graph extractor found every root or edge, that the emitter preserves source semantics, or that resource bounds hold for general programs. Extraction, lowering and Clang remain in the trusted computing base. The implementation uses exact bounded path splitting, not the scalable symbolic PRF algorithm or JRRS optimizer from the research proposal. The JSON certificate is an audit record, not an end-to-end formal proof.

`stats.allocations` / `stats.releases` count generated path-specific operations, not runtime allocation totals. Allocation failures abort in the native runtime; comparisons with TS assume sufficient resources. Native uses binary64 and disables fast-math and FP contraction. This does not establish full ECMAScript conformance.

## Results

See `research/bootstrap-results.json` for the actual local test report. The checked-in earlier finite-graph experiment is in `research/ownerscript_frontier_experiment.py` and its original JSON. Run the old experiment separately with Python 3. Linux results are not a Windows performance claim, and the small sample's binary size is not a general benchmark.

## Planned research progression

1. Establish a small Rust IR, interpreter and independent certificate checker; preserve the frontend protocol and differential suite.
2. Replace path cloning with CFG/SSA, guarded heap edges, sound joins and symbolic PRF; define executable source and target semantics.
3. Add loops, allocation-site abstraction, regions, alias/effect summaries and interprocedural analysis. Prove reclamation and resource properties in Lean, and connect those proofs to the implementation.
4. Implement JRRS (region / representation / release schedule optimization), with strong deterministic baselines, SMT integration and validation.
5. Add direct LLVM lowering, ABI support, real Electron/WASM workload experiments, PAC proof caching and optional Agent-assisted candidate synthesis. AI must not bypass the proof kernel.

The Rust toolchain is not present in the current sandbox; the bootstrap intentionally uses Node.js for the compiler, not for the resulting native binary. The pinned TypeScript dependency could not be fetched offline to generate a lockfile; the initial CI uses `npm install` and should commit a real lockfile after a network-enabled install. GitHub CI has not run until this project is pushed.
