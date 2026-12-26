/-
  How the sync service stores an account (vera/sync/worker/store.js, vera/sync/worker/index.js, vera/sync/store.sql).

  All of an account's entries are one row: a save reads it, works out what it becomes, and puts that in its place only
  when it is still the row that was read (`rev`). Otherwise it starts again. So a save writes one row however many
  things changed, and D1's free plan counts rows. Before this each entry was a row of `entries`: the migration
  (tools/profile-sync/migrations/0009_one_row_an_account.sql) makes them into the new rows for every account at once and
  leaves nothing an older Worker can read or write. The way back (tools/profile-sync/rollback/0009_rows_again.sql) does
  the same in the other direction.

  What has to hold:
  * `same_rev_same_doc`, `save_on_what_is_there`: a save that goes in was worked out from what the account had at that
    moment, also when the account was deleted and made again in between. Every check done on what was read (size, times,
    encryption) is therefore a check on what is stored.
  * `every_answer_is_the_data`, `a_done_delete_is_done`: while the server is changed over, a Worker of either kind answers
    with the account's data or not at all. It never takes an account for an empty one, and never says "deleted" when it isn't.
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

/-- The account's row, and every `rev` it ever had. -/
structure World (α : Type) where
  row : Option (Stored α)
  used : List Nat

/-- What can happen to it. Every save, the first one too, gives the row a `rev` it never had (`fresh`): a random number of
    53 bits. Not a count or the clock: an account deleted and begun again could come by the same one. -/
inductive Step {α : Type} : World α → World α → Prop
  | save (r : Option (Stored α)) (u : List Nat) (n : Nat) (d : α) (fresh : n ∉ u) : Step ⟨r, u⟩ ⟨some ⟨n, d⟩, n :: u⟩
  | delete (r : Option (Stored α)) (u : List Nat) : Step ⟨r, u⟩ ⟨none, u⟩

inductive Steps {α : Type} : World α → World α → Prop
  | none (w : World α) : Steps w w
  | more {a b c : World α} : Steps a b → Step b c → Steps a c

/-- Since the row `r` was read: it is still there, or no row has its `rev`. -/
def Since {α : Type} (r : Stored α) (w : World α) : Prop :=
  r.rev ∈ w.used ∧ ((w.row = some r) ∨ (∀ s, w.row = some s → s.rev ≠ r.rev))

theorem since_step {α : Type} (r : Stored α) {a b : World α} (h : Since r a) (st : Step a b) : Since r b := by
  obtain ⟨h1, _⟩ := h
  cases st with
  | save q u n d fresh =>
    refine ⟨List.mem_cons_of_mem _ h1, Or.inr ?_⟩
    intro s hs e
    simp only [Option.some.injEq] at hs
    subst hs
    exact fresh (by simp only [] at e; rw [e]; exact h1)
  | delete q u => exact ⟨h1, Or.inr (by intro s hs; simp at hs)⟩

theorem since_steps {α : Type} (r : Stored α) {a b : World α} (h : Since r a) (st : Steps a b) : Since r b := by
  induction st with
  | none => exact h
  | more _ s ih => exact since_step r ih s

/-- The same `rev` later on: the very same row. -/
theorem same_rev_same_doc {α : Type} (r s : Stored α) (u : List Nat) (hr : r.rev ∈ u) (w : World α)
    (st : Steps ⟨some r, u⟩ w) (hs : w.row = some s) (hv : s.rev = r.rev) : s = r := by
  obtain ⟨_, h⟩ := since_steps r ⟨hr, Or.inl rfl⟩ st
  rcases h with h | h
  · rw [hs] at h; exact Option.some.inj h
  · exact absurd hv (h s hs)

/-- `UPDATE … WHERE rev = <the one read>`: what `plan` makes of what was read. -/
def put {α : Type} (plan : α → α) (n : Nat) (read : Stored α) (w : World α) : Option (Stored α) :=
  match w.row with
  | some s => if s.rev = read.rev then some ⟨n, plan read.doc⟩ else none
  | none => none

