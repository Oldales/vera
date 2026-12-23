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

-- The idle loop on the TV (ms): the glance and its tilt run from 1720 to 3440 of 4200. The end of a cheer moves the loop
-- to 3440, so Lumi stays upright until the next loop's glance. The phone's looks are further down.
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

/-! What little Lumi does by itself on the phone (`LumiMarkLife.kt`), in ms and hundredths. -/

/-- Rest for `gap`, then the keys: when, how far to the side, how far down. Blinks count from the first key. -/
structure Look where
  gap : Nat
  keys : List (Nat × Int × Int)
  blinks : List Nat
  star : Bool
  deriving DecidableEq

def Look.length (l : Look) : Nat := (l.keys.getLast?.map (·.1)).getD 300 + 800

def looks : List Look :=
  [⟨1800, [(0, 100, -55), (1150, 0, 0)], [1130], false⟩,
   ⟨3000, [(0, -90, -35), (1000, 0, 0)], [30], false⟩,
   ⟨2500, [(0, 12, -125), (1300, 0, 0)], [1290], true⟩,
   ⟨4000, [], [0, 235], false⟩,
   ⟨2700, [(0, -100, -60), (820, 55, -45), (1650, 0, 0)], [800], false⟩]

/-- On an empty page Lumi looks for something. -/
def search : List Look :=
  [⟨1500, [(0, 100, -35), (950, -100, -35), (2000, 0, 0)], [940], false⟩,
   ⟨3000, [(0, 12, -125), (1300, 0, 0)], [1290], true⟩,
   ⟨2600, [(0, -100, 35), (1150, 0, 0)], [1140], false⟩,
   ⟨3800, [], [0, 235], false⟩,
   ⟨2400, [(0, -100, -50), (900, 100, 20), (1950, 0, 0)], [890], false⟩]

def neverTwice (l : List Look) : Bool :=
  (List.range l.length).all fun i => l[i]? != l[(i + 1) % l.length]?

theorem noLookTwiceInARow : neverTwice looks = true ∧ neverTwice search = true := by decide

/-- The body is the last to follow: 170 ms behind the eyes, and 430 ms on the way. A blink takes 190 ms. -/
def endsHome (l : Look) : Bool :=
  (match l.keys.getLast? with
    | none => true
    | some (at_, x, y) => x == 0 && y == 0 && decide (at_ + 170 + 430 ≤ l.length)) &&
  l.blinks.all fun b => decide (b + 190 ≤ l.length)

/-- Every look is back at the front and done before Lumi stops asking for frames. -/
theorem looksEndHome : (looks ++ search).all endsHome = true := by decide

def awake (l : List Look) : Nat := (l.map Look.length).sum
def cycle (l : List Look) : Nat := (l.map fun k => k.gap + k.length).sum

/-- The looks themselves need frames for less than half of the time, as the old loop did (41%). The star swings out for a
    moment after them: `LumiMarkLifeTest` holds the whole of it to a limit. -/
theorem mostlyAsleep : 100 * awake looks ≤ 41 * cycle looks ∧ 100 * awake search ≤ 46 * cycle search := by decide

/-- The end of a cheer puts the clock before the first look, so it stays upright for the same 2480 ms as on the TV. -/
def afterCheer (l : List Look) : Int := (l.head?.map (·.gap)).getD 0 - 2480

theorem uprightAsLong (ms : Int) (soon : ms < 2480) :
    afterCheer looks + ms < 1800 ∧ afterCheer search + ms < 1500 := by
  have a : afterCheer looks = -680 := by decide
  have b : afterCheer search = -980 := by decide
  omega

/-! Something went wrong: a sigh every 6800 ms, then a blink on its own. -/

def sighing (ms : Nat) : Prop := (700 ≤ ms % 6800 ∧ ms % 6800 < 4350) ∨ (5600 ≤ ms % 6800 ∧ ms % 6800 < 5790)

def sighWait (ms : Nat) : Nat :=
  let t := ms % 6800
  if t < 700 then 700 - t else if t < 4350 then 0 else if t < 5600 then 5600 - t else if t < 5790 then 0 else 7500 - t

