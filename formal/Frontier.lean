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

/- Pointwise extension to predicate worlds: a cut can differ in every world. -/
theorem guarded_cut_sound {W : Type} {root : W → V → Prop}
    {edge : W → V → V → Prop} {keep drop : W → V → Prop}
    (roots_kept : ∀ w v, root w v → keep w v)
    (closed : ∀ w a b, keep w a → edge w a b → keep w b)
    (disjoint : ∀ w v, keep w v → ¬ drop w v)
    (w : W) (v : V) (r : Reach (root w) (edge w) v) : ¬ drop w v :=
  cut_sound (roots_kept w) (closed w) (disjoint w) r
