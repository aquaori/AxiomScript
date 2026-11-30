# Formal boundary model

Lean now describes the abstract heap state (live set and edges), explicit
allocation, read, write and release transitions, and finite execution traces.
The cut restriction theorems preserve and reflect reachability from roots.
Exact frontier combines closed-set upper bounds with constructive lower-bound
reachability witnesses. The region theorems establish preservation of
non-interference under reclamation and fresh-region allocation. Loop invariant
and numeric byte-index theorems express two further compiler proof obligations.

These are relational specification lemmas. They are not proofs that the
TypeScript frontend, Rust lowering, CIR checker or LLVM machine code refine the
model. In particular the guarded alias lowering uses conservative unions and
the borrowed-buffer ABI trusts native caller allocation extent, while the
Node wrapper checks the view. Proofs of source evaluation, alias tags and
code generation remain open. No sorry/axiom is used by the new lemmas.
