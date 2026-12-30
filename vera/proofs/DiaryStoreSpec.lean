/-
  How the sync service keeps a watch diary (vera/sync/diary.sql, vera/sync/worker/diary.js; the API is in
  vera/stats/contract.js), and how a device gets it.

  D1's free plan counts written rows, for everybody together. A row for each line would cost 240 of them for one film, so an
  account has one row with the lines that changed last (`recent`), and up to 32 more with the rest (`part`). A line's id says
  which part it is in. All lines of one id are kept together, whichever viewer they are under: a merge of two viewers makes
  one of two such lines. That bundle is a `Copy` here, and what is in it is for WatchDiarySpec and ProfileIsolationSpec.

  Every save has a number, one more than the last, and what it changes gets that number (`seq`). Something that is done to
  every line (Delete all, a merge of viewers, emptying one) is a `job`: the few recent lines have it at once, and each part
  when it is next opened. A job is kept with everything it needs, so it does the same whenever it is done.

  What has to hold:
  * `same_always`: whatever is saved, and whenever parts are opened, emptied into or caught up, a line reads as if every
    change had been made to a plain list of lines at once.
  * `handed_out_is_old_or_right`: a part goes out as it is stored, unopened. It can have a line as it was before; then that copy has a lower `seq`
    than the line has now, never the same one with something else in it.
  * `nothing_is_left_out`: a pull hands out the recent lines first and the parts after, in requests of their own, and others
    can save in between. A line that wasn't changed since the first of them is in one of the answers as it is.
  * `pull_brings_it`, `up_to_date`: so a device that keeps the copy with the highest `seq`, and asks on until nothing was saved in between, has the diary.
  * `own_save_is_known`: a device that had everything, and whose lines were the very next save, has everything again without
    a pull. That is what lets lines go along with a sync, and why the service takes them there only from such a device.
  What a device does with a line it has changed itself is WatchDiarySpec's (`converges`). That a save goes in only when nothing changed since
  it was read is SyncStoreSpec's (`save_on_what_is_there`): the same row, `rev` and all.
-/

namespace DiaryStore

/-- All lines of one id, and the number of the save that changed them last. -/
structure Copy (α : Type) where
  seq : Nat
  lines : α

/-- What a save does to the lines of each id. -/
abbrev Change (α : Type) := Nat → Copy α → Copy α

/-- It leaves them as they are, or gives them its own number. -/
def Honest {α : Type} (n : Nat) (f : Change α) : Prop := ∀ i c, f i c = c ∨ (f i c).seq = n

-- The diary as a plain list ---------------------------------------------------------------------------------------------

structure Flat (α : Type) where
  n : Nat
  lines : Nat → Copy α

def Flat.save {α : Type} (w : Flat α) (f : Change α) : Flat α := ⟨w.n + 1, fun i => f i (w.lines i)⟩

inductive Later {α : Type} : Flat α → Flat α → Prop
  | same (w : Flat α) : Later w w
  | save {a b : Flat α} (f : Change α) : Later a b → Honest (b.n + 1) f → Later a (b.save f)

def Fits {α : Type} (w : Flat α) : Prop := ∀ i, (w.lines i).seq ≤ w.n

theorem save_fits {α : Type} (w : Flat α) (f : Change α) (hf : Honest (w.n + 1) f) (h : Fits w) : Fits (w.save f) := by
  intro i
  have h1 := h i
  show (f i (w.lines i)).seq ≤ w.n + 1
  rcases hf i (w.lines i) with e | e
  · rw [e]; omega
  · omega

/-- What isn't changed is the same, and what is has a number that wasn't there before. -/
theorem later_changes {α : Type} {a b : Flat α} (h : Fits a) (st : Later a b) :
    Fits b ∧ a.n ≤ b.n ∧ ∀ i, b.lines i = a.lines i ∨ a.n < (b.lines i).seq := by
  induction st with
  | same => exact ⟨h, Nat.le_refl _, fun _ => Or.inl rfl⟩
  | @save b f _ hf ih =>
    obtain ⟨h1, h2, h3⟩ := ih
    refine ⟨save_fits b f hf h1, ?_, ?_⟩
    · show a.n ≤ b.n + 1; omega
    · intro i
      show f i (b.lines i) = a.lines i ∨ a.n < (f i (b.lines i)).seq
      rcases hf i (b.lines i) with e | e
      · rw [e]; exact h3 i
      · right; omega

