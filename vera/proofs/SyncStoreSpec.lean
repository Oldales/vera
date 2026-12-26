/-
  How the sync service stores an account (vera/sync/worker/store.js, vera/sync/worker/index.js, vera/sync/store.sql).

  All of an account's entries are one row: a save reads it, works out what it becomes, and puts that in its place only
  when it is still the row that was read (`rev`). Otherwise it starts again. So a save writes one row however many
  things changed, and D1's free plan counts rows. Entries from before this are one row each in `entries`: they are taken
  in with the first save and then deleted.

  What has to hold:
  * `same_rev_same_doc`, `save_on_what_is_there`: a save that goes in was worked out from what the account had at that
    moment, also when the account was deleted and made again in between. Every check done on what was read (size, times,
    encryption) is therefore a check on what is stored.
  * `absorb_newest`, `absorb_again`, `absorbed_row_can_go`, `old_row_never_returns`: taking in the old rows keeps the newest of
    each, can be done twice, and deleting what was taken in afterwards loses nothing.
  * `split_join`: the values come back out of the row as they went in.
  * `nothing_new_needs_no_values`: a device that is up to date is answered without reading the values.
  * `pruned_was_away`: an account is only cleared after the whole time without a sync, though its last visit is noted
    once a week.
-/

namespace SyncStore

-- One row, replaced only while it is still the one that was read -----------------------------------------------------

structure Stored (α : Type) where
  rev : Nat
  doc : α

/-- The account's row, and the highest `rev` it ever had. -/
structure World (α : Type) where
  row : Option (Stored α)
  high : Nat

/-- What can happen to it. A new row's `rev` starts at the clock in milliseconds (`fresh`), which has passed every `rev`
    it had before: an account is saved far less than once a millisecond. -/
inductive Step {α : Type} : World α → World α → Prop
  | save (r : Stored α) (h : Nat) (d : α) (hr : r.rev ≤ h) :
      Step ⟨some r, h⟩ ⟨some ⟨r.rev + 1, d⟩, max h (r.rev + 1)⟩
  | delete (r : Option (Stored α)) (h : Nat) : Step ⟨r, h⟩ ⟨none, h⟩
  | create (h now : Nat) (d : α) (fresh : h < now) : Step ⟨none, h⟩ ⟨some ⟨now, d⟩, now⟩

inductive Steps {α : Type} : World α → World α → Prop
  | none (w : World α) : Steps w w
  | more {a b c : World α} : Steps a b → Step b c → Steps a c

/-- Since the row `r` was read: it is still there, or everything after it has a higher `rev`. -/
def Since {α : Type} (r : Stored α) (w : World α) : Prop :=
  r.rev ≤ w.high ∧ (∀ s, w.row = some s → s.rev ≤ w.high) ∧ ((w.row = some r) ∨ (∀ s, w.row = some s → r.rev < s.rev))

theorem since_step {α : Type} (r : Stored α) {a b : World α} (h : Since r a) (st : Step a b) : Since r b := by
  obtain ⟨h1, h2, h3⟩ := h
  cases st with
  | save q hi d hq =>
    refine ⟨by simp only [] at h1 ⊢; omega, ?_, Or.inr ?_⟩
    · intro s hs; simp only [Option.some.injEq] at hs; subst hs; simp only []; omega
    · intro s hs
      simp only [Option.some.injEq] at hs; subst hs
      rcases h3 with h3 | h3
      · simp only [Option.some.injEq] at h3; subst h3; simp only []; omega
      · have := h3 q rfl; simp only []; omega
  | delete q hi => exact ⟨h1, by intro s hs; simp at hs, Or.inr (by intro s hs; simp at hs)⟩
  | create hi now d fresh =>
    refine ⟨by simp only [] at h1 ⊢; omega, ?_, Or.inr ?_⟩
    · intro s hs; simp only [Option.some.injEq] at hs; subst hs; simp
    · intro s hs; simp only [Option.some.injEq] at hs; subst hs; simp only [] at h1 ⊢; omega

theorem since_steps {α : Type} (r : Stored α) {a b : World α} (h : Since r a) (st : Steps a b) : Since r b := by
  induction st with
  | none => exact h
  | more _ s ih => exact since_step r ih s

