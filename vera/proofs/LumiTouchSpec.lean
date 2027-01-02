/- What a finger does to Lumi on the three loading screens (`LumiStagePhysics`, `LumiStagePlay.kt`).
   One touch has one meaning: it never pokes and pets, and it never wakes and pokes. -/
namespace LumiTouch

/-- Where the finger came down. The star is asked first, then the body. -/
inductive Place | star | body | beside
  deriving DecidableEq

def place (onStar onBody : Bool) : Place :=
  if onStar then .star else if onBody then .body else .beside

/-- One finished touch on the body. `held` in ms. `ready` is false during the entrance. -/
structure Press where
  -- `ready` is read as the finger lands: a press that starts in the entrance stays one.
  held : Nat
  moved : Bool
  woke : Bool
  ready : Bool
  lifted : Bool

/-- A still hold turns into petting at 400 ms. Once petting, moving is stroking, so `moved` is only what came before. -/
def pets (p : Press) : Bool := p.ready && !p.moved && !p.woke && decide (400 ≤ p.held)

inductive Outcome | poke | petted | nothing
  deriving DecidableEq

/-- What letting go does. -/
def release (p : Press) : Outcome :=
  if pets p then (if p.lifted then .petted else .nothing)
  else if p.lifted && p.ready && !p.moved && !p.woke then .poke
  else .nothing

theorem pokeIsAShortStillTap (p : Press) (h : release p = .poke) :
    p.held < 400 ∧ p.moved = false ∧ p.woke = false ∧ p.ready = true := by
  obtain ⟨held, moved, woke, ready, lifted⟩ := p
  cases moved <;> cases woke <;> cases ready <;> cases lifted <;> simp [release, pets] at h ⊢
  omega

/-- Pulling Lumi about is not a poke, and neither is the touch that wakes it or one during the entrance. -/
theorem pullNeverPokes (p : Press) (h : p.moved = true) : release p = .nothing := by
  simp [release, pets, h]

theorem wakingNeverPokes (p : Press) (h : p.woke = true) : release p = .nothing := by
  simp [release, pets, h]

theorem entranceOnlySquashes (p : Press) (h : p.ready = false) : release p = .nothing := by
  simp [release, pets, h]

/-- The screen changing hands under the finger lets go without a mood. -/
theorem handoffNeverPokes (p : Press) (h : p.lifted = false) : release p = .nothing := by
  cases hp : pets p <;> simp [release, hp, h]

/-- Where the entrance is after a touch, `at` ms in. A tap beside Lumi once played it again from 0. -/
def entranceAfter (_ : Place) (at_ : Nat) : Nat := at_

/-- However often and wherever it is tapped while the video loads, the entrance never starts over. -/
theorem neverStartsOver (taps : List Place) (at_ : Nat) :
    taps.foldl (fun t p => entranceAfter p t) at_ = at_ := by
  induction taps with
  | nil => rfl
  | cons p ps ih => simpa [entranceAfter] using ih

/-- A touch that wakes Lumi does nothing else, wherever it lands. -/
def beyondWaking (woke : Bool) (does : Place) : Option Place := if woke then none else some does

theorem wakingOnlyWakes (p : Place) : beyondWaking true p = none := rfl

/-- A thrown star, one frame on: gravity `g` takes from its speed `v`, and the speed moves its height `h`. -/
def flight (g : Int) : Nat → Int → Int → Int
  | 0, h, _ => h
  | n + 1, h, v => flight g n (h + (v - g)) (v - g)

/-- Past the top it falls at least `g` a frame, so it reaches the tuft. -/
theorem fallsHome (g : Int) (hg : 0 < g) :
    ∀ (k : Nat) (h v : Int), v ≤ 0 → h ≤ k → ∃ n, flight g n h v ≤ 0 := by
  intro k
  induction k with
  | zero => intro h v _ hh; exact ⟨0, by simpa [flight] using hh⟩
  | succ k ih =>
    intro h v hv hh
    obtain ⟨n, hn⟩ := ih (h + (v - g)) (v - g) (by omega) (by omega)
    exact ⟨n + 1, hn⟩

/-- However hard it is thrown, and from however high, the star comes home. The code ends the throw at that frame. -/
theorem alwaysComesHome (g : Int) (hg : 0 < g) :
    ∀ (m : Nat) (h v : Int), v ≤ m → ∃ n, flight g n h v ≤ 0 := by
  intro m
  induction m with
  | zero => intro h v hv; exact fallsHome g hg h.toNat h v (by omega) (by omega)
  | succ m ih =>
    intro h v hv
    obtain ⟨n, hn⟩ := ih (h + (v - g)) (v - g) (by omega)
    exact ⟨n + 1, hn⟩

/-- Lumi spiral, ms into its 4800 ms cycle: the star is home from 3130 and leaves at 370 of the next one. -/
def tappable (ms : Nat) : Bool := decide (3130 ≤ ms ∧ ms ≤ 4200)

/-- The longest throw (724 ms, from a second tap at the top; LumiTouchTest flies it) and its small bounce (170) end before it leaves. -/
theorem tapLandsBeforeTheLoop (ms : Nat) (h : tappable ms = true) : ms + 724 + 170 ≤ 4800 + 370 := by
  simp [tappable] at h
  omega

/-- While a petted Lumi rests, the Spiral waits at the end of its cycle instead of hopping off. -/
def wait (petting : Bool) (ms dt : Nat) : Nat :=
  if petting && decide (3770 ≤ ms ∧ ms < 4800) then max ms (min (ms + dt) 4790) else ms + dt

theorem pettedStays (ms dt : Nat) (a : 3770 ≤ ms) (b : ms ≤ 4790) :
    3770 ≤ wait true ms dt ∧ wait true ms dt ≤ 4790 := by
  unfold wait
  have c : 3770 ≤ ms ∧ ms < 4800 := by omega
  simp [c]
  omega

/-- It never runs backwards, wherever in the cycle the hand comes down. -/
theorem neverBack (petting : Bool) (ms dt : Nat) : ms ≤ wait petting ms dt := by
  unfold wait
  split <;> omega

theorem otherwiseUntouched (ms dt : Nat) : wait false ms dt = ms + dt := by simp [wait]

/-- Quiet time. Any touch or mood starts it again, and only a long quiet reaches the nap (15.5 s). -/
def quiet (sofar dt : Nat) (busy : Bool) : Nat := if busy then 0 else sofar + dt

theorem touchWakes (sofar dt : Nat) : quiet sofar dt true < 15500 := by simp [quiet]

/-- The goodbye (ms) is over when the screen's own fade is, so the picture waits for nothing. -/
def duck (ms : Nat) : Nat := min (ms - 58) 122

theorem goodbyeFitsTheFade (ms : Nat) (h : 180 ≤ ms) : duck ms = 122 := by unfold duck; omega

end LumiTouch
