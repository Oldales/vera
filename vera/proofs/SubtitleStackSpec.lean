/-!
# Subtitle lines that would be drawn over each other (phone and TV player)

`VeraSubtitleStack.kt` follows these rules. The player draws each line on its own and never moves one out of
the way, so when two people talk at once both lines land on the same spot. Lines that share a spot are joined into
one block before they are drawn. Each spot has rows, counted from its edge: from the bottom of the picture up, or
from the top down. When what shows changes (`step`):

* a line that still shows keeps its row, whatever comes or goes around it and in whatever order the player lists it;
* a row whose line has ended stays empty while a line further out still shows, and a new line takes the nearest one;
* what shows is what the subtitles say at that moment: nothing lost, nothing added;
* the same words (a glow or a shadow, which come as copies of the line) take one row;
* a line on its own is on the spot's first row, where the player put it.

Spots don't touch each other: the rules are for one spot. A row here is one line of the subtitles, however many lines
of the picture it takes.
-/

namespace SubtitleStack

variable {T : Type} [DecidableEq T]

/-- A spot's rows, nearest its edge first; `none` is a row whose line has ended -/
abbrev Rows (T : Type) := List (Option T)

/-- `t` shows on row `i` -/
def At (r : Rows T) (i : Nat) (t : T) : Prop := r[i]? = some (some t)

/-- Only what still shows stays on its row -/
def keep (now : List T) (r : Rows T) : Rows T := r.map fun o => o.filter fun t => decide (t ∈ now)

/-- A new line on the nearest empty row -/
def fill (t : T) : Rows T → Rows T
  | [] => [some t]
  | none :: r => some t :: r
  | some x :: r => some x :: fill t r

/-- A line of the subtitles: one that has a row already takes no other -/
def put (r : Rows T) (t : T) : Rows T := if some t ∈ r then r else fill t r

/-- No empty rows past the last line -/
def trim : Rows T → Rows T
  | [] => []
  | none :: r => match trim r with
    | [] => []
    | x :: xs => none :: x :: xs
  | some x :: r => some x :: trim r

def step (r : Rows T) (now : List T) : Rows T := trim (now.foldl put (keep now r))

/-! ## Rows are kept -/

omit [DecidableEq T] in
theorem fill_keeps (t u : T) (r : Rows T) (i : Nat) (h : At r i u) : At (fill t r) i u := by
  induction r generalizing i with
  | nil => simp [At] at h
  | cons o r ih =>
    cases o with
    | none =>
      cases i with
      | zero => simp [At] at h
      | succ i => simpa [At, fill] using h
    | some x =>
      cases i with
      | zero => simpa [At, fill] using h
      | succ i => exact ih i h

theorem put_keeps (t u : T) (r : Rows T) (i : Nat) (h : At r i u) : At (put r t) i u := by
  unfold put; split
  · exact h
  · exact fill_keeps t u r i h

theorem puts_keep (now : List T) (u : T) (r : Rows T) (i : Nat) (h : At r i u) : At (now.foldl put r) i u := by
  induction now generalizing r with
  | nil => exact h
  | cons t rest ih => exact ih _ (put_keeps t u r i h)

omit [DecidableEq T] in
theorem trim_same (r : Rows T) (i : Nat) (u : T) : At (trim r) i u ↔ At r i u := by
  induction r generalizing i with
  | nil => rfl
  | cons o r ih =>
    cases o with
    | none =>
      unfold trim
      split
      · next e =>
        cases i with
        | zero => simp [At]
        | succ i =>
          have := ih i
          rw [e] at this
          simpa [At] using this
      · next x xs e =>
        cases i with
        | zero => simp [At]
        | succ i =>
          have := ih i
          rw [e] at this
          simpa [At] using this
    | some x =>
      cases i with
      | zero => simp [At, trim]
      | succ i => exact ih i

/-- A line that still shows doesn't move. -/
theorem line_never_moves (r : Rows T) (now : List T) (i : Nat) (t : T) (h : At r i t) (still : t ∈ now) :
    At (step r now) i t := by
  unfold step
  rw [trim_same]
  apply puts_keep
  simp only [At, keep, List.getElem?_map] at h ⊢
  rw [h]; simp [still]

