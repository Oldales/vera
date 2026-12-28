/- Starting Google Cast (CastStart.kt). It takes too long for a screen to wait on, so a title page asks for it once it
   is drawn, and shows the cast button when the answer comes. Play and the player still wait for it when they need it
   first, so Cast can also be found by them while the start is on its way.
   An open player doesn't wait for it any more: it asks to be told (`Waits`) and sends the start once its first picture shows (`Hold`). -/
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

/-- Asking to be told sends no start: that waits until the first picture shows. -/
theorem asking_sends_nothing (w : Waits) (n : Nat) : (ask w (.whenReady n)).state = w.state := by
  simp only [ask]; split <;> rfl

/-! ## When a player sends the start

  Google does part of it on the main thread, which would hold up the first picture, or the loading screen's fade over it. So
  it goes a moment after that picture (`shownMs`), or after a while without one (only sound, or a slow link). -/

/-- How long the loading screen fades over the first picture, and how long after that picture the start is sent -/
def fadeMs : Nat := 180
def shownMs : Nat := 250

theorem after_the_fade : fadeMs < shownMs := by decide

inductive Moment
  | picture
  | shown    -- `shownMs` after the first picture
  | late     -- the while without a picture is over
  | closed
  deriving DecidableEq

inductive Phase | waiting | showing | over
  deriving DecidableEq

/-- `sent`: how many starts were. -/
structure Hold where
  phase : Phase := .waiting
  sent : Nat := 0
  deriving DecidableEq

def moment (h : Hold) : Moment → Hold
  | .picture => if h.phase = .waiting then { h with phase := .showing } else h
  | .shown => if h.phase = .showing then { phase := .over, sent := h.sent + 1 } else h
  | .late => if h.phase = .waiting then { phase := .over, sent := h.sent + 1 } else h
  | .closed => { h with phase := .over }

theorem nothing_after (l : List Moment) (h : Hold) (hh : h.phase = .over) : l.foldl moment h = h := by
  induction l with
  | nil => rfl
  | cons m l ih =>
    have : moment h m = h := by cases h; cases m <;> simp_all [moment]
    rw [List.foldl_cons, this, ih]

/-- The picture itself never sends it: nothing holds that up. -/
theorem picture_sends_nothing (h : Hold) : (moment h .picture).sent = h.sent := by
  simp only [moment]; split <;> rfl

/-- Once there is a picture, only the moment after it sends: not the while without one, even if it ends in between, nor
    another picture. -/
theorem only_shown_sends (h : Hold) (m : Moment) (hh : h.phase = .showing) (hs : (moment h m).sent ≠ h.sent) : m = .shown := by
  cases m <;> simp_all [moment]

/-- It is sent a moment after the picture, once, whatever comes later. -/
theorem picture_then_one (l : List Moment) : ((.picture :: .shown :: l).foldl moment {}).sent = 1 := by
  rw [List.foldl_cons, List.foldl_cons, nothing_after l _ rfl]; rfl

/-- Without a picture it is sent after the while, once. -/
theorem late_then_one (l : List Moment) : ((.late :: l).foldl moment {}).sent = 1 := by
  rw [List.foldl_cons, nothing_after l _ rfl]; rfl

/-- Never two, in whatever order things come. -/
theorem never_two (l : List Moment) : (l.foldl moment {}).sent ≤ 1 := by
  have key : ∀ (l : List Moment) (h : Hold), h.sent ≤ 1 → (h.phase ≠ .over → h.sent = 0) → (l.foldl moment h).sent ≤ 1 := by
    intro l
    induction l with
    | nil => exact fun _ h _ => h
    | cons m l ih =>
      intro h h1 h2
      obtain ⟨p, n⟩ := h
      apply ih <;> cases m <;> cases p <;> simp_all [moment]
  exact key l {} (by decide) (fun _ => rfl)

/-- A player that closed sends none from then on. -/
theorem closed_sends_none (h : Hold) (l : List Moment) : ((.closed :: l).foldl moment h).sent = h.sent := by
  rw [List.foldl_cons, nothing_after l _ rfl]; rfl

/-- Also one that closed right after its first picture. -/
theorem closed_before_it_shows (l : List Moment) : ((.picture :: .closed :: l).foldl moment {}).sent = 0 := by
  rw [List.foldl_cons, closed_sends_none]; rfl

end CastStart
