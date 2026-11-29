/- Finite or infinite abstract graph, independent of any solver. -/
universe u
variable {V : Type u}
inductive Reach (root : V → Prop) (edge : V → V → Prop) : V → Prop
  | root {v : V} : root v → Reach root edge v
  | step {a b : V} : Reach root edge a → edge a b → Reach root edge b

theorem cut_sound
    {root : V → Prop} {edge : V → V → Prop}
    {keep drop : V → Prop}
    (roots_kept : ∀ v, root v → keep v)
    (closed : ∀ a b, keep a → edge a b → keep b)
    (disjoint : ∀ v, keep v → ¬ drop v)
    {v : V} (r : Reach root edge v) : ¬ drop v := by
  have kept : keep v := by
    induction r with
    | root h => exact roots_kept _ h
    | step _ e ih => exact closed _ _ ih e
  exact disjoint v kept

/- This proves only graph cut soundness. Source extraction, resource progress,
   lowering and the Rust implementation are not yet machine-verified. -/
