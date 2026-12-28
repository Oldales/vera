/-
A video in an external player on Windows (mpv, VLC): whose place it keeps, and when it may open.
Implemented in app/src/preload/ui/externalPlayerTracker.ts and app/src/preload/api/externalPlayer.ts.
-/

namespace Vera.ExternalPlayer

/-- What can happen from the moment its place is looked up. `core`: Stremio's core is on another profile or account;
`chosen v`: `v` was chosen on Vera's own screen (counted, so there and back is seen too); `viewer v`: Vera's viewer is `v`
by any other way; `write`: the player tells its place, or closes. A viewer is a person here, not an id: a sync may give
them another id (`theirs`, by the ids it replaced or their Stremio profile). -/
inductive Event where
  | core
  | chosen (v : Nat)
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
  | .chosen v => { s with here := v, gone := true }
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

/-- Another viewer chosen: nothing more is written, whoever comes back. -/
theorem chosen_lets_go (s : State) (v : Nat) (es : List Event) : writes s (.chosen v :: es) = [] := by
  simp [writes, gone_writes_nothing (step s (.chosen v)) rfl es]

/-- Stremio's core changes profile before Vera's viewer does. Its switches are counted, and Vera's viewer is known to be the
core's only when the profiles last applied were read since the last one (`veraStremio.settle`). -/
def settled (readAt switches : Nat) : Bool := readAt == switches

/-- It opens on the answer given last, after its place was looked up, about a viewer known to be the core's. `askedAt`: the
switches counted when the title was asked about. -/
def opens (atFirst afterwards : Bool) (askedAt readAt switches : Nat) : Bool :=
  atFirst && afterwards && settled readAt switches && askedAt == switches

theorem refused_afterwards_stays_closed (atFirst : Bool) (q r n : Nat) : opens atFirst false q r n = false := by simp [opens]

/-- A switch the viewer hasn't followed yet keeps it closed, whatever was answered for the last viewer. -/
theorem switched_since_stays_closed (a b : Bool) (q r n : Nat) (h : r < n) : opens a b q r n = false := by
  have : r ≠ n := Nat.ne_of_lt h
  simp [opens, settled, this]

/-- Any switch while the title was looked up does too, also there and back: the answer may be the other viewer's. -/
theorem switched_while_asked_stays_closed (a b : Bool) (q r n : Nat) (h : q < n) : opens a b q r n = false := by
  have : q ≠ n := Nat.ne_of_lt h
  simp [opens, this]

/-- Which look-up's video is kept when `mine` is done and `kept` was there: the one opened last. -/
def keep (kept : Option Nat) (mine : Nat) : Nat :=
  match kept with
  | some k => if mine < k then k else mine
  | none => mine

theorem never_an_older_one (k mine : Nat) : k ≤ keep (some k) mine ∧ mine ≤ keep (some k) mine := by
  simp only [keep]
  split <;> omega

def launch (settledViewer checkedLink checkedDestination wasOn stillOn : Bool) : Bool :=
  settledViewer && checkedLink && checkedDestination && wasOn == stillOn

theorem opt_out_stops_launch (s l d : Bool) : launch s l d true false = false := by simp [launch]

theorem denied_destination_stops_launch (s l a b : Bool) : launch s l false a b = false := by simp [launch]

end Vera.ExternalPlayer