/-- A copy that is right, or that a device can tell is older. -/
def Old {α : Type} (c : Copy α) (w : Flat α) (i : Nat) : Prop := c = w.lines i ∨ c.seq < (w.lines i).seq

theorem old_stays {α : Type} {a b : Flat α} (h : Fits a) (st : Later a b) (c : Copy α) (i : Nat) (o : Old c a i) : Old c b i := by
  obtain ⟨_, _, h3⟩ := later_changes h st
  have ha := h i
  rcases h3 i with e | e
  · unfold Old; rw [e]; exact o
  · rcases o with o | o
    · right; rw [o]; omega
    · right; omega

-- The rows it is kept in --------------------------------------------------------------------------------------------------

/-- `done p`: how many of the jobs part `p` has had. A part has `none` for an id it doesn't know. -/
structure Store (α : Type) where
  n : Nat
  recent : Nat → Option (Copy α)
  part : Nat → Option (Copy α)
  jobs : List (Change α)
  done : Nat → Nat

def run {α : Type} (jobs : List (Change α)) (i : Nat) (c : Copy α) : Copy α := jobs.foldl (fun c j => j i c) c

section
variable {α : Type} (nothing : Copy α) (home : Nat → Nat)

/-- The jobs that the part of `i` still has to have. -/
def Store.waiting (s : Store α) (i : Nat) : List (Change α) := s.jobs.drop (s.done (home i))

/-- A line is what `recent` says, else what its part says once it has had the jobs. -/
def Store.read (s : Store α) (i : Nat) : Copy α :=
  match s.recent i with
  | some c => c
  | none => run (s.waiting home i) i ((s.part i).getD nothing)

/-- Lines were sent: what became different goes into `recent`. One row. -/
def Store.write (s : Store α) (f : Change α) (changed : Nat → Bool) : Store α :=
  { s with n := s.n + 1, recent := fun i => if changed i then some (f i (s.read nothing home i)) else s.recent i }

/-- Something for every line. One row, however many lines there are. -/
def Store.sweep (s : Store α) (j : Change α) : Store α :=
  { s with n := s.n + 1, recent := fun i => (s.recent i).map (j i), jobs := s.jobs ++ [j] }

/-- What part of `i` has once it is opened: the jobs done, and without what `recent` has, for that copy is an older one. -/
def Store.opened (s : Store α) (i : Nat) : Option (Copy α) :=
  match s.recent i with
  | some _ => none
  | none => (s.part i).map (run (s.waiting home i) i)

def Store.catchUp (s : Store α) (p : Nat) : Store α :=
  { s with part := fun i => if home i = p then s.opened home i else s.part i
           done := fun q => if q = p then s.jobs.length else s.done q }

/-- `recent` emptied of what belongs to part `p`. -/
def Store.close (s : Store α) (p : Nat) : Store α :=
  { s with part := fun i => if home i = p then (match s.recent i with | some c => some c | none => s.opened home i) else s.part i
           recent := fun i => if home i = p then none else s.recent i
           done := fun q => if q = p then s.jobs.length else s.done q }

def Store.forget (s : Store α) : Store α := { s with jobs := [], done := fun _ => 0 }

