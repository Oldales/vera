/-!
# Subtitle lines that would land on a sign (phone and TV player)

`VeraSubtitlePlace.kt` follows these rules. A sign is a line an ASS file puts on a spot of its own (a name on a
door, a note over the picture). The file means it to be there, so it never moves. What people say has no spot of
its own: it goes at the bottom of the picture (or at the top, for a file that says so), as one block
(`SubtitleStackSpec.lean`). When that block would touch a sign, the block moves:

* it goes to the nearest place, away from its edge, where it touches no sign;
* once moved it stays there while its line shows and no sign comes in its way, so it doesn't hop about;
* if there's no such place in the picture, it stays at its edge, where it was before;
* with no sign in its way it is exactly where it was before.

Heights are pixels counted from the block's own edge into the picture: up from the bottom, or down from the top. So
one rule does both. Only signs that share some of the block's width are passed in.
-/

namespace SubtitleSign

/-- The part of the height a sign takes: from `lo` to `hi` -/
structure Sign where
  lo : Int
  hi : Int
  deriving DecidableEq, Repr

/-- A block `h` high, starting at `y`, comes closer to `s` than `gap` -/
def Hits (h gap y : Int) (s : Sign) : Prop := y < s.hi + gap ∧ s.lo < y + h + gap

instance (h gap y : Int) (s : Sign) : Decidable (Hits h gap y s) := by unfold Hits; infer_instance

def Clear (h gap y : Int) (signs : List Sign) : Prop := ∀ s ∈ signs, ¬ Hits h gap y s

instance (h gap y : Int) (signs : List Sign) : Decidable (Clear h gap y signs) := by unfold Clear; infer_instance

/-- Past the first sign in the way, then past the next one, until none is. A sign once passed can't come back. -/
def climb (h gap : Int) (signs : List Sign) (y : Int) : Int :=
  match _e : signs.find? (fun s => decide (Hits h gap y s)) with
  | none => y
  | some s => climb h gap (signs.erase s) (s.hi + gap)
termination_by signs.length
decreasing_by
  have m := List.mem_of_find?_eq_some _e
  have := List.length_erase_of_mem m
  have := List.length_pos_of_mem m
  omega

theorem climb_none {h gap y : Int} {signs : List Sign}
    (e : signs.find? (fun s => decide (Hits h gap y s)) = none) : climb h gap signs y = y := by
  unfold climb; split
  · rfl
  · next e' => rw [e] at e'; cases e'

theorem climb_some {h gap y : Int} {signs : List Sign} {s : Sign}
    (e : signs.find? (fun s => decide (Hits h gap y s)) = some s) :
    climb h gap signs y = climb h gap (signs.erase s) (s.hi + gap) := by
  conv => lhs; unfold climb
  split
  · next e' => rw [e] at e'; cases e'
  · next t e' => rw [e] at e'; cases e'; rfl

/-- What holds for the empty way and is kept by passing a sign holds for the whole climb. -/
theorem climb_induction {h gap : Int} (P : List Sign → Int → Prop)
    (free : ∀ signs y, signs.find? (fun s => decide (Hits h gap y s)) = none → P signs y)
    (pass : ∀ signs y s, signs.find? (fun s => decide (Hits h gap y s)) = some s →
      P (signs.erase s) (s.hi + gap) → P signs y) (signs : List Sign) (y : Int) : P signs y := by
  suffices H : ∀ n, ∀ signs : List Sign, signs.length = n → ∀ y, P signs y from H _ signs rfl y
  intro n
  induction n with
  | zero =>
    intro signs l y
    have : signs = [] := List.eq_nil_of_length_eq_zero l
    subst this
    exact free _ _ rfl
  | succ n ih =>
    intro signs l y
    cases e : signs.find? (fun s => decide (Hits h gap y s)) with
    | none => exact free _ _ e
    | some s =>
      have := List.length_erase_of_mem (List.mem_of_find?_eq_some e)
      exact pass _ _ s e (ih _ (by omega) _)

/-- It only ever goes away from its edge. -/
theorem climb_away (h gap : Int) (signs : List Sign) (y : Int) : y ≤ climb h gap signs y := by
  refine climb_induction (h := h) (gap := gap) (fun signs y => y ≤ climb h gap signs y) ?_ ?_ signs y
  · intro signs y e
    rw [climb_none e]; exact Int.le_refl y
  · intro signs y s e ih
    rw [climb_some e]
    have hit : Hits h gap y s := by simpa using List.find?_some e
    unfold Hits at hit
    omega

/-- It touches no sign. -/
theorem climb_clear (h gap : Int) (signs : List Sign) (y : Int) : Clear h gap (climb h gap signs y) signs := by
  refine climb_induction (h := h) (gap := gap) (fun signs y => Clear h gap (climb h gap signs y) signs) ?_ ?_ signs y
  · intro signs y e
    rw [climb_none e]
    intro s m
    simpa using List.find?_eq_none.1 e s m
  · intro signs y s e ih
    rw [climb_some e]
    intro t m
    by_cases same : t = s
    · subst same
      have := climb_away h gap (signs.erase t) (t.hi + gap)
      unfold Hits; omega
    · exact ih t ((List.mem_erase_of_ne same).2 m)

