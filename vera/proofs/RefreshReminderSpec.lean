/- "Refresh Vera", for an iPhone or iPad where Vera was installed with SideStore or AltStore: Apple signs such an app
   for a few days (7 with a free account), after which it no longer opens until it's refreshed.
   Matches `RefreshRules` in ios/Dxbi/Engine/RefreshReminder.swift.

   Times are minutes on the device's own clock, counted from a midnight.

   Key invariants:
   - Both reminders come before Vera stops opening, never at night, and never at the same moment.
   - Nothing is planned for a time that has passed.
   - The sheet comes by itself once for each time Vera is signed, when it runs out soon; the question about reminders
     comes once at all; and neither is about a signing that has run out. -/
namespace RefreshReminder

def day : Nat := 1440
def morning : Nat := 540   -- 9:00
def night : Nat := 1260    -- 21:00
def evening : Nat := 1200  -- 20:00

/-- A moment at night moves to the evening before it -/
def awake (t : Nat) : Nat :=
  if t % day < morning then t - t % day - day + evening
  else if night ≤ t % day then t - t % day + evening
  else t

def first (expires : Nat) : Nat := awake (expires - day)
def last (expires : Nat) : Nat := awake (expires - 180)

def planned (expires now : Nat) : List Nat :=
  [first expires, last expires].filter fun t => decide (now < t)

/-- (dates are days past the clock's first two, so nothing falls before it) -/
theorem awakeNotLater (t : Nat) (h : day ≤ t) : awake t ≤ t := by
  unfold awake day morning night evening at *
  split
  · omega
  · split <;> omega

theorem neverAtNight (t : Nat) : morning ≤ awake t % day ∧ awake t % day < night := by
  unfold awake day morning night evening at *
  split
  · omega
  · split <;> omega

theorem bothBeforeItRunsOut (e : Nat) (h : 3 * day ≤ e) : first e < e ∧ last e < e := by
  have a := awakeNotLater (e - day) (by unfold day at *; omega)
  have b := awakeNotLater (e - 180) (by unfold day at *; omega)
  unfold first last day at *
  omega

theorem firstComesFirst (e : Nat) (h : 3 * day ≤ e) : first e < last e := by
  unfold first last awake day morning night evening at *
  repeat' split
  all_goals omega

theorem nothingInThePast (e now t : Nat) (h : t ∈ planned e now) : now < t := by
  simp [planned] at h
  exact h.2

theorem nothingAfterItRunsOut (e now t : Nat) (h : 3 * day ≤ e) (m : t ∈ planned e now) : t < e := by
  have b := bothBeforeItRunsOut e h
  simp [planned] at m
  rcases m.1 with r | r <;> omega

/-! What comes by itself when Vera opens -/

inductive Notice | none | due | question
  deriving DecidableEq

structure Open where
  expires : Nat
  now : Nat
  /-- how long Vera is signed for each time, in days -/
  signedFor : Nat
  /-- the signing the sheet last came for -/
  toldFor : Option Nat
  /-- the question about reminders was shown before -/
  asked : Bool
  remindersOn : Bool

def soon : Nat := 2 * day

def notice (o : Open) : Notice :=
  if o.expires ≤ o.now then .none
  else if o.expires - o.now ≤ soon ∧ o.toldFor ≠ some o.expires then .due
  else if o.signedFor ≤ 30 ∧ o.asked = false ∧ o.remindersOn = false then .question
  else .none

/-- What is kept once a notice is on screen. A sheet about running out offers reminders too, so it's also the question -/
def shown (o : Open) : Open :=
  match notice o with
  | .none => o
  | .due => { o with toldFor := some o.expires, asked := true }
  | .question => { o with asked := true }

theorem nothingOnceItRanOut (o : Open) (h : o.expires ≤ o.now) : notice o = .none := by
  simp [notice, h]

theorem soonIsTold (o : Open) (h : o.now < o.expires) (s : o.expires - o.now ≤ soon) (n : o.toldFor ≠ some o.expires) :
    notice o = .due := by
  simp [notice, Nat.not_le.mpr h, s, n]

/-- After a notice, opening Vera again right away shows nothing -/
theorem onlyOnce (o : Open) (h : notice o ≠ .none) : notice (shown o) = .none ∨ notice o = .question := by
  cases c : notice o with
  | none => exact absurd c h
  | question => exact Or.inr rfl
  | due =>
    left
    have s : shown o = { o with toldFor := some o.expires, asked := true } := by
      unfold shown; rw [c]
    rw [s]
    simp [notice]

/-- The question never comes a second time, whenever Vera opens -/
theorem askedOnce (o : Open) (later : Nat) (e : Nat) : notice { shown { o with asked := true } with now := later, expires := e } ≠ .question := by
  have a : (shown { o with asked := true }).asked = true := by
    unfold shown
    split <;> rfl
  unfold notice
  simp only [a]
  split
  · simp
  · split <;> simp

/-- Signed again (a new date), running out soon is told again -/
theorem toldAgainForTheNext (o : Open) (e : Nat) (h : o.now < e) (s : e - o.now ≤ soon) (new : e ≠ o.expires) (t : o.toldFor = some o.expires) :
    notice { o with expires := e } = .due := by
  apply soonIsTold <;> simp_all
  exact fun h => new h.symm

/-- An account that signs for longer isn't asked: only told, when it does run out soon -/
theorem longSigningIsNotAsked (o : Open) (h : 30 < o.signedFor) : notice o ≠ .question := by
  unfold notice
  split
  · simp
  · split
    · simp
    · simp [Nat.not_le.mpr h]

end RefreshReminder
