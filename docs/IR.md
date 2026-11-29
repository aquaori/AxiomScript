# HIR / CIR prototype v1

The Rust compiler accepts a versioned HIR extracted by the TypeScript compiler API.
It lowers to a structured CIR with explicit allocation, scalar field loads/stores,
symbolic reference reads, release sets, typed scalar registers, and loop slots.
A separate verifier reconstructs the heap from instructions and checks each
represented path: all object accesses are live, cut edges are closed, allocation
and release are balanced on return/backedge, slots and registers have valid types,
and calls obey scalar signatures.

Direct LLVM IR emission consumes the verifier's checked wrapper. Native objects
use malloc/free (unless eliminated by LLVM); wasm uses fixed entry-block stack
slots, reused across loop iterations. Object reference identities are statically
resolved; they need no physical pointer fields in this subset. Scalar fields use
conservative fixed offsets. The native executable has a small C CLI ABI wrapper,
not C-translated function bodies.

Supported additions over bootstrap: local scalar calls including recursion,
while and simple for loops, scalar loop-carried state, loop-local objects including
cycles, branch-local reclamation, and compound scalar assignments. A loop with
live outer heap, escaping object, early return, unsupported dynamic behavior, or
a path budget failure is rejected. Recursive functions have no total stack bound
guarantee. The path-specialized lowering is not yet scalable symbolic PRF over
arbitrary loops; the separately implemented finite-world solver is exercised on
concrete path graphs.

Independent CIR verification is not a proof of HIR-to-CIR semantic equivalence.
The frontend, lowerer, LLVM translation and runtime/ABI remain trusted. Numerical
semantics are tested against JS with NaN, infinities and negative zero; no fast-math
flags are emitted. Resource progress is only established within this bounded
model, not for arbitrary external inputs or recursive programs.

Run:
- cargo build --release --bins
- npm install
- node src/axs.mjs build examples/loops.ts --target native --entry cyclicLoop --out build/loop
- node src/axs.mjs build examples/loops.ts --target wasm --out build/loops.wasm
- npm run test:ir
