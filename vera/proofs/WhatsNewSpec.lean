/- "What's new", shown once on the first open after an update, on every device.
   Matches `Updates.whatsNewStep` (Android phone and TV), `whatsNewStep` in app/src/core/WhatsNew.ts (Windows)
   and `WhatsNew.step` in ios/Dxbi/Engine/WhatsNew.swift.

   A version is its order as a number (X.Y.Z on releases; on Vera Beta, the monotonically increasing
   4th-segment build number so each beta build's generated notes show once). `seen` is the newest
   version whose notes this device is done with.

   Key invariants:
   - A new install shows nothing: there is no update to tell about.
   - An update with notes shows them, also for someone coming from a Vera that never kept `seen`.
   - Shown once: after it, opening that version or an older one again shows nothing.
   - Not lost: when something is in the way (a video, Who's watching), the next open shows it. -/
namespace WhatsNew

structure Open where
  seen : Option Nat
  current : Nat
  /-- Vera was on this device before this version (known without `seen`) -/
  wasHere : Bool
  /-- this version has notes for this device -/
  notes : Bool

/-- This open is the first since an update -/
def updated (o : Open) : Bool :=
  match o.seen with
  | some v => decide (v < o.current)
  | none => o.wasHere

def shows (o : Open) : Bool := o.notes && updated o

/-- The newest of what was seen and what runs now: going back a version forgets nothing -/
def newest (o : Open) : Nat :=
  match o.seen with
  | some v => max v o.current
  | none => o.current

/-- What is saved: at once when there is nothing to show, else only when the sheet is really on screen -/
def seenAfter (o : Open) (onScreen : Bool) : Option Nat :=
  if shows o && !onScreen then o.seen else some (newest o)

theorem newInstallShowsNothing (c : Nat) (n s : Bool) :
    shows ⟨none, c, false, n⟩ = false ∧ seenAfter ⟨none, c, false, n⟩ s = some c := by
  cases n <;> cases s <;> simp [shows, updated, seenAfter, newest]

theorem updateShows (v c : Nat) (h : v < c) (w : Bool) : shows ⟨some v, c, w, true⟩ = true := by
  simp [shows, updated, h]

theorem firstUpdateToThisFeatureShows (c : Nat) : shows ⟨none, c, true, true⟩ = true := rfl

theorem noNotesNoSheet (s : Option Nat) (c : Nat) (w : Bool) : shows ⟨s, c, w, false⟩ = false := by
  simp [shows]

/-- Once on screen, that version and every older one stay quiet, whatever else changed -/
theorem shownOnce (o : Open) (later : Nat) (h : later ≤ o.current) (w n : Bool) :
    shows ⟨seenAfter o true, later, w, n⟩ = false := by
  have : later ≤ newest o := by
    unfold newest
    cases o.seen <;> simp <;> omega
  simp [shows, updated, seenAfter, Nat.not_lt.mpr this]

/-- Nothing to show is settled too: notes that weren't due don't turn up on a later open -/
theorem quietStaysQuiet (o : Open) (h : shows o = false) (s w n : Bool) :
    shows ⟨seenAfter o s, o.current, w, n⟩ = false := by
  have le : o.current ≤ newest o := by
    unfold newest
    cases o.seen <;> simp <;> omega
  have saved : seenAfter o s = some (newest o) := by simp [seenAfter, h]
  rw [saved]
  simp [shows, updated, Nat.not_lt.mpr le]

theorem notLost (o : Open) (h : shows o = true) :
    shows { o with seen := seenAfter o false } = true := by
  simp [seenAfter, h]

/-- What is saved never goes back -/
theorem seenNeverGoesBack (o : Open) (v : Nat) (s : Bool) (h : o.seen = some v) :
    ∃ w, seenAfter o s = some w ∧ v ≤ w := by
  unfold seenAfter
  split
  · exact ⟨v, h, Nat.le_refl v⟩
  · refine ⟨newest o, rfl, ?_⟩
    simp [newest, h]
    omega

end WhatsNew
