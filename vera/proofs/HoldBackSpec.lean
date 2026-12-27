/- Back held on a title page (the phone's VeraNav.kt: `veraHoldBackSteps`, `veraHoldBackTip`).

   A title opened from another title's More Like This, or from an actor's search, stacks up. A tap on Back leaves one
   page. Back held leaves them all: it goes to the screen the first title was opened from. -/
namespace HoldBack

/-- A screen on the back stack: a title page, or anything else (a tab, a search, Stats…) -/
inductive Screen
  | title (id : Nat)
  | other (id : Nat)
  deriving DecidableEq

def Screen.isTitle : Screen → Bool
  | .title _ => true
  | .other _ => false

/-- The screens under the first title page. The list goes from the bottom of the stack to its top. -/
def before : List Screen → List Screen
  | [] => []
  | s :: rest => if s.isTitle then [] else s :: before rest

/-- How many screens a hold takes off: the first title page and all over it, 0 with no title page or nothing under it -/
def steps (stack : List Screen) : Nat :=
  if before stack = [] then 0 else stack.length - (before stack).length

/-- `n` Backs -/
def back (stack : List Screen) (n : Nat) : List Screen := stack.take (stack.length - n)

theorem before_length_le (stack : List Screen) : (before stack).length ≤ stack.length := by
  induction stack with
  | nil => exact Nat.le_refl _
  | cons s rest ih =>
    unfold before
    split
    · exact Nat.zero_le _
    · exact Nat.succ_le_succ ih

theorem take_before (stack : List Screen) : stack.take (before stack).length = before stack := by
  induction stack with
  | nil => rfl
  | cons s rest ih =>
    unfold before
    split
    · rfl
    · simp [ih]

/-- With a screen under the first title, a hold leaves exactly what was there when that title was opened. -/
theorem hold_goes_to_start (stack : List Screen) (h : before stack ≠ []) : back stack (steps stack) = before stack := by
  have le := before_length_le stack
  unfold back steps
  rw [ite_eq_right h, Nat.sub_sub_self le]
  exact take_before stack

/-- No title page is left. -/
theorem no_title_left (stack : List Screen) : ∀ s ∈ before stack, s.isTitle = false := by
  induction stack with
  | nil => intro s hs; cases hs
  | cons t rest ih =>
    intro s hs
    unfold before at hs
    split at hs
    · cases hs
    · next ht =>
      cases hs with
      | head => simpa using ht
      | tail _ hs => exact ih s hs

/-- A hold never empties the stack, so it never closes the app. -/
theorem never_empty (stack : List Screen) (h : stack ≠ []) : back stack (steps stack) ≠ [] := by
  by_cases hb : before stack = []
  · unfold back steps
    rw [ite_eq_left hb, Nat.sub_zero, List.take_length]
    exact h
  · rw [hold_goes_to_start stack hb]; exact hb

/-- What was under the first title, however the viewer went on from it, is where a hold goes. -/
theorem start_is_first_opened (under over : List Screen) (id : Nat) (h : ∀ s ∈ under, s.isTitle = false) :
    before (under ++ .title id :: over) = under := by
  induction under with
  | nil => simp [before, Screen.isTitle]
  | cons s rest ih =>
    have hs := h s (List.Mem.head _)
    have hr := ih (fun t ht => h t (List.Mem.tail _ ht))
    simp [before, hs, hr]

/-- On the first title page a hold is the same as a tap: one screen. -/
theorem one_title_is_a_tap (under : List Screen) (id : Nat) (hu : under ≠ []) (h : ∀ s ∈ under, s.isTitle = false) :
    steps (under ++ [.title id]) = 1 := by
  have hb := start_is_first_opened under [] id h
  unfold steps
  rw [hb, ite_eq_right hu]
  simp

/-- Seven titles from Home, one after the other: Home. -/
example : back (.other 0 :: (List.range 7).map .title) (steps (.other 0 :: (List.range 7).map .title)) = [.other 0] := by
  decide

/-- From Search's results, by way of an actor's search in between: the results, not the actor's search and not Home. -/
example :
    let stack : List Screen := [.other 0, .other 1, .title 5, .other 2, .title 6]
    back stack (steps stack) = [.other 0, .other 1] := by
  decide

/-! ## The tip -/

def titles (stack : List Screen) : Nat := (stack.filter Screen.isTitle).length

/-- Said on the third title page of a stack, until it was said once or Back was held -/
def tip (stack : List Screen) (seen : Bool) : Bool := !seen && decide (3 ≤ titles stack)

theorem tip_once (stack : List Screen) : tip stack true = false := rfl

theorem tip_only_when_deep (stack : List Screen) (seen : Bool) (h : tip stack seen = true) : 3 ≤ titles stack := by
  simp [tip] at h
  exact h.2

theorem titles_le (stack : List Screen) : titles stack ≤ stack.length - (before stack).length := by
  induction stack with
  | nil => exact Nat.le_refl _
  | cons s rest ih =>
    unfold titles before
    cases hs : s.isTitle
    · simpa [hs, titles] using ih
    · simpa [hs] using Nat.succ_le_succ (List.length_filter_le _ rest)

/-- With Home at the bottom, as it always is, it never comes up where a hold does no more than a tap. -/
theorem tip_means_more_than_a_tap (rest : List Screen) (home : Nat) (seen : Bool)
    (h : tip (.other home :: rest) seen = true) : 1 < steps (.other home :: rest) := by
  have deep := tip_only_when_deep _ _ h
  have le := titles_le (.other home :: rest)
  have hb : before (.other home :: rest) ≠ [] := by simp [before, Screen.isTitle]
  unfold steps
  rw [ite_eq_right hb]
  omega

/-! ## The ring that fills while Back is held (milliseconds; how full, in thousandths) -/

/-- Nothing shows for this long: a tap never flashes the ring -/
def quiet : Nat := 100

/-- How long a hold takes: Android's own time, but long enough to see the ring fill -/
def holdTime (system : Nat) : Nat := max system 550

def ring (held hold : Nat) : Nat := min 1000 ((held - quiet) * 1000 / (hold - quiet))

theorem quiet_lt_hold (system : Nat) : quiet < holdTime system := by
  unfold quiet holdTime; omega

theorem never_shorter_than_android (system : Nat) : system ≤ holdTime system := Nat.le_max_left _ _

theorem ring_not_on_a_tap (held hold : Nat) (h : held ≤ quiet) : ring held hold = 0 := by
  simp [ring, Nat.sub_eq_zero_of_le h]

/-- Full exactly when the hold counts: never before, never late. -/
theorem ring_full_iff (held system : Nat) : ring held (holdTime system) = 1000 ↔ holdTime system ≤ held := by
  have hq := quiet_lt_hold system
  have pos : 0 < holdTime system - quiet := by omega
  have key : 1000 ≤ (held - quiet) * 1000 / (holdTime system - quiet) ↔ holdTime system ≤ held := by
    rw [Nat.le_div_iff_mul_le pos]; omega
  unfold ring
  rw [← key]
  omega

/-- It only ever fills while the finger stays. -/
theorem ring_grows (a b hold : Nat) (h : a ≤ b) : ring a hold ≤ ring b hold := by
  have : (a - quiet) * 1000 / (hold - quiet) ≤ (b - quiet) * 1000 / (hold - quiet) :=
    Nat.div_le_div_right (Nat.mul_le_mul_right _ (Nat.sub_le_sub_right h _))
  unfold ring
  omega

end HoldBack