/-- The same `rev` later on: the very same row. -/
theorem same_rev_same_doc {α : Type} (r s : Stored α) (h : Nat) (hr : r.rev ≤ h) (w : World α)
    (st : Steps ⟨some r, h⟩ w) (hs : w.row = some s) (hv : s.rev = r.rev) : s = r := by
  have start : Since r ⟨some r, h⟩ := ⟨hr, by intro q hq; simp only [Option.some.injEq] at hq; subst hq; exact hr, Or.inl rfl⟩
  obtain ⟨_, _, h3⟩ := since_steps r start st
  rcases h3 with h3 | h3
  · rw [hs] at h3; exact Option.some.inj h3
  · have := h3 s hs; omega

/-- `UPDATE … WHERE rev = <the one read>`: what `plan` makes of what was read. -/
def put {α : Type} (plan : α → α) (read : Stored α) (w : World α) : Option (Stored α) :=
  match w.row with
  | some s => if s.rev = read.rev then some ⟨s.rev + 1, plan read.doc⟩ else none
  | none => none

/-- When it goes in, it is what `plan` makes of what is there now. -/
theorem save_on_what_is_there {α : Type} (plan : α → α) (r : Stored α) (h : Nat) (hr : r.rev ≤ h) (w : World α)
    (st : Steps ⟨some r, h⟩ w) (out : Stored α) (hp : put plan r w = some out) :
    ∃ s, w.row = some s ∧ out.doc = plan s.doc := by
  unfold put at hp
  cases hw : w.row with
  | none => simp [hw] at hp
  | some s =>
    simp only [hw] at hp
    split at hp
    · rename_i hv
      have := same_rev_same_doc r s h hr w st hw hv
      subst this
      exact ⟨s, rfl, by rw [← Option.some.inj hp]⟩
    · simp at hp

-- The rows from before ----------------------------------------------------------------------------------------------------

structure Entry where
  t : Nat
  v : Nat
deriving DecidableEq

abbrev Entries := Nat → Option Entry

/-- The newest of the two for each key; the account's own on a tie. -/
def absorb (doc old : Entries) : Entries := fun k =>
  match doc k, old k with
  | some d, some o => if d.t < o.t then some o else some d
  | none, o => o
  | d, none => d

theorem absorb_newest (doc old : Entries) (k : Nat) (e : Entry) (h : doc k = some e ∨ old k = some e) :
    ∃ r, absorb doc old k = some r ∧ e.t ≤ r.t := by
  unfold absorb
  cases hd : doc k <;> cases ho : old k <;> simp only [hd, ho] at h ⊢
  · simp at h
  · rcases h with h | h
    · simp at h
    · exact ⟨_, rfl, by rw [Option.some.inj h]; exact Nat.le_refl _⟩
  · rcases h with h | h
    · exact ⟨_, rfl, by rw [Option.some.inj h]; exact Nat.le_refl _⟩
    · simp at h
  · rename_i d o
    split
    · rcases h with h | h
      · exact ⟨_, rfl, by rw [← Option.some.inj h]; omega⟩
      · exact ⟨_, rfl, by rw [Option.some.inj h]; exact Nat.le_refl _⟩
    · rcases h with h | h
      · exact ⟨_, rfl, by rw [Option.some.inj h]; exact Nat.le_refl _⟩
      · exact ⟨_, rfl, by rw [← Option.some.inj h]; omega⟩

/-- The rows are deleted after the save, in a call of their own. When that didn't happen they are taken in again: the
    same. -/
theorem absorb_again (doc old : Entries) : absorb (absorb doc old) old = absorb doc old := by
  funext k
  unfold absorb
  cases hd : doc k <;> cases ho : old k <;> simp
  rename_i d o
  by_cases h : d.t < o.t <;> simp [h]

/-- Also when the account has moved on since. -/
theorem old_row_never_returns (doc old : Entries) (k : Nat) (d o : Entry) (hd : doc k = some d) (ho : old k = some o)
    (h : o.t ≤ d.t) : absorb doc old k = some d := by
  unfold absorb
  simp only [hd, ho]
  have : ¬ d.t < o.t := by omega
  simp [this]

