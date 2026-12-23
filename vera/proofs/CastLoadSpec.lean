/- One load sent to a Cast device (CastLoad.kt). With a subtitle attached, the device refuses a video whose host sends
   no CORS headers, so a load that never played is sent once more without subtitles. What the device still says about
   the load before this one must not end this one. -/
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
  deriving DecidableEq

inductive Step | none | withoutSubtitles | ended | stopped | failed
  deriving DecidableEq

structure Load where
  subtitles : Bool
  answered : Bool := false
  begun : Bool := false
  played : Bool := false
  over : Bool := false
  deriving DecidableEq

def fail (l : Load) : Load × Step :=
  ({ l with over := true }, if l.subtitles && !l.played then .withoutSubtitles else .failed)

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

/-- A load without subtitles is never sent again: at most one more try for each cast. -/
theorem atMostOneRetry (l : Load) (e : Event) (h : l.subtitles = false) :
    (step l e).2 ≠ .withoutSubtitles ∧ (step l e).1.subtitles = false := by
  obtain ⟨s, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases a <;> cases b <;> cases p <;> cases o <;> cases e <;> simp [step, fail]

/-- A video that played is never started again from its beginning. -/
theorem noRetryOncePlayed (l : Load) (e : Event) (h : l.played = true) :
    (step l e).2 ≠ .withoutSubtitles := by
  obtain ⟨s, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases s <;> cases a <;> cases b <;> cases o <;> cases e <;> simp [step, fail]

/-- Before this load is answered or seen, an idle status is about the one before it. -/
theorem staleStatusIgnored (s : Bool) :
    ∀ e ∈ [Event.error, .finished, .canceled, .interrupted], step { subtitles := s } e = ({ subtitles := s }, .none) := by
  cases s <;> decide

/-- The status that carries the answer comes just before it, so it is read again once the load is accepted:
    whatever it says counts then, a picture included. -/
theorem heardOnceAccepted (s : Bool) :
    (∀ e ∈ [Event.error, .finished, .canceled, .interrupted],
      (step (step (step { subtitles := s } e).1 .accepted).1 e).2 ≠ .none) ∧
    (step (step (step { subtitles := s } (.active true)).1 .accepted).1 (.active true)).1.played = true := by
  cases s <;> decide

/-- Only the device's answer makes statuses and progress count as this load's. -/
theorem answeredOnlyByTheDevice (l : Load) (e : Event) (h : l.answered = false) (h' : e ≠ .accepted) :
    (step l e).1.answered = false := by
  obtain ⟨s, a, b, p, o⟩ := l
  simp only at h
  subst h
  cases s <;> cases b <;> cases p <;> cases o <;> cases e <;> simp_all [step, fail]

/-- A refusal is always heard, first with subtitles and then without. -/
theorem refusalHeard : (step { subtitles := true } .refused).2 = .withoutSubtitles ∧
    (step { subtitles := false } .refused).2 = .failed := by decide

/-- Anything but `none` ends the load, and an ended load says nothing more. -/
theorem endsOnce (l : Load) (e : Event) (h : (step l e).2 ≠ .none) (next : Event) :
    (step (step l e).1 next).2 = .none := by
  obtain ⟨s, a, b, p, o⟩ := l
  revert h
  cases s <;> cases a <;> cases b <;> cases p <;> cases o <;> cases e <;> simp [step, fail]

end CastLoad
