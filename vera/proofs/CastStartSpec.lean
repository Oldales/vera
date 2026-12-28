/- Starting Google Cast (CastStart.kt). It takes too long for a screen to wait on, so a title page asks for it once it
   is drawn, and shows the cast button when the answer comes. Play and the player still wait for it when they need it
   first, so Cast can also be found by them while the start is on its way.
   An open player doesn't wait for it any more: it asks to be told (`Waits`) and sends the start with its first picture (`Hold`). -/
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

/-! ## Whoever wants to be told

  The player listens for a TV being chosen, and can close before Cast is there. -/

structure Waits where
  state : State := .idle
  waiting : List Nat := []
  told : List Nat := []
  deriving DecidableEq

inductive Ask
  | cast (e : Event)
  | whenReady (n : Nat)
  | callOff (n : Nat)
  deriving DecidableEq

def ask (w : Waits) : Ask → Waits
  | .cast e =>
    if (step w.state e).1 = .ready then { state := .ready, waiting := [], told := w.told ++ w.waiting }
    else { w with state := (step w.state e).1 }
  | .whenReady n => if w.state = .ready then { w with told := w.told ++ [n] } else { w with waiting := w.waiting ++ [n] }
  | .callOff n => { w with waiting := w.waiting.filter (· != n) }

/-- Nobody is told before Cast is there, and nobody is left waiting once it is. -/
def Good (w : Waits) : Prop := (w.state = .ready → w.waiting = []) ∧ (w.state ≠ .ready → w.told = [])

theorem good_step (w : Waits) (a : Ask) (h : Good w) : Good (ask w a) := by
  obtain ⟨s, waiting, told⟩ := w
  obtain ⟨h1, h2⟩ := h
  cases a with
  | cast e => cases s <;> cases e <;> simp_all [ask, step, Good]
  | whenReady n => cases s <;> simp_all [ask, Good]
  | callOff n => cases s <;> simp_all [ask, Good]

theorem good_always (l : List Ask) : ∀ w, Good w → Good (l.foldl ask w) := by
  induction l with
  | nil => exact fun _ h => h
  | cons a l ih => exact fun w h => ih _ (good_step w a h)

/-- All who wait are told, in the order they asked, when Cast is found. -/
theorem found_tells_all (w : Waits) :
    (ask w (.cast .found)).told = w.told ++ w.waiting ∧ (ask w (.cast .found)).waiting = [] := by
  simp [ask, step]

/-- A player that closed hears nothing. -/
theorem called_off_is_not_told (w : Waits) (n : Nat) (h : n ∉ w.told) :
    n ∉ (ask (ask w (.callOff n)) (.cast .found)).told := by
  simp [ask, step, h]

/-- Asking to be told sends no start: that waits for the first picture. -/
theorem asking_sends_nothing (w : Waits) (n : Nat) : (ask w (.whenReady n)).state = w.state := by
  simp only [ask]; split <;> rfl

/-! ## When a player sends the start

  Google does part of it on the main thread, which would hold up the first picture. So it goes with that picture, or after a
  while without one (only sound, or a slow link). -/

inductive Moment
  | picture
  | late     -- the while is over
  | closed
  deriving DecidableEq

/-- `holds`: the start is still to be sent. `sent`: how many were. -/
structure Hold where
  holds : Bool := true
  sent : Nat := 0
  deriving DecidableEq

def moment (h : Hold) : Moment → Hold
  | .closed => { h with holds := false }
  | _ => if h.holds then { holds := false, sent := h.sent + 1 } else h

theorem nothing_after (l : List Moment) (h : Hold) (hh : h.holds = false) : l.foldl moment h = h := by
  induction l with
  | nil => rfl
  | cons m l ih =>
    have : moment h m = h := by cases h; cases m <;> simp_all [moment]
    rw [List.foldl_cons, this, ih]

/-- Whichever comes first sends it, and nothing later sends another. -/
theorem first_one_sends (m : Moment) (l : List Moment) (h : m ≠ .closed) : ((m :: l).foldl moment {}).sent = 1 := by
  rw [List.foldl_cons, nothing_after l _ (by cases m <;> simp_all [moment])]
  cases m <;> simp_all [moment]

/-- A player that closed before either sends none. -/
theorem closed_sends_none (l : List Moment) : ((.closed :: l).foldl moment {}).sent = 0 := by
  rw [List.foldl_cons, nothing_after l _ rfl]; rfl

end CastStart
