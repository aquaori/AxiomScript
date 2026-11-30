import Lean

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


/- A closed retained set preserves all root observations of the original graph. -/
theorem restriction_preserves_reach
    {root : V → Prop} {edge : V → V → Prop} {keep : V → Prop}
    (roots_kept : ∀ v, root v → keep v)
    (closed : ∀ a b, keep a → edge a b → keep b)
    {v : V} (r : Reach root edge v) :
    Reach root (fun a b => edge a b ∧ keep a ∧ keep b) v ∧ keep v := by
  induction r with
  | root h => exact ⟨Reach.root h, roots_kept _ h⟩
  | step r e ih =>
    have kb := closed _ _ ih.2 e
    exact ⟨Reach.step ih.1 ⟨e, ih.2, kb⟩, kb⟩

theorem restriction_reflects_reach
    {root : V → Prop} {edge : V → V → Prop} {keep : V → Prop}
    {v : V} (r : Reach root (fun a b => edge a b ∧ keep a ∧ keep b) v) :
    Reach root edge v := by
  induction r with
  | root h => exact Reach.root h
  | step _ e ih => exact Reach.step ih e.1

/- A cut certificate and constructive lower-bound witnesses give exactness. -/
theorem exact_frontier
    {root : V → Prop} {edge : V → V → Prop} {keep : V → Prop}
    (roots_kept : ∀ v, root v → keep v)
    (closed : ∀ a b, keep a → edge a b → keep b)
    (witness : ∀ v, keep v → Reach root edge v)
    (v : V) : keep v ↔ Reach root edge v :=
  ⟨witness v, fun r => (restriction_preserves_reach roots_kept closed r).2⟩

namespace AXSModel
structure Heap (V : Type u) where
  live : V → Prop
  edge : V → V → Prop

def Heap.Valid (h : Heap V) : Prop :=
  ∀ a b, h.edge a b → h.live a ∧ h.live b

def Heap.reclaim (h : Heap V) (keep : V → Prop) : Heap V :=
  ⟨fun v => h.live v ∧ keep v,
   fun a b => h.edge a b ∧ keep a ∧ keep b⟩

def Heap.allocate (h : Heap V) (v : V) : Heap V :=
  ⟨fun a => h.live a ∨ a = v, h.edge⟩

/- Relational model of explicit allocation, memory access, edge updates and cuts.
   This is a specification, not an extraction of the Rust checker. -/
inductive Step : Heap V → Heap V → Prop
  | alloc (h : Heap V) (v : V) (fresh : ¬ h.live v) :
      Step h (h.allocate v)
  | read (h : Heap V) (v : V) (live : h.live v) : Step h h
  | write (h : Heap V) (e : V → V → Prop)
      (endpoints : ∀ a b, e a b → h.live a ∧ h.live b) :
      Step h ⟨h.live, e⟩
  | release (h : Heap V) (keep : V → Prop)
      (closed : ∀ a b, keep a → h.edge a b → keep b) :
      Step h (h.reclaim keep)

theorem step_preserves {a b : Heap V} (s : Step a b)
    (valid : a.Valid) : b.Valid := by
  cases s with
  | alloc v fresh =>
    intro x y e
    have p := valid x y e
    exact ⟨Or.inl p.1, Or.inl p.2⟩
  | read v live => exact valid
  | write e endpoints => exact endpoints
  | release keep closed =>
    intro x y e
    have p := valid x y e.1
    exact ⟨⟨p.1, e.2.1⟩, ⟨p.2, e.2.2⟩⟩

inductive Trace : Heap V → Heap V → Prop
  | nil (h : Heap V) : Trace h h
  | cons {a b c : Heap V} : Step a b → Trace b c → Trace a c

theorem trace_preserves {a b : Heap V} (t : Trace a b) :
    a.Valid → b.Valid := by
  induction t with
  | nil h => exact fun v => v
  | cons s _ ih => exact fun v => ih (step_preserves s v)

