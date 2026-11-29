# AxiomScript (AXS)

A proof-guided, GC-free native compilation research compiler for a restricted subset of TypeScript. The Rust compiler generates LLVM IR directly. Compiled functions do not embed a JavaScript engine, tracing collector or reference-counting runtime.

**Research prototype 0.1.0.** No claim of full TypeScript compatibility, complete source/target equivalence proof, or production-grade memory safety.

## Quick start

Install Rust stable, Node.js 20+, Clang 17+ and LLD (for wasm32).
For native Windows builds, also configure the MSVC toolchain.

~~~sh
npm install --ignore-scripts
cargo build --release --bins
cargo test --release

node src/axs.mjs build examples/loops.ts --entry cyclicLoop --out build/loop
./build/loop 25
# 350

node src/axs.mjs build examples/loops.ts --target wasm --out build/loops.wasm
node src/axs.mjs dev examples/loops.ts --entry cyclicLoop --out build/loop
node src/axs.mjs explore examples/loops.ts --target wasm --out build/explore.wasm
~~~

On Windows use --out build/loop.exe and run that executable. For the Node-API
backend on 64-bit Linux/macOS, ensure Node headers are available (set
AXS_NODE_INCLUDE if necessary):

~~~sh
node src/axs.mjs build examples/loops.ts --target addon --out build/loops.node
node -e "console.log(require('./build/loops.node').cyclicLoop(25))"
~~~

Native CLI boolean values use 0/1; WASM boolean ABI is i32; addon arguments
are checked at the JS boundary. Native function bodies use direct LLVM IR;
only the executable and addon entry wrappers are C. Electron can use the
Node-API ABI in principle; an actual Electron integration remains to be tested.

## Compiler architecture

~~~text
TS AST / checker -> typed HIR -> Rust path-specialized CIR
                               -> PRF cuts + PAC witness cache
                               -> independent CIR replay + BDD release coverage
                               -> JRRS storage plan + independent layout replay
                               -> LLVM IR -> native EXE / ELF / WASM / Node-API
~~~

The finite-world and BDD guarded graph solvers are separate research components.
The lowering stage currently clones branch continuations instead of joining
arbitrary symbolic heaps. Loop iterations may create, share and reclaim cyclic
object graphs, but cannot carry reference-valued live objects across backedges.

Supported source: explicit number/boolean function signatures, local scalar calls
and recursion, local let/const, fixed-field plain objects, null, arithmetic,
comparisons, strict equality, assignments, if/else, for/while and nested loops.
Unsupported syntax, reference escapes, dynamic properties, imports, arrays,
closures, exceptions, async, FFI, break/continue and return inside loops are
rejected. Native resource exhaustion and unbounded recursion are not ruled out.

## Commands

- check: validate supported TS and replay CIR / memory proofs.
- emit: write LLVM IR; hir: write typed HIR; analyze: write CIR.
- verify: independently replay a saved CIR JSON document.
- build: verified native, wasm or addon output, with .ll, .cir.json and .plan.json.
- dev: default opt=0 and persistent .axs/proofs.json cache.
- explore: compare verified memory strategies using a structural cost objective.
- repair: explicitly requested external model source-rewrite suggestion.

Options include --budget, --frame-budget, --memory auto|scalar|stack|heap,
--cache, --plan and --opt 0..3. Heap allocation is available only on the native
backend; WASM has bounded logical object-frame storage. A saved plan must be
replayed using its recorded mode and frame budget.

## Optional model-assisted compilation

No API calls are made by default. Set AXS_AGENT_ENDPOINT to an explicitly
trusted OpenAI-compatible chat-completions URL, AXS_AGENT_MODEL to the model
identifier, and optionally AXS_AGENT_API_KEY in the environment.

~~~sh
node src/axs.mjs explore examples/loops.ts --agent on --out build/explore
node src/axs.mjs repair unsupported.ts --agent on --out candidate.ts
~~~

Explore sends CIR and memory plan metadata; repair sends source and compiler
diagnostics. Only enable this with permission to disclose those inputs. The
model cannot execute tools, provide arbitrary LLVM, or bypass Rust verification.
Explore compares validated proposals with deterministic baselines and falls back
on provider failures. Repair never overwrites an existing file; a successful
compile is NOT proof that a source rewrite preserves intended semantics. No
real external model credential is needed for deterministic CI.

## Verification and experiments

~~~sh
npm test
npm run test:ir
node tests/pac.mjs
node tests/memory.mjs
node tests/explore.mjs
node tests/repair.mjs
node tests/generated.mjs
node tests/addon.mjs
node benchmarks/run.mjs
python3 research/ownerscript_frontier_experiment.py
~~~

See GitHub Actions for actual test and benchmark reports; benchmark output is
build/benchmark.json. Native/C timing uses process CPU time, V8/WASM uses wall
time, so compare timings only within their matching clock groups. Five samples
on two synthetic kernels are not general performance evidence. Logical frame
bytes are not total physical stack usage or RSS. Cache measurements include
frontend startup and serialization and do not isolate proof replay speed.

## Research status and limitations

- [Original research prototype HTML](docs/OwnerScript-Research-Prototype.html)
  (archived under the original name).
- [Implementation status and outstanding proof obligations](docs/STATUS.md).
- [PRF](docs/PRF.md), [PAC](docs/PAC.md), [JRRS](docs/JRRS.md).
- Lean proves abstract graph-cut and guarded-cut soundness. It does not yet prove
  that TS extraction, CIR lowering, BDD algorithms, layout checking or LLVM
  lowering implement the formal model correctly.
- CIR replay checks represented paths and actual heap edges, types, register and
  slot use, allocations/releases and loop boundaries. It is not a proof of
  HIR/CIR observational equivalence.
- JRRS implements bounded exact/greedy region reuse and verified placement, not
  globally optimal joint release scheduling, arbitrary dynamic shapes or SMT.
- PAC caches graph proofs with exact reachability witnesses, not a full
  incremental dependency graph.
- The reference CIR interpreter executes explicit heap effects with bounded fuel.
  Differential tests compare interpreter, original JS and generated binaries.
- The bootstrap C bridge (src/cli.mjs) remains as an independent comparison
  baseline and is not the primary compiler.
