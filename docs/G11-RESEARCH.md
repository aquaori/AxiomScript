# G11 — Automatic Partitioning & Hybrid Execution

## Scope and implementation

The frozen G11 generated manifest (b07f03b) contains six whole-program families, four training inputs, three independent nominal inputs and four shifted inputs per family. The five configurations share original source and independent, rotated process timings. O0 is TypeScript transpiled to ordinary V8 ESM. This is a research prototype; this experiment is not a representative survey of JavaScript applications.

| Area | Implementation |
|---|---|
| A | AST/checker-based closed synchronous scalar function discovery; isolated source extraction and compiler verification; guarded original-body residual fallback. Relative ESM module graph and literal dynamic imports preserve module structure and live bindings. Transitive same-module direct-call groups use runtime binding identity guards (8cbe668). |
| B | CIR and Graph Node-API addons, existing checked batch ABI and new Graph batch ABI. Canonical fresh Float64Array output map loops fuse into one native batch; type/shape/length, shared buffer and identity constraints preserve fallback. Standalone QuickJS static archive + native CIR/Graph C ABI for single-module scalar entry; host-only eval/new Function/Map/exceptions. |
| C | Train-only cost model, low scalar eligibility and weak gain rejection; separate batch-only choice; candidates CIR, joint/inline, Graph generic/integer/profile/LocalGC; bounded child-process candidate measurement includes guard/counters, reservoir samples, near-tie RSS/binary/build preferences (242e35d, d88d017). No universal global optimum claim. |
| D | O0 host-only; O1 static heuristic, LLVM O1; O2 default LLVM O2 with valid explicit/adjacent profile reuse; O3 wider native/semantic-profile candidates; O4 active opt-in application training and LLVM shared-addon PGO candidate, plus ordinary candidates and fallback. Other existing compiler commands retain previous behavior. |

### CLI

```sh
node src/axs.mjs partition example.ts --level O2 --out build/app
node src/axs.mjs partition example.ts --level O4 --partition-train train.json --out build/trained
node src/axs.mjs partition example.ts --level O2 --partition-profile build/trained/profile.json --out build/reuse
node src/axs.mjs partition-project entry.ts --level O2 --out build/project
AXS_QUICKJS_DIR=/path/to/quickjs node src/axs.mjs quickjs-build example.ts --level O3 --entry run --out build/standalone
./build/standalone 20 101
```

Training manifest: `{"entry":"run","args":[[19],[31],[47],[67]]}`. O4 executes the developer's program in a child process; only use trusted code and inputs. An adjacent `example.ts.axs-profile.json` may be reused if source digest matches. Standalone CLI receives repeat count followed by scalar arguments; `s:` and `b:` prefixes encode string and boolean arguments. QuickJS requires a built static archive; CI pins bellard/quickjs at 1febd3c32a91a246a452428b33020a4a5ebc2c21. O4 shared addon PGO is distinct from the existing standalone LLVM PGO. Training samples never authorize changing language semantics.

## Verified first whole-program results

Run 46366904863, commit 7741f9d (before guarded call-group extraction and bounded worker), AMD EPYC 9V45. Semantic gate: 42 checks, auto partition, native/batch fallback, profile reuse, CLI, two-module relative ESM live bindings and literal dynamic import. All 30 builds and 210 configuration/input combinations completed correctly; 3 processes x 8 warmups x 12 timed samples.

| Level | Nominal geometric mean vs V8 | Nominal wins / 18 | Shift geometric mean | Shift wins / 24 |
|---|---:|---:|---:|---:|
| O0 | 1 | 0 | 1 | 0 |
| O1 | .38497 | 2 | .39885 | 3 |
| O2 | 1.15181 | 5 | 1.14825 | 5 |
| O3 | 1.17429 | 9 | 1.05280 | 11 |
| O4 | .95956 | 8 | .95791 | 8 |

Nominal family ratios (O2/O3/O4): heavy-scalar .994/1.090/1.088; tiny-scalar 1.044/1.042/1.029; batch-array 1.012/1.012/1.018; mixed-dynamic .911/.886/.945; graph 2.398/2.401/2.340; polymorphic 1.019/1.073/.309. O4 selected a Graph LLVM PGO candidate for mixed-dynamic, proving the shared module PGO path executed. The polymorphic regression is preserved; training-time wins are not guarantees. Initial O4 heavy/graph builds took 45.5/62.6 seconds (includes redundant batch measurement later removed); measured costs and negative results motivate bounded worker and call-group guards. O1 pure static heuristic is particularly risky for scalar JS on V8.