theorem retained_edge_unchanged (h : Heap V) (keep : V → Prop)
    (closed : ∀ a b, keep a → h.edge a b → keep b)
    (a b : V) (ka : keep a) :
    (h.reclaim keep).edge a b ↔ h.edge a b := by
  constructor
  · exact fun e => e.1
  · exact fun e => ⟨e, ka, closed a b ka e⟩

/- The storage certificate is an injection on simultaneous live objects.
   This is the exact condition for sharing a region without overlap. -/
def RegionSafe (live : V → Prop) (region : V → Nat) : Prop :=
  ∀ a b, live a → live b → region a = region b → a = b

theorem release_preserves_regions (h : Heap V) (keep : V → Prop)
    (region : V → Nat) (safe : RegionSafe h.live region) :
    RegionSafe (h.reclaim keep).live region := by
  intro a b ha hb eq
  exact safe a b ha.1 hb.1 eq

theorem allocation_preserves_regions (h : Heap V) (v : V)
    (region : V → Nat) (safe : RegionSafe h.live region)
    (fresh_region : ∀ a, h.live a → region a ≠ region v) :
    RegionSafe (h.allocate v).live region := by
  intro a b ha hb eq
  rcases ha with ha | ha
  · rcases hb with hb | hb
    · exact safe a b ha hb eq
    · subst b
      exact False.elim (fresh_region a ha eq)
  · rcases hb with hb | hb
    · subst a
      exact False.elim (fresh_region b hb eq.symm)
    · exact ha.trans hb.symm

/- Inductive loop boundary contract. It covers every finite iteration count,
   not termination and not the derivation of the invariant from TS. -/
theorem loop_invariant {S : Type} (I : S → Prop) (body : S → S)
    (preserve : ∀ s, I s → I (body s)) (s : S) (initial : I s)
    (n : Nat) : I (Nat.rec s (fun _ x => body x) n) := by
  induction n with
  | zero => exact initial
  | succ n ih => exact preserve _ ih

theorem index_byte_bound (i n : Nat) (h : i < n) :
    8 * i + 8 ≤ 8 * n := by
  have p := Nat.mul_le_mul_left 8 (Nat.succ_le_of_lt h)
  simpa [Nat.mul_succ] using p

end AXSModel


/- A conservative union of finite reference domains cannot lose concrete reachability. -/
theorem reach_mono
    {r₁ r₂ : V → Prop} {e₁ e₂ : V → V → Prop}
    (roots : ∀ v, r₁ v → r₂ v)
    (edges : ∀ a b, e₁ a b → e₂ a b)
    {v : V} (h : Reach r₁ e₁ v) : Reach r₂ e₂ v := by
  induction h with
  | root h => exact Reach.root (roots _ h)
  | step _ h ih => exact Reach.step ih (edges _ _ h)

theorem may_edge_cut_sound
    {r₁ r₂ : V → Prop} {e₁ e₂ : V → V → Prop}
    {keep drop : V → Prop}
    (roots : ∀ v, r₁ v → r₂ v)
    (edges : ∀ a b, e₁ a b → e₂ a b)
    (roots_kept : ∀ v, r₂ v → keep v)
    (closed : ∀ a b, keep a → e₂ a b → keep b)
    (disjoint : ∀ v, keep v → ¬ drop v)
    {v : V} (h : Reach r₁ e₁ v) : ¬ drop v :=
  cut_sound roots_kept closed disjoint (reach_mono roots edges h)

theorem tag_dispatch_exact {A : Type} (tag : V → Nat)
    (inj : ∀ a b, tag a = tag b → a = b)
    (field : V → A) (a b : V) (fallback : A) :
    (if tag a = tag b then field b else fallback) =
    (if tag a = tag b then field a else fallback) := by
  by_cases h : tag a = tag b
  · have eq := inj a b h
    subst b
    simp
  · simp [h]

