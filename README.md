# AxiomScript (AXS)

A proof-guided, GC-free native compilation research compiler for a restricted subset of TypeScript. The primary Rust compiler generates LLVM IR directly; an experimental graph backend lowers typed HIR to C. Compiled functions do not embed a JavaScript engine, tracing collector or reference-counting runtime.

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

For checked logical value ABI on Linux, the addon build supports explicit
`--addon-lto on` (Clang/LLD link-time optimization) and
`--specialized-facade on` (generated shape-specific argument/result
conversion). The latter is enabled by the aggressive profile unless
explicitly disabled. Both retain argument/extent/overlap checks; the
manifest records the chosen link options. LTO requires Linux/LLD and does
not change source semantics, allocation rules or fallback behavior.
Use `--addon-lto off --specialized-facade off` for the prior generic path.
Performance differs between data-resident batches and end-to-end logical
calls; see [the matched Scene ABI experiment](docs/G22-ABI-Performance-2026-11-30.md).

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

The compiler uses shared continuations, bounded nullable reference domains,
conservative mutable heap edges and inductive loop boundary contracts. New
allocation identities escaping a loop remain unsupported; unique scalar record
replacement can reuse storage when identity is unobservable.

Supported source includes number/boolean functions, borrowed Float64Array
parameters, scalar calls and recursion, structured internal reference helper inlining,
parameter-sensitive transitive field effects, module constants and arrow functions, fixed-field objects, fixed arrays, local fixed and
bounded runtime-length Float64Array, checked numeric indexing with explicit
nullish fallback, for/while, nested loops, unlabeled break/continue and scalar
early loop return, named relative TS imports and compound field assignments.

Borrowed buffers may alias and mutate; the native addon checks view type, length,
alignment, sharing and detachment. Raw native/WASM buffer callers must provide
valid allocation extents. Use src/wasm-host.mjs for checked WASM handles.
Runtime-owned arrays support lengths after truncation 0..4096. Checked native
entries propagate allocation errors and free live resources in each frame;
Node translates failures to exceptions. Legacy raw native entries and WASM
still trap on failure. Native may reserve and reuse bounded per-site frame
storage according to the verified plan; heap mode or insufficient frame budget
uses explicit malloc/free. WASM reserves bounded per-site frame storage.
Canonical owned-array loops can use proven integer induction and omit redundant
index checks; zero initialization is omitted only after a first-write coverage
certificate. The analysis intentionally falls back on noncanonical loops. Unsupported: arbitrary dynamic heap growth,
arbitrary reference-valued ABI, closures, general try/catch/finally, async and
labeled loop exits. No GC or implicit JS fallback is emitted.

Selected entry compilation: use --select NAME[,NAME] to compile a statically
reachable subset of a type-checked module. --value-entries NAME[,NAME] opts
into value snapshots for record arguments; numeric record arrays have a packed
borrowed Float64Array raw ABI. The generated Node facade validates and copies
plain data records. It does not preserve arbitrary object identity, mutation,
getters or proxies. --batch on supports shared borrowed buffers and boolean
outputs encoded as numeric 0/1.

## Commands

- check: validate supported TS and replay CIR / memory proofs.
- emit: write LLVM IR; hir: write typed HIR; analyze: write CIR.
- verify: independently replay a saved CIR JSON document.
- build: verified native, wasm or addon output, with .ll, .cir.json and .plan.json.
- dev: default opt=0 and persistent .axs/proofs.json cache.
- explore: compare verified memory strategies using a structural cost objective.
- repair: explicitly requested external model source-rewrite suggestion.

Options include --budget, --frame-budget, --memory auto|scalar|stack|heap,
--cache, --plan, --batch on, --joint on, --induction on|off,
--zero-elision on|off and --opt 0..3. Heap allocation is available only on the native
backend; WASM has bounded logical object-frame storage. A saved plan must be
replayed using its recorded mode and frame budget.

## Experimental dynamic region graph backend (G2)

