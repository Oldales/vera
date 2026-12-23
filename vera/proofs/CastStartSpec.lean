/- Starting Google Cast (CastStart.kt). It takes too long for a screen to wait on, so a title page asks for it once it
   is drawn, and shows the cast button when the answer comes. Play and the player still wait for it when they need it
   first, so Cast can also be found by them while the start is on its way. -/
namespace CastStart

inductive State | idle | starting | ready | missing
  deriving DecidableEq

inductive Event
  | wanted   -- a page is drawn and could cast
  | found    -- Cast is there: the start's answer, or Play or the player got it first
  | failed   -- the start's answer: no Google Play services, or they can't cast
  deriving DecidableEq

/-- The next state, and whether a start is sent now -/
def step (s : State) (e : Event) : State × Bool :=
  match e, s with
  | .wanted, .idle => (.starting, true)
  | .wanted, .missing => (.starting, true)
  | .wanted, s => (s, false)
  | .found, _ => (.ready, false)
  | .failed, .ready => (.ready, false)
  | .failed, _ => (.missing, false)

def run (s : State) (es : List Event) : State := es.foldl (fun s e => (step s e).1) s

/-- One start at a time: none is sent while one is on its way, or once Cast is there. -/
theorem oneStartAtATime (s : State) (e : Event) (h : (step s e).2 = true) :
    e = .wanted ∧ s ≠ .starting ∧ s ≠ .ready ∧ (step s e).1 = .starting := by
  cases s <;> cases e <;> simp_all [step]

/-- Cast that is there stays there: the button never goes away again. -/
theorem readyStays (es : List Event) : run .ready es = .ready := by
  induction es with
  | nil => rfl
  | cons e es ih => cases e <;> simpa [run, step] using ih

/-- Only finding Cast makes it ready: a page that asks, or a failed start, never shows the button. -/
theorem readyOnlyWhenFound (s : State) (e : Event) (h : s ≠ .ready) (h' : (step s e).1 = .ready) : e = .found := by
  cases s <;> cases e <;> simp_all [step]

/-- A page that asks is never left without a start: Cast is there, or one is on its way. -/
theorem askedIsStarted (s : State) : (step s .wanted).1 = .starting ∨ (step s .wanted).1 = .ready := by
  cases s <;> simp [step]

/-- A failed start isn't for good: the next page asks again (Google Play services can update meanwhile). -/
theorem failedIsAskedAgain : (step (run .idle [.wanted, .failed]) .wanted).2 = true := by decide

end CastStart