theorem nonnull_guard (r : Option V) (h : r ≠ none) :
    ∃ v, r = some v := by
  cases r with
  | none => exact False.elim (h rfl)
  | some v => exact ⟨v, rfl⟩


/- Executable finite cut checker. Its acceptance theorem uses the actual
   boolean list traversal rather than assuming closure as an axiom. -/
namespace ExecutableCut

def all (xs : List α) (p : α → Bool) : Bool :=
  match xs with
  | [] => true
  | x :: rest => p x && all rest p

theorem all_sound (xs : List α) (p : α → Bool)
    (h : all xs p = true) (x : α) (mem : x ∈ xs) : p x = true := by
  induction xs with
  | nil => simp at mem
  | cons a rest ih =>
    have both : p a = true ∧ all rest p = true := by
      simpa [all] using h
    rcases List.mem_cons.mp mem with eq | tail
    · subst x
      exact both.1
    · exact ih both.2 tail

def check (roots : List V) (edges : List (V × V))
    (drop : List V) (keep : V → Bool) : Bool :=
  all roots keep &&
  all edges (fun e => !keep e.1 || keep e.2) &&
  all drop (fun v => !keep v)

theorem checked_sound (roots : List V) (edges : List (V × V))
    (drop : List V) (keep : V → Bool)
    (accepted : check roots edges drop keep = true)
    {v : V} (reachable : Reach (fun a => a ∈ roots)
      (fun a b => (a,b) ∈ edges) v) :
    v ∉ drop := by
  have checks : (all roots keep = true ∧
      all edges (fun e => !keep e.1 || keep e.2) = true) ∧
      all drop (fun a => !keep a) = true := by
    simpa [check, Bool.and_eq_true] using accepted
  have kept : keep v = true := by
    induction reachable with
    | root h => exact all_sound roots keep checks.1.1 _ h
    | step _ e ih =>
      have valid := all_sound edges (fun e => !keep e.1 || keep e.2) checks.1.2 _ e
      simpa [ih] using valid
  intro member
  have absent := all_sound drop (fun a => !keep a) checks.2 v member
  simp [kept] at absent

/- A predicate-indexed certificate must validate each world separately;
   correlations cannot be discarded before checking. -/
def checkWorlds (worlds : List W) (roots : W → List V)
    (edges : W → List (V × V)) (drop : W → List V)
    (keep : W → V → Bool) : Bool :=
  all worlds (fun w => check (roots w) (edges w) (drop w) (keep w))

theorem checked_world_sound (worlds : List W) (roots : W → List V)
    (edges : W → List (V × V)) (drop : W → List V)
    (keep : W → V → Bool)
    (h : checkWorlds worlds roots edges drop keep = true)
    (w : W) (member : w ∈ worlds) {v : V}
    (r : Reach (fun a => a ∈ roots w) (fun a b => (a,b) ∈ edges w) v) :
    v ∉ drop w :=
  checked_sound (roots w) (edges w) (drop w) (keep w)
    (all_sound worlds _ h w member) r

#eval check ([0] : List Nat) [(0,1)] [2] (fun i => i < 2)
#eval check ([0] : List Nat) [(0,1)] [1] (fun i => i == 0)

end ExecutableCut


namespace PackedRecord
/- Actual bounds check used by the record-load lowering:
   count = length / stride, length % stride = 0, i < count, field < stride.
   This theorem covers the integer offset and eight-byte scalar access,
   assuming the host supplies an allocation of length * 8 bytes. -/
theorem element_bound (i field stride count : Nat)
    (hi : i < count) (hf : field < stride) :
    i * stride + field < count * stride := by
  have h₁ : i * stride + field < i * stride + stride :=
    Nat.add_lt_add_left hf _
  have h₂ : (i + 1) * stride ≤ count * stride :=
    Nat.mul_le_mul_right stride (Nat.succ_le_of_lt hi)
  rw [Nat.add_mul, Nat.one_mul] at h₂
  exact Nat.lt_of_lt_of_le h₁ h₂