def without (old : Entries) (key : Nat) : Entries := fun k => if k = key then none else old k

/-- Deleting a row the account has by now changes nothing. -/
theorem absorbed_row_can_go (doc old : Entries) (key : Nat) (d o : Entry) (hd : doc key = some d) (ho : old key = some o)
    (h : o.t ≤ d.t) : absorb doc (without old key) = absorb doc old := by
  funext k
  by_cases hk : k = key
  · subst hk
    rw [old_row_never_returns doc old k d o hd ho h]
    simp [absorb, without, hd]
  · simp [absorb, without, hk]

-- The values, one a line --------------------------------------------------------------------------------------------------

/-- `sep`: the line break. JSON has none in it. -/
def join (sep : Nat) : List (List Nat) → List Nat
  | [] => []
  | [x] => x
  | x :: xs => x ++ sep :: join sep xs

def split (sep : Nat) : List Nat → List (List Nat)
  | [] => [[]]
  | c :: cs =>
    if c = sep then [] :: split sep cs
    else match split sep cs with
      | [] => [[c]]
      | x :: xs => (c :: x) :: xs

theorem split_ne (sep : Nat) (l : List Nat) : split sep l ≠ [] := by
  cases l with
  | nil => simp [split]
  | cons c cs => unfold split; split <;> (try split) <;> simp

theorem split_plain (sep : Nat) (x : List Nat) (h : sep ∉ x) : split sep x = [x] := by
  induction x with
  | nil => rfl
  | cons c cs ih =>
    simp only [List.mem_cons, not_or] at h
    have hc : c ≠ sep := fun e => h.1 e.symm
    simp [split, hc, ih h.2]

theorem split_first (sep : Nat) (x rest : List Nat) (h : sep ∉ x) : split sep (x ++ sep :: rest) = x :: split sep rest := by
  induction x with
  | nil => simp [split]
  | cons c cs ih =>
    simp only [List.mem_cons, not_or] at h
    have hc : c ≠ sep := fun e => h.1 e.symm
    simp [split, hc, ih h.2]

theorem split_join (sep : Nat) (xs : List (List Nat)) (hne : xs ≠ []) (h : ∀ x ∈ xs, sep ∉ x) :
    split sep (join sep xs) = xs := by
  induction xs with
  | nil => exact absurd rfl hne
  | cons x rest ih =>
    cases rest with
    | nil => exact split_plain sep x (h x (by simp))
    | cons y ys =>
      show split sep (x ++ sep :: join sep (y :: ys)) = x :: y :: ys
      rw [split_first sep x _ (h x (by simp)), ih (by simp) (fun z hz => h z (by simp [hz]))]

-- A device that is up to date -----------------------------------------------------------------------------------------------

/-- `newest`: the latest time any entry was stored. A device asks for what was stored after `since`. -/
theorem nothing_new_needs_no_values (stored : List Nat) (newest since : Nat) (hn : ∀ s ∈ stored, s ≤ newest)
    (h : newest ≤ since) : stored.filter (fun s => decide (since < s)) = [] := by
  apply List.filter_eq_nil_iff.mpr
  intro s hs
  have := hn s hs
  simp; omega

-- The last visit, noted once a week ---------------------------------------------------------------------------------------

/-- `seen`: the noted visit; `last`: the real one. It is noted again once `throttle` has passed, so it is less than that
    behind. The clean-up counts `idle` and that much more: nothing goes before `idle` without a visit. -/
theorem pruned_was_away (seen last now idle throttle : Nat) (hb : last < seen + throttle)
    (hp : seen + idle + throttle < now) : idle < now - last := by omega

/-- And it goes at the latest that much later. -/
theorem away_is_pruned (seen last now idle throttle : Nat) (hs : seen ≤ last) (h : last + idle + throttle < now) :
    seen + idle + throttle < now := by omega

/-- So the shortest absence after which a device must ask whether its account was cleared stays 89 days. -/
theorem cleared_is_noticed (seen last now idle : Nat) (hb : last < seen + 7) (hi : 90 ≤ idle) (hp : seen + idle + 7 < now) :
    89 ≤ now - last := by omega

end SyncStore
