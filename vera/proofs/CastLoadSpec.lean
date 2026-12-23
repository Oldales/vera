/- One load sent to a Cast device (CastLoad.kt). With a subtitle attached, the device refuses a video whose host sends
   no CORS headers, so a load that never played is sent once more without subtitles. A video whose sound the phone
   converts (CastRelaySpec) is sent once more straight from its own link when that fails, from where it got to: the phone
   can lose the Wi-Fi half-way. What the device still says about the load before this one must not end this one. -/
namespace CastLoad

inductive Event
  | accepted            -- the device's answer to this load
  | refused             -- also a load that could not be sent
  | calledOff           -- stopped before it started
  | active (playing : Bool)  -- a status naming this load's video, loading, paused or playing
  | error               -- idle statuses
  | finished
  | canceled
  | interrupted
  | unasked             -- the device had time to ask the phone for the converted video, and didn't
  deriving DecidableEq

inductive Step | none | direct | withoutSubtitles | ended | stopped | failed
  deriving DecidableEq

structure Load where
  subtitles : Bool
  converted : Bool := false
  answered : Bool := false
  begun : Bool := false
  played : Bool := false
  over : Bool := false
  deriving DecidableEq

def fail (l : Load) : Load × Step :=
  ({ l with over := true },
    if l.converted then .direct else if l.played then .failed else if l.subtitles then .withoutSubtitles else .failed)

def step (l : Load) (e : Event) : Load × Step :=
  if l.over then (l, .none) else
  match e with
  | .accepted => ({ l with answered := true, begun := true }, .none)
  | .refused => fail l
  | .calledOff => ({ l with over := true }, .stopped)
  | .active playing => ({ l with begun := true, played := l.played || (l.answered && playing) }, .none)
  | .error => if l.begun then fail l else (l, .none)
  | .finished => if l.begun then ({ l with over := true }, .ended) else (l, .none)
  | .canceled => if l.begun then ({ l with over := true }, .stopped) else (l, .none)
  | .interrupted => if l.answered then ({ l with over := true }, .stopped) else (l, .none)
  | .unasked => if l.converted && !l.played then fail l else (l, .none)

/-- The load sent after this one, if any. -/
def again (l : Load) : Step → Option Load
  | .direct => some { subtitles := l.subtitles }
  | .withoutSubtitles => some { subtitles := false }
  | _ => none

/-- How many more times a cast can still be sent. -/
def triesLeft (l : Load) : Nat := l.converted.toNat + l.subtitles.toNat

/-- Each new try has fewer left, so a cast is sent three times at most and always comes to an end. -/
theorem triesRunOut (l : Load) (e : Event) (l' : Load) (h : again l (step l e).2 = some l') : triesLeft l' < triesLeft l := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  cases s <;> cases c <;> cases a <;> cases b <;> cases p <;> cases o <;> rcases e with _ | _ | _ | pl | _ | _ | _ | _ | _ <;>
    simp [step, fail, again] at h <;> subst h <;> decide

/-- A video that played from its own link isn't tried again. -/
theorem noRetryOncePlayed (l : Load) (e : Event) (h : l.played = true) (hc : l.converted = false) :
    again l (step l e).2 = none := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  simp only at h hc
  subst h hc
  cases s <;> cases a <;> cases b <;> cases o <;> cases e <;> simp [step, fail, again]

/-- One through the phone that fails, before it played or half-way, still has its own link to go on from. -/
theorem convertedNeverJustFails (l : Load) (e : Event) (h : l.converted = true) : (step l e).2 ≠ .failed := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases s <;> cases a <;> cases b <;> cases p <;> cases o <;> rcases e with _ | _ | _ | pl | _ | _ | _ | _ | _ <;> simp [step, fail]

/-- Before this load is answered or seen, an idle status is about the one before it. -/
theorem staleStatusIgnored (s c : Bool) :
    ∀ e ∈ [Event.error, .finished, .canceled, .interrupted],
      step { subtitles := s, converted := c } e = ({ subtitles := s, converted := c }, .none) := by
  cases s <;> cases c <;> decide

/-- The status that carries the answer comes just before it, so it is read again once the load is accepted:
    whatever it says counts then, a picture included. -/
theorem heardOnceAccepted (s c : Bool) :
    (∀ e ∈ [Event.error, .finished, .canceled, .interrupted],
      (step (step (step { subtitles := s, converted := c } e).1 .accepted).1 e).2 ≠ .none) ∧
    (step (step (step { subtitles := s, converted := c } (.active true)).1 .accepted).1 (.active true)).1.played = true := by
  cases s <;> cases c <;> decide

/-- Only the device's answer makes statuses and progress count as this load's. -/
theorem answeredOnlyByTheDevice (l : Load) (e : Event) (h : l.answered = false) (h' : e ≠ .accepted) :
    (step l e).1.answered = false := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases s <;> cases c <;> cases b <;> cases p <;> cases o <;> cases e <;> simp_all [step, fail]

/-- A refusal is always heard: first converted, then with subtitles, then without. -/
theorem refusalHeard : (step { subtitles := true, converted := true } .refused).2 = .direct ∧
    (step { subtitles := true } .refused).2 = .withoutSubtitles ∧
    (step { subtitles := false } .refused).2 = .failed := by decide

/-- A device that can't reach the phone still gets the video, and one playing already is left alone. -/
theorem unaskedGoesDirect (l : Load) (h : l.over = false) :
    (step l .unasked).2 = if l.converted && !l.played then .direct else .none := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases s <;> cases c <;> cases p <;> simp [step, fail]

/-- Anything but `none` ends the load, and an ended load says nothing more. -/
theorem endsOnce (l : Load) (e : Event) (h : (step l e).2 ≠ .none) (next : Event) :
    (step (step l e).1 next).2 = .none := by
  obtain ⟨s, c, a, b, p, o⟩ := l
  revert h
  cases s <;> cases c <;> cases a <;> cases b <;> cases p <;> cases o <;> cases e <;> simp [step, fail]

end CastLoad