/-- No nearer place would do. -/
theorem climb_nearest (h gap : Int) (signs : List Sign) (y : Int) :
    ∀ z, y ≤ z → Clear h gap z signs → climb h gap signs y ≤ z := by
  refine climb_induction (h := h) (gap := gap)
    (fun signs y => ∀ z, y ≤ z → Clear h gap z signs → climb h gap signs y ≤ z) ?_ ?_ signs y
  · intro signs y e z le _
    rw [climb_none e]; exact le
  · intro signs y s e ih z le free
    rw [climb_some e]
    have hit : Hits h gap y s := by simpa using List.find?_some e
    have miss := free s (List.mem_of_find?_eq_some e)
    unfold Hits at hit miss
    exact ih z (by omega) fun t m => free t (List.mem_of_mem_erase m)

/-- Where a new block goes: the nearest free place, or its edge when the picture (`room` high) has none -/
def fresh (base h gap room : Int) (signs : List Sign) : Int :=
  let y := climb h gap signs base
  if y + h ≤ room then y else base

/-- `prev`: where the block is now, while one of its lines still shows -/
def place (prev : Option Int) (base h gap room : Int) (signs : List Sign) : Int :=
  match prev with
  | none => fresh base h gap room signs
  | some p => if base ≤ p ∧ p + h ≤ room ∧ Clear h gap p signs then p else fresh base h gap room signs

/-- With no sign in its way, a new block is exactly where it was before. -/
theorem same_as_before (base h gap room : Int) (signs : List Sign) (free : Clear h gap base signs) :
    place none base h gap room signs = base := by
  have a := climb_away h gap signs base
  have b := climb_nearest h gap signs base base (Int.le_refl _) free
  have e : climb h gap signs base = base := by omega
  simp [place, fresh, e]

/-- A block on screen doesn't move while nothing comes in its way, whichever signs come and go. -/
theorem stays (p base h gap room : Int) (signs : List Sign) (above : base ≤ p) (fits : p + h ≤ room)
    (free : Clear h gap p signs) : place (some p) base h gap room signs = p := by
  simp [place, above, fits, free]

theorem fresh_good (base h gap room : Int) (signs : List Sign) :
    Clear h gap (fresh base h gap room signs) signs ∨
      ∀ z, base ≤ z → z + h ≤ room → ¬ Clear h gap z signs := by
  unfold fresh
  simp only
  split
  · exact .inl (climb_clear h gap signs base)
  · next no =>
    refine .inr fun z le fits free => no ?_
    have := climb_nearest h gap signs base z le free
    omega

/-- It covers a sign only when the picture has no place where it wouldn't. -/
theorem covers_only_without_room (prev : Option Int) (base h gap room : Int) (signs : List Sign) :
    Clear h gap (place prev base h gap room signs) signs ∨
      ∀ z, base ≤ z → z + h ≤ room → ¬ Clear h gap z signs := by
  unfold place
  split
  · exact fresh_good ..
  · split
    · next c => exact .inl c.2.2
    · exact fresh_good ..

/-- It never leaves the picture, nor goes nearer its edge than before. -/
theorem in_the_picture (prev : Option Int) (base h gap room : Int) (signs : List Sign) (fits : base + h ≤ room) :
    base ≤ place prev base h gap room signs ∧ place prev base h gap room signs + h ≤ room := by
  have new : base ≤ fresh base h gap room signs ∧ fresh base h gap room signs + h ≤ room := by
    unfold fresh
    simp only
    split
    · next ok => exact ⟨climb_away h gap signs base, ok⟩
    · exact ⟨Int.le_refl _, fits⟩
  unfold place
  split
  · exact new
  · split
    · next c => exact ⟨c.1, c.2.1⟩
    · exact new

/-! ## Examples -/

-- a sign low in the picture: the line goes just above it; one higher up doesn't matter
#guard place none 54 150 10 1080 [⟨60, 120⟩] = 130
#guard place none 54 150 10 1080 [⟨400, 460⟩] = 54
-- past one sign and into the next: past that one too, whichever is listed first
#guard place none 54 150 10 1080 [⟨60, 120⟩, ⟨200, 260⟩] = 270
#guard place none 54 150 10 1080 [⟨200, 260⟩, ⟨60, 120⟩] = 270
-- the sign goes, the line stays; the line's place is taken, it moves on
#guard place (some 130) 54 150 10 1080 [] = 130
#guard place (some 130) 54 150 10 1080 [⟨200, 260⟩] = 270
-- a sign over the whole picture
#guard place none 54 150 10 1080 [⟨0, 1080⟩] = 54

end SubtitleSign