/-- What can happen to the rows, and to the plain list with it. -/
inductive Move : Store α × Flat α → Store α × Flat α → Prop
  | write (s : Store α) (w : Flat α) (f : Change α) (changed : Nat → Bool) (hf : Honest (w.n + 1) f)
      (yes : ∀ i, changed i = true → (f i (s.read nothing home i)).seq = w.n + 1)
      (no : ∀ i, changed i = false → f i (s.read nothing home i) = s.read nothing home i) :
      Move (s, w) (s.write nothing home f changed, w.save f)
  | sweep (s : Store α) (w : Flat α) (j : Change α) (hj : Honest (w.n + 1) j) (quiet : ∀ i, j i nothing = nothing) :
      Move (s, w) (s.sweep j, w.save j)
  | catchUp (s : Store α) (w : Flat α) (p : Nat) : Move (s, w) (s.catchUp home p, w)
  | close (s : Store α) (w : Flat α) (p : Nat) : Move (s, w) (s.close home p, w)
  | forget (s : Store α) (w : Flat α) (all : ∀ p, s.done p = s.jobs.length) : Move (s, w) (s.forget, w)

inductive Moves : Store α × Flat α → Store α × Flat α → Prop
  | none (x : Store α × Flat α) : Moves x x
  | more {a b c : Store α × Flat α} : Moves a b → Move nothing home b c → Moves a c

/-- The rows say what the plain list says, and what else is still in a part can be told to be older. -/
structure Same (x : Store α × Flat α) : Prop where
  fits : Fits x.2
  number : x.1.n = x.2.n
  reads : ∀ i, x.1.read nothing home i = x.2.lines i
  had : ∀ p, x.1.done p ≤ x.1.jobs.length
  quiet : ∀ j ∈ x.1.jobs, ∀ i, j i nothing = nothing
  old : ∀ i c, x.1.part i = some c → Old c x.2 i

theorem run_quiet (jobs : List (Change α)) (h : ∀ j ∈ jobs, ∀ i, j i nothing = nothing) (i : Nat) :
    run jobs i nothing = nothing := by
  induction jobs with
  | nil => rfl
  | cons j js ih =>
    show run js i (j i nothing) = nothing
    rw [h j (by simp) i]
    exact ih (fun k hk => h k (by simp [hk]))

theorem waiting_quiet (s : Store α) (h : ∀ j ∈ s.jobs, ∀ i, j i nothing = nothing) (i : Nat) :
    run (s.waiting home i) i nothing = nothing :=
  run_quiet nothing _ (fun j hj => h j (List.mem_of_mem_drop hj)) i

/-- An opened part has the line as it is now, unless `recent` does. -/
theorem opened_is_right (x : Store α × Flat α) (h : Same nothing home x) (i : Nat) :
    (∀ c, x.1.opened home i = some c → c = x.2.lines i) ∧
    (x.1.recent i = none → (x.1.opened home i).getD nothing = x.2.lines i) := by
  have hr := h.reads i
  unfold Store.read at hr
  unfold Store.opened
  cases hx : x.1.recent i with
  | some c => simp
  | none =>
    simp only [hx] at hr
    cases hp : x.1.part i with
    | none =>
      simp only [hp, Option.getD_none] at hr
      rw [waiting_quiet nothing home x.1 h.quiet i] at hr
      simp [hr]
    | some c =>
      simp only [hp, Option.getD_some] at hr
      simp [hr]

