/-!
# A stream's ticket: its holes, its rip and the list under it (phone)

`TicketRip.kt` has the numbers and the motion, `VeraTicketFlight.kt` the hand-over. This file holds the rules:

* the line of holes fits a ticket of any height, evenly, and never comes near its corners;
* the stream starts with the tap: nothing about the rip is waited for;
* one stream at a time: while a ticket is on its way the list takes no other tap;
* the list's sheet goes once the loading screen covers it, or its time is up, and a list that is there again (Back, or the
  stream didn't play) stays, and can be seen;
* the ticket rips only with a still of the list to rip it from; else the loading screen fades in with the ticket at rest;
* a ticket is torn once its own stream was given up without a picture, whoever picked it, until that stream shows one.

Lengths are tenths of a dp.
-/

namespace TicketRip

/-! ## 1. The holes -/

def step : Nat := 66
def edge : Nat := 150
/-- The least a ticket is tall. -/
def least : Nat := 960

def holes (h : Nat) : Nat := (h - 2 * edge) / step + 1
/-- Twice the place of hole [k], as the first one's is half of what is left over. -/
def twiceHole (h k : Nat) : Nat := h - (holes h - 1) * step + 2 * k * step

theorem least_has_eleven : holes least = 11 := by decide

theorem line_fits (h : Nat) (hh : least ≤ h) : (holes h - 1) * step + 2 * edge ≤ h := by
  have := Nat.div_mul_le_self (h - 2 * edge) step
  simp only [holes, Nat.add_sub_cancel]
  simp only [least, edge] at *
  omega

/-- Every hole is at least [edge] from the top and from the bottom. -/
theorem holes_inside (h k : Nat) (hh : least ≤ h) (hk : k < holes h) :
    2 * edge ≤ twiceHole h k ∧ twiceHole h k + 2 * edge ≤ 2 * h := by
  have fit := line_fits h hh
  have hm : k * step ≤ (holes h - 1) * step := Nat.mul_le_mul_right _ (by omega)
  have e : 2 * k * step = 2 * (k * step) := Nat.mul_assoc ..
  unfold twiceHole
  rw [e]
  omega

/-- The next one is always [step] further down. -/
theorem holes_even (h k : Nat) : twiceHole h (k + 1) = twiceHole h k + 2 * step := by
  unfold twiceHole
  have : 2 * (k + 1) * step = 2 * k * step + 2 * step := by rw [Nat.mul_add, Nat.add_mul]
  omega

/-! ## 2. From the tap to the loading screen -/

/-- What the loading screen shows of the ticket. -/
inductive Cue
  | wait   -- the still and the ticket's picture are being made: nothing yet, the list is still there
  | rip    -- it covers the list with the still, and the ticket rips on it
  | rest   -- it fades in with the half you keep in its place
  deriving DecidableEq, Repr

structure State where
  /-- how many streams were asked for -/
  asked : Nat
  /-- a ticket is on its way and the list only waits to be covered (`ripping`) -/
  leaving : Bool
  cue : Cue
  /-- the list's sheet is open -/
  sheet : Bool
  /-- and can be seen: the loading screen makes it invisible as it covers it -/
  seen : Bool
  deriving DecidableEq, Repr

inductive Event
  | tap                        -- a ticket of the list is tapped
  | ready (still calm : Bool)  -- the pictures are done, or their time is up (no still)
  | drawn                      -- the loading screen drew a frame over the list
  | closed                     -- a few frames after that, or once [TicketRip.SHEET_MOST] has passed
  | off                        -- another app after all: there is no loading screen
  | list                       -- Back on the loading screen, or the stream didn't play: the list is there again
  | shut                       -- the viewer closes the list itself: a stream just picked from it is called off
  deriving DecidableEq, Repr

def opened : State := ⟨0, false, .wait, true, true⟩

def next (s : State) : Event → State
  | .tap => if s.sheet && !s.leaving then { s with asked := s.asked + 1, leaving := true, cue := .wait } else s
  | .ready still calm => if s.leaving && s.cue == .wait then { s with cue := if still && !calm then .rip else .rest } else s
  | .drawn => if s.leaving && s.cue != .wait then { s with seen := false } else s
  | .closed => if s.leaving then { s with leaving := false, sheet := false } else s
  | .off => { s with leaving := false, sheet := false }
  | .list => { s with leaving := false, sheet := true, seen := true }
  | .shut => { s with leaving := false, sheet := false, seen := true }