theorem byte_bound (i field stride count : Nat)
    (hi : i < count) (hf : field < stride) :
    8 * (i * stride + field) + 8 ≤ 8 * (count * stride) :=
  AXSModel.index_byte_bound _ _ (element_bound i field stride count hi hf)

end PackedRecord


namespace OwnedInduction
/- Integer model of the bounded owned-array loop. IEEE-754 exactness of
   integer arithmetic in this range and correspondence to CIR remain separate
   refinement obligations. -/
theorem forward_initial (len : Int) (h : 0 ≤ len) : 0 ≤ (0 : Int) ∧ 0 ≤ len :=
  ⟨Int.le_refl 0, h⟩

theorem forward_step (len i : Int) (h₀ : 0 ≤ i) (h₁ : i < len)
    (cap : len ≤ 4096) :
    0 ≤ i ∧ i < len ∧ 0 ≤ i + 1 ∧ i + 1 ≤ len ∧ i + 1 ≤ 4096 := by
  omega

theorem reverse_initial (len : Int) (h₀ : 0 ≤ len) (h₁ : len ≤ 4096) :
    -1 ≤ len - 1 ∧ len - 1 < len ∧ len - 1 ≤ 4095 := by
  omega

theorem reverse_step (len i : Int) (h₀ : 0 ≤ i) (h₁ : i < len)
    (cap : len ≤ 4096) :
    -1 ≤ i - 1 ∧ i - 1 < len ∧ i < 4096 := by
  omega

def writeAt (a : Nat → α) (i : Nat) (v : α) : Nat → α :=
  fun k => if k = i then v else a k

def fill (n : Nat) (a : Nat → α) (v : Nat → α) : Nat → α :=
  match n with
  | 0 => a
  | n + 1 => writeAt (fill n a v) n (v n)

theorem fill_written (n : Nat) (a v : Nat → α) (i : Nat)
    (h : i < n) : fill n a v i = v i := by
  induction n with
  | zero => omega
  | succ n ih =>
    by_cases e : i = n
    · simp [fill, writeAt, e]
    · have less : i < n := by omega
      simp [fill, writeAt, e, ih less]

theorem initial_contents_unobservable (n : Nat) (a b v : Nat → α)
    (i : Nat) (h : i < n) : fill n a v i = fill n b v i :=
  (fill_written n a v i h).trans (fill_written n b v i h).symm

end OwnedInduction


namespace DynamicRegion
/- A handle is a shape/region identifier and a one-based row number.
   Its physical address is deliberately absent from the abstract identity. -/
structure Handle where
  region : Nat
  row : Nat
  deriving DecidableEq

def Live (len : Nat → Nat) (h : Handle) : Prop :=
  0 < h.row ∧ h.row ≤ len h.region

theorem grow_preserves_handle (a b : Nat → Nat) (h : Handle)
    (same : ∀ r, a r = b r) : Live a h ↔ Live b h := by
  simp [Live, same h.region]

theorem fresh_row (len r : Nat) : ¬ (len + 1 ≤ len) := by
  omega

theorem typed_offset_bound (row len : Nat) (h₀ : 0 < row)
    (h₁ : row ≤ len) : row - 1 < len := by
  omega

theorem rollback_cut_safe
    (mark : Nat → Nat) (roots : Handle → Prop)
    (edge : Handle → Handle → Prop)
    (root_old : ∀ h, roots h → Live mark h)
    (old_closed : ∀ a b, Live mark a → edge a b → Live mark b)
    (h : Handle) (reachable : Reach roots edge h) :
    Live mark h :=
  (restriction_preserves_reach root_old old_closed reachable).2

/- A layout gives one observation function for every logical cell. If each
   representation reads back the same logical cell, layout choice cannot
   change a read; this does not prove the C implementation. -/