theorem same_move {x y : Store α × Flat α} (h : Same nothing home x) (st : Move nothing home x y) : Same nothing home y := by
  cases st with
  | write s w f changed hf yes no =>
    refine ⟨save_fits w f hf h.fits, by show s.n + 1 = w.n + 1; have := h.number; simp only at this; omega, ?_, h.had, h.quiet, ?_⟩
    · intro i
      have hr := h.reads i
      simp only at hr
      show (match (if changed i then some (f i (s.read nothing home i)) else s.recent i) with
        | some c => c
        | none => run (s.waiting home i) i ((s.part i).getD nothing)) = f i (w.lines i)
      cases hc : changed i with
      | true => simp [hr]
      | false =>
        have hn := no i hc
        rw [hr] at hn
        rw [hn]
        simp only [Bool.false_eq_true, ite_false]
        exact hr
    · intro i c hp
      exact old_stays h.fits (Later.save f (Later.same w) hf) c i (h.old i c hp)
  | sweep s w j hj quiet =>
    refine ⟨save_fits w j hj h.fits, by show s.n + 1 = w.n + 1; have := h.number; simp only at this; omega, ?_, ?_, ?_, ?_⟩
    · intro i
      have hr := h.reads i
      have hd := h.had (home i)
      simp only at hr hd
      show (match (s.recent i).map (j i) with
        | some c => c
        | none => run ((s.jobs ++ [j]).drop (s.done (home i))) i ((s.part i).getD nothing)) = j i (w.lines i)
      unfold Store.read at hr
      cases hx : s.recent i with
      | some c => simp only [hx] at hr; simp [hr]
      | none =>
        simp only [hx] at hr
        rw [List.drop_append_of_le_length hd]
        simp only [Option.map_none, run, List.foldl_append, List.foldl_cons, List.foldl_nil]
        unfold run Store.waiting at hr
        rw [hr]
    · intro p
      have := h.had p
      simp only at this
      show s.done p ≤ (s.jobs ++ [j]).length
      simp; omega
    · intro k hk
      have hk' : k ∈ s.jobs ++ [j] := hk
      rcases List.mem_append.mp hk' with hk | hk
      · exact h.quiet k hk
      · rw [List.mem_singleton.mp hk]; exact quiet
    · intro i c hp
      exact old_stays h.fits (Later.save j (Later.same w) hj) c i (h.old i c hp)
  | catchUp s w p =>
    refine ⟨h.fits, h.number, ?_, ?_, h.quiet, ?_⟩
    · intro i
      have hr := h.reads i
      have ho := (opened_is_right nothing home (s, w) h i).2
      simp only at hr ho
      show (match s.recent i with
        | some c => c
        | none => run (s.jobs.drop (if home i = p then s.jobs.length else s.done (home i))) i
            ((if home i = p then s.opened home i else s.part i).getD nothing)) = w.lines i
      unfold Store.read at hr
      cases hx : s.recent i with
      | some c => simp only [hx] at hr; exact hr
      | none =>
        simp only [hx] at hr
        by_cases hp : home i = p
        · simp only [hp, ite_true, List.drop_length]
          exact ho hx
        · simp only [hp, ite_false]
          exact hr
    · intro q
      show (if q = p then s.jobs.length else s.done q) ≤ s.jobs.length
      split
      · exact Nat.le_refl _
      · exact h.had q
    · intro i c hc
      have hc' : (if home i = p then s.opened home i else s.part i) = some c := hc
      split at hc'
      · exact Or.inl ((opened_is_right nothing home (s, w) h i).1 c hc')
      · exact h.old i c hc'
  | close s w p =>
    refine ⟨h.fits, h.number, ?_, ?_, h.quiet, ?_⟩
    · intro i
      have hr := h.reads i
      have ho := (opened_is_right nothing home (s, w) h i).2
      simp only at hr ho
      show (match (if home i = p then none else s.recent i) with
        | some c => c
        | none => run (s.jobs.drop (if home i = p then s.jobs.length else s.done (home i))) i
            ((if home i = p then (match s.recent i with | some c => some c | none => s.opened home i) else s.part i).getD nothing))
          = w.lines i
      unfold Store.read at hr
      by_cases hp : home i = p
      · simp only [hp, ite_true, List.drop_length]
        cases hx : s.recent i with
        | some c => simp only [hx] at hr; simpa [run] using hr
        | none => simpa [run] using ho hx
      · simp only [hp, ite_false]
        exact hr
    · intro q
      show (if q = p then s.jobs.length else s.done q) ≤ s.jobs.length
      split
      · exact Nat.le_refl _
      · exact h.had q
    · intro i c hc
      have hc' : (if home i = p then (match s.recent i with | some c => some c | none => s.opened home i) else s.part i) = some c := hc
      split at hc'
      · have hr := h.reads i
        simp only at hr
        unfold Store.read at hr
        cases hx : s.recent i with
        | some d => simp only [hx] at hc' hr; exact Or.inl (by rw [← Option.some.inj hc']; exact hr)
        | none => simp only [hx] at hc'; exact Or.inl ((opened_is_right nothing home (s, w) h i).1 c hc')
      · exact h.old i c hc'
  | forget s w all =>
    refine ⟨h.fits, h.number, ?_, fun _ => Nat.zero_le _, by intro j hj; simp [Store.forget] at hj, h.old⟩
    intro i
    have hr := h.reads i
    simp only at hr
    unfold Store.read Store.waiting at hr
    rw [all (home i), List.drop_length] at hr
    exact hr

