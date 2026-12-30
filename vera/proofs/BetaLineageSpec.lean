/-
  A Vera Beta never takes work away again (vera/beta-lineage.mjs, .github/workflows/beta.yml).
  Vera Beta installs the highest build number, whatever branch it was built from. So each build is held against main and
  against the build before it: what those had is in the new one, or was named as left out on purpose.
-/
namespace BetaLineageSpec

variable {Work : Type}

/-- What a build has -/
abbrev Build (Work : Type) := Work → Prop

/-- The check a new build has to pass; `dropped`: named in a "Beta-drops:" line -/
structure Passes (main before new dropped : Build Work) : Prop where
  fromMain : ∀ w, main w → new w
  fromBefore : ∀ w, before w → new w ∨ dropped w

/-- Work that was in any beta is in every later one, unless one in between named it as left out -/
theorem keeps_work (beta main dropped : Nat → Build Work)
    (ok : ∀ n, Passes (main (n + 1)) (beta n) (beta (n + 1)) (dropped (n + 1)))
    (w : Work) (m d : Nat) (had : beta m w) :
    beta (m + d) w ∨ ∃ k, m < k ∧ k ≤ m + d ∧ dropped k w := by
  induction d with
  | zero => exact Or.inl had
  | succ d ih =>
    rcases ih with h | ⟨k, lo, hi, h⟩
    · rcases (ok (m + d)).fromBefore w h with h | h
      · exact Or.inl h
      · exact Or.inr ⟨m + d + 1, by omega, by omega, h⟩
    · exact Or.inr ⟨k, lo, by omega, h⟩

/-- With nothing named as left out, nothing is ever lost -/
theorem nothing_lost (beta main : Nat → Build Work)
    (ok : ∀ n, Passes (main (n + 1)) (beta n) (beta (n + 1)) (fun _ => False))
    (w : Work) (m d : Nat) (had : beta m w) : beta (m + d) w := by
  rcases keeps_work beta main (fun _ _ => False) ok w m d had with h | ⟨_, _, _, h⟩
  · exact h
  · exact h.elim

/-- Holding a build against main alone isn't enough: betas 347 and 348 (2026-12-29), where 348 was main itself -/
theorem main_alone_loses :
    ∃ main before new : Build Bool, (∀ w, main w → new w) ∧ ∃ w, before w ∧ ¬ new w :=
  ⟨fun w => w = true, fun _ => True, fun w => w = true, fun _ h => h, false, trivial, by simp⟩

/-- Nor against the last beta alone: 349 had all of 347 but not what main had got since -/
theorem before_alone_loses :
    ∃ main before new : Build Bool, (∀ w, before w → new w) ∧ ∃ w, main w ∧ ¬ new w :=
  ⟨fun _ => True, fun w => w = true, fun w => w = true, fun _ h => h, false, trivial, by simp⟩

/-! ## Which betas came before: the runs are read first, the tags after

  A run is `over` at some moment, and one that publishes has its tag `out` by then. -/

structure Run where
  out : Nat
  over : Nat
  tagged : out ≤ over

/-- A beta that publishes is seen: still running when the runs were read, or out when the tags were -/
theorem every_beta_seen (r : Run) (runsRead tagsRead : Nat) (order : runsRead ≤ tagsRead) :
    runsRead < r.over ∨ r.out ≤ tagsRead := by
  have := r.tagged
  omega

/-- The other way round one can slip through: it came out and was over between the two -/
theorem tags_first_misses :
    ∃ (r : Run) (tagsRead runsRead : Nat), tagsRead ≤ runsRead ∧ ¬ (runsRead < r.over ∨ r.out ≤ tagsRead) :=
  ⟨⟨2, 3, by omega⟩, 1, 4, by omega, by simp⟩

/-! ## A pull request merged into another one's branch

  It landed with the outer one only when the outer one's last commit still has it: a branch can be reset and used again. -/

/-- `inOuter`: the outer pull request's last commit has this one; `outerIn`: the outer one's merge is in the new beta -/
def landedThrough (inOuter outerIn : Bool) : Bool := inOuter && outerIn

theorem reused_branch_brings_nothing (outerIn : Bool) : landedThrough false outerIn = false := by
  simp [landedThrough]

end BetaLineageSpec