theorem layout_read_equivalent {F A : Type}
    (logical aos soa : Handle → F → A)
    (ha : ∀ h f, aos h f = logical h f)
    (hs : ∀ h f, soa h f = logical h f)
    (h : Handle) (f : F) : aos h f = soa h f :=
  (ha h f).trans (hs h f).symm
end DynamicRegion


namespace BoundedAge
/- A zero-based physical slot is a function of the newest row and its
   logical age. The checked compiler must separately establish the age
   invariant over all roots. These lemmas do not establish that invariant. -/
def slot (cap newest age : Nat) : Nat :=
  if age ≤ newest then newest - age else cap + newest - age

def advance (cap newest : Nat) : Nat :=
  if newest + 1 = cap then 0 else newest + 1

theorem slot_bound (cap newest age : Nat)
    (hn : newest < cap) (ha : age < cap) :
    slot cap newest age < cap := by
  unfold slot
  split <;> omega

theorem slot_injective (cap newest a b : Nat)
    (hn : newest < cap) (ha : a < cap) (hb : b < cap)
    (eq : slot cap newest a = slot cap newest b) : a = b := by
  unfold slot at eq
  split at eq <;> split at eq <;> omega

theorem advance_bound (cap newest : Nat) (hn : newest < cap) :
    advance cap newest < cap := by
  unfold advance
  split <;> omega

theorem surviving_row (cap newest age : Nat)
    (hn : newest < cap) (ha : age + 1 < cap) :
    slot cap (advance cap newest) (age + 1) = slot cap newest age := by
  unfold advance slot
  split <;> split <;> split <;> omega

theorem overwrite_excludes_survivor (cap newest age : Nat)
    (hn : newest < cap) (ha : age + 1 < cap) :
    slot cap newest age ≠ advance cap newest := by
  have h := surviving_row cap newest age hn ha
  intro he
  have hzero : slot cap (advance cap newest) 0 = advance cap newest := by simp [slot]
  have eq : slot cap (advance cap newest) (age + 1) = slot cap (advance cap newest) 0 :=
    h.trans (he.trans hzero.symm)
  have bad := slot_injective cap (advance cap newest) (age + 1) 0 (advance_bound cap newest hn) ha (by omega) eq
  omega
end BoundedAge


namespace BoundedAge
theorem pinned_prefix_disjoint (cap newest age : Nat)
    (hn : newest < cap) (ha : age < cap) :
    0 < 1 + slot cap newest age ∧ 1 + slot cap newest age < cap + 1 := by
  have hb := slot_bound cap newest age hn ha
  omega
end BoundedAge

namespace ClosedGeneration
/- Abstract proof for the two-generation heterogeneous ring.
   Every root at an allocation boundary is from the current or previous
   generation, and all edges preserve generation. This proves that the
   preceding physical slot is not reachable when reused. The HIR
   recognizer and its native lowering are separate refinement obligations. -/
theorem reachable_recent {H : Type} (generation : H → Nat)
    (now : Nat) (root : H → Prop) (edge : H → H → Prop)
    (hr : ∀ h, root h → now ≤ generation h + 1)
    (he : ∀ a b, edge a b → generation a = generation b)
    {h : H} (r : Reach root edge h) :
    now ≤ generation h + 1 := by
  induction r with
  | root h => exact hr _ h
  | step _ e ih =>
    rw [← he _ _ e]
    exact ih

theorem reused_generation_unreachable {H : Type} (generation : H → Nat)
    (now : Nat) (root : H → Prop) (edge : H → H → Prop)
    (hr : ∀ h, root h → now ≤ generation h + 1)
    (he : ∀ a b, edge a b → generation a = generation b)
    (h : H) (old : generation h + 2 ≤ now) :
    ¬ Reach root edge h := by
  intro r
  have recent := reachable_recent generation now root edge hr he r
  omega
end ClosedGeneration