/-- An account without a diary: no rows, and an empty list. -/
theorem same_at_first (n : Nat) (hn : nothing.seq ≤ n) :
    Same nothing home (⟨n, fun _ => none, fun _ => none, [], fun _ => 0⟩, ⟨n, fun _ => nothing⟩) :=
  ⟨fun _ => hn, rfl, fun _ => rfl, fun _ => Nat.le_refl _, by simp, by simp⟩

/-- However the changes and the tidying go through each other. -/
theorem same_always {x y : Store α × Flat α} (h : Same nothing home x) (st : Moves nothing home x y) : Same nothing home y := by
  induction st with
  | none => exact h
  | more _ m ih => exact same_move nothing home ih m

theorem moves_later {x y : Store α × Flat α} (st : Moves nothing home x y) : Later x.2 y.2 := by
  induction st with
  | none => exact Later.same _
  | more _ m ih =>
    cases m with
    | write s w f changed hf yes no => exact Later.save f ih hf
    | sweep s w j hj quiet => exact Later.save j ih hj
    | catchUp | close | forget => exact ih

-- What a pull hands out ------------------------------------------------------------------------------------------------------

/-- A part goes out as it is stored, and is only opened for it while a job waits. -/
def Store.handed (s : Store α) (i : Nat) : Option (Copy α) :=
  if s.done (home i) = s.jobs.length then s.part i else s.opened home i

theorem handed_out_is_old_or_right (x : Store α × Flat α) (h : Same nothing home x) (i : Nat) (c : Copy α)
    (hc : x.1.handed home i = some c) : Old c x.2 i := by
  unfold Store.handed at hc
  split at hc
  · exact h.old i c hc
  · exact Or.inl ((opened_is_right nothing home x h i).1 c hc)

theorem recent_is_right (x : Store α × Flat α) (h : Same nothing home x) (i : Nat) (c : Copy α) (hc : x.1.recent i = some c) :
    c = x.2.lines i := by
  have hr := h.reads i
  unfold Store.read at hr
  simpa [hc] using hr