/-- Lumi never sleeps through a sigh, and always wakes for the next one. -/
theorem sleepsToTheNext (ms k : Nat) (h : k < sighWait ms) : ¬ sighing (ms + k) := by
  unfold sighWait at h
  unfold sighing
  simp only at h
  split at h
  · omega
  · split at h
    · omega
    · split at h
      · omega
      · split at h <;> omega

theorem wakesForIt (ms : Nat) : sighing (ms + sighWait ms) := by
  unfold sighWait sighing
  simp only
  split
  · omega
  · split
    · omega
    · split
      · omega
      · split <;> omega

theorem otherWayNextTime (ms : Nat) : (ms / 6800) % 2 ≠ ((ms + 6800) / 6800) % 2 := by omega

/-! Loading: Lumi keeps its star up. `q` (0..100) is how far the toss is. -/

def toss (q : Nat) := min q 100 * (100 - min q 100)

theorem tossLeavesAndLandsOnTheTuft : toss 0 = 0 ∧ ∀ q, 100 ≤ q → toss q = 0 := by
  refine ⟨by decide, fun q h => ?_⟩
  have m : min q 100 = 100 := by omega
  simp [toss, m]

/-- Side (hundredths), height (tenths) and whether it turns. -/
def tosses : List (Int × Nat × Bool) := [(-100, 50, false), (100, 60, false), (60, 50, false), (-100, 75, true)]

theorem noTossTwiceInARow :
    (List.range 4).all (fun i => tosses[i]? != tosses[(i + 1) % 4]?) = true := by decide

/-! A tap in mid-hop. Where the shape was is carried over and gives way to the new hop in 115 ms. -/

def carry (was hop : Int) (ms : Nat) : Int := (was * (115 - min ms 115 : Nat) + hop * (min ms 115 : Nat)) / 115

theorem noSnap (was hop : Int) : carry was hop 0 = was := by
  unfold carry
  simp

theorem thenTheHop (was hop : Int) (ms : Nat) (h : 115 ≤ ms) : carry was hop ms = hop := by
  have m : min ms 115 = 115 := by omega
  unfold carry
  simp [m]

/-- The star hangs up to 12 above its tuft by itself, over a gap of at most 8.6 and a toss of at most 7.5. In hundredths:
    while the bare tip stays within 106 of the ground (`LumiMarkLifeTest`), the slot, which reaches 155.5 up, has room for
    a star even with all of them at once, so it never turns inside out. In the test it stays far larger. -/
theorem roomForTheStar (tip hang toss : Int) (h : tip ≤ 10600) (l : hang ≤ 1200) (u : toss ≤ 750) :
    1070 ≤ (15550 - tip - (860 + hang + toss)) / 2 := by omega

/-! A cheer takes over what Lumi does by itself in 115 ms, from however much of it (`before`, in percent) there was. -/

def given (before ms : Nat) : Nat := before * (115 - min ms 115)

theorem takesOverFromWhatWasThere (before : Nat) : given before 0 = before * 115 := by simp [given]

theorem secondCheerInTheFirst (ms : Nat) : given 0 ms = 0 := by simp [given]

/-! The launch on the phone: the flight after the landing (650 ms) runs 32 / 25 as fast. The hop keeps its time.
    `drawn` is the moment of the study that shows `ms` after the start, in 25ths of a ms. -/

def drawn (ms : Nat) : Nat := if ms ≤ 650 then 25 * ms else 25 * 650 + 32 * (ms - 650)

theorem hopKeepsItsTime (ms : Nat) (h : ms ≤ 650) : drawn ms = 25 * ms := by simp [drawn, h]

theorem neverBack (a b : Nat) (h : a ≤ b) : drawn a ≤ drawn b := by
  unfold drawn
  split <;> split <;> omega

/-- The light is out (2290 ms of the study) by 1932 ms. -/
theorem endsSooner : 25 * 2290 ≤ drawn 1932 ∧ drawn 1931 < 25 * 2290 := by decide

end LumiMark
