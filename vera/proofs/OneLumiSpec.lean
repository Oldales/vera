/-!
# One Lumi on the screen

When two or more Lumis are on the screen of the phone app, the one that came last
stays and the others leave. When it goes away, the one before it comes back.
The Kotlin class `LumiLineup` in `phone/ui/shared/LumiOnScreen.kt` mirrors this
file and `LumiLineupTest` checks the same cases.

* A `Spot` is one Lumi that can be seen now. One scrolled off, or on a tab's page
  waiting beside the screen, is not in the line.
* The line holds the spots from back to front, and those of one depth in the order
  they came, the last one last.
* `depth` is how far in front a spot stands: 0 for Home's header Lumi (part of the
  page's frame), 1 for the ones on a page, 2 for the video's loading curtain over the
  page, 3 for the ones in a sheet or dialog. One further back never hides one further
  in front, whichever was laid out first: Home failing to load behind an open sheet
  leaves the sheet its Lumi.
* `pages` says which page of which host (the tab pager, the app's navigation, the
  phone's activities) a spot is on. Two pages of one host are only seen together
  while one is taking the other's place, so their Lumis leave each other alone and
  nothing flickers mid-swipe.
-/

namespace OneLumi

structure Spot where
  id : Nat
  depth : Nat
  pages : List (Nat × Nat)
deriving Repr, DecidableEq

/-- The two are on different pages of one host. -/
def swaps (a b : Spot) : Bool :=
  a.pages.any fun p => b.pages.any fun q => p.1 == q.1 && p.2 != q.2

/-- A Lumi shows when every one after it in the line is on a page it swaps with. -/
def showsIn (s : Spot) (after : List Spot) : Bool := after.all (swaps s)

/-- The Lumis that show, from back to front. -/
def shown : List Spot → List Spot
  | [] => []
  | s :: rest => if showsIn s rest then s :: shown rest else shown rest

/-- Mirrors `LumiLineup.shows(spot)`: on the screen (`s ∈ line`) and every spot after it swaps with it. -/
def shows : List Spot → Spot → Bool
  | [], _ => false
  | a :: rest, s => if a == s then showsIn s rest else shows rest s

/-- A Lumi comes on the screen: after every one that isn't in front of it. -/
def arrive (line : List Spot) (s : Spot) : List Spot :=
  if s ∈ line then line
  else line.takeWhile (·.depth ≤ s.depth) ++ s :: line.dropWhile (·.depth ≤ s.depth)

/-- A Lumi goes off the screen. -/
def leave (line : List Spot) (s : Spot) : List Spot := line.filter (· != s)

/-- The one at the front of the line always shows. -/
theorem last_shows (line : List Spot) (s : Spot) : s ∈ shown (line ++ [s]) := by
  induction line with
  | nil => simp [shown, showsIn]
  | cons a rest ih =>
    simp only [List.cons_append, shown]
    split
    · exact List.mem_cons_of_mem _ ih
    · exact ih

/-- With any Lumi on the screen, one shows. -/
theorem never_none (line : List Spot) (h : line ≠ []) : shown line ≠ [] := by
  have hs := last_shows line.dropLast (line.getLast h)
  rw [List.dropLast_concat_getLast h] at hs
  exact List.ne_nil_of_mem hs

/-- Only Lumis that are on the screen show. -/
theorem shown_subset (line : List Spot) (s : Spot) (h : s ∈ shown line) : s ∈ line := by
  induction line with
  | nil => simp [shown] at h
  | cons a rest ih =>
    simp only [shown] at h
    split at h
    · cases List.mem_cons.mp h with
      | inl e => exact e ▸ List.mem_cons_self
      | inr t => exact List.mem_cons_of_mem _ (ih t)
    · exact List.mem_cons_of_mem _ (ih h)

/-- Two that show together are always on pages that swap: otherwise only one does. -/
theorem two_only_mid_swap (line : List Spot) :
    (shown line).Pairwise fun a b => swaps a b = true := by
  induction line with
  | nil => simp [shown]
  | cons a rest ih =>
    simp only [shown]
    split
    · next h =>
      refine List.pairwise_cons.mpr ⟨fun b hb => ?_, ih⟩
      exact List.all_eq_true.mp h b (shown_subset rest b hb)
    · exact ih

/-- With nobody in front of it, a new Lumi goes to the end of the line. -/
theorem arrive_front (line : List Spot) (s : Spot) (new : s ∉ line)
    (front : ∀ a ∈ line, a.depth ≤ s.depth) : arrive line s = line ++ [s] := by
  have e : line.takeWhile (·.depth ≤ s.depth) = line ∧ line.dropWhile (·.depth ≤ s.depth) = [] := by
    clear new
    induction line with
    | nil => simp
    | cons a rest ih =>
      have ha := front a List.mem_cons_self
      have hr := ih fun b hb => front b (List.mem_cons_of_mem _ hb)
      simp [ha, hr.1, hr.2]
  simp only [arrive, new, ite_false, e.1, e.2]

/-- A new Lumi with nobody in front of it, that swaps with nobody, is the only one shown. -/
theorem newest_alone (line : List Spot) (s : Spot) (new : s ∉ line)
    (front : ∀ a ∈ line, a.depth ≤ s.depth)
    (h : ∀ a ∈ line, swaps a s = false) : shown (arrive line s) = [s] := by
  rw [arrive_front line s new front]
  clear front new
  induction line with
  | nil => simp [shown, showsIn]
  | cons a rest ih =>
    have ha : showsIn a (rest ++ [s]) = false := by
      simp [showsIn, h a List.mem_cons_self]
    simp only [List.cons_append, shown, ha]
    exact ih fun b hb => h b (List.mem_cons_of_mem _ hb)

theorem shown_front (back front : List Spot) (b : Spot) (h : b ∈ shown front) :
    b ∈ shown (back ++ front) := by
  induction back with
  | nil => exact h
  | cons a rest ih =>
    simp only [List.cons_append, shown]
    split
    · exact List.mem_cons_of_mem _ ih
    · exact ih

theorem shown_split (back front : List Spot) (b : Spot) (h : b ∈ shown (back ++ front)) :
    b ∈ back ∨ b ∈ shown front := by
  induction back with
  | nil => exact Or.inr h
  | cons a rest ih =>
    simp only [List.cons_append, shown] at h
    have step : b ∈ shown (rest ++ front) → b ∈ a :: rest ∨ b ∈ shown front := fun t =>
      (ih t).imp (List.mem_cons_of_mem _) id
    split at h
    · cases List.mem_cons.mp h with
      | inl e => exact Or.inl (e ▸ List.mem_cons_self)
      | inr t => exact step t
    · exact step h

/-- A Lumi never hides one in front of it: a page's comes behind an open sheet, and the sheet keeps its own. -/
theorem behind_hides_nothing (line : List Spot) (s b : Spot) (front : s.depth < b.depth)
    (h : b ∈ shown line) : b ∈ shown (arrive line s) := by
  unfold arrive
  split
  · exact h
  · rw [← List.takeWhile_append_dropWhile (p := (·.depth ≤ s.depth)) (l := line)] at h
    cases shown_split _ _ b h with
    | inl t =>
      have hb := List.all_eq_true.mp (List.all_takeWhile (p := (·.depth ≤ s.depth)) (l := line)) b t
      have : b.depth ≤ s.depth := by simpa using hb
      omega
    | inr t =>
      have e : ∀ x y : List Spot, x ++ s :: y = (x ++ [s]) ++ y := by simp
      rw [e]
      exact shown_front _ _ b t

theorem leave_absent (line : List Spot) (s : Spot) (h : s ∉ line) : leave line s = line := by
  refine List.filter_eq_self.mpr fun a ha => ?_
  simpa using fun e : a = s => h (e ▸ ha)

/-- When a Lumi goes away, everything is as it was before it came. -/
theorem comes_back (line : List Spot) (s : Spot) (new : s ∉ line) :
    leave (arrive line s) s = line := by
  simp only [arrive, new, ite_false]
  have e : leave (line.takeWhile (·.depth ≤ s.depth) ++ s :: line.dropWhile (·.depth ≤ s.depth)) s
      = leave (line.takeWhile (·.depth ≤ s.depth) ++ line.dropWhile (·.depth ≤ s.depth)) s := by
    simp only [leave, List.filter_append, List.filter_cons, bne_self_eq_false]
    rfl
  rw [e, List.takeWhile_append_dropWhile]
  exact leave_absent line s new

/-- Saying again that a Lumi is on the screen (each scroll step does) moves nothing. -/
theorem arrive_again (line : List Spot) (s : Spot) : arrive (arrive line s) s = arrive line s := by
  have h : s ∈ arrive line s := by
    unfold arrive
    split
    · assumption
    · simp
  rw [arrive, ite_eq_left h]

/-- The line runs from back to front. -/
def ordered (line : List Spot) : Prop := line.Pairwise fun a b => a.depth ≤ b.depth

theorem dropWhile_front (line : List Spot) (d : Nat) (h : ordered line) :
    ∀ a ∈ line.dropWhile (·.depth ≤ d), d < a.depth := by
  induction line with
  | nil => simp
  | cons a rest ih =>
    have hc := List.pairwise_cons.mp h
    intro b hb
    rw [List.dropWhile_cons] at hb
    split at hb
    · exact ih hc.2 b hb
    · next ha =>
      have ha' : d < a.depth := by simpa using ha
      cases List.mem_cons.mp hb with
      | inl e => exact e ▸ ha'
      | inr t => exact Nat.lt_of_lt_of_le ha' (hc.1 b t)

/-- Coming and going keep the line in order, so Home's header never hides another Lumi. -/
theorem arrive_ordered (line : List Spot) (s : Spot) (h : ordered line) :
    ordered (arrive line s) := by
  unfold arrive
  split
  · exact h
  · have hd := dropWhile_front line s.depth h
    have ht : ∀ a ∈ line.takeWhile (·.depth ≤ s.depth), a.depth ≤ s.depth := fun a ha => by
      simpa using List.all_eq_true.mp (List.all_takeWhile (p := (·.depth ≤ s.depth)) (l := line)) a ha
    refine List.pairwise_append.mpr ⟨h.sublist (List.takeWhile_sublist _), ?_, ?_⟩
    · exact List.pairwise_cons.mpr
        ⟨fun b hb => Nat.le_of_lt (hd b hb), h.sublist (List.dropWhile_sublist _)⟩
    · intro a ha b hb
      cases List.mem_cons.mp hb with
      | inl e => exact e ▸ ht a ha
      | inr t => exact Nat.le_trans (ht a ha) (Nat.le_of_lt (hd b t))

theorem leave_ordered (line : List Spot) (s : Spot) (h : ordered line) : ordered (leave line s) :=
  h.sublist List.filter_sublist

/-- One that is not on the screen does not show. -/
theorem shows_absent (line : List Spot) (s : Spot) (h : s ∉ line) : shows line s = false := by
  induction line with
  | nil => rfl
  | cons a rest ih =>
    have hne : (a == s) = false := beq_false_of_ne fun e => h (e ▸ List.mem_cons_self)
    have hr : s ∉ rest := fun hr => h (List.mem_cons_of_mem _ hr)
    simp [shows, hne, ih hr]

/-- Leaving the screen (scrolling off or moving to an off-screen tab) stops showing at once. -/
theorem leave_hides (line : List Spot) (s : Spot) : shows (leave line s) s = false := by
  apply shows_absent
  simp [leave]

/-- On a duplicate-free line, `shows line s` is exact membership in `shown line`. -/
theorem shows_iff_mem_shown (line : List Spot) (hnd : line.Nodup) (s : Spot) :
    shows line s = true ↔ s ∈ shown line := by
  induction line with
  | nil => simp [shows, shown]
  | cons a rest ih =>
    rcases List.nodup_cons.mp hnd with ⟨ha, hrest⟩
    by_cases h : a = s
    · subst h
      simp only [shows, beq_self_eq_true, ↓reduceIte, shown]
      cases hs : showsIn a rest with
      | true => simp
      | false =>
        simp only [Bool.false_eq_true, false_iff]
        intro hmem
        exact ha (shown_subset rest a hmem)
    · have hbeq : (a == s) = false := beq_false_of_ne h
      have hne : s ≠ a := Ne.symm h
      simp only [shows, hbeq, Bool.false_eq_true, ↓reduceIte, shown]
      split
      · simp [hne, ih hrest]
      · exact ih hrest

/-- Coming and going keep each spot in the line at most once. -/
theorem arrive_nodup (line : List Spot) (s : Spot) (hnd : line.Nodup) : (arrive line s).Nodup := by
  unfold arrive
  split
  · exact hnd
  · next hnot =>
    have htw : (line.takeWhile (·.depth ≤ s.depth) ++ line.dropWhile (·.depth ≤ s.depth)).Nodup := by
      rwa [List.takeWhile_append_dropWhile]
    rcases List.nodup_append.mp htw with ⟨ht, hd, hdisj⟩
    refine List.nodup_append.mpr ⟨ht, List.nodup_cons.mpr ⟨?_, hd⟩, ?_⟩
    · intro hs
      exact hnot ((List.dropWhile_sublist _).subset hs)
    · intro a ha b hb
      cases List.mem_cons.mp hb with
      | inl e =>
        intro he
        subst e; subst he
        exact hnot ((List.takeWhile_sublist _).subset ha)
      | inr t => exact hdisj a ha b t

theorem leave_nodup (line : List Spot) (s : Spot) (hnd : line.Nodup) : (leave line s).Nodup :=
  hnd.sublist List.filter_sublist

/-! ## The cases on the phone -/

def header : Spot := ⟨1, 0, [(8, 1), (0, 1)]⟩
/-- Home's "Couldn't reach your addons" -/
def failed : Spot := ⟨2, 1, [(8, 1), (0, 1)]⟩
/-- Watch party and the update sheet: windows over the app, on none of its screens -/
def party : Spot := ⟨3, 3, [(8, 1)]⟩
def update : Spot := ⟨4, 3, [(8, 1)]⟩
/-- two empty Library tabs -/
def films : Spot := ⟨5, 1, [(8, 1), (0, 2), (9, 1)]⟩
def series : Spot := ⟨6, 1, [(8, 1), (0, 2), (9, 2)]⟩
/-- the video's loading curtain: over the app's screens, and in the player's own activity -/
def curtain : Spot := ⟨7, 2, [(8, 1)]⟩
def stage : Spot := ⟨8, 2, [(8, 2)]⟩

example : shown (arrive (arrive [] header) failed) = [failed] := by decide
-- laid out the other way round: the same
example : shown (arrive (arrive [] failed) header) = [failed] := by decide
example : shown (arrive (arrive (arrive [] header) failed) party) = [party] := by decide
example : shown (leave (arrive (arrive (arrive [] header) failed) party) party) = [failed] := by decide
example : shown (arrive (arrive [] films) series) = [films, series] := by decide
example : shown (arrive (arrive (arrive [] films) series) update) = [update] := by decide
-- Home fails to load behind an open sheet: the sheet keeps its Lumi, and Home's shows once it closes
example : shown (arrive (arrive (arrive [] header) party) failed) = [party] := by decide
example : shown (leave (arrive (arrive (arrive [] header) party) failed) party) = [failed] := by decide
-- the same behind the loading curtain
example : shown (arrive (arrive (arrive [] header) curtain) failed) = [curtain] := by decide
example : shown (arrive (arrive [] update) curtain) = [update] := by decide
-- the player over Home: neither hides the other's, so Home's is there the moment the player goes
example : shown (arrive (arrive [] header) stage) = [header, stage] := by decide
-- Home dissolving into Library
example : shown (arrive (arrive [] header) films) = [header, films] := by decide
-- off-screen Lumis do not show, and scrolling off behind a sheet stays hidden
example : shows (arrive [] party) failed = false := by decide
example : shows (leave (arrive (arrive [] header) party) header) header = false := by decide

end OneLumi