## Verified standalone QuickJS

Run 46367395393 quickjs job 141676156964, pinned upstream archive, all three complete programs and nine inputs passed. At input 101:

| Family | V8 ms | QuickJS host ms | QuickJS+AXS ms | vs host | vs V8 |
|---|---:|---:|---:|---:|---:|
| heavy-scalar | .47649 | 6.06073 | 1.53560 | 3.947 | .310 |
| mixed-dynamic | .16304 | 3.86416 | .13522 | 28.577 | 1.206 |
| polymorphic | .09904 | 1.25890 | .32090 | 3.923 | .309 |

Shifted polymorphic input -3: 300 native and 300 fallback dispatches, 2.22647 ms vs QuickJS 2.65208 ms and V8 .22926 ms. All samples exact for tested scalar outputs. This is an actual standalone machine-code+QuickJS executable, not N-API or a JS interpreter embedded in V8. QuickJS itself executes the residual dynamic constructs, not native eval compilation.

## Limits and remaining validation

Native groups require checked scalar inputs/outputs and closed, nonrecursive calls; no native arbitrary dynamic object ABI, cross-module native fusion, general loop/basic-block extraction, package resolution, CommonJS support, source-text reflection equivalence, hostile intrinsic mutation, or all npm applications. Shared typed arrays and noncanonical map loops fall back. Source byte count and selected dispatches are reported; dispatch counts do not measure whole-program hotspot time. Profile candidate timing is noisy and not a formal semantic equivalence proof. O4 project-wide active training and QuickJS profile-guided O4 are not implemented. QuickJS supports single ESM module, no Node APIs or module loader. G11 real-source test uses unchanged pinned d3-array modules with a custom driver, not an official full-package or Octane score.

First full result: https://github.com/aquaori/AxiomScript/actions/runs/46366904863
QuickJS: https://github.com/aquaori/AxiomScript/actions/runs/46367395393
Call-group validation: https://github.com/aquaori/AxiomScript/actions/runs/46367629295
Latest worker/measurement revision d88d017: https://github.com/aquaori/AxiomScript/actions/runs/46367935886 (latest full study not yet confirmed when this record was written).
No main merge, no release, no AI API credentials.

## Final checkpoint d88d017 (2026-11-30)

Both jobs in [46367935886](https://github.com/aquaori/AxiomScript/actions/runs/46367935886) completed successfully. Intel Xeon 6975P-C whole-program runner. 44 semantic checks, 30/30 builds, 210/210 exact configuration/input results. Three independent processes, eight warmups and twelve measured samples per process.

| Level | Held-out geometric mean vs V8 | Wins /18 | Shift geometric mean | Wins /24 |
|---|---:|---:|---:|---:|
| O0 | 1 | 0 | 1 | 0 |
| O1 | .38942 | 3 | .40417 | 4 |
| O2 | 1.21518 | 7 | 1.19383 | 7 |
| O3 | 1.58334 | 16 | 1.33452 | 17 |
| O4 | 1.60026 | 15 | 1.33010 | 16 |

O4 selected a shared-addon LLVM-PGO candidate for the heavy-scalar and graph run functions. O3/O4 selected two native functions for heavy-scalar and graph, one for tiny-scalar/mixed-dynamic/polymorphic, and batch-only fusion for batch-array. The O4 six-family build range was 1.99–6.20 s; O3 1.56–4.70 s, O2 .319–1.093 s. These are end-to-end builds on this runner, not a controlled cross-runner compiler-time ablation. The unprofiled O1 static heuristic remains a major counterexample. O4 is not uniformly better than O3, particularly on shifted inputs. Original pinned d3-array deviation.js/variance.js/mean.js/sum.js plus driver: five ESM modules; three inputs at O0/O2/O3 exact, all zero native functions and zero fused loops. O2/O3 ratios .999–1.0053, effectively baseline; no real-source acceleration claim.

QuickJS job also passed all nine whole-program inputs. At n=101: hybrid / pure QuickJS speedups heavy-scalar 3.005x, mixed-dynamic 20.110x, polymorphic 2.951x; hybrid / V8 .307x/.959x/.298x. Unlike the earlier runner, mixed-dynamic did not beat V8 on this runner; no cross-machine speed superiority claim. Shifted polymorphic -3: 300 native/300 fallback calls, exact output, 1.138x vs QuickJS, .105x vs V8. Both historical and final data retained. G11's implemented restricted research scope is validated; remaining general dynamic ABI, full ecosystem, general block-level partition, and formal end-to-end proof remain open.