/-- Whether an event calls the stream off that is on its way (`VeraStarting.cancel`). -/
def callsOff (s : State) (e : Event) : Bool := s.leaving && e == .shut

/-- The stream starts with the tap, before any picture is there. -/
theorem starts_with_the_tap : (next opened .tap).asked = 1 ∧ (next opened .tap).cue = .wait := ⟨rfl, rfl⟩

/-- While one is on its way, a tap on another (or a second one on the same) asks for nothing. -/
theorem one_at_a_time (s : State) (h : s.leaving = true) : next s .tap = s := by simp [next, h]

/-- Only a tap asks for a stream. -/
theorem only_taps_ask (s : State) (e : Event) (h : e ≠ .tap) : (next s e).asked = s.asked := by
  cases e <;> simp only [next] <;> (try split) <;> simp_all

/-- The rip needs a still, and motion. -/
theorem rips_only_from_a_still (s : State) (still calm : Bool) (hw : s.cue = .wait) (h : (next s (.ready still calm)).cue = .rip) :
    still = true ∧ calm = false := by
  cases still <;> cases calm <;> simp only [next] at h <;> split at h <;> simp_all

/-- Its time up, the list is gone. -/
theorem goes_in_the_end (s : State) (h : s.leaving = true) : (next s .closed).sheet = false := by simp [next, h]

/-- An open list can be seen, unless a ticket is just leaving it: no invisible sheet stays over the page. -/
def Sound (s : State) : Prop := s.sheet = true → s.leaving = false → s.seen = true

theorem opened_sound : Sound opened := fun _ _ => rfl
theorem always_sound (s : State) (e : Event) (h : Sound s) : Sound (next s e) := by
  cases e <;> simp only [next, Sound] at * <;> (try split) <;> simp_all

/-- What was still to come for the ticket doesn't touch a list that is there again. -/
theorem list_stays (s : State) (e : Event) (he : e = .drawn ∨ e = .closed ∨ ∃ a b, e = .ready a b) :
    next (next s .list) e = next s .list := by
  rcases he with rfl | rfl | ⟨a, b, rfl⟩ <;> simp [next]

/-- Closing the list while a ticket is leaving it leaves nothing starting behind the page. -/
theorem shut_calls_off (s : State) (h : s.leaving = true) : callsOff s .shut = true ∧ (next s .shut).leaving = false ∧ (next s .shut).sheet = false := by
  simp [callsOff, next, h]

/-! ## 3. Which tickets are torn -/

/-- [torn]: the streams of this title that didn't play. [last], [stream]: the request made last, and what for. -/
structure Torn where
  torn : List Nat
  last : Nat
  stream : Nat
  deriving Repr

/-- A tap is a new request and changes no ticket: the list is still there, and Back may bring it back. -/
def tap (t : Torn) (request s : Nat) : Torn := { t with last := request, stream := s }

/-- How a request went: [played], it showed a picture; else it was given up without one (an error, no link, too long).
    It names itself: one that isn't the last says nothing of a ticket, and 0 is no request. -/
def report (t : Torn) (request : Nat) (played : Bool) : Torn :=
  if request = t.last ∧ request ≠ 0 then
    { t with torn := if played then t.torn.filter (· != t.stream) else t.stream :: t.torn.filter (· != t.stream) }
  else t

theorem tap_changes_nothing (t : Torn) (r s : Nat) : (tap t r s).torn = t.torn := rfl
theorem failed_is_torn (t : Torn) (r s : Nat) (h : r ≠ 0) : s ∈ (report (tap t r s) r false).torn := by simp [report, tap, h]
theorem played_is_whole (t : Torn) (r s : Nat) (h : r ≠ 0) : s ∉ (report (tap t r s) r true).torn := by simp [report, tap, h]
theorem others_stay (t : Torn) (r s o : Nat) (p : Bool) (h : o ≠ s) : o ∈ (report (tap t r s) r p).torn ↔ o ∈ t.torn := by
  cases p <;> simp only [report, tap] <;> split <;> simp [h]
theorem stale_marks_nothing (t : Torn) (r : Nat) (p : Bool) (h : r ≠ t.last) : report t r p = t := by simp [report, h]
theorem torn_once (t : Torn) (r s : Nat) (h : r ≠ 0) : (report (tap t r s) r false).torn.count s = 1 := by
  simp [report, tap, h, List.count_eq_zero]

end TicketRip
