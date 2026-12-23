/- What keeps Lumi alive on the loading screens (`LumiLife.kt`): the star's blow travels through the body, the eyes lead
   but never leave the face, and no two loops of the Spiral in a row are the same. -/
namespace LumiLife

/-! The blow, in ms after the star touches the tuft. Each part starts and peaks after the one before it. -/

structure Beat where
  start : Nat
  peak : Nat
  done : Nat

def tuft : Beat := ⟨0, 45, 200⟩
def body : Beat := ⟨12, 95, 290⟩
def face : Beat := ⟨45, 145, 380⟩
def cheeks : Beat := ⟨70, 190, 480⟩

def follows (a b : Beat) : Prop := a.start < b.start ∧ a.peak < b.peak ∧ b.start < a.done

/-- One blow, not four: each part starts while the one before it is still moving. -/
theorem blowTravels : follows tuft body ∧ follows body face ∧ follows face cheeks := by
  unfold follows tuft body face cheeks
  decide

/-- The star's bounce after the catch, up from 110 ms to 440 ms. `hop` is its height on a scale where the top is 330² / 4. -/
def up (ms : Nat) := min (ms - 110) 330
def hop (ms : Nat) := up ms * (330 - up ms)

theorem noHopBefore {ms : Nat} (h : ms ≤ 110) : hop ms = 0 := by
  have z : up ms = 0 := by unfold up; omega
  simp [hop, z]

theorem homeAfter {ms : Nat} (h : 440 ≤ ms) : hop ms = 0 := by
  have f : up ms = 330 := by unfold up; omega
  simp [hop, f]

/-! The Spiral's loops. The size is a share of the full loop, in hundredths. -/

structure Loop where
  clockwise : Bool
  size : Nat
  beams : Bool
  deriving DecidableEq

def loops : List Loop :=
  [⟨true, 100, true⟩, ⟨false, 86, false⟩, ⟨true, 72, false⟩, ⟨false, 100, true⟩, ⟨true, 80, false⟩]

def loop (cycle : Nat) : Loop := loops[cycle % 5]'(by
  have : cycle % 5 < 5 := Nat.mod_lt _ (by decide)
  simpa [loops] using this)

private theorem step : ∀ k : Fin 5, loops[k.val]'(by simp [loops]) ≠ loops[(k.val + 1) % 5]'(by
    have : (k.val + 1) % 5 < 5 := Nat.mod_lt _ (by decide)
    simpa [loops] using this) := by decide

theorem neverTheSameTwice (cycle : Nat) : loop cycle ≠ loop (cycle + 1) := by
  have h : cycle % 5 < 5 := Nat.mod_lt _ (by decide)
  have e : (cycle + 1) % 5 = (cycle % 5 + 1) % 5 := by omega
  have s := step ⟨cycle % 5, h⟩
  simp only [loop, e]
  exact s

/-- A loop with reach `r` in the first one stays inside it, so the stage's bounds still hold. -/
theorem staysInside (cycle r : Nat) : (loop cycle).size * r ≤ 100 * r := by
  apply Nat.mul_le_mul_right
  have all : ∀ l ∈ loops, l.size ≤ 100 := by decide
  exact all _ (List.getElem_mem _)

/-- The first loop is the one people know. -/
theorem firstIsWhole : loop 0 = ⟨true, 100, true⟩ := by decide

/-! The eyes inside the face, in hundredths of an artwork unit. Each eye rests 25 to its side and may lead by at most 3.8.
    A round eye is at most 9.05 wide each way (Startled), Smug's lid 11.2. The mouth reaches at most 12.1 with its round
    end. Shut eyes and Smug's lid are wider than this first rule allows: they stay above the mouth instead, which only the
    drawings show. -/

def eye (lead : Int) : Int := 2500 + lead

theorem roundEyesClearTheMouth (lead : Int) (h : -380 ≤ lead) : 1210 < eye lead - 905 := by
  unfold eye
  omega

/-- Lumi is over 57 units wide each way at the eyes. A finger and a hand together take the face at most 10.6 aside. -/
theorem eyesStayOnLumi (lead face : Int) (h : lead ≤ 380) (f : face ≤ 1060) : eye lead + 1120 + face < 5700 := by
  unfold eye
  omega

/-- The look up at the star after the smile happens once, and never over a finger or a mood. -/
def looksUp (looked touched awe due : Bool) : Bool := !looked && !touched && awe && due

theorem looksOnce (touched awe due : Bool) : looksUp true touched awe due = false := by
  simp [looksUp]

theorem neverOverAFinger (looked awe due : Bool) : looksUp looked true awe due = false := by
  simp [looksUp]

end LumiLife