/-- When it goes in, it is what `plan` makes of what is there now. -/
theorem save_on_what_is_there {α : Type} (plan : α → α) (n : Nat) (r : Stored α) (u : List Nat) (hr : r.rev ∈ u) (w : World α)
    (st : Steps ⟨some r, u⟩ w) (out : Stored α) (hp : put plan n r w = some out) :
    ∃ s, w.row = some s ∧ out.doc = plan s.doc := by
  unfold put at hp
  cases hw : w.row with
  | none => simp [hw] at hp
  | some s =>
    simp only [hw] at hp
    split at hp
    · rename_i hv
      have := same_rev_same_doc r s u hr w st hw hv
      subst this
      exact ⟨s, rfl, by rw [← Option.some.inj hp]⟩
    · simp at hp

/-- `INSERT … ON CONFLICT DO NOTHING`, for an account that had no row when it was read: only what the save brought itself. -/
def putNew {α : Type} (n : Nat) (d : α) (w : World α) : Option (Stored α) :=
  match w.row with
  | some _ => none
  | none => some ⟨n, d⟩

/-- It never takes the place of what another device stored in between. -/
theorem first_save_replaces_nothing {α : Type} (n : Nat) (d : α) (w : World α) (out : Stored α)
    (hp : putNew n d w = some out) : w.row = none := by
  unfold putNew at hp
  cases hw : w.row with
  | none => rfl
  | some s => simp [hw] at hp

-- Changing the server over -----------------------------------------------------------------------------------------------

/-- How the database stores accounts, and which one a Worker is written for. -/
inductive Layout
  | rows
  | one
deriving DecidableEq

/-- What a server has of an account (`none`: nothing). -/
structure Server (α : Type) where
  layout : Layout
  stored : Option α

/-- A Worker asks for a table (or a column of it) that the other layout doesn't have: D1 refuses the whole call, and the
    Worker answers 503. -/
def ask {α : Type} (worker : Layout) (s : Server α) : Option (Option α) := if worker = s.layout then some s.stored else none
def store {α : Type} (worker : Layout) (d : Option α) (s : Server α) : Option (Server α) :=
  if worker = s.layout then some { s with stored := d } else none

/-- The migration and the way back, and Workers of both kinds saving and deleting before, between and after. The second
    part is what the last save or delete that was answered with 200 left. -/
inductive Change {α : Type} : Server α × Option α → Server α × Option α → Prop
  | over (s : Server α) (truth : Option α) (l : Layout) : Change (s, truth) ({ s with layout := l }, truth)
  | wrote (worker : Layout) (d truth : Option α) (s s' : Server α) (h : store worker d s = some s') : Change (s, truth) (s', d)

inductive Changes {α : Type} : Server α × Option α → Server α × Option α → Prop
  | none (w : Server α × Option α) : Changes w w
  | more {a b c : Server α × Option α} : Changes a b → Change b c → Changes a c

theorem stored_is_truth {α : Type} {a b : Server α × Option α} (h : a.1.stored = a.2) (st : Changes a b) :
    b.1.stored = b.2 := by
  induction st with
  | none => exact h
  | more _ c ih =>
    cases c with
    | over s truth l => exact ih
    | wrote worker d truth s s' hw =>
      unfold store at hw
      split at hw
      · rw [← Option.some.inj hw]
      · simp at hw

/-- Whichever Worker answers, at any moment of it: with the account as it is. -/
theorem every_answer_is_the_data {α : Type} {a b : Server α × Option α} (h : a.1.stored = a.2) (st : Changes a b)
    (worker : Layout) (d : Option α) (ha : ask worker b.1 = some d) : d = b.2 := by
  unfold ask at ha
  split at ha
  · rw [← Option.some.inj ha]; exact stored_is_truth h st
  · simp at ha

/-- "Deleted" is only said when there is nothing left for either Worker to find, also after changing over. -/
theorem a_done_delete_is_done {α : Type} (worker other l : Layout) (s s' : Server α) (h : store worker none s = some s')
    (d : Option α) (ha : ask other { s' with layout := l } = some d) : d = none := by
  unfold store at h
  split at h
  · have hs := Option.some.inj h
    subst hs
    unfold ask at ha
    split at ha
    · exact (Option.some.inj ha).symm
    · simp at ha
  · simp at h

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
