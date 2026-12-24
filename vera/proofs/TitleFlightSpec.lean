/-!
# A poster growing into its title page, and back (phone)

`TitleFlight.kt` holds the numbers. This file holds the rules that keep the page and the back stack in step:

* the page is left at most once, and only from a flight that has landed (or was cut short);
* the screen under the page is on show whenever the page doesn't cover it;
* a pull never makes the page smaller than 58 % or bigger than full;
* a page let go too early comes back to full without passing it;
* a Back from a button, which has no place on the screen, never takes hold of the page;
* a touch on a page on its way out catches it or goes nowhere: never to the page's own buttons;
* the title's name is there on time, however late the page's picture is.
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
  | grab (placed : Bool)  -- a finger pulls the page, or catches it on its way; not [placed]: a button's Back
  | back          -- the arrow or Android's Back
  | letGo (far : Bool)
  | cut           -- a touch elsewhere, or another Back, while it flies: the page is left now
  | settle        -- the values have come to rest
  | covered       -- it reached its poster, but another screen was opened over it meanwhile
  deriving DecidableEq, Repr

/-- A page opened from a poster: the screen it came from is still there while it grows. -/
def opened : State := ⟨.opening, true, 0⟩

/-- A page that stepped in as every other screen does. -/
def stepped : State := ⟨.rest, false, 0⟩

def step (s : State) : Event → State
  | .grab placed => match placed, s.phase with
      | true, .rest | true, .opening | true, .closing => { s with phase := .held, under := true }
      | _, _ => s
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
  | .covered => match s.phase with
      | .closing => { s with phase := .rest, under := false }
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
  | grab placed => cases placed <;> cases p <;> simp_all [Good, step] <;> omega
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
theorem caught_returns : (run opened [.settle, .back, .grab true, .letGo false, .settle]) = ⟨.rest, false, 0⟩ := by decide

/-- A Back from a button takes hold of nothing. -/
theorem button_never_grabs (s : State) : step s (.grab false) = s := by
  obtain ⟨p, u, n⟩ := s; cases p <;> rfl

/-- A page another screen was opened over isn't left: it is whole again under that one, never blank. -/
theorem covered_is_kept (s : State) (h : s.phase = .closing) :
    (step s .covered).phase = .rest ∧ (step s .covered).pops = s.pops := by simp [step, h]

/-! ## A touch while the page is on its way out -/

inductive Touch
  | caught     -- the page is in the hand
  | swallowed  -- the page is gone at once, and the touch does nothing else
  | passed     -- the page is gone at once, and the touch is the screen's under it
  deriving DecidableEq, Repr

/-- [catchable]: still big enough, with a poster to go to, and not off the back stack already -/
def touch (inside catchable : Bool) : Touch :=
  if inside then (if catchable then .caught else .swallowed) else .passed

/-- Whatever is under the finger on the leaving page, its Play among it, never gets the touch. -/
theorem leaving_page_gets_no_touch (c : Bool) : touch true c ≠ .passed := by cases c <;> decide

theorem beside_it_the_touch_goes_on (c : Bool) : touch false c = .passed := by cases c <;> decide

/-- What the page may start, however it was asked: nothing once it is leaving or another is on top. -/
def starts (onTop leaving : Bool) : Bool := onTop && !leaving

theorem leaving_starts_nothing (t : Bool) : starts t true = false := by cases t <;> rfl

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

/-! ## The name and the picture -/

structure Name where
  /-- the page's own picture isn't there yet: the poster stands in for it -/
  waiting : Bool
  leaving : Bool
  /-- where the logo is going: in, or out -/
  logo : Bool
  deriving DecidableEq, Repr

inductive Moment
  | picture  -- the page's picture is drawn
  | leave    -- Back, or a pull let go far enough
  | caught   -- caught on its way out
  | kept     -- landed, but another screen was opened over it
  deriving DecidableEq, Repr

/-- `open`: the logo is on its way in from the start. -/
def named : Name := ⟨true, false, true⟩

def Name.on (s : Name) : Moment → Name
  | .picture => { s with waiting := false }
  | .leave => { s with leaving := true, logo := false }
  | .caught => if s.leaving then { s with leaving := false, logo := true } else s
  | .kept => if s.leaving then ⟨false, false, true⟩ else s

/-- Whatever happened, and whether the picture came or not, a page that isn't leaving has its name. -/
theorem always_named (ms : List Moment) : (ms.foldl Name.on named).logo = !(ms.foldl Name.on named).leaving := by
  suffices h : ∀ s : Name, s.logo = !s.leaving → (ms.foldl Name.on s).logo = !(ms.foldl Name.on s).leaving from h _ rfl
  induction ms with
  | nil => exact fun _ h => h
  | cons m ms ih =>
    intro s h
    refine ih _ ?_
    cases m <;> simp only [Name.on] <;> (try split) <;> simp_all

end TitleFlight
