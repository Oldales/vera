/- Compact Android Lumi. Count adjacent taps using event time, independently
   of the draw loop's sleeping clock. A cheer consumes all three taps. -/
namespace LumiMark

def tap (count gapNs : Nat) : Nat × Bool :=
  let n := if gapNs ≤ 1400000000 then count + 1 else 1
  if n ≥ 3 then (0, true) else (n, false)

theorem third (x y : Nat) (hx : x ≤ 1400000000) (hy : y ≤ 1400000000) :
    tap (tap (tap 0 0).1 x).1 y = (0, true) := by
  simp [tap, hx, hy]

theorem expired (count gap : Nat) (late : gap > 1400000000) :
    tap count gap = (1, false) := by
  simp [tap, Nat.not_le.mpr late]

def showStars (calm : Bool) (remainingMs : Nat) := !calm && remainingMs > 0

-- The idle loop (ms): the glance and its tilt run from 1720 to 3440 of 4200. The end of a cheer moves the loop to
-- 3440, so Lumi stays upright until the next loop's glance.
def idle (sinceCheer : Nat) := (3440 + sinceCheer) % 4200

theorem uprightAfterTheCheer (ms : Nat) (soon : ms < 2480) : idle ms < 1720 ∨ 3440 ≤ idle ms := by
  unfold idle
  omega

theorem still (remaining : Nat) : showStars true remaining = false := by
  simp [showStars]

-- In artwork units, the belly's extra depth is subtracted from the
-- origin after scaling so only flight clearance changes the contact point.
theorem belly (floor clearance drop scale : Int) :
    floor - clearance - drop * scale + drop * scale = floor - clearance := by
  omega

-- In fixed-point artwork units, tip includes crown lift and vertical scale.
-- The star may shrink on a high hop, never move down through the hat.
def starRadius (wanted tip gap top : Int) : Int :=
  min wanted ((tip - gap - top) / 2)

theorem fits (wanted tip gap top : Int) (room : top ≤ tip - gap)
    (positive : 0 ≤ wanted) (clear : 0 < gap) :
    let radius := starRadius wanted tip gap top
    let center := tip - gap - radius
    0 ≤ radius ∧ top ≤ center - radius ∧ center + radius < tip := by
  unfold starRadius
  omega

-- The Android splash stays unchanged through 95 ms for every saved look.
def revealElapsed (ms : Nat) := min 115 (ms - 95)

theorem splash (ms : Nat) (early : ms ≤ 95) : revealElapsed ms = 0 := by
  unfold revealElapsed
  omega

theorem revealed (ms : Nat) (ready : 210 ≤ ms) : revealElapsed ms = 115 := by
  unfold revealElapsed
  omega
end LumiMark
