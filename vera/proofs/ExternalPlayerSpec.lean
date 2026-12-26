/-
A video in an external player on Windows (mpv, VLC): whose place it keeps, and when it may open.
Implemented in app/src/preload/ui/externalPlayerTracker.ts and app/src/preload/api/externalPlayer.ts.
-/

namespace Vera.ExternalPlayer

/-- What can happen while the player is open. `core`: Stremio's core is on another profile or account; `viewer v`: Vera's
viewer is `v`; `write`: the player tells its place, or closes. -/
inductive Event where
  | core
  | viewer (v : Nat)
  | write
deriving DecidableEq, Repr

/-- [owner]: who it was opened for; [here]: Vera's viewer now; [gone]: let go of. -/
structure State where
  owner : Nat
  here : Nat
  gone : Bool
deriving DecidableEq, Repr

/-- `mine`, asked in the same step as the write. -/
def mine (s : State) : Bool := !s.gone && s.owner == s.here

def step (s : State) : Event → State
  | .core => { s with gone := true }
  | .viewer v => { s with here := v }
  | .write => { s with gone := !mine s }

/-- Whom each write goes to, in order. -/
def writes (s : State) : List Event → List Nat
  | [] => []
  | e :: es => (if e = .write ∧ mine s = true then [s.here] else []) ++ writes (step s e) es

theorem owner_stays (s : State) (e : Event) : (step s e).owner = s.owner := by cases e <;> rfl

theorem only_the_owner_is_written_to (s : State) (es : List Event) : ∀ v ∈ writes s es, v = s.owner := by
  induction es generalizing s with
  | nil => simp [writes]
  | cons e es ih =>
    intro v hv
    rw [writes, List.mem_append] at hv
    cases hv with
    | inl h =>
      split at h
      · rename_i hm
        have hw := hm.2
        simp [mine] at hw
        simp at h
        rw [h, hw.2]
      · simp at h
    | inr h => rw [ih (step s e) v h, owner_stays]

/-- Let go of, it stays that way: also when the first viewer comes back. -/
theorem gone_writes_nothing (s : State) (h : s.gone = true) (es : List Event) : writes s es = [] := by
  induction es generalizing s with
  | nil => rfl
  | cons e es ih =>
    have hm : mine s = false := by simp [mine, h]
    have hg : (step s e).gone = true := by cases e <;> simp [step, h, hm]
    simp [writes, hm, ih (step s e) hg]

/-- It opens on the answer given last, after its place was looked up. -/
def opens (atFirst afterwards : Bool) : Bool := atFirst && afterwards

theorem refused_afterwards_stays_closed (atFirst : Bool) : opens atFirst false = false := by simp [opens]

end Vera.ExternalPlayer