/-! ## What shows is what the subtitles say -/

omit [DecidableEq T] in
theorem mem_at (r : Rows T) (t : T) : some t ∈ r ↔ ∃ i, At r i t := List.mem_iff_getElem?

omit [DecidableEq T] in
theorem mem_fill (t u : T) (r : Rows T) : some u ∈ fill t r ↔ u = t ∨ some u ∈ r := by
  induction r with
  | nil => simp [fill]
  | cons o r ih =>
    cases o with
    | none => simp [fill]
    | some x =>
      simp only [fill, List.mem_cons, ih]
      constructor
      · rintro (h | h | h)
        · exact .inr (.inl h)
        · exact .inl h
        · exact .inr (.inr h)
      · rintro (h | h | h)
        · exact .inr (.inl h)
        · exact .inl h
        · exact .inr (.inr h)

theorem mem_put (t u : T) (r : Rows T) : some u ∈ put r t ↔ u = t ∨ some u ∈ r := by
  unfold put; split
  · next h =>
    constructor
    · exact .inr
    · rintro (e | m)
      · subst e; exact h
      · exact m
  · exact mem_fill t u r

theorem mem_puts (now : List T) (u : T) (r : Rows T) : some u ∈ now.foldl put r ↔ u ∈ now ∨ some u ∈ r := by
  induction now generalizing r with
  | nil => simp
  | cons t rest ih =>
    rw [List.foldl_cons, ih, mem_put, List.mem_cons]
    constructor
    · rintro (h | h | h)
      · exact .inl (.inr h)
      · exact .inl (.inl h)
      · exact .inr h
    · rintro ((h | h) | h)
      · exact .inr (.inl h)
      · exact .inl h
      · exact .inr (.inr h)

theorem mem_keep (now : List T) (u : T) (r : Rows T) (h : some u ∈ keep now r) : u ∈ now := by
  simp only [keep, List.mem_map] at h
  obtain ⟨o, _, e⟩ := h
  cases o with
  | none => simp at e
  | some x =>
    rw [Option.filter_eq_some_iff] at e
    simpa using e.2

theorem nothing_lost_or_added (r : Rows T) (now : List T) (t : T) : some t ∈ step r now ↔ t ∈ now := by
  have e : some t ∈ step r now ↔ some t ∈ now.foldl put (keep now r) := by
    rw [mem_at, mem_at]
    exact exists_congr fun i => trim_same _ i t
  rw [e, mem_puts]
  exact ⟨fun h => h.elim id (mem_keep now t r), .inl⟩

/-! ## The same words take one row -/

def Once (r : Rows T) : Prop := ∀ i j t, At r i t → At r j t → i = j