~~~sh
node src/axs.mjs graph benchmarks/graph/dirty-rect.ts --layout auto --out build/dirty
./build/dirty 2000
node tests/region-graph.mjs
node benchmarks/graph/run.mjs
~~~

The graph command uses the same checked TS frontend/HIR but a separate
experimental C lowering, not the primary Rust CIR-to-LLVM pipeline.
It emits a standalone native executable and a .graph.json layout plan.
Within a scalar-ABI function, arbitrarily many instances of fixed record
shapes can coexist in growing regions. Typed one-based handles preserve
aliases and cycles across reallocations; null and extent checks remain
at access sites. The compiler conservatively inserts iteration marks
when no preexisting reference is mentioned, and releases all regions
on exit or error. It replays inferred kinds and lexical mark conditions
and validates the layout certificate. Unobserved fields may be removed
from physical storage, but their initializers and assignments still
evaluate. Auto layout considers remaining fields and reference reads;
aos and soa allow controlled comparison. There is no GC or RC.

The graph subset currently excludes function calls, exported references,
arbitrary arrays, strings, dynamic properties, JS interop, and exceptions.
WASM/addon and integration into the Rust verifier are not implemented.
Region retention is conservative: unreachable rows may remain until the
next proved rollback or function exit. The proof boundary and experimental
results are documented in DEVLOG.md; the Lean model does not verify the
entire JS/C implementation. The Aevia dirty-rectangle benchmark is an
algorithm adaptation checked against the pinned original queue, not
direct compilation of the entire original module or a UI benchmark.

## Optional model-assisted compilation

No API calls are made by default. Set AXS_AGENT_ENDPOINT to an explicitly
trusted OpenAI-compatible chat-completions URL, AXS_AGENT_MODEL to the model
identifier, and optionally AXS_AGENT_API_KEY in the environment.

~~~sh
node src/axs.mjs explore examples/loops.ts --agent on --agent-lock build/agent.json --out build/explore
node src/axs.mjs explore examples/loops.ts --replay on --agent-lock build/agent.json --out build/replay
node src/axs.mjs repair unsupported.ts --agent on --out candidate.ts
~~~

Explore sends CIR and memory plan metadata; repair sends source and compiler
diagnostics. Only enable this with permission to disclose those inputs. The
model cannot execute tools, provide arbitrary LLVM, or bypass Rust verification.
Explore compares validated proposals with deterministic baselines and falls back
on provider failures. Repair never overwrites an existing file; a successful
compile is NOT proof that a source rewrite preserves intended semantics. No
real external model credential is needed for deterministic CI. Candidate locks
bind source IR, compiler, configuration and selected output; replay re-verifies
untrusted proposals without contacting a provider.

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
node benchmarks/aevia/run.mjs
node benchmarks/aevia/hit.mjs
node benchmarks/feasibility/run.mjs
node benchmarks/feasibility/ablation.mjs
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
- [Cross-session research and development log](docs/DEVLOG.md).
- [PRF](docs/PRF.md), [PAC](docs/PAC.md), [JRRS](docs/JRRS.md).
- Lean proves executable finite/world-indexed cut-checker soundness, packed-record bounds, abstract heap transition preservation, exact reachability, region and loop invariants. It does not yet prove
  that TS extraction, CIR lowering, BDD algorithms, layout checking or LLVM
  lowering implement the formal model correctly.
- CIR replay checks represented paths and actual heap edges, types, register and
  slot use, allocations/releases and loop boundaries. It is not a proof of
  HIR/CIR observational equivalence.
- JRRS implements bounded joint release scheduling and storage layout search;
  no global optimality, dynamic shapes or SMT claim.
- PAC caches and repairs exact graph witnesses across edits. Source dependency
  manifests are generated, but full incremental compiler queries remain open.
- The reference CIR interpreter executes explicit heap effects with bounded fuel.
  Differential tests compare interpreter, original JS and generated binaries.
- The bootstrap C bridge (src/cli.mjs) remains as an independent comparison
  baseline and is not the primary compiler.
