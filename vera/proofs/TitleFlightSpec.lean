/-!
# A poster growing into its title page, and back (phone)

`TitleFlight.kt` holds the numbers. This file holds the rules that keep the page and the back stack in step:

* the page is left at most once, and only from a flight that has landed (or was cut short);
* the screen under the page is on show whenever the page doesn't cover it;
* a pull never makes the page smaller than 58 % or bigger than full;
* a page let go too early comes back to full without passing it.
-/

namespace TitleFlight

inductive Phase
  | rest      -- the page covers the screen
  | opening   -- growing, or springing back to full
  | held      -- in the hand
  | closing   -- on its way to the poster
  | landed    -- the row's own poster has taken over
  deriving DecidableEq, Repr

structure State where
  phase : Phase
  /-- the screen under it is composed -/
  under : Bool
  /-- how many times the back stack was popped for this page -/
  pops : Nat
  deriving DecidableEq, Repr

inductive Event
  | grab          -- a finger pulls the page, or catches it on its way
  | back          -- the arrow or Android's Back
  | letGo (far : Bool)
  | cut           -- a touch elsewhere, or another Back, while it flies: the page is left now
  | settle        -- the values have come to rest
  deriving DecidableEq, Repr

/-- A page opened from a poster: the screen it came from is still there while it grows. -/
def opened : State := ⟨.opening, true, 0⟩

/-- A page that stepped in as every other screen does. -/
def stepped : State := ⟨.rest, false, 0⟩

def step (s : State) : Event → State
  | .grab => match s.phase with
      | .rest | .opening | .closing => { s with phase := .held, under := true }
      | _ => s
  | .back => match s.phase with
      | .rest | .opening | .held => { s with phase := .closing, under := true }
      | _ => s
  | .letGo far => match s.phase with
      | .held => { s with phase := if far then .closing else .opening }
      | _ => s
  | .cut => match s.phase with
      | .closing => { s with phase := .landed, pops := s.pops + 1 }
      | _ => s
  | .settle => match s.phase with
      | .opening => { s with phase := .rest, under := false }
      | .closing => { s with phase := .landed, pops := s.pops + 1 }
      | _ => s

def run (s : State) (es : List Event) : State := es.foldl step s

/-- Popped exactly when landed, and the screen under it is there whenever the page isn't at rest. -/
def Good (s : State) : Prop :=
  (s.phase = .landed ↔ s.pops = 1) ∧ s.pops ≤ 1 ∧ (s.phase ≠ .rest → s.under = true)

theorem good_opened : Good opened := by simp [Good, opened]
theorem good_stepped : Good stepped := by simp [Good, stepped]

theorem good_step (s : State) (e : Event) (h : Good s) : Good (step s e) := by
  obtain ⟨p, u, n⟩ := s
  obtain ⟨h1, h2, h3⟩ := h
  cases e with
  | letGo far => cases far <;> cases p <;> simp_all [Good, step] <;> omega
  | _ => cases p <;> simp_all [Good, step] <;> omega

theorem good_run (s : State) (es : List Event) (h : Good s) : Good (run s es) := by
  induction es generalizing s with
  | nil => exact h
  | cons e es ih => exact ih (step s e) (good_step s e h)

/-- However it is pulled, caught, let go and tapped, a page is left at most once. -/
theorem left_once (es : List Event) : (run opened es).pops ≤ 1 ∧ (run stepped es).pops ≤ 1 :=
  ⟨(good_run _ es good_opened).2.1, (good_run _ es good_stepped).2.1⟩

/-- Once landed, nothing brings it back or pops again. -/
theorem landed_stays (s : State) (e : Event) (h : s.phase = .landed) : step s e = s := by
  cases e <;> simp [step, h]

/-- A page caught on its way home hasn't been left yet: it can go back to full. -/
theorem caught_returns : (run opened [.settle, .back, .grab, .letGo false, .settle]) = ⟨.rest, false, 0⟩ := by decide

/-! ## The pull: size = 1 - 0.42 · e² / (e² + 260²), as hundredths over the same denominator -/

def sizeTop (e : Nat) : Nat := 100 * (e * e + 260 * 260) - 42 * (e * e)
def sizeBase (e : Nat) : Nat := e * e + 260 * 260

theorem never_above_full (e : Nat) : sizeTop e ≤ 100 * sizeBase e := by
  unfold sizeTop sizeBase; exact Nat.sub_le _ _

theorem never_below_58 (e : Nat) : 58 * sizeBase e ≤ sizeTop e := by
  unfold sizeTop sizeBase; omega

theorem full_until_start : sizeTop 0 = 100 * sizeBase 0 := by decide

/-! ## Coming back to full: `off + b·t` is the critically damped spring without its (positive) decay -/

/-- The speed towards full is limited to ω·off, so `b = v + ω·off` isn't negative -/
def limited (w off v : Int) : Int := max (-(w * off)) (min 0 v)

theorem back_never_passes (w off v t : Int) (ho : 0 ≤ off) (ht : 0 ≤ t) :
    0 ≤ off + (limited w off v + w * off) * t := by
  have hb : 0 ≤ limited w off v + w * off := by unfold limited; omega
  exact Int.add_nonneg ho (Int.mul_nonneg hb ht)

end TitleFlight