omit [DecidableEq T] in
theorem fill_at (t u : T) (r : Rows T) (new : some t ∉ r) (once : Once r) : Once (fill t r) ∧
    (∀ i, At (fill t r) i u → u = t ∨ At r i u) := by
  induction r with
  | nil =>
    refine ⟨?_, ?_⟩
    · intro i j v hi hj
      cases i <;> cases j <;> simp_all [At, fill]
    · intro i h
      cases i <;> simp_all [At, fill]
  | cons o r ih =>
    have tail : Once r := fun i j v hi hj => by
      have := once (i + 1) (j + 1) v hi hj
      omega
    have newTail : some t ∉ r := fun m => new (List.mem_cons_of_mem _ m)
    cases o with
    | none =>
      refine ⟨?_, ?_⟩
      · intro i j v hi hj
        cases i with
        | zero =>
          cases j with
          | zero => rfl
          | succ j =>
            simp only [At, fill, List.getElem?_cons_zero, Option.some.injEq] at hi
            subst hi
            exact absurd ((mem_at r t).2 ⟨j, hj⟩) newTail
        | succ i =>
          cases j with
          | zero =>
            simp only [At, fill, List.getElem?_cons_zero, Option.some.injEq] at hj
            subst hj
            exact absurd ((mem_at r t).2 ⟨i, hi⟩) newTail
          | succ j => rw [tail i j v hi hj]
      · intro i h
        cases i with
        | zero =>
          simp only [At, fill, List.getElem?_cons_zero, Option.some.injEq] at h
          exact .inl h.symm
        | succ i => exact .inr h
    | some x =>
      have ⟨o', a'⟩ := ih newTail tail
      have xt : x ≠ t := fun e => new (by simp [e])
      have apart (k : Nat) (h : At (fill t r) k x) : False := by
        rcases (mem_fill t x r).1 ((mem_at _ x).2 ⟨k, h⟩) with e | m
        · exact xt e
        · obtain ⟨n, hn⟩ := (mem_at r x).1 m
          have := once 0 (n + 1) x (by simp [At]) hn
          omega
      refine ⟨?_, ?_⟩
      · intro i j v hi hj
        cases i with
        | zero =>
          cases j with
          | zero => rfl
          | succ j =>
            simp only [At, fill, List.getElem?_cons_zero, Option.some.injEq] at hi
            subst hi
            exact (apart j hj).elim
        | succ i =>
          cases j with
          | zero =>
            simp only [At, fill, List.getElem?_cons_zero, Option.some.injEq] at hj
            subst hj
            exact (apart i hi).elim
          | succ j => rw [o' i j v hi hj]
      · intro i h
        cases i with
        | zero => exact .inr h
        | succ i => exact a' i h

theorem put_once (t : T) (r : Rows T) (once : Once r) : Once (put r t) := by
  unfold put; split
  · exact once
  · next new => exact (fill_at t t r new once).1

theorem puts_once (now : List T) (r : Rows T) (once : Once r) : Once (now.foldl put r) := by
  induction now generalizing r with
  | nil => exact once
  | cons t rest ih => exact ih _ (put_once t r once)

theorem copies_take_one_row (r : Rows T) (now : List T) (once : Once r) : Once (step r now) := by
  intro i j t hi hj
  unfold step at hi hj
  rw [trim_same] at hi hj
  refine puts_once now _ ?_ i j t hi hj
  intro i j t hi hj
  have back (k : Nat) (h : At (keep now r) k t) : At r k t := by
    simp only [At, keep, List.getElem?_map, Option.map_eq_some_iff] at h ⊢
    obtain ⟨o, e, f⟩ := h
    rw [Option.filter_eq_some_iff] at f
    rw [e, f.1]
  exact once i j t (back i hi) (back j hj)

/-- From nothing on screen, through any moments: no words ever show twice on a spot. -/
theorem always_once (moments : List (List T)) : Once (moments.foldl step []) := by
  suffices h : ∀ r : Rows T, Once r → Once (moments.foldl step r) from h [] (by intro i j t h; simp [At] at h)
  induction moments with
  | nil => exact fun r h => h
  | cons now rest ih => exact fun r h => ih _ (copies_take_one_row r now h)

/-! ## A line on its own is where the player put it -/

theorem alone_is_first (t : T) : step [] [t] = [some t] := by
  simp [step, keep, put, fill, trim]

/-- With nothing left to show, no empty row is remembered: the next line starts at the edge again. -/
theorem starts_over (r : Rows T) : step r [] = [] := by
  induction r with
  | nil => rfl
  | cons o r ih =>
    have e : keep [] (o :: r) = none :: keep [] r := by cases o <;> simp [keep]
    simp only [step, List.foldl_nil] at ih ⊢
    rw [e, trim, ih]

/-! ## The moments it was made for (Jujutsu Kaisen, season 3, episode 2) -/

-- both show: the newer one is a row further out; the older one ends: the newer one stays where it is
example : [["me"], ["me", "us"], ["us"]].foldl step [] = [none, some "us"] := by decide

-- an addon's file can list the newer line first: the one on screen still keeps its row
example : [["me"], ["us", "me"]].foldl step [] = [some "me", some "us"] := by decide

-- the next line takes the empty row
example : [["me"], ["me", "us"], ["us", "next"]].foldl step [] = [some "next", some "us"] := by decide

example : step [] ["One More Time", "One More Time"] = [some "One More Time"] := by decide

end SubtitleStack