/-- What comes into `recent` was changed: it has a number from after that. -/
theorem new_in_recent {x y : Store α × Flat α} (h : Same nothing home x) (st : Moves nothing home x y) (i : Nat)
    (hn : x.1.recent i = none) : ∀ c, y.1.recent i = some c → x.2.n < c.seq := by
  induction st with
  | none => intro c hc; rw [hn] at hc; cases hc
  | @more b c' before m ih =>
    have hle := (later_changes h.fits (moves_later nothing home before)).2.1
    intro c hc
    cases m with
    | write s w f changed hf yes no =>
      have hc' : (if changed i then some (f i (s.read nothing home i)) else s.recent i) = some c := hc
      cases hch : changed i with
      | true =>
        simp only [hch, ite_true] at hc'
        have := yes i hch
        rw [← Option.some.inj hc', this]
        simp only at hle; omega
      | false =>
        simp only [hch, Bool.false_eq_true, ite_false] at hc'
        exact ih c hc'
    | sweep s w j hj quiet =>
      have hc' : (s.recent i).map (j i) = some c := hc
      cases hr : s.recent i with
      | none => rw [hr] at hc'; simp at hc'
      | some d =>
        rw [hr] at hc'
        have e : j i d = c := by simpa using hc'
        rcases hj i d with k | k
        · rw [← e, k]; exact ih d hr
        · rw [← e, k]; simp only at hle; omega
    | catchUp s w p => exact ih c hc
    | close s w p =>
      have hc' : (if home i = p then none else s.recent i) = some c := hc
      split at hc'
      · cases hc'
      · exact ih c hc'
    | forget s w all => exact ih c hc

/-- `x`: at the pull's first answer, which has `recent`. `y`: at the answer with the part of `i`. A line whose last change is
    from before the first one is in one of the two, as it is. (One that is `nothing` has no lines.) -/
theorem nothing_is_left_out {x y : Store α × Flat α} (h : Same nothing home x) (st : Moves nothing home x y) (i : Nat)
    (some_ : nothing.seq < (y.2.lines i).seq) (before : (y.2.lines i).seq ≤ x.2.n) :
    x.1.recent i = some (y.2.lines i) ∨ y.1.handed home i = some (y.2.lines i) := by
  have hy := same_always nothing home h st
  have same : y.2.lines i = x.2.lines i := by
    rcases (later_changes h.fits (moves_later nothing home st)).2.2 i with e | e
    · exact e
    · omega
  cases hx : x.1.recent i with
  | some c => left; rw [recent_is_right nothing home x h i c hx, same]
  | none =>
    right
    cases hr : y.1.recent i with
    | some c =>
      have := new_in_recent nothing home h st i hx c hr
      rw [recent_is_right nothing home y hy i c hr] at this
      omega
    | none =>
      have ho := (opened_is_right nothing home y hy i).2 hr
      have hs : y.1.opened home i = some (y.2.lines i) := by
        cases hq : y.1.opened home i with
        | none => rw [hq] at ho; simp only [Option.getD_none] at ho; rw [← ho] at some_; omega
        | some c => rw [hq] at ho; simpa using ho
      unfold Store.handed
      split
      · rename_i hd
        unfold Store.opened at hs
        simp only [hr] at hs
        unfold Store.waiting at hs
        rw [hd, List.drop_length] at hs
        simpa [run] using hs
      · exact hs

end

-- A device ---------------------------------------------------------------------------------------------------------------------

/-- Of two copies of one id's lines the one with the higher number. -/
def newer {α : Type} (a b : Copy α) : Copy α := if a.seq < b.seq then b else a

/-- What it has after a pull: `had`, and every copy that came. -/
def take {α : Type} (had : Copy α) (came : List (Copy α)) : Copy α := came.foldl newer had

theorem take_old {α : Type} (w : Flat α) (i : Nat) (came : List (Copy α)) (had : Copy α) (h : Old had w i)
    (hc : ∀ c ∈ came, Old c w i) : Old (take had came) w i := by
  induction came generalizing had with
  | nil => exact h
  | cons c cs ih =>
    refine ih (newer had c) ?_ (fun d hd => hc d (by simp [hd]))
    unfold newer; split
    · exact hc c (by simp)
    · exact h

/-- Once it has the right one, no older one takes its place. -/
theorem right_stays {α : Type} (w : Flat α) (i : Nat) (came : List (Copy α)) (hc : ∀ c ∈ came, Old c w i) :
    take (w.lines i) came = w.lines i := by
  induction came with
  | nil => rfl
  | cons c cs ih =>
    have : newer (w.lines i) c = w.lines i := by
      unfold newer
      rcases hc c (by simp) with e | e
      · rw [e]; simp
      · rw [ite_eq_right (by omega)]
    show take (newer (w.lines i) c) cs = w.lines i
    rw [this]; exact ih (fun d hd => hc d (by simp [hd]))

theorem take_right {α : Type} (w : Flat α) (i : Nat) (came : List (Copy α)) (had : Copy α) (h : Old had w i)
    (hc : ∀ c ∈ came, Old c w i) (hin : had = w.lines i ∨ w.lines i ∈ came) : take had came = w.lines i := by
  induction came generalizing had with
  | nil => rcases hin with e | e
           · exact e
           · simp at e
  | cons c cs ih =>
    rcases hin with e | e
    · rw [e]; exact right_stays w i (c :: cs) hc
    · refine ih (newer had c) ?_ (fun d hd => hc d (by simp [hd])) ?_
      · unfold newer; split
        · exact hc c (by simp)
        · exact h
      · rcases List.mem_cons.mp e with e | e
        · left
          unfold newer
          rcases h with h | h
          · rw [h, e]; simp
          · rw [← e, ite_eq_left h]
        · exact Or.inr e

/-- It has every line that was last changed at `cursor` or before. -/
def Knows {α : Type} (d : Nat → Copy α) (cursor : Nat) (w : Flat α) : Prop :=
  (∀ i, Old (d i) w i) ∧ ∀ i, (w.lines i).seq ≤ cursor → d i = w.lines i

/-- Also of the diary as it is later. -/
theorem knows_stays {α : Type} {a b : Flat α} (h : Fits a) (st : Later a b) (d : Nat → Copy α) (cursor : Nat) (hc : cursor ≤ a.n)
    (k : Knows d cursor a) : Knows d cursor b := by
  refine ⟨fun i => old_stays h st (d i) i (k.1 i), fun i hi => ?_⟩
  rcases (later_changes h st).2.2 i with e | e
  · rw [e] at hi ⊢; exact k.2 i hi
  · omega

/-- `came i`: every copy of `i` in the answers of one round, older ones too. `upto`: the number the first answer gave.
    Ids whose number is at or before the cursor may be left out. -/
theorem pull_brings_it {α : Type} (w : Flat α) (d : Nat → Copy α) (cursor upto : Nat) (k : Knows d cursor w)
    (came : Nat → List (Copy α)) (hold : ∀ i, ∀ c ∈ came i, Old c w i)
    (all : ∀ i, cursor < (w.lines i).seq → (w.lines i).seq ≤ upto → w.lines i ∈ came i) :
    Knows (fun i => take (d i) (came i)) upto w := by
  refine ⟨fun i => take_old w i (came i) (d i) (k.1 i) (hold i), fun i hi => ?_⟩
  refine take_right w i (came i) (d i) (k.1 i) (hold i) ?_
  by_cases hs : (w.lines i).seq ≤ cursor
  · exact Or.inl (k.2 i hs)
  · exact Or.inr (all i (by omega) hi)

/-- It asks on until the last answer's number is the first one's. Then it has the diary as it is. -/
theorem up_to_date {α : Type} (w : Flat α) (h : Fits w) (d : Nat → Copy α) (k : Knows d w.n w) : ∀ i, d i = w.lines i :=
  fun i => k.2 i (h i)

/-- It had everything (`prev` in the answer is its cursor), and what it sent was the next save. The answer has each line that
    became something else than was sent, so it knows all that this save changed. -/
theorem own_save_is_known {α : Type} (w : Flat α) (h : Fits w) (d : Nat → Copy α) (k : Knows d w.n w) (f : Change α)
    (sent : Nat → Bool) (only : ∀ i, sent i = false → f i (w.lines i) = w.lines i) :
    Knows (fun i => if sent i then f i (w.lines i) else d i) (w.save f).n (w.save f) := by
  have right : ∀ i, (if sent i then f i (w.lines i) else d i) = (w.save f).lines i := by
    intro i
    show _ = f i (w.lines i)
    cases hs : sent i with
    | true => simp
    | false => simp only [Bool.false_eq_true, ite_false]; rw [only i hs]; exact up_to_date w h d k i
  exact ⟨fun i => Or.inl (right i), fun i _ => right i⟩

/-- When someone else saved in between, the number alone would hide it: line 0 was changed at 1, the device's own line 1 at
    2, and a device that took 2 for its cursor would never ask for line 0. -/
theorem a_gap_would_be_missed : ∃ (w : Flat Nat) (d : Nat → Copy Nat), Knows d 0 ⟨0, fun _ => ⟨0, 0⟩⟩ ∧ d 1 = w.lines 1 ∧ ¬ Knows d w.n w := by
  refine ⟨⟨2, fun i => if i = 0 then ⟨1, 7⟩ else ⟨0, 0⟩⟩, fun _ => ⟨0, 0⟩, ⟨fun _ => Or.inl rfl, fun _ _ => rfl⟩, rfl, ?_⟩
  intro k
  have := k.2 0 (by simp)
  simp at this

end DiaryStore
