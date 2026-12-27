/- What casting must keep right around the loads (Cast.kt): one playback at a time, a lost connection, the look for the
   next episode or another quality, subtitles changed or shifted, the relays, and picking the cast up after a restart. What a load's
   own answers and statuses mean is in CastLoadSpec, and only there: here a cast is just over (`Event.over`). -/
namespace CastSession

/-! ## One playback at a time -/

structure Cast where
  id : Nat
  viewer : Nat
  place : Nat
  reconnecting : Bool := false
  deriving DecidableEq

/-- The page's viewer, the number the next cast gets, and the cast there is. -/
structure State where
  viewer : Nat
  next : Nat := 0
  cast : Option Cast := none
  deriving DecidableEq

/-- Where a new play goes. Offline: a download, or anything else the page doesn't take over as its own playback. -/
inductive Target | tv | phone | offline
  deriving DecidableEq

/-- Refused before anything was touched (18+, no link), started, or let through and then not started after all. -/
inductive Outcome | refused | started | lost
  deriving DecidableEq

inductive Event
  | play (target : Target) (place : Nat) (outcome : Outcome)
  | profileAsked            -- just before the page is asked to switch, with the PIN if there is one
  | wrongPin
  | profileNow (viewer : Nat)   -- the page has switched: from here on it writes for this viewer
  | progress (place : Nat)
  | suspended
  | resumed
  | timedOut                -- waited long enough for a suspended connection
  | sessionEnded
  | over                    -- the load ended, was stopped or failed (CastLoadSpec)
  deriving DecidableEq

inductive Act
  | save (id viewer place : Nat)   -- the page writes the place
  | stopTv
  | handedOver (id : Nat)          -- the page's playback is the new one now: the old one gets no close of its own
  | closed (id : Nat)              -- the page is told the playback is over
  | start (id viewer : Nat)        -- a new cast
  | startElsewhere
  deriving DecidableEq

def finish (s : State) (c : Cast) : State × List Act :=
  ({ s with cast := none }, [.save c.id s.viewer c.place, .closed c.id])

def begin (s : State) (target : Target) (place : Nat) : State × List Act :=
  match target with
  | .tv => ({ s with next := s.next + 1, cast := some { id := s.next, viewer := s.viewer, place } }, [.start s.next s.viewer])
  | _ => ({ s with cast := none }, [.startElsewhere])

/-- How the old cast makes room. Only a new playback of the page's own takes its place there: otherwise it is closed. -/
def makeRoom (s : State) (c : Cast) (target : Target) (outcome : Outcome) : List Act :=
  [.save c.id s.viewer c.place, .stopTv,
    if outcome = .started ∧ target ≠ .offline then .handedOver c.id else .closed c.id]

/-- With nothing cast. -/
def idle (s : State) : Event → State × List Act
  | .play target place .started => begin s target place
  | .profileNow viewer => ({ s with viewer }, [])
  | _ => (s, [])

/-- While `c` is cast. -/
def casting (s : State) (c : Cast) : Event → State × List Act
  | .play _ _ .refused => (s, [])
  | .play target place .started => ((begin s target place).1, makeRoom s c target .started ++ (begin s target place).2)
  | .play target _ .lost => ({ s with cast := none }, makeRoom s c target .lost)
  | .profileAsked => (s, [.save c.id s.viewer c.place])
  | .wrongPin => (s, [])
  | .profileNow viewer =>
    if viewer = s.viewer then (s, []) else ({ s with viewer, cast := none }, [.stopTv, .closed c.id])
  | .progress place => if c.reconnecting then (s, []) else ({ s with cast := some { c with place } }, [])
  | .suspended =>
    if c.reconnecting then (s, [])
    else ({ s with cast := some { c with reconnecting := true } }, [.save c.id s.viewer c.place])
  | .resumed => ({ s with cast := some { c with reconnecting := false } }, [])
  | .timedOut => if c.reconnecting then finish s c else (s, [])
  | .sessionEnded => finish s c
  | .over => finish s c

def step (s : State) (e : Event) : State × List Act :=
  match s.cast with
  | none => idle s e
  | some c => casting s c e

/-- Everything that happens, one after the other. -/
def run (s : State) : List Event → State × List Act
  | [] => (s, [])
  | e :: rest => ((run (step s e).1 rest).1, (step s e).2 ++ (run (step s e).1 rest).2)

def Act.saves (id : Nat) : Act → Bool
  | .save i _ _ => i == id
  | _ => false

/-- The end of a playback, as the page hears it: a close, or the new playback in its place. -/
def Act.reportsEnd (id : Nat) : Act → Bool
  | .handedOver i | .closed i => i == id
  | _ => false

def Act.starts (id : Nat) : Act → Bool
  | .start i _ => i == id
  | _ => false

/-- A refused play leaves the old cast as it is, and does nothing at all. -/
theorem refusedPlayLeavesTheCast (s : State) (target : Target) (place : Nat) :
    step s (.play target place .refused) = (s, []) := by cases h : s.cast <;> simp [step, idle, casting, h]

/-- A play that goes through: the old place is saved, once, before anything else, and its end reported once. -/
theorem savedBeforeTheNextStarts (s : State) (c : Cast) (h : s.cast = some c) (target : Target) (place : Nat)
    (outcome : Outcome) (ho : outcome ≠ .refused) :
    let acts := (step s (.play target place outcome)).2
    acts.head? = some (.save c.id s.viewer c.place) ∧ acts.countP (·.saves c.id) = 1 ∧
      acts.countP (·.reportsEnd c.id) = 1 := by
  cases outcome <;> cases target <;> simp_all [step, casting, begin, makeRoom, Act.saves, Act.reportsEnd]

/-- A new playback in the page gets no close from the old one, which would take the page back while it opens. A download
    and a play that didn't start leave the page without one, so there the old one is closed. -/
theorem closedOnlyWithNothingInItsPlace (s : State) (c : Cast) (h : s.cast = some c) (target : Target) (place : Nat)
    (outcome : Outcome) (ho : outcome ≠ .refused) :
    Act.closed c.id ∈ (step s (.play target place outcome)).2 ↔ (outcome = .lost ∨ target = .offline) := by
  cases outcome <;> cases target <;> simp_all [step, casting, begin, makeRoom]

/-- A wrong PIN: the place was written on the way, and the cast goes on. -/
theorem wrongPinLeavesItPlaying (s : State) : (run s [.profileAsked, .wrongPin]).1 = s := by
  cases h : s.cast <;> simp [run, step, idle, casting, h]

/-- A switch that goes through, after however long the PIN took: the place is written once, for the old viewer, before the
    page switches. After that only the close is left, which writes nothing. -/
theorem switchSavesUnderTheOldViewer (s : State) (c : Cast) (h : s.cast = some c) (viewer : Nat) (hv : viewer ≠ s.viewer)
    (places : List Nat) :
    (run s (.profileAsked :: places.map .progress)).2 = [.save c.id s.viewer c.place] ∧
    ∃ s', (run s (.profileAsked :: places.map .progress)).1 = s' ∧
      step s' (.profileNow viewer) = ({ s with viewer, cast := none }, [.stopTv, .closed c.id]) := by
  have key : ∀ (places : List Nat) (c' : Cast), c'.id = c.id →
      (run { s with cast := some c' } (places.map .progress)).2 = [] ∧
      ∃ c'', c''.id = c.id ∧ (run { s with cast := some c' } (places.map .progress)).1 = { s with cast := some c'' } := by
    intro places
    induction places with
    | nil => intro c' hc; exact ⟨rfl, c', hc, rfl⟩
    | cons p rest ih =>
      intro c' hc
      cases hr : c'.reconnecting
      · simpa [run, step, casting, hr] using ih { c' with place := p, reconnecting := false } hc
      · simpa [run, step, casting, hr] using ih c' hc
  have hs : { s with cast := some c } = s := by cases s; simp_all
  obtain ⟨hk, c'', hid, hrun⟩ := key places c rfl
  rw [hs] at hk hrun
  refine ⟨by simp [run, step, casting, h, hk], _, rfl, ?_⟩
  simp [run, step, casting, h, hrun, hv, hid]

/-- Choosing the profile that is already there isn't a switch. -/
theorem sameProfileLeavesItPlaying (s : State) (c : Cast) (h : s.cast = some c) : step s (.profileNow s.viewer) = (s, []) := by
  simp [step, casting, h]

/-- The cast there is belongs to the page's viewer and has a number given out before. -/
def Sound (s : State) : Prop := ∀ c, s.cast = some c → c.id < s.next ∧ c.viewer = s.viewer

def State.casts (s : State) (id : Nat) : Nat := if s.cast.map (·.id) = some id then 1 else 0

/-- How often number `id` is given out while the next number goes from `a` to `b`. -/
def given (a b id : Nat) : Nat := if a ≤ id ∧ id < b then 1 else 0

theorem givenNone (a id : Nat) : given a a id = 0 := by
  have : ¬(a ≤ id ∧ id < a) := by omega
  simp [given, this]

theorem givenOne (a id : Nat) : given a (a + 1) id = if a = id then 1 else 0 := by
  have : (a ≤ id ∧ id < a + 1) ↔ a = id := by omega
  simp [given, this]

theorem givenAdds (a b c id : Nat) (h : a ≤ b) (h' : b ≤ c) : given a b id + given b c id = given a c id := by
  by_cases h1 : id < a
  · have : ¬a ≤ id ∧ ¬b ≤ id := by omega
    simp [given, this]
  · by_cases h2 : id < b
    · have : a ≤ id ∧ ¬b ≤ id ∧ id < c := by omega
      simp [given, this, h2]
    · have : a ≤ id ∧ b ≤ id := by omega
      simp [given, this, h2]

theorem soundStep (s : State) (e : Event) (h : Sound s) :
    Sound (step s e).1 ∧ s.next ≤ (step s e).1.next ∧
    ∀ id, (step s e).2.countP (·.reportsEnd id) + (step s e).1.casts id = (step s e).2.countP (·.starts id) + s.casts id ∧
      (step s e).2.countP (·.starts id) = given s.next (step s e).1.next id := by
  obtain ⟨viewer, next, cast⟩ := s
  cases cast with
  | none =>
    cases e with
    | play t p o =>
      cases o <;> cases t <;>
        simp [step, idle, begin, Sound, State.casts, Act.reportsEnd, Act.starts, List.countP_cons, givenNone, givenOne] <;> intro id <;>
        (repeat' split) <;> omega
    | _ => simp [step, idle, Sound, State.casts, givenNone]
  | some c =>
    obtain ⟨hid, hv⟩ := h c rfl
    obtain ⟨i, w, pl, rec⟩ := c
    simp only at hid hv
    subst hv
    cases e with
    | play t p o =>
      cases o <;> cases t <;>
        simp [step, casting, begin, makeRoom, Sound, State.casts, Act.reportsEnd, Act.starts, List.countP_cons, givenNone, givenOne, hid] <;>
        intro id <;> (repeat' split) <;> omega
    | profileNow v =>
      by_cases hvw : v = w <;>
        simp [step, casting, Sound, State.casts, Act.reportsEnd, Act.starts, List.countP_cons, givenNone, hid, hvw] <;>
        intro id <;> (repeat' split) <;> omega
    | _ =>
      cases rec <;>
        simp [step, casting, finish, Sound, State.casts, Act.reportsEnd, Act.starts, List.countP_cons, givenNone, hid] <;>
        intro id <;> (repeat' split) <;> omega

theorem soundRun (s : State) (events : List Event) (h : Sound s) :
    s.next ≤ (run s events).1.next ∧
    ∀ id, (run s events).2.countP (·.reportsEnd id) + (run s events).1.casts id =
        (run s events).2.countP (·.starts id) + s.casts id ∧
      (run s events).2.countP (·.starts id) = given s.next (run s events).1.next id := by
  induction events generalizing s with
  | nil => simp [run, givenNone]
  | cons e rest ih =>
    obtain ⟨h1, h2, h3⟩ := soundStep s e h
    obtain ⟨i1, i2⟩ := ih _ h1
    refine ⟨Nat.le_trans h2 i1, fun id => ?_⟩
    have a := h3 id
    have b := i2 id
    simp only [run, List.countP_append]
    have c := givenAdds _ _ _ id h2 i1
    omega

/-- Whatever happens, in any order: a cast that started and is no longer there had its end reported exactly once, and the
    one that is still there not yet. -/
theorem endReportedExactlyOnce (viewer : Nat) (events : List Event) (id who : Nat)
    (h : Act.start id who ∈ (run { viewer } events).2) :
    (run { viewer } events).2.countP (·.reportsEnd id) =
      if (run { viewer } events).1.cast.map (·.id) = some id then 0 else 1 := by
  have hs : Sound { viewer } := by intro c hc; cases hc
  obtain ⟨h1, h2⟩ := (soundRun _ events hs).2 id
  have hid : (run { viewer } events).2.countP (·.starts id) = 1 := by
    have : 0 < (run { viewer } events).2.countP (·.starts id) := List.countP_pos_iff.2 ⟨_, h, by simp [Act.starts]⟩
    simp only [given] at h2
    split at h2 <;> omega
  simp only [State.casts, Option.map_none, reduceCtorEq, ite_false] at h1
  split <;> simp_all

/-- And every place written was written for the viewer whose cast it is, whoever the page had switched to since. -/
theorem savedUnderItsOwnViewer (viewer : Nat) (events : List Event) (id who place : Nat)
    (h : Act.save id who place ∈ (run { viewer } events).2) : Act.start id who ∈ (run { viewer } events).2 := by
  have key : ∀ (events : List Event) (s : State), Sound s → Act.save id who place ∈ (run s events).2 →
      Act.start id who ∈ (run s events).2 ∨ ∃ c, s.cast = some c ∧ c.id = id ∧ c.viewer = who := by
    intro events
    induction events with
    | nil => intro s _ h; simp [run] at h
    | cons e rest ih =>
      intro s hs h
      simp only [run, List.mem_append] at h ⊢
      obtain ⟨v, n, cast⟩ := s
      simp only
      have own : Act.save id who place ∈ (step ⟨v, n, cast⟩ e).2 → ∃ c, cast = some c ∧ c.id = id ∧ c.viewer = who := by
        intro h
        cases cast with
        | none =>
          cases e with
          | play t p o => cases o <;> cases t <;> simp [step, idle, begin] at h
          | _ => simp [step, idle] at h
        | some c =>
          have hv := (hs c rfl).2
          refine ⟨c, rfl, ?_⟩
          cases e with
          | play t p o => cases o <;> cases t <;> simp_all [step, casting, begin, makeRoom]
          | _ => simp only [step, casting, finish] at h; (repeat' split at h) <;> simp_all
      have kept : ∀ c', (step ⟨v, n, cast⟩ e).1.cast = some c' → Act.start c'.id c'.viewer ∈ (step ⟨v, n, cast⟩ e).2 ∨
          ∃ c, cast = some c ∧ c.id = c'.id ∧ c.viewer = c'.viewer := by
        intro c' h'
        cases cast with
        | none =>
          cases e with
          | play t p o => cases o <;> cases t <;> simp [step, idle, begin] at h' ⊢ <;> subst h' <;> simp
          | _ => simp [step, idle] at h'
        | some c =>
          cases e with
          | play t p o =>
            cases o <;> cases t <;> simp [step, casting, begin, makeRoom] at h' ⊢ <;> subst h' <;> simp
          | _ =>
            simp only [step, casting, finish] at h'
            (repeat' split at h') <;> simp at h' <;> subst h' <;> simp
      rcases h with h | h
      · exact .inr (own h)
      · rcases ih _ (soundStep ⟨v, n, cast⟩ e hs).1 h with h | ⟨c', h', rfl, rfl⟩
        · exact .inl (.inr h)
        · rcases kept c' h' with h | h
          · exact .inl (.inl h)
          · exact .inr h
  rcases key events { viewer } (by intro c hc; cases hc) h with h | ⟨c, hc, _⟩
  · exact h
  · cases hc

/-- It can happen: viewer 1 casts, a play is refused, another cast takes over, the PIN is wrong, then right, and viewer 2
    casts. Both of viewer 1's places are in viewer 1's name. -/
example : (run { viewer := 1 } [.play .tv 0 .started, .progress 60, .play .tv 0 .refused, .play .tv 5 .started,
      .progress 90, .profileAsked, .wrongPin, .profileAsked, .profileNow 2, .play .tv 0 .started]).2 =
    [.start 0 1, .save 0 1 60, .stopTv, .handedOver 0, .start 1 1, .save 1 1 90, .save 1 1 90, .stopTv, .closed 1,
      .start 2 2] := by decide

/-! ## The connection suspended -/

/-- The place is written the moment the connection drops, as when that ended the cast: a phone that dies while it waits
    has lost nothing. The cast stays, reconnecting, at that place. -/
theorem suspendedSavesAtOnce (s : State) (c : Cast) (h : s.cast = some c) (hr : c.reconnecting = false) :
    step s .suspended =
      ({ s with cast := some { c with reconnecting := true } }, [.save c.id s.viewer c.place]) := by simp [step, casting, h, hr]

/-- Whatever place is guessed meanwhile, the one saved stays. -/
theorem placeStaysWhileReconnecting (s : State) (c : Cast) (h : s.cast = some c) (hr : c.reconnecting = true) (place : Nat) :
    step s (.progress place) = (s, []) := by simp [step, casting, h, hr]

/-- Back again, the cast goes on as if nothing had been. A late timeout can't end it any more. -/
theorem resumedGoesOn (s : State) (c : Cast) (h : s.cast = some c) (hr : c.reconnecting = false) :
    (run s [.suspended, .resumed, .timedOut]).1 = s := by
  obtain ⟨v, n, cast⟩ := s
  obtain ⟨i, w, p, r⟩ := c
  simp only at h hr
  subst h hr
  simp [run, step, casting]

/-- Not back: the session's end or the timeout, whichever comes first, closes the cast, and the other does nothing. -/
theorem notBackClosesOnce (s : State) (c : Cast) (h : s.cast = some c) (hr : c.reconnecting = false) :
    ∀ ends ∈ [[Event.sessionEnded, .timedOut], [.timedOut, .sessionEnded]],
      (run s (.suspended :: ends)).1.cast = none ∧ (run s (.suspended :: ends)).2.countP (· == .closed c.id) = 1 := by
  obtain ⟨v, n, cast⟩ := s
  obtain ⟨i, w, p, r⟩ := c
  simp only at h hr
  subst h hr
  simp [run, step, casting, idle, finish]

example : (run { viewer := 1 } [.play .tv 0 .started, .progress 60, .suspended, .progress 75, .timedOut, .sessionEnded]).2 =
    [.start 0 1, .save 0 1 60, .save 0 1 60, .closed 0] := by decide

/-! ## Back after a while -/

/-- Android can stop the app while it's put away. What it has when it goes on is old, and a place worked out from that a
    guess: the TV can have been paused, or be playing something else. `asking`: the TV was asked and hasn't answered. -/
structure Known where
  place : Nat
  asking : Bool := false
  saved : List Nat := []  -- newest first
  deriving DecidableEq

inductive Word
  | back             -- in front again, or the first tick after far too long
  | guess (place : Nat)  -- worked out from what the TV said last
  | told (place : Nat)   -- by the TV
  deriving DecidableEq

def Known.hear (k : Known) : Word → Known
  | .back => { k with asking := true }
  | .guess place => if k.asking then k else { k with place, saved := place :: k.saved }
  | .told place => { place, saved := place :: k.saved }

/-- However many guesses there are, nothing is saved and the place stays until the TV has said where it is; that is the
    next place saved. -/
theorem theTvsWordComesFirst (k : Known) (guesses : List Nat) (place : Nat) :
    let asked := (guesses.map Word.guess).foldl Known.hear (k.hear .back)
    asked = { k with asking := true } ∧ asked.hear (.told place) = { place, saved := place :: k.saved } := by
  have h : (guesses.map Word.guess).foldl Known.hear (k.hear .back) = { k with asking := true } := by
    induction guesses with
    | nil => rfl
    | cons g rest ih => simpa [Known.hear] using ih
  exact ⟨h, by rw [h]; rfl⟩

/-! ## Looking for the next episode or another quality -/

/-- Who has the page's request (PlaybackTransitionCoordinator): the cast that asked, the fallback after 10 s, nobody. -/
inductive Slot | transition | fallback | gone
  deriving DecidableEq

def handOverAt : Nat := 10  -- TRANSITION_WAIT_TIMEOUT_MS
def giveUpAt : Nat := 25    -- the cast's own limit, from the start of the look
def fallbackFor : Nat := 25 -- FALLBACK_EXPIRE_MS, from the hand over

/-- `if (!cancelTransition(token)) cancelFallback(token)`: where the request is afterwards, and how often the page heard. -/
def cancel : Slot → Slot × Nat
  | .transition => (.gone, 1)
  | .fallback => (.gone, 1)
  | .gone => (.gone, 0)

/-- Either side of the 10 s the pair reaches the request, and a second time it reaches nothing. -/
theorem cancelReachesItOnce (slot : Slot) (h : slot ≠ .gone) :
    (cancel slot).2 = 1 ∧ (cancel slot).1 = .gone ∧ (cancel (cancel slot).1).2 = 0 := by cases slot <;> simp_all [cancel]

/-- The coordinator's own limit comes after the cast's, so it never cuts the look short. -/
theorem fallbackOutlastsTheCast : handOverAt < giveUpAt ∧ giveUpAt < handOverAt + fallbackFor := by decide

inductive Look
  | time (seconds : Nat)       -- since the look started
  | dismissed (seamless : Bool) (stillAsked : Bool)  -- dismissTransition, and whether the coordinator has the request
  | disconnected
  | stream                     -- the next stream arrives
  deriving DecidableEq

inductive Did | cancel | start
  deriving DecidableEq

/-- Being dismissed means the look failed only when nobody has the request any more: at 10 s the coordinator also says
    "not seamless" when it couldn't show its cover, and the page still looks. -/
def failed (seamless stillAsked : Bool) : Bool := !seamless && !stillAsked

def look (slot : Slot) (e : Look) : Slot × List Did :=
  if slot = .gone then (.gone, []) else
  match e with
  | .time t => if giveUpAt ≤ t then (.gone, [.cancel]) else if handOverAt ≤ t then (.fallback, []) else (slot, [])
  | .dismissed seamless stillAsked => if failed seamless stillAsked then (.gone, [.cancel]) else (.fallback, [])
  | .disconnected => (.gone, [.cancel])
  | .stream => (.gone, [.start])

def looks (slot : Slot) : List Look → Slot × List Did
  | [] => (slot, [])
  | e :: rest => ((looks (look slot e).1 rest).1, (look slot e).2 ++ (looks (look slot e).1 rest).2)

/-- Up to the limit time alone ends nothing, and neither does the seamless dismissal at 10 s. -/
theorem waitsUntilTheLimit (slot : Slot) (h : slot ≠ .gone) (t : Nat) (ht : t < 25) (stillAsked : Bool) :
    (look slot (.time t)).1 ≠ .gone ∧ (look slot (.time t)).2 = [] ∧
    look slot (.dismissed true stillAsked) = (.fallback, []) := by
  have : ¬ giveUpAt ≤ t := by simp [giveUpAt]; omega
  refine ⟨?_, ?_, by simp [look, h, failed]⟩ <;> simp only [look, h, this, ite_false] <;> split <;> simp_all

/-- A failure, the limit and a disconnect each give the look up at once, before the 10 s and after. -/
theorem givenUpOnEitherSide (slot : Slot) (h : slot ≠ .gone) (t : Nat) (ht : 25 ≤ t) :
    ∀ e ∈ [Look.dismissed false false, .time t, .disconnected], look slot e = (.gone, [.cancel]) := by
  simp [look, h, failed, giveUpAt, ht]

/-- A look comes to one end only: called off once, or its stream started once. -/
theorem oneEndOnly (slot : Slot) (h : slot ≠ .gone) (events : List Look) :
    (looks slot events).2.length = if (looks slot events).1 = .gone then 1 else 0 := by
  have gone : ∀ events, looks .gone events = (.gone, []) := by
    intro events
    induction events with
    | nil => rfl
    | cons e rest ih => simp [looks, look, ih]
  induction events generalizing slot with
  | nil => simp [looks, h]
  | cons e rest ih =>
    simp only [looks]
    have one : ((look slot e).1 ≠ .gone ∧ (look slot e).2 = []) ∨ ((look slot e).1 = .gone ∧ (look slot e).2.length = 1) := by
      cases e <;> simp only [look, h, ite_false] <;> (repeat' split) <;> simp_all
    rcases one with ⟨h1, h2⟩ | ⟨h1, h2⟩
    · simp only [h2, List.nil_append]; exact ih _ h1
    · simp [h1, gone, h2]

/-- A stream that arrives after the look was called off never starts, whatever else happens. -/
theorem lateStreamNeverStarts (slot : Slot) (before after : List Look) (h : Did.cancel ∈ (looks slot before).2) :
    Did.start ∉ (looks slot (before ++ after)).2 := by
  have split : ∀ (before : List Look) (slot : Slot), (looks slot (before ++ after)).2 =
      (looks slot before).2 ++ (looks (looks slot before).1 after).2 ∧
      (looks slot (before ++ after)).1 = (looks (looks slot before).1 after).1 := by
    intro before
    induction before with
    | nil => intro slot; simp [looks]
    | cons e rest ih => intro slot; simp [looks, ih, List.append_assoc]
  by_cases hs : slot = .gone
  · subst hs
    have : ∀ events, (looks .gone events).2 = [] := by
      intro events
      induction events with
      | nil => rfl
      | cons e rest ih => simp [looks, look, ih]
    simp [this] at h
  · intro hstart
    have len := oneEndOnly slot hs (before ++ after)
    have two : ∀ l : List Did, .cancel ∈ l → .start ∈ l → l.length ≠ 1 := by
      intro l h1 h2 h3
      match l, h3 with
      | [x], _ => simp at h1 h2; rw [← h1] at h2; cases h2
    have hc : Did.cancel ∈ (looks slot (before ++ after)).2 := by
      rw [(split before slot).1]; exact List.mem_append_left _ h
    have h1 := two _ hc hstart
    have h0 := List.length_pos_of_mem hc
    split at len <;> omega

/-- It can happen: found after 18 s, past the 10 s; and the same stream after a disconnect at 12 s starts nothing. -/
example : (looks .transition [.time 10, .dismissed true true, .time 18, .stream]).2 = [.start] ∧
    (looks .transition [.time 10, .dismissed false true, .time 12, .disconnected, .stream, .time 25]).2 = [.cancel] := by decide

/-! ### The connection drops during the look -/

/-- The look, whether the connection is suspended, and whether a stream that came meanwhile is held. -/
structure Wait where
  slot : Slot
  down : Bool := false
  held : Bool := false
  deriving DecidableEq

inductive Turn
  | look (e : Look)
  | suspended
  | resumed
  | timedOut     -- waited long enough for the connection
  | calledOff    -- by the viewer: Back, another play, another profile
  deriving DecidableEq

/-- `cancel` tells the page to stop looking. A stream that has come is a playback of the page's already, so that one is
    closed (`drop`): there is no request left to cancel. -/
inductive Out | cancel | load | drop
  deriving DecidableEq

def Did.out : Did → Out
  | .cancel => .cancel
  | .start => .load

def giveUp (w : Wait) : Wait × List Out :=
  ({ w with slot := .gone, held := false }, if w.held then [.drop] else if w.slot = .gone then [] else [.cancel])

def turn (w : Wait) : Turn → Wait × List Out
  | .look .stream =>
    if w.slot = .gone then (w, []) else
    if w.down then ({ w with slot := .gone, held := true }, []) else ({ w with slot := .gone }, [.load])
  | .look .disconnected => giveUp w
  | .look e => ({ w with slot := (look w.slot e).1 }, (look w.slot e).2.map Did.out)
  | .suspended => ({ w with down := true }, [])
  | .resumed => ({ w with down := false, held := false }, if w.held then [.load] else [])
  | .timedOut => if w.down then giveUp w else (w, [])
  | .calledOff => giveUp w

def turns (w : Wait) : List Turn → Wait × List Out
  | [] => (w, [])
  | t :: rest => ((turns (turn w t).1 rest).1, (turn w t).2 ++ (turns (turn w t).1 rest).2)

/-- With the connection up nothing changes: this is the look above. -/
theorem sameLookWhileConnected (slot : Slot) (e : Look) :
    turn { slot } (.look e) = ({ slot := (look slot e).1 }, (look slot e).2.map Did.out) := by
  cases slot <;> cases e <;> simp [turn, look, giveUp, Did.out]

/-- A stream that comes while the TV is reconnecting is held: nothing is sent, and the 25 s are over, since the look
    found what it was for. How long it is held is up to the reconnect. (The rule itself, true by definition of `turn`.) -/
theorem heldWhileReconnecting (w : Wait) (hs : w.slot ≠ .gone) (hd : w.down = true) (t : Nat) :
    turn w (.look .stream) = ({ w with slot := .gone, held := true }, []) ∧
    turn (turn w (.look .stream)).1 (.look (.time t)) = ((turn w (.look .stream)).1, []) := by
  simp [turn, look, hs, hd]

/-- Then exactly one thing happens to it: loaded when the TV is back, dropped when it isn't or the viewer called it off.
    (Also by definition of `turn`; that nothing else can happen to it is `oneEndWithLostConnections`.) -/
theorem heldIsLoadedOrDropped (w : Wait) (hh : w.held = true) (hd : w.down = true) :
    (turn w .resumed).2 = [.load] ∧
    ∀ t ∈ [Turn.timedOut, .calledOff, .look .disconnected], (turn w t).2 = [.drop] ∧ (turn w t).1.held = false := by
  simp [turn, giveUp, hh, hd]

/-- A load is only ever sent with the TV connected, so Play never opens the list of devices by itself. -/
theorem loadsOnlyWhenConnected (w : Wait) (t : Turn) (h : Out.load ∈ (turn w t).2) : (turn w t).1.down = false := by
  obtain ⟨slot, down, held⟩ := w
  rcases t with e | _ | _ | _ | _
  · cases e <;> cases slot <;> cases down <;> cases held <;> simp [turn, giveUp, look] at h ⊢ <;>
      (repeat' split at h) <;> simp [Did.out] at h
  all_goals cases slot <;> cases down <;> cases held <;> simp [turn, giveUp] at h ⊢

/-- 1 once nobody looks any more and nothing is held. -/
def Wait.ends (w : Wait) : Nat := if w.slot = .gone ∧ w.held = false then 1 else 0

/-- A look with or without lost connections comes to one end only: called off, loaded or dropped, and once. -/
theorem oneEndWithLostConnections (slot : Slot) (h : slot ≠ .gone) (list : List Turn) :
    (turns { slot } list).2.length = (turns { slot } list).1.ends := by
  have one : ∀ (w : Wait) (t : Turn), (w.held = true → w.slot = .gone) →
      ((turn w t).1.held = true → (turn w t).1.slot = .gone) ∧
      (turn w t).2.length + w.ends = (turn w t).1.ends := by
    intro w t hw
    obtain ⟨slot, down, held⟩ := w
    rcases t with e | _ | _ | _ | _
    · cases e with
      | time t =>
        by_cases h1 : giveUpAt ≤ t <;> by_cases h2 : handOverAt ≤ t <;> cases slot <;> cases held <;>
          simp [turn, look, Wait.ends, h1, h2] at hw ⊢
      | dismissed a b => cases a <;> cases b <;> cases slot <;> cases held <;> simp_all [turn, look, failed, Wait.ends]
      | _ => cases slot <;> cases down <;> cases held <;> simp_all [turn, giveUp, Wait.ends]
    all_goals cases slot <;> cases down <;> cases held <;> simp_all [turn, giveUp, Wait.ends]
  have all : ∀ (list : List Turn) (w : Wait), (w.held = true → w.slot = .gone) →
      (turns w list).2.length + w.ends = (turns w list).1.ends := by
    intro list
    induction list with
    | nil => intro w _; simp [turns]
    | cons t rest ih =>
      intro w hw
      obtain ⟨h1, h2⟩ := one w t hw
      have := ih _ h1
      simp only [turns, List.length_append]
      omega
  have start : Wait.ends { slot } = 0 := by simp [Wait.ends, h]
  have := all list { slot } (by simp)
  omega

/-- It can happen: the TV drops at 8 s, the stream comes at 12 s, and 30 s after the start the TV is back and gets it. Or
    the viewer goes back first, and the TV gets nothing. Or no stream came by 25 s, and the look is called off as ever. -/
example :
    let lost : List Turn := [.look (.time 8), .suspended, .look (.time 10)]
    (turns { slot := .transition } (lost ++ [.look .stream, .look (.time 30), .resumed, .timedOut])).2 = [.load] ∧
    (turns { slot := .transition } (lost ++ [.look .stream, .calledOff, .resumed])).2 = [.drop] ∧
    (turns { slot := .transition } (lost ++ [.look (.time 25), .look .stream, .resumed])).2 = [.cancel] := by decide

/-! ### The video before

While the next one is looked for, and while it's on its way, the TV keeps the one before, paused. Nothing else in Vera knows
of that one any more, so whoever gives up has to take it off the TV. (With the connection there: without one nothing can.) -/

inductive OnTv | before | next | nothing
  deriving DecidableEq

/-- `looking`: the page looks. `coming`: it found one, whose file is looked into. `sent`, `over`: how that ended. -/
inductive Following | looking | coming | sent | over
  deriving DecidableEq

structure Followed where
  stage : Following := .looking
  tv : OnTv := .before
  stops : Nat := 0
  deriving DecidableEq

inductive Turned
  | arrived      -- the page's stream
  | failed       -- the look found nothing
  | calledOff    -- by the viewer, or by another profile
  | refused      -- the TV can't be given the video that came
  | replaced     -- another playback takes its place
  | sent
  deriving DecidableEq

def Followed.letGo (f : Followed) : Followed := { stage := .over, tv := .nothing, stops := f.stops + 1 }

def Followed.on (f : Followed) (t : Turned) : Followed :=
  match f.stage, t with
  | .looking, .arrived => { f with stage := .coming }
  | .looking, .failed | .looking, .calledOff | .looking, .replaced => f.letGo
  | .coming, .sent => { f with stage := .sent, tv := .next }
  | .coming, .calledOff | .coming, .refused | .coming, .replaced => f.letGo
  | _, _ => f

def Followed.Fine (f : Followed) : Prop :=
  match f.stage with
  | .looking | .coming => f.tv = .before ∧ f.stops = 0
  | .sent => f.tv = .next ∧ f.stops = 0
  | .over => f.tv = .nothing ∧ f.stops = 1

/-- Whatever happens, in any order. Given up: the TV was told to stop once, and has nothing of Vera's left. Sent: it plays
    the new one, and was never told to stop, not by something late either. The one before stays only while one is awaited. -/
theorem theVideoBeforeIsLetGoOf (turns : List Turned) : (turns.foldl Followed.on {}).Fine := by
  have all : ∀ (turns : List Turned) (f : Followed), f.Fine → (turns.foldl Followed.on f).Fine := by
    intro turns
    induction turns with
    | nil => intro f h; exact h
    | cons t rest ih =>
      intro f h
      refine ih _ ?_
      obtain ⟨stage, tv, stops⟩ := f
      cases stage <;> cases t <;> simp_all [Followed.Fine, Followed.on, Followed.letGo]
  exact all turns {} ⟨rfl, rfl⟩

example :
    ([Turned.arrived, .calledOff, .sent].foldl Followed.on {}).tv = .nothing ∧
    ([Turned.arrived, .refused].foldl Followed.on {}).tv = .nothing ∧
    ([Turned.arrived, .sent, .calledOff, .replaced].foldl Followed.on {}) = { stage := .sent, tv := .next } := by decide

/-! ### A connection that doesn't come back

Google says that it dropped, and mostly that it's back or over. It may also say that getting it back failed, or nothing more
at all. A new play waits for the connection only as long as there's hope: after that the viewer chooses a TV again. -/

inductive Lost | no | waiting | givenUp
  deriving DecidableEq

inductive Heard | suspended | resumeFailed | waitedOut | back | starting | ended
  deriving DecidableEq

def Lost.hear : Lost → Heard → Lost
  | .no, .suspended => .waiting
  | l, .suspended => l
  | _, .resumeFailed => .givenUp
  | .waiting, .waitedOut => .givenUp
  | l, .waitedOut => l
  | _, .back | _, .starting | _, .ended => .no

/-- What a play does without a connection. `chooseAnew`: Google may still hold on to the one that's gone, and that one ends
    first. -/
inductive Asks | wait | choose | chooseAnew
  deriving DecidableEq

def Lost.play : Lost → Asks
  | .waiting => .wait
  | .no => .choose
  | .givenUp => .chooseAnew

/-- Given up, because Google said so or after the wait, a play never waits, until a connection was there again. -/
theorem givenUpNeverWaits (l : Lost) (first : Heard) (h : first = .resumeFailed ∨ (first = .waitedOut ∧ l = .waiting))
    (rest : List Heard) (hr : ∀ e ∈ rest, e = .suspended ∨ e = .resumeFailed ∨ e = .waitedOut) :
    (rest.foldl Lost.hear (l.hear first)).play = .chooseAnew := by
  have start : l.hear first = .givenUp := by
    rcases h with rfl | ⟨rfl, rfl⟩
    · cases l <;> rfl
    · rfl
  have stays : ∀ rest : List Heard, (∀ e ∈ rest, e = .suspended ∨ e = .resumeFailed ∨ e = .waitedOut) →
      rest.foldl Lost.hear .givenUp = .givenUp := by
    intro rest
    induction rest with
    | nil => intro _; rfl
    | cons e rest ih =>
      intro hr
      have : Lost.hear .givenUp e = .givenUp := by rcases hr e (by simp) with rfl | rfl | rfl <;> rfl
      simp only [List.foldl_cons, this]
      exact ih fun e he => hr e (by simp [he])
  rw [start, stays rest hr]
  rfl

/-- Only a connection that dropped, with nothing else heard since, is waited for. -/
theorem waitsOnlyAfterADrop (l : Lost) (e : Heard) (h : (l.hear e).play = .wait) : e = .suspended := by
  cases l <;> cases e <;> simp_all [Lost.hear, Lost.play]

/-! ### Asking again after a look that failed -/

inductive Kind | next | stream | spare
  deriving DecidableEq

/-- A look as the screen shows it. One that failed stays there, and its video isn't on the TV any more. `link`: the stream
    asked for; `streams`: those of the video before, which are the ones the screen offers. -/
structure Asked where
  kind : Kind
  slot : Slot
  failed : Bool := false
  place : Nat
  link : Option Nat := none
  streams : List Nat := []
  token : Nat                -- a stream that comes names the look it's for
  deriving DecidableEq

/-- Try again: the same once more. Nothing while the TV isn't connected. -/
def Asked.again (a : Asked) (connected : Bool) : Option Asked :=
  if a.failed ∧ connected then some { a with slot := .transition, failed := false, token := a.token + 1 } else none

/-- Another stream instead, at the same place. After a next episode that wasn't found there is none: the streams there are
    belong to the episode that is over. -/
def Asked.choose (a : Asked) (connected : Bool) (link : Nat) : Option Asked :=
  if a.kind ≠ .next ∧ link ∈ a.streams then { a with kind := .stream, link := some link }.again connected else none

/-- A stream chosen after a failure is looked for, whichever it is of those offered: also the one that failed. -/
theorem chosenAfterAFailure (a : Asked) (hf : a.failed = true) (hk : a.kind ≠ .next) (link : Nat) (hl : link ∈ a.streams) :
    a.choose true link =
      some { a with kind := .stream, link := some link, slot := .transition, failed := false, token := a.token + 1 } := by
  simp [Asked.choose, Asked.again, hf, hk, hl]

/-- Asked again, it's a look of its own at the same place: it comes to one end as any other does, and a stream that comes
    late for the one that failed isn't its. -/
theorem askedAgainIsALookOfItsOwn (a b : Asked) (connected : Bool) (link : Nat)
    (h : a.again connected = some b ∨ a.choose connected link = some b) (events : List Look) :
    a.failed = true ∧ connected = true ∧ b.failed = false ∧ b.place = a.place ∧ b.token ≠ a.token ∧
    (looks b.slot events).2.length = if (looks b.slot events).1 = .gone then 1 else 0 := by
  have hb : b.slot = .transition ∧ a.failed = true ∧ connected = true ∧ b.failed = false ∧ b.place = a.place ∧
      b.token = a.token + 1 := by
    rcases h with h | h
    · simp only [Asked.again] at h
      split at h
      next hc => cases h; simp [hc.1, hc.2]
      next => cases h
    · simp only [Asked.choose, Asked.again] at h
      split at h
      next =>
        split at h
        next hc => cases h; simp [hc.1, hc.2]
        next => cases h
      next => cases h
  obtain ⟨h1, h2, h3, h4, h5, h6⟩ := hb
  exact ⟨h2, h3, h4, h5, by omega, oneEndOnly b.slot (by simp [h1]) events⟩

/-- All of it can happen: the stream that failed once more, another one, neither while the look is still on or the TV is
    away, and no stream of the episode before when the next one wasn't found. -/
example :
    let failed : Asked := { kind := .spare, slot := .gone, failed := true, place := 60, link := some 1, streams := [1, 2], token := 7 }
    (failed.choose true 1).map (·.link) = some (some 1) ∧ (failed.choose true 2).map (·.token) = some 8 ∧
    failed.choose false 2 = none ∧ failed.choose true 3 = none ∧ { failed with failed := false }.choose true 2 = none ∧
    { failed with kind := .next }.choose true 2 = none ∧ ({ failed with kind := .next }.again true).isSome := by decide

/-! ### The speed, and how subtitles look

The TV is asked for these while it plays, and its answer can be lost with the connection, whether it did it or not. What the
video was sent with says nothing any more then. -/

structure Setting where
  want : Nat
  tv : Nat                 -- what it really has, which the phone can't see
  has : Nat                -- what it said it has
  asked : Bool := false    -- and no answer to that yet
  deriving DecidableEq

inductive Setting.Step
  | tap (value : Nat)      -- the viewer, and the TV is asked
  | away (value : Nat)     -- a watch party, while the TV can't be asked
  | lost (did : Bool)      -- the answer never comes
  | yes
  deriving DecidableEq

def Setting.on (s : Setting) : Setting.Step → Setting
  | .tap value => { s with want := value, asked := true }
  | .away value => { s with want := value }
  | .lost did => if s.asked ∧ did then { s with tv := s.want } else s
  | .yes => if s.asked then { s with tv := s.want, has := s.want, asked := false } else s

/-- Whether the phone asks once the TV is back. -/
def Setting.asksAgain (s : Setting) : Bool := s.asked || s.want != s.has

/-- Whatever was tapped and lost before: with nothing to ask again, the TV has what the screen says. -/
theorem nothingToAskIsRight (value : Nat) (steps : List Setting.Step) :
    let s := steps.foldl Setting.on { want := value, tv := value, has := value }
    s.asksAgain = false → s.tv = s.want := by
  have all : ∀ (steps : List Setting.Step) (s : Setting), (s.asked = false → s.tv = s.has) →
      ((steps.foldl Setting.on s).asked = false → (steps.foldl Setting.on s).tv = (steps.foldl Setting.on s).has) := by
    intro steps
    induction steps with
    | nil => intro s h; exact h
    | cons t rest ih =>
      intro s h
      refine ih _ ?_
      obtain ⟨want, tv, has, asked⟩ := s
      cases t <;> cases asked <;> simp_all [Setting.on]
      all_goals (split <;> simp_all)
  intro s hs
  simp only [Setting.asksAgain, Bool.or_eq_false_iff, bne_eq_false_iff_eq] at hs
  rw [hs.2]
  exact all steps _ (by simp) hs.1

/-- Sent at 10, raised to 15, and set back to 10 as the connection drops: it's the 10 it was sent with, and asked again. -/
example : ([Setting.Step.tap 15, .yes, .tap 10, .lost false].foldl Setting.on { want := 10, tv := 10, has := 10 }).asksAgain = true := by
  decide

/-! ## On its way to the TV -/

/-- What becomes of a playback whose file is looked into, or that waits for the viewer. Everything that calls it off is the
    same here: Stop, Cancel, disconnecting, the screen that asks going away, another profile. -/
inductive Fate | sent | replaced | calledOff
  deriving DecidableEq

/-- Whether it's over, and how often the page was told that it closed. -/
def fate : Bool × Nat → Fate → Bool × Nat
  | (true, closes), _ => (true, closes)
  | (false, closes), .calledOff => (true, closes + 1)
  | (false, closes), _ => (true, closes)

/-- However many of them come, and in whatever order: only the first counts. The page hears one close when it was called off
    first, and none when the TV or the next playback has it. -/
theorem calledOffClosesOnce (first : Fate) (rest : List Fate) :
    (first :: rest).foldl fate (false, 0) = (true, if first = .calledOff then 1 else 0) := by
  have stays : ∀ (rest : List Fate) (n : Nat), rest.foldl fate (true, n) = (true, n) := by
    intro rest; induction rest with
    | nil => intro n; rfl
    | cons f rest ih => intro n; simpa [fate] using ih n
  cases first <;> simp [fate, stays]

/-! ## To the TV, and back to the phone's player -/

/-- What goes along with a video that moves: `off` is how much later its subtitles show. The speed and the language of the
    sound are kept for the title anyway, so they needn't. -/
structure Carried where
  playback : Nat
  place : Nat
  subtitle : Option Nat
  off : Int
  late : List Nat          -- the subtitles that came after the page handed the video over
  next : Option Nat
  skips : List Nat
  load : Nat               -- the number of the TV's last load: the next one is above it
  deriving DecidableEq

inductive Player | phone | tv
  deriving DecidableEq

/-- Who plays the video (none: nobody any more), and how often the page heard that it closed. -/
structure Moved where
  player : Option Player
  what : Carried
  closes : Nat := 0
  deriving DecidableEq

inductive Move
  | toTv (loads : Nat)       -- so many loads were sent while it was there
  | toPhone (opens : Bool)   -- the phone's player opens, or Android doesn't let it
  deriving DecidableEq

/-- The TV's playback is left without a word to the page (`CastRun.leave`): the video goes on. Only when nothing takes it
    over does it close, and once. -/
def move (m : Moved) : Move → Moved
  | .toTv loads => if m.player = some .phone then { m with player := some .tv, what := { m.what with load := m.what.load + loads } } else m
  | .toPhone opens =>
    if m.player ≠ some .tv then m
    else if opens then { m with player := some .phone } else { m with player := none, closes := m.closes + 1 }

/-- However often it moves, everything but the load number is as it was, the number never goes down, and the page hears of a
    close exactly when nobody plays it any more. -/
theorem movingKeepsEverything (m : Moved) (moves : List Move) (h : m.closes = if m.player = none then 1 else 0) :
    let r := moves.foldl move m
    { r.what with load := 0 } = { m.what with load := 0 } ∧ m.what.load ≤ r.what.load ∧
    r.closes = if r.player = none then 1 else 0 := by
  induction moves generalizing m with
  | nil => exact ⟨rfl, Nat.le_refl _, h⟩
  | cons e rest ih =>
    have one : (move m e).closes = (if (move m e).player = none then 1 else 0) ∧
        { (move m e).what with load := 0 } = { m.what with load := 0 } ∧ m.what.load ≤ (move m e).what.load := by
      rcases m with ⟨player, what, closes⟩
      rcases player with _ | _ | _ <;> rcases e with loads | opens <;> (try cases opens) <;> simp_all [move]
    obtain ⟨h1, h2, h3⟩ := ih (move m e) one.1
    exact ⟨h1.trans one.2.1, Nat.le_trans one.2.2 h2, h3⟩

/-! ## The phone in between: which relays run -/

/-- The loads since the last one seen playing, that one included, newest first, each with the relay it goes through
    (none: its own link); one found while the TV was reconnecting, which is sent once it's back; the relays that run; and
    those stopped so far. Each playback has its own. -/
structure Relays where
  loads : List (Option Nat) := []
  held : Option Nat := none
  running : List Nat := []
  next : Nat := 0
  stopped : List Nat := []
  deriving DecidableEq

/-- What a load goes through: its own link, a relay made for it (another sound of the file is one too), the one of the load
    it goes back to, or the newest load's, which a change of subtitles keeps. -/
inductive Via | link | fresh | asBefore | asNewest
  deriving DecidableEq

inductive RelayEvent
  | send (via : Via)
  | failed     -- refused, or an error: whatever is sent next is a `send` of its own
  | found      -- the phone made one for a load that failed, and the connection is gone: it runs already, and waits
  | back       -- the connection is there again: what waits is sent
  | playing    -- the newest load is seen playing, which nothing is while the connection is gone
  | ended      -- the cast is over, however it ended
  deriving DecidableEq

/-- The relay of the last load seen playing. Before the first picture: of the first load sent. -/
def Relays.before (r : Relays) : Option Nat := r.loads.getLast?.join

/-- The relay of the newest load, seen playing or not. -/
def Relays.newest (r : Relays) : Option Nat := r.loads.head?.join

/-- Nothing stops when a load is sent or fails, only when one is seen playing: then every relay but its own. -/
def Relays.step (r : Relays) : RelayEvent → Relays
  | .send .link => { r with loads := none :: r.loads }
  | .send .fresh => { r with loads := some r.next :: r.loads, running := r.next :: r.running, next := r.next + 1 }
  | .send .asBefore => { r with loads := r.before :: r.loads }
  | .send .asNewest => { r with loads := r.newest :: r.loads }
  | .failed => r
  | .found => if r.held.isSome then r else { r with held := some r.next, running := r.next :: r.running, next := r.next + 1 }
  | .back =>
    match r.held with
    | none => r
    | some relay => { r with loads := some relay :: r.loads, held := none }
  | .playing =>
    match r.held, r.loads with
    | some _, _ | none, [] => r
    | none, own :: _ =>
      { r with
        loads := [own]
        running := r.running.filter fun x => some x == own
        stopped := r.stopped ++ r.running.filter fun x => !(some x == own) }
  | .ended => { r with loads := [], held := none, running := [], stopped := r.stopped ++ r.running }

def Relays.run (r : Relays) (events : List RelayEvent) : Relays := events.foldl Relays.step r

/-- Until the newest load is seen playing, the TV can still be reading any of `loads`: its order to change may be on its
    way, or refused. -/
def Relays.mayBeRead (r : Relays) (relay : Nat) : Prop := some relay ∈ r.loads

/-- Every relay ever made either runs or was stopped, never both and never twice, and all that may be read run, as does the
    one that waits. -/
def Relays.Good (r : Relays) : Prop :=
  (∀ x, r.mayBeRead x ∨ r.held = some x → x ∈ r.running) ∧
  ∀ x, r.running.count x + r.stopped.count x = given 0 r.next x

theorem relaysStayGood (r : Relays) (events : List RelayEvent) (h : r.Good) : (r.run events).Good := by
  induction events generalizing r with
  | nil => exact h
  | cons e rest ih =>
    refine ih (r.step e) ?_
    obtain ⟨h1, h2⟩ := h
    unfold Relays.mayBeRead at h1
    have fresh : ∀ x, (r.next :: r.running).count x + r.stopped.count x = given 0 (r.next + 1) x := by
      intro x
      have := h2 x
      have adds := givenAdds 0 r.next (r.next + 1) x (Nat.zero_le _) (Nat.le_succ _)
      rw [givenOne] at adds
      simp only [List.count_cons, beq_iff_eq]
      omega
    cases e with
    | send via =>
      cases via with
      | link => exact ⟨fun x hx => h1 x (by simpa [Relays.step, Relays.mayBeRead] using hx), h2⟩
      | fresh =>
        refine ⟨fun x hx => ?_, fresh⟩
        simp only [Relays.step, Relays.mayBeRead, List.mem_cons, Option.some.injEq] at hx ⊢
        rcases hx with (hx | hx) | hx
        · exact .inl hx
        · exact .inr (h1 x (.inl hx))
        · exact .inr (h1 x (.inr hx))
      | asBefore =>
        refine ⟨fun x hx => ?_, h2⟩
        simp only [Relays.step, Relays.mayBeRead, List.mem_cons] at hx ⊢
        rcases hx with (hx | hx) | hx
        · refine h1 x (.inl ?_)
          simp only [Relays.before] at hx
          cases hl : r.loads.getLast? with
          | none => simp [hl] at hx
          | some y => simp [hl] at hx; subst hx; exact List.mem_of_getLast? hl
        · exact h1 x (.inl hx)
        · exact h1 x (.inr hx)
      | asNewest =>
        refine ⟨fun x hx => ?_, h2⟩
        simp only [Relays.step, Relays.mayBeRead, List.mem_cons] at hx ⊢
        rcases hx with (hx | hx) | hx
        · refine h1 x (.inl ?_)
          simp only [Relays.newest] at hx
          cases hl : r.loads with
          | nil => simp [hl] at hx
          | cons y ys => simp [hl] at hx; subst hx; simp
        · exact h1 x (.inl hx)
        · exact h1 x (.inr hx)
    | failed => exact ⟨h1, h2⟩
    | found =>
      cases hh : r.held with
      | some y => rw [show r.step .found = r by simp [Relays.step, hh]]; exact ⟨h1, h2⟩
      | none =>
        rw [show r.step .found = { r with held := some r.next, running := r.next :: r.running, next := r.next + 1 } by
          simp [Relays.step, hh]]
        refine ⟨fun x hx => ?_, fresh⟩
        simp only [Relays.mayBeRead, Option.some.injEq] at hx
        rcases hx with hx | hx
        · exact List.mem_cons_of_mem _ (h1 x (.inl hx))
        · simp [hx]
    | back =>
      cases hh : r.held with
      | none => rw [show r.step .back = r by simp [Relays.step, hh]]; exact ⟨h1, h2⟩
      | some y =>
        simp only [Relays.step, hh]
        refine ⟨fun x hx => ?_, h2⟩
        simp only [Relays.mayBeRead, List.mem_cons, Option.some.injEq, reduceCtorEq, or_false] at hx
        rcases hx with hx | hx
        · exact h1 x (.inr (by rw [hh, hx]))
        · exact h1 x (.inl hx)
    | playing =>
      cases hh : r.held with
      | some y => rw [show r.step .playing = r by simp [Relays.step, hh]]; exact ⟨h1, h2⟩
      | none =>
        cases hl : r.loads with
        | nil => rw [show r.step .playing = r by simp [Relays.step, hh, hl]]; exact ⟨h1, h2⟩
        | cons own older =>
          simp only [Relays.step, hh, hl]
          refine ⟨fun x hx => ?_, fun x => ?_⟩
          · unfold Relays.mayBeRead at hx
            simp only [List.mem_singleton, reduceCtorEq, or_false] at hx
            subst hx
            simp [h1 x (.inl (by simp [hl]))]
          · have := h2 x
            simp only [List.count_append]
            by_cases hx : some x = own
            · have a : (r.running.filter fun y => some y == own).count x = r.running.count x :=
                List.count_filter (by simp [hx])
              have b : (r.running.filter fun y => !(some y == own)).count x = 0 :=
                List.count_eq_zero.2 (by simp [hx])
              omega
            · have a : (r.running.filter fun y => some y == own).count x = 0 :=
                List.count_eq_zero.2 (by simp [hx])
              have b : (r.running.filter fun y => !(some y == own)).count x = r.running.count x :=
                List.count_filter (by simp [hx])
              omega
    | ended =>
      refine ⟨fun x hx => by simp [Relays.step, Relays.mayBeRead] at hx, fun x => ?_⟩
      have := h2 x
      simp only [Relays.step, List.count_append, List.count_nil]
      omega

theorem noRelaysIsGood : ({} : Relays).Good := ⟨by simp [Relays.mayBeRead], by simp [givenNone]⟩

/-- At any moment, every relay the TV may still be reading runs. (While the app does: a restart ends them all, see
    `relayGoneMeansTheLink` in CastLoadSpec.) -/
theorem relayInUseRuns (events : List RelayEvent) (relay : Nat) (h : (({} : Relays).run events).mayBeRead relay) :
    relay ∈ (({} : Relays).run events).running := (relaysStayGood {} events noRelaysIsGood).1 relay (.inl h)

/-- Once the newest load plays, every other relay has been stopped, exactly once, and its own hasn't been. -/
theorem oldRelayStopsOnce (events : List RelayEvent) (own : Option Nat) (older : List (Option Nat)) (relay : Nat)
    (hh : (({} : Relays).run events).held = none) (hl : (({} : Relays).run events).loads = own :: older)
    (hr : relay < (({} : Relays).run events).next) :
    let after := (({} : Relays).run events).step .playing
    (some relay ≠ own → after.stopped.count relay = 1 ∧ relay ∉ after.running) ∧
    (some relay = own → after.stopped.count relay = 0 ∧ relay ∈ after.running) := by
  have good := relaysStayGood {} (events ++ [.playing]) noRelaysIsGood
  simp only [Relays.run, List.foldl_append, List.foldl_cons, List.foldl_nil] at good hh hl hr ⊢
  obtain ⟨h1, h2⟩ := good
  have h := h2 relay
  have hn : ((events.foldl Relays.step {}).step .playing).next = (events.foldl Relays.step {}).next := by
    simp [Relays.step, hh, hl]
  rw [hn] at h
  have one : given 0 (events.foldl Relays.step {}).next relay = 1 := by simp [given, hr]
  constructor
  · intro ho
    have : relay ∉ ((events.foldl Relays.step {}).step .playing).running := by simp [Relays.step, hh, hl, ho]
    have := List.count_eq_zero.2 this
    exact ⟨by omega, List.count_eq_zero.1 this⟩
  · intro ho
    have : relay ∈ ((events.foldl Relays.step {}).step .playing).running := h1 relay (.inl (by simp [Relays.mayBeRead, Relays.step, hh, hl, ho]))
    have := List.count_pos_iff.2 this
    exact ⟨by omega, List.count_pos_iff.1 this⟩

/-- After a load that played through a relay, any number of loads can be sent, refused and fail: that relay still runs,
    and going back uses it. -/
theorem relayStaysToGoBackTo (r : Relays) (relay : Nat) (hg : r.Good) (hl : r.loads = [some relay])
    (events : List RelayEvent) (h : ∀ e ∈ events, e ≠ .playing ∧ e ≠ .ended) :
    (r.run events).before = some relay ∧ relay ∈ (r.run events).running := by
  have key : ∀ (events : List RelayEvent) (r : Relays), r.loads.getLast? = some (some relay) →
      (∀ e ∈ events, e ≠ .playing ∧ e ≠ .ended) → (r.run events).loads.getLast? = some (some relay) := by
    intro events
    induction events with
    | nil => intro r hr _; exact hr
    | cons e rest ih =>
      intro r hr h
      refine ih (r.step e) ?_ fun e he => h e (by simp [he])
      have grow : ∀ x, (x :: r.loads).getLast? = some (some relay) := by
        intro x
        cases hx : r.loads with
        | nil => simp [hx] at hr
        | cons y ys => rw [List.getLast?_cons_cons, ← hx, hr]
      have := h e (by simp)
      cases e with
      | found => simp only [Relays.step]; split <;> simp_all
      | back => simp only [Relays.step]; split <;> simp_all
      | send via => cases via <;> simp_all [Relays.step]
      | _ => simp_all [Relays.step]
  have last := key events r (by simp [hl]) h
  exact ⟨by simp [Relays.before, last], (relaysStayGood r events hg).1 relay (.inl (List.mem_of_getLast? last))⟩

/-- Another sound is a relay of its own. Other subtitles chosen right after it, before it was seen playing, keep that
    sound; and when it fails, the sound before is what's gone back to. -/
theorem subtitlesKeepTheSoundChosen (r : Relays) (relay : Nat) (hl : r.loads = [some relay]) :
    let sound := r.step (.send .fresh)
    (sound.step (.send .asNewest)).newest = some r.next ∧
    (sound.step (.send .asNewest)).before = some relay ∧ ((sound.step .failed).step (.send .asBefore)).newest = some relay := by
  simp [Relays.step, Relays.newest, Relays.before, hl]

/-- When the cast is over no relay runs, and each one there ever was has been stopped exactly once. -/
theorem noRelayLeftAtTheEnd (events : List RelayEvent) (relay : Nat)
    (h : relay < (({} : Relays).run (events ++ [.ended])).next) :
    (({} : Relays).run (events ++ [.ended])).running = [] ∧
    (({} : Relays).run (events ++ [.ended])).stopped.count relay = 1 := by
  have hr : (({} : Relays).run (events ++ [.ended])).running = [] := by
    simp [Relays.run, List.foldl_append, Relays.step]
  have := (relaysStayGood {} (events ++ [.ended]) noRelaysIsGood).2 relay
  have one : given 0 (({} : Relays).run (events ++ [.ended])).next relay = 1 := by simp [given, h]
  rw [hr, one] at this
  exact ⟨hr, by simpa using this⟩

/-- One found while the TV was reconnecting is no load yet, so the TV can't be reading it, but it runs. If the connection
    doesn't come back, it stops with the cast, once. If it does, it's what the next load goes through. -/
theorem heldRelayStopsWithTheCast (events : List RelayEvent) (relay : Nat)
    (h : (({} : Relays).run events).held = some relay) :
    (({} : Relays).run (events ++ [.ended])).stopped.count relay = 1 ∧
    (({} : Relays).run (events ++ [.back])).newest = some relay := by
  obtain ⟨h1, h2⟩ := relaysStayGood {} events noRelaysIsGood
  have runs := List.count_pos_iff.2 (h1 relay (.inr h))
  have once := h2 relay
  have most : given 0 (({} : Relays).run events).next relay ≤ 1 := by simp only [given]; split <;> omega
  simp only [Relays.run, List.foldl_append, List.foldl_cons, List.foldl_nil] at h runs once most ⊢
  refine ⟨?_, by simp [Relays.step, Relays.newest, h]⟩
  simp only [Relays.step, List.count_append]
  omega

/-- It can happen: relay 0 is found while the TV reconnects, and stops with the cast; or the TV is back, and plays it. -/
example :
    (({} : Relays).run [.send .link, .failed, .found, .ended]).stopped = [0] ∧
    (({} : Relays).run [.send .link, .failed, .found, .back, .playing]).running = [0] := by decide

/-- It can happen: a cast through relay 0; another sound through relay 1 fails and it goes back to 0; relay 2 plays, and
    only then 0 and 1 stop; a change of subtitles keeps 2; the end stops 2. -/
example :
    let r := ({} : Relays).run [.send .fresh, .playing, .send .fresh, .failed]
    let back := r.run [.send .asBefore, .playing]
    r.running = [1, 0] ∧ r.before = some 0 ∧ back.running = [0] ∧ back.stopped = [1] ∧
    (r.run [.send .asBefore, .send .fresh]).running = [2, 1, 0] ∧
    (r.run [.send .fresh, .playing]).stopped = [1, 0] ∧
    (r.run [.send .fresh, .playing, .send .asNewest, .playing]).running = [2] ∧
    (r.run [.send .fresh, .playing, .ended]).stopped = [1, 0, 2] := by decide

/-! ## Another subtitle -/

inductive Change | atOnce | reload
  deriving DecidableEq

/-- A subtitle as the device has it, or as it's wanted: which file, at what speed its lines go by, and how much later they are (ms).
    The device can't move a line, so it's given the same file many times over, each copy with its lines somewhere else. -/
structure Copy where
  file : Nat
  speed : Nat := 1
  later : Int := 0
  deriving DecidableEq

/-- This copy will do: no further off than `most` -/
def Copy.does (most : Nat) (want has : Copy) : Bool :=
  has.file == want.file && has.speed == want.speed && (has.later - want.later).natAbs ≤ most

/-- What a change of subtitles takes. `has`: what the device got. A file it asked the phone for, also while it was off, and the
    phone couldn't give, isn't in it. -/
def change (most : Nat) (has : List Copy) : Option Copy → Change
  | none => .atOnce
  | some want => if has.any (want.does most) then .atOnce else .reload

/-- Off, or a copy the device has near enough, is switched at once. Too far off, another speed and a subtitle that arrived late
    need a reload, and nothing else does. -/
theorem reloadOnlyForWhatIsntThere (most : Nat) (has : List Copy) (want : Option Copy) :
    change most has want = .reload ↔ ∃ w, want = some w ∧ ∀ c ∈ has,
      c.file ≠ w.file ∨ c.speed ≠ w.speed ∨ most < (c.later - w.later).natAbs := by
  rcases want with _ | w
  · simp [change]
  · simp only [change, Option.some.injEq, exists_eq_left']
    split
    · next h =>
      obtain ⟨c, hc, hd⟩ := List.any_eq_true.mp h
      simp only [Copy.does, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at hd
      simp only [reduceCtorEq, false_iff]
      intro hn
      rcases hn c hc with h | h | h
      · exact h hd.1.1
      · exact h hd.1.2
      · omega
    · next h =>
      simp only [true_iff]
      intro c hc
      have := mt (fun hd => List.any_eq_true.mpr ⟨c, hc, hd⟩) h
      simp only [Copy.does, Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq, not_and] at this
      by_cases hf : c.file = w.file <;> by_cases hs : c.speed = w.speed
      · exact .inr (.inr (by have := this ⟨hf, hs⟩; omega))
      · exact .inr (.inl hs)
      · exact .inl hf
      · exact .inl hf

/-- Where the copies of the file that shows are, from the one the load is made for: a quarter of a second apart up to 4 s, and half
    a second up to 10 (`CastCopies.STEPS`). -/
def steps : List Int :=
  (List.range 33).map (fun i : Nat => 250 * (i : Int) - 4000) ++ (List.range 12).map (fun i : Nat => 500 * (i : Int) + 4500) ++
    (List.range 12).map (fun i : Nat => -500 * (i : Int) - 4500)

theorem copiesAre57 : steps.length = 57 ∧ (0 : Int) ∈ steps := by decide

def copies (made : Copy) : List Copy := steps.map fun d => { made with later := made.later + d }

/-- Sixteen taps on − or + either way take no reload: each has a copy of its own, to the millisecond. -/
theorem tapsAreAtOnce (made : Copy) (taps : Int) (h : -16 ≤ taps) (h' : taps ≤ 16) :
    change 0 (copies made) (some { made with later := made.later + 250 * taps }) = .atOnce := by
  have : (copies made).any (Copy.does 0 { made with later := made.later + 250 * taps }) = true := by
    refine List.any_eq_true.mpr ⟨{ made with later := made.later + 250 * taps }, ?_, by simp [Copy.does]⟩
    refine List.mem_map.mpr ⟨250 * taps, ?_, rfl⟩
    simp only [steps, List.mem_append, List.mem_map, List.mem_range]
    exact .inl (.inl ⟨(taps + 16).toNat, by omega, by omega⟩)
  simp [change, this]

/-- What Vera finds within 10 s is never further from a copy than a quarter of a second: no reload. -/
theorem foundIsAtOnce (made : Copy) (later : Int) (h : (later - made.later).natAbs ≤ 10250) :
    change 250 (copies made) (some { made with later }) = .atOnce := by
  have near : ∃ d ∈ steps, (made.later + d - later).natAbs ≤ 250 := by
    simp only [steps, List.mem_append, List.mem_map, List.mem_range]
    by_cases hi : later - made.later ≥ 4250
    · refine ⟨500 * (min 11 (((later - made.later - 4250) / 500).toNat) : Nat) + 4500, .inl (.inr ⟨_, by omega, rfl⟩), by omega⟩
    · by_cases lo : later - made.later ≤ -4250
      · refine ⟨-500 * (min 11 (((-(later - made.later) - 4250) / 500).toNat) : Nat) - 4500, .inr ⟨_, by omega, rfl⟩, by omega⟩
      · refine ⟨250 * (min 32 (((later - made.later + 4125) / 250).toNat) : Nat) - 4000, .inl (.inl ⟨_, by omega, rfl⟩), by omega⟩
  obtain ⟨d, hd, hn⟩ := near
  have : (copies made).any (Copy.does 250 { made with later }) = true :=
    List.any_eq_true.mpr ⟨_, List.mem_map.mpr ⟨d, hd, rfl⟩, by simpa [Copy.does] using hn⟩
  simp [change, this]

example :
    let has := copies { file := 1 } ++ [{ file := 2 }]
    change 125 has (some { file := 1, later := 4250 }) = .reload ∧ change 125 has none = .atOnce ∧
    change 125 has (some { file := 2 }) = .atOnce ∧ change 125 has (some { file := 2, later := 250 }) = .reload ∧
    change 250 has (some { file := 1, speed := 2 }) = .reload ∧ change 250 has (some { file := 3 }) = .reload := by decide

/-! ### Vera's own changes

The phone listens along and finds out where the lines belong (`SubtitleSyncSpec`). A switch among the copies is free. A reload makes
the video stand still for a second or two, which nobody asked for: Vera makes few, and none once the TV refused one. -/

structure Veras where
  /-- Reloads of its own that are left for this subtitle -/
  left : Nat := 3
  /-- The TV refused one, or a switch -/
  refused : Bool := false
  deriving DecidableEq

inductive Finding
  /-- `atOnce`: there's a copy. `sure`: the same was found several times in a row. `works`: the newest load was seen playing. -/
  | found (atOnce sure works : Bool)
  | refused
  /-- The viewer chose another subtitle -/
  | chosen
  deriving DecidableEq

def Veras.step (v : Veras) : Finding → Veras × Option Change
  | .found atOnce sure works =>
    if v.refused || !works then (v, none)
    else if atOnce then (v, some .atOnce)
    else if sure && v.left != 0 then ({ v with left := v.left - 1 }, some .reload)
    else (v, none)
  | .refused => ({ v with refused := true }, none)
  | .chosen => ({}, none)

theorem verasReloadIsSure (v : Veras) (f : Finding) (h : (v.step f).2 = some .reload) :
    f = .found false true true ∧ v.refused = false ∧ (v.step f).1.left + 1 = v.left := by
  rcases f with ⟨a, s, w⟩ | _ | _ <;> simp only [Veras.step] at h ⊢
  · cases a <;> cases s <;> cases w <;> cases hr : v.refused <;> simp_all
    split at h <;> simp_all
    omega
  · simp at h
  · simp at h

def reloads (v : Veras) : List Finding → Nat
  | [] => 0
  | f :: fs => (if (v.step f).2 = some .reload then 1 else 0) + reloads (v.step f).1 fs

/-- However much it finds, for one subtitle the video never stands still for it more than three times. -/
theorem fewReloads (v : Veras) (fs : List Finding) (h : .chosen ∉ fs) : reloads v fs ≤ v.left := by
  induction fs generalizing v with
  | nil => simp [reloads]
  | cons f fs ih =>
    simp only [List.mem_cons, not_or] at h
    have := ih (v.step f).1 h.2
    simp only [reloads]
    split
    · next hr => have := (verasReloadIsSure v f hr).2.2; omega
    · have : (v.step f).1.left ≤ v.left := by
        rcases f with ⟨a, s, w⟩ | _ | _
        · simp only [Veras.step]; (repeat' split) <;> simp
        · simp [Veras.step]
        · exact absurd rfl h.1
      omega

theorem refusedIsTheEnd (v : Veras) (fs : List Finding) (h : .chosen ∉ fs) (hr : v.refused = true) : reloads v fs = 0 := by
  induction fs generalizing v with
  | nil => rfl
  | cons f fs ih =>
    simp only [List.mem_cons, not_or] at h
    have : (v.step f).2 ≠ some .reload ∧ (v.step f).1.refused = true := by
      rcases f with ⟨a, s, w⟩ | _ | _
      · simp [Veras.step, hr]
      · simp [Veras.step]
      · exact absurd rfl h.1
    simp [reloads, this.1, ih _ h.2 this.2]

/-- What's wanted of the subtitles: which, where Vera found its lines to belong, and what the viewer added -/
structure Wanted where
  subtitle : Option Nat := none
  fit : Option Nat := none
  own : Int := 0
  deriving DecidableEq

/-- The TV refused the reload for `sent` and goes back to `back`. `now`: what is wanted by then. What the viewer did while the TV
    was at it stays theirs, and comes after it. Only the timing that was refused isn't asked for again. -/
def afterRefusal (now sent back : Wanted) : Wanted :=
  if now = sent then back
  else if now.subtitle = sent.subtitle ∧ now.fit = sent.fit then
    { now with fit := if back.subtitle = now.subtitle then back.fit else none }
  else now

theorem viewersOwnStays (now sent back : Wanted) (h : now ≠ sent) :
    (afterRefusal now sent back).subtitle = now.subtitle ∧ (afterRefusal now sent back).own = now.own := by
  simp only [afterRefusal, h, ↓reduceIte]
  split <;> exact ⟨rfl, rfl⟩

theorem refusedFitIsntAskedAgain (now sent back : Wanted) (hs : now.subtitle = sent.subtitle) (hf : sent.fit ≠ none)
    (hb : back.fit ≠ sent.fit) : (afterRefusal now sent back).fit ≠ sent.fit := by
  simp only [afterRefusal]
  split
  · exact hb
  · split
    · dsimp only
      split
      · exact hb
      · exact fun h => hf h.symm
    · next h => exact fun h' => h ⟨hs, h'⟩

/-! ## Subtitles earlier or later -/

/-- When a line shows, in ms. -/
structure Cue where
  start : Nat
  stop : Nat
  text : String
  deriving DecidableEq

/-- Positive is later, as on the phone (`sameAsThePhone`). A line that would be over before the video starts is left out. -/
def shiftCue (offset : Int) (c : Cue) : Option Cue :=
  if 0 < c.stop + offset then some { c with start := (c.start + offset).toNat, stop := (c.stop + offset).toNat } else none

def shift (offset : Int) (cues : List Cue) : List Cue := cues.filterMap (shiftCue offset)

/-- The subtitle as it came, and how much later the viewer wants it. A nudge only changes the number. -/
structure Subtitle where
  cues : List Cue
  offset : Int := 0

def Subtitle.nudge (s : Subtitle) (by' : Int) : Subtitle := { s with offset := s.offset + by' }
def Subtitle.sent (s : Subtitle) : List Cue := shift s.offset s.cues

theorem shiftByNothing (cues : List Cue) (h : ∀ c ∈ cues, c.start < c.stop) : shift 0 cues = cues := by
  induction cues with
  | nil => rfl
  | cons c rest ih =>
    have hc := h c (by simp)
    have : shiftCue 0 c = some c := by
      have : c.stop ≠ 0 := by omega
      simp [shiftCue, this]
    simp only [shift, List.filterMap_cons, this]
    exact congrArg _ (ih fun d hd => h d (by simp [hd]))

/-- The phone's player tells its subtitles a position `offset` earlier than the video's (DelayedText.kt). On the TV a
    line shows at exactly the same moments, the ones cut off at the start and left out included. -/
theorem sameAsThePhone (offset : Int) (c : Cue) (position : Nat) :
    (∃ d, shiftCue offset c = some d ∧ d.start ≤ position ∧ position < d.stop) ↔
      (c.start : Int) ≤ position - offset ∧ (position : Int) - offset < c.stop := by
  unfold shiftCue
  split
  · simp only [Option.some.injEq, exists_eq_left']; omega
  · simp only [reduceCtorEq, false_and, exists_false, false_iff]; omega

/-- A file made for another speed (`num / den` of the video's) has its lines moved by that first. On the TV a line begins at
    `start / speed + later`, which is the moment the phone's player gets to `start` in the file. -/
theorem sameAsThePhoneAtAnySpeed (num den start position : Nat) (later : Int) :
    (start * den : Int) + later * num ≤ position * num ↔ (start * den : Int) ≤ num * (position - later) := by
  rw [Int.mul_sub, Int.mul_comm (num : Int) position, Int.mul_comm (num : Int) later]
  omega

/-- A line is left out exactly when it would be over at 0 or before. -/
theorem leftOutOnlyWhenOver (offset : Int) (c : Cue) : shiftCue offset c = none ↔ c.stop + offset ≤ 0 := by
  unfold shiftCue; split <;> simp <;> omega

/-- What stays still shows for a while, starts at 0 or where it was asked to, and says the same. -/
theorem whatStaysIsSound (offset : Int) (c d : Cue) (h : c.start < c.stop) (hd : shiftCue offset c = some d) :
    d.start < d.stop ∧ (d.start : Int) = max 0 (c.start + offset) ∧ (d.stop : Int) = c.stop + offset ∧ d.text = c.text := by
  unfold shiftCue at hd
  split at hd <;> simp at hd
  subst hd
  refine ⟨?_, ?_, ?_, rfl⟩ <;> simp only <;> omega

/-- The lines keep their order: by time, and as they were in the file. -/
theorem orderKept (offset : Int) (cues : List Cue) (h : cues.Pairwise (·.start ≤ ·.start)) :
    (shift offset cues).Pairwise (·.start ≤ ·.start) ∧ ((shift offset cues).map (·.text)).Sublist (cues.map (·.text)) := by
  constructor
  · refine List.Pairwise.filterMap _ ?_ h
    intro a a' haa b hb b' hb'
    unfold shiftCue at hb hb'
    split at hb <;> simp at hb
    split at hb' <;> simp at hb'
    subst hb hb'
    simp only
    omega
  · clear h
    induction cues with
    | nil => simp [shift]
    | cons c rest ih =>
      simp only [shift, List.filterMap_cons]
      unfold shiftCue
      split
      · next heq => split at heq <;> simp at heq; exact List.Sublist.cons _ ih
      · next d heq =>
        split at heq <;> simp at heq
        subst heq
        exact List.Sublist.cons_cons _ ih

/-- Two nudges are one nudge by both together, and one there and back brings back every line, also one that was cut off
    or left out on the way. -/
theorem nudgesAddUp (s : Subtitle) (a b : Int) :
    ((s.nudge a).nudge b).sent = (s.nudge (a + b)).sent ∧ ((s.nudge a).nudge (-a)).sent = s.sent := by
  simp [Subtitle.nudge, Subtitle.sent, Int.add_assoc, Int.add_right_neg]

/-- Shifting what was sent before instead would lose lines: 5 s earlier, then 5 s later. -/
example :
    let cues : List Cue := [⟨1000, 3000, "a"⟩, ⟨4000, 6000, "b"⟩, ⟨7000, 9000, "c"⟩]
    shift (-5000) cues = [⟨0, 1000, "b"⟩, ⟨2000, 4000, "c"⟩] ∧
    ((Subtitle.nudge { cues } (-5000)).nudge 5000).sent = cues ∧
    shift 5000 (shift (-5000) cues) = [⟨5000, 6000, "b"⟩, ⟨7000, 9000, "c"⟩] ∧
    shift 250 cues = [⟨1250, 3250, "a"⟩, ⟨4250, 6250, "b"⟩, ⟨7250, 9250, "c"⟩] := by decide

/-! ## Picking the cast up after a restart -/

/-- What was kept of the cast when the app was closed. -/
structure Snapshot where
  viewer : Nat
  playback : Nat
  title : String
  deriving DecidableEq

/-- What is there so far: in any order, and each may never come. -/
structure Ready where
  page : Bool
  viewer : Option Nat         -- once confirmed, past the profile picker
  session : Bool
  playing : Bool              -- something plays already, here or on the TV
  onTv : Option Nat           -- the playback the TV names as its own video's, if it is one of Vera's
  deriving DecidableEq

inductive Pickup
  | wait
  | use (snapshot : Snapshot)
  | disconnectOnly   -- somebody else's cast: nothing about it is shown
  | controlsOnly     -- a video that isn't the one kept: its place isn't saved
  | leave            -- something else plays
  deriving DecidableEq

def pickup (r : Ready) (kept : Option Snapshot) : Pickup :=
  if r.playing then .leave else
  match r.page, r.viewer, r.session with
  | true, some viewer, true =>
    match kept with
    | none => .controlsOnly
    | some s => if s.viewer ≠ viewer then .disconnectOnly else if r.onTv = some s.playback then .use s else .controlsOnly
  | _, _, _ => .wait

/-- The title there is of what was kept. -/
def Pickup.title : Pickup → Option String
  | .use s => some s.title
  | _ => none

/-- What was kept is used exactly when the page, the viewer and the session are all there, nothing else plays, the viewer
    is the one who cast it, and the TV has that very video. -/
theorem usedOnlyWhenAllIsReady (r : Ready) (kept : Option Snapshot) (s : Snapshot) :
    pickup r kept = .use s ↔
      kept = some s ∧ r.page = true ∧ r.session = true ∧ r.playing = false ∧ r.viewer = some s.viewer ∧
      r.onTv = some s.playback := by
  obtain ⟨page, viewer, session, playing, onTv⟩ := r
  cases playing <;> cases page <;> cases viewer <;> cases session <;> cases kept <;> simp [pickup]
  next viewer k =>
    by_cases hv : k.viewer = viewer
    · subst hv
      by_cases ht : onTv = some k.playback
      · simp only [ht, ite_true, Pickup.use.injEq]
        constructor
        · rintro rfl; simp
        · exact And.left
      · simp only [ht, ite_true, ite_false, reduceCtorEq, false_iff]
        rintro ⟨rfl, _, h⟩
        exact ht h
    · simp only [hv, ite_false, reduceCtorEq, false_iff]
      rintro ⟨rfl, h, _⟩
      exact hv h.symm

/-- In every other case the one kept isn't shown, whoever's it is. -/
theorem noTitleOtherwise (r : Ready) (kept : Option Snapshot) (title : String) (h : (pickup r kept).title = some title) :
    ∃ s, kept = some s ∧ s.title = title ∧ r.viewer = some s.viewer ∧ r.page = true ∧ r.session = true ∧ r.playing = false := by
  cases hp : pickup r kept <;> simp [hp, Pickup.title] at h
  next s =>
    obtain ⟨h1, h2, h3, h4, h5, _⟩ := (usedOnlyWhenAllIsReady r kept s).1 hp
    exact ⟨s, h1, h, h5, h2, h3, h4⟩

/-- What the screen calls the video. One that isn't the kept one goes by the title the TV itself gives it, if any. -/
def Pickup.called (p : Pickup) (tvs : Option String) : Option String :=
  match p with
  | .controlsOnly => tvs
  | p => p.title

/-- Somebody else's cast isn't named, whatever the TV says about it. -/
theorem anothersIsntNamed (r : Ready) (s : Snapshot) (viewer : Nat) (hv : r.viewer = some viewer) (h : s.viewer ≠ viewer)
    (tvs : Option String) : (pickup r (some s)).called tvs = none := by
  obtain ⟨page, _, session, playing, onTv⟩ := r
  subst hv
  cases playing <;> cases page <;> cases session <;> simp [pickup, h, Pickup.called, Pickup.title]

/-- Once used it plays, so it isn't used a second time. -/
theorem usedOnce (r : Ready) (kept : Option Snapshot) : pickup { r with playing := true } kept = .leave := by simp [pickup]

/-- All of these can happen: used, waiting for the picker, another viewer, another video on the TV. -/
example :
    let kept : Option Snapshot := some ⟨1, 7, "Sicario"⟩
    (pickup ⟨true, some 1, true, false, some 7⟩ kept).title = some "Sicario" ∧
    pickup ⟨true, none, true, false, some 7⟩ kept = .wait ∧
    pickup ⟨true, some 2, true, false, some 7⟩ kept = .disconnectOnly ∧
    pickup ⟨true, some 1, true, false, none⟩ kept = .controlsOnly := by decide

/-- What a pickup makes of an app that casts nothing yet. Only a cast that is used becomes one again, under its own number
    and at the place the TV is at; the numbers go on above it. -/
def takeUp (s : State) (p : Pickup) (place : Nat) : State :=
  match p with
  | .use k => { s with next := max s.next (k.playback + 1), cast := some { id := k.playback, viewer := k.viewer, place } }
  | _ => s

/-- A cast picked up is an ordinary one from there on: it belongs to the page's viewer, and whatever happens its end is
    reported exactly once, or not yet while it is still there. -/
theorem pickedUpEndsOnce (s : State) (r : Ready) (kept : Option Snapshot) (k : Snapshot) (place : Nat)
    (hv : r.viewer = some s.viewer) (h : pickup r kept = .use k) (events : List Event) :
    Sound (takeUp s (pickup r kept) place) ∧
    (run (takeUp s (pickup r kept) place) events).2.countP (·.reportsEnd k.playback) =
      if (run (takeUp s (pickup r kept) place) events).1.cast.map (·.id) = some k.playback then 0 else 1 := by
  obtain ⟨_, _, _, _, hk, _⟩ := (usedOnlyWhenAllIsReady r kept k).1 h
  have hw : k.viewer = s.viewer := by rw [hv] at hk; exact (Option.some.inj hk).symm
  have sound : Sound (takeUp s (pickup r kept) place) := by
    intro c hc
    simp only [h, takeUp, Option.some.injEq] at hc
    subst hc
    simp only [h, takeUp]
    exact ⟨by omega, hw⟩
  refine ⟨sound, ?_⟩
  obtain ⟨h1, h2⟩ := (soundRun _ events sound).2 k.playback
  have h3 : given (takeUp s (pickup r kept) place).next (run (takeUp s (pickup r kept) place) events).1.next k.playback = 0 := by
    have : ¬(takeUp s (pickup r kept) place).next ≤ k.playback := by simp only [h, takeUp]; omega
    simp [given, this]
  have h4 : (takeUp s (pickup r kept) place).casts k.playback = 1 := by simp [h, takeUp, State.casts]
  rw [h2, h3, h4] at h1
  unfold State.casts at h1
  by_cases hc : (run (takeUp s (pickup r kept) place) events).1.cast.map (·.id) = some k.playback
  · simp only [hc, ite_true] at h1 ⊢; omega
  · simp only [hc, ite_false] at h1 ⊢; omega

/-- A TV whose video has no label of Vera's is never the kept cast, and nothing it does from then on is saved, as long as
    the viewer doesn't play something: the controls work, and no more. -/
theorem unlabelledIsNeverSaved (s : State) (hs : s.cast = none) (r : Ready) (hr : r.onTv = none) (kept : Option Snapshot)
    (place : Nat) (events : List Event) (he : ∀ target place outcome, Event.play target place outcome ∉ events) :
    (pickup r kept).title = none ∧ (run (takeUp s (pickup r kept) place) events).2 = [] := by
  have notUsed : ∀ k, pickup r kept ≠ .use k := by
    intro k h
    have := ((usedOnlyWhenAllIsReady r kept k).1 h).2.2.2.2.2
    rw [hr] at this
    cases this
  have same : takeUp s (pickup r kept) place = s := by
    cases hp : pickup r kept <;> simp only [takeUp]
    next k => exact absurd hp (notUsed k)
  refine ⟨?_, ?_⟩
  · cases hp : pickup r kept <;> simp only [Pickup.title]
    next k => exact absurd hp (notUsed k)
  · rw [same]
    induction events generalizing s with
    | nil => rfl
    | cons e rest ih =>
      have rest' : ∀ target place outcome, Event.play target place outcome ∉ rest :=
        fun t p o h => he t p o (List.mem_cons_of_mem _ h)
      have quiet : (step s e).2 = [] ∧ (step s e).1.cast = none := by
        cases e with
        | play t p o => exact absurd (List.mem_cons_self ..) (he t p o)
        | _ => simp [step, idle, hs]
      have on : takeUp (step s e).1 (pickup r kept) place = (step s e).1 := by
        cases hp : pickup r kept <;> simp only [takeUp]
        next k => exact absurd hp (notUsed k)
      simp only [run, quiet.1, List.nil_append]
      exact ih _ quiet.2 rest' on

/-- Both can happen: the kept cast goes on at 90 s and saves there; another app's video plays, ends, and leaves no trace. -/
example :
    let kept : Option Snapshot := some ⟨1, 7, "Sicario"⟩
    let labelled := takeUp { viewer := 1 } (pickup ⟨true, some 1, true, false, some 7⟩ kept) 90
    let unlabelled := takeUp { viewer := 1 } (pickup ⟨true, some 1, true, false, none⟩ kept) 90
    (run labelled [.over]).2 = [.save 7 1 90, .closed 7] ∧
    (run labelled [.play .tv 0 .started]).2 = [.save 7 1 90, .stopTv, .handedOver 7, .start 8 1] ∧
    (run unlabelled [.progress 95, .suspended, .resumed, .over]).2 = [] := by decide

/-! ## A place no page was there for -/

/-- Vera can be swiped away while the TV plays on: the phone still hears the TV, but there's no page to write the place.
    It's kept on the phone then. `told` is what pages wrote: under which viewer, and which place. -/
structure Alone where
  owner : Nat                      -- whose cast it is
  page : Option Nat := none        -- a page that is ready, with the viewer who was confirmed there
  kept : Option Nat := none
  told : List (Nat × Nat) := []
  deriving DecidableEq

inductive Meanwhile
  | heard (place : Nat)            -- the TV says where it is, or where it ended
  | swiped
  | opened (viewer : Nat)
  deriving DecidableEq

/-- The page writes nothing for a playback of another viewer, and Vera doesn't ask it to. -/
def Alone.on (a : Alone) : Meanwhile → Alone
  | .heard p =>
    if a.page = none then { a with kept := some p }
    else if a.page = some a.owner then { a with kept := none, told := a.told ++ [(a.owner, p)] }
    else a
  | .swiped => { a with page := none }
  | .opened v =>
    match a.kept with
    | some p => if v = a.owner then { a with page := some v, kept := none, told := a.told ++ [(v, p)] } else { a with page := some v }
    | none => { a with page := some v }

/-- Whatever happens, places are only written under the viewer who cast. -/
theorem onlyTheOwnersPlaces (es : List Meanwhile) (a : Alone) (h : ∀ t ∈ a.told, t.1 = a.owner) :
    (es.foldl Alone.on a).owner = a.owner ∧ ∀ t ∈ (es.foldl Alone.on a).told, t.1 = a.owner := by
  induction es generalizing a with
  | nil => exact ⟨rfl, h⟩
  | cons e rest ih =>
    have same : (a.on e).owner = a.owner := by cases e <;> simp only [Alone.on] <;> (repeat' split) <;> rfl
    have next : ∀ t ∈ (a.on e).told, t.1 = (a.on e).owner := by
      rw [same]
      intro t ht
      cases e with
      | heard p =>
        simp only [Alone.on] at ht
        (repeat' split at ht)
        · exact h t ht
        · rcases List.mem_append.1 ht with ht | ht
          · exact h t ht
          · rw [List.mem_singleton.1 ht]
        · exact h t ht
      | swiped => exact h t ht
      | opened v =>
        simp only [Alone.on] at ht
        (repeat' split at ht)
        · next hv =>
          rcases List.mem_append.1 ht with ht | ht
          · exact h t ht
          · rw [List.mem_singleton.1 ht]; exact hv
        · exact h t ht
        · exact h t ht
    have := ih _ next
    rw [same] at this
    exact this

/-- The last place heard while no page was there is told once, as soon as the viewer who cast is back, and not again. -/
theorem keptIsToldOnce (a : Alone) (p : Nat) (h : a.page = none) (others : List Nat) (ho : ∀ v ∈ others, v ≠ a.owner) :
    let back := ((others.flatMap fun v => [.opened v, .swiped]).foldl Alone.on (a.on (.heard p))).on (.opened a.owner)
    back.told = a.told ++ [(a.owner, p)] ∧ back.kept = none ∧
    ((back.on .swiped).on (.opened a.owner)).told = back.told := by
  have wait : ∀ (vs : List Nat) (b : Alone), (∀ v ∈ vs, v ≠ b.owner) → b.page = none → b.kept = some p →
      (vs.flatMap fun v => [.opened v, .swiped]).foldl Alone.on b = b := by
    intro vs
    induction vs with
    | nil => intros; rfl
    | cons v rest ih =>
      intro b hv hp hk
      have hne : v ≠ b.owner := hv v List.mem_cons_self
      have stays : (b.on (.opened v)).on .swiped = b := by
        obtain ⟨o, g, k, t⟩ := b
        simp only at hp hk hne
        simp [Alone.on, hp, hk, hne]
      simp only [List.flatMap_cons, List.cons_append, List.nil_append, List.foldl_cons, stays]
      exact ih b (fun x hx => hv x (List.mem_cons_of_mem _ hx)) hp hk
  have kept : a.on (.heard p) = { a with kept := some p } := by simp [Alone.on, h]
  rw [kept, wait others _ (by simpa using ho) (by simpa using h) rfl]
  simp [Alone.on]

/-- It can happen: two places heard alone, another viewer looks in, the owner is back, and the cast goes on. -/
example :
    ([Meanwhile.heard 60, .heard 65, .opened 2, .swiped, .opened 1, .heard 70].foldl Alone.on { owner := 1 }).told = [(1, 65), (1, 70)] := by
  decide

/-- What a playback on its way still waits for before it's sent: its subtitles, and the connection when it dropped. The viewer
    chooses the subtitles; for a video nobody is asked about it's the one they'd want, from an addon that is slow, and `chose` is
    that one's coming or the end of 4 s. [ready] is what there is to send, once the file was looked into. -/
structure Gate where
  subtitles : Bool
  connection : Bool := false
  ready : Bool := false
  sent : Nat := 0
  deriving DecidableEq

inductive Knock | ready | chose | dropped | back
  deriving DecidableEq

def Gate.try (g : Gate) : Gate :=
  if g.ready && !g.subtitles && !g.connection then { g with ready := false, sent := g.sent + 1 } else g

def knock (g : Gate) : Knock → Gate
  | .ready => Gate.try { g with ready := true }
  | .chose => Gate.try { g with subtitles := false }
  | .dropped => { g with connection := true }
  | .back => Gate.try { g with connection := false }

/-- Nothing is sent before the viewer chose, or while the TV is gone. -/
theorem sentOnlyWithNothingToWaitFor (g : Gate) (k : Knock) (h : (knock g k).sent ≠ g.sent) :
    (knock g k).subtitles = false ∧ (knock g k).connection = false := by
  obtain ⟨a, b, c, n⟩ := g
  cases k <;> cases a <;> cases b <;> cases c <;> simp_all [knock, Gate.try]

/-- The screen that asked for the subtitles goes away: nobody can choose them any more. Once chosen, that screen isn't needed. -/
def Gate.calledOffWithItsScreen (g : Gate) : Bool := g.subtitles

theorem startedOutlivesItsScreen (g : Gate) (later : List Knock) :
    (later.foldl knock (knock g .chose)).calledOffWithItsScreen = false := by
  have stays : ∀ (later : List Knock) (g : Gate), g.subtitles = false → (later.foldl knock g).subtitles = false := by
    intro later
    induction later with
    | nil => intro g h; exact h
    | cons k rest ih =>
      intro g h
      refine ih _ ?_
      cases k <;> simp only [knock, Gate.try] <;> (repeat' split) <;> simp_all
  refine stays later _ ?_
  simp only [knock, Gate.try]
  split <;> rfl

/-- What is ready once is sent once, whichever of the three comes last. -/
example :
    ([Knock.ready, .dropped, .chose, .back, .chose, .back].foldl knock { subtitles := true }).sent = 1 ∧
    ([Knock.chose, .dropped, .back, .ready, .back].foldl knock { subtitles := true }).sent = 1 ∧
    ([Knock.dropped, .chose, .ready].foldl knock { subtitles := true }).sent = 0 ∧
    ([Knock.ready].foldl knock { subtitles := false }).sent = 1 := by decide

/-! ## Which quality goes to the TV

Play with a TV connected first asks for a quality. Vera picks the stream in it, unless "Choose the stream myself" is ticked: then a
tap opens the list, in that quality. Each Play asks unticked. Streams still come in meanwhile. A tap that Vera answers waits until
Vera is sure of its best stream there: every addon answered, 4 s after Play, or nothing still to come can beat it (Vera's own
pick alone, `quickStart` in PickerSpec). With none in that quality by 15 s the question is
back, and that quality's row says so. -/

/-- `own`: "Choose the stream myself" is ticked. It never is while Vera looks for a stream. -/
inductive Chooser | off | asking (own : Bool) | picked (quality : Nat)
  deriving DecidableEq

/-- What is known of the streams, for the Play that asks. `late`: 4 s are over; `tooLong`: 15 s are; `all`: every addon answered;
    `best`: the best one for the TV in each quality, of those there are (`castQualityPick` in PickerSpec); `sure`: nothing still
    to come can beat it. An early `sure` in one quality says nothing about another. -/
structure Streams where
  late : Bool
  tooLong : Bool
  all : Bool
  best : Nat → Option Nat
  sure : Nat → Bool

/-- A list belongs to a video and to a way to start it (from 0:00 or where it was left). Another Play's says nothing. -/
def Streams.of (asked list : Nat × Bool) (s : Streams) : Streams :=
  if list = asked then s else { s with all := false, best := fun _ => none }

inductive Choosing
  | pick (quality : Nat) (s : Streams)  -- the tap, with what is known by then
  | own (on : Bool)                     -- the tick, set or taken away
  | away                                -- Back, a tap beside it, the TV disconnected, or something else plays
  | know (s : Streams)

inductive Chosen | cast (stream : Nat) | list (quality : Nat)
  deriving DecidableEq

/-- Play with a TV connected -/
def Chooser.ask : Chooser := .asking false

/-- After a tap: that quality's best stream once Vera is sure of it; the question again when there is none. -/
def Chooser.look (q : Nat) (s : Streams) : Chooser × List Chosen :=
  match s.best q with
  | some n => if s.late || s.all || s.sure q then (.off, [.cast n]) else (.picked q, [])
  | none => if s.tooLong || s.all then (.asking false, []) else (.picked q, [])

/-- Another quality can be tapped while the first one is waited for. The tick calls that wait off. -/
def Chooser.on : Chooser → Choosing → Chooser × List Chosen
  | .off, _ => (.off, [])
  | .asking true, .pick q _ => (.off, [.list q])
  | _, .pick q s => Chooser.look q s
  | _, .own on => (.asking on, [])
  | _, .away => (.off, [])
  | .picked q, .know s => Chooser.look q s
  | .asking own, .know _ => (.asking own, [])

def Chooser.run (c : Chooser) : List Choosing → Chooser × List Chosen
  | [] => (c, [])
  | e :: rest => ((c.on e).1.run rest |>.1, (c.on e).2 ++ ((c.on e).1.run rest).2)

theorem Chooser.lookEnds (q : Nat) (s : Streams) (h : (Chooser.look q s).2 ≠ []) : (Chooser.look q s).1 = .off := by
  unfold Chooser.look at *
  split at h <;> split at h <;> simp_all

theorem Chooser.lookSaysOneThing (q : Nat) (s : Streams) : (Chooser.look q s).2.length ≤ 1 := by
  unfold Chooser.look
  split <;> split <;> simp

theorem Chooser.overStaysOver (events : List Choosing) : Chooser.off.run events = (.off, []) := by
  induction events with
  | nil => rfl
  | cons e rest ih => simp [Chooser.run, Chooser.on, ih]

/-- Whatever ends it ends it for good: answers that come later start nothing. -/
theorem Chooser.anythingDoneEndsIt (c : Chooser) (e : Choosing) (h : (c.on e).2 ≠ []) : (c.on e).1 = .off := by
  rcases c with _ | (_ | _) | _ <;> cases e <;> first | exact Chooser.lookEnds _ _ h | simp_all [Chooser.on]

/-- One Play sends one video at most, or opens the list, never both. -/
theorem Chooser.oneAnswerAtMost (events : List Choosing) : ∀ c : Chooser, (c.run events).2.length ≤ 1 := by
  induction events with
  | nil => intro c; simp [Chooser.run]
  | cons e rest ih =>
    intro c
    by_cases h : (c.on e).2 = []
    · simpa [Chooser.run, h] using ih (c.on e).1
    · have one : (c.on e).2.length ≤ 1 := by
        rcases c with _ | (_ | _) | _ <;> cases e <;> first | exact Chooser.lookSaysOneThing _ _ | simp [Chooser.on]
      simp [Chooser.run, Chooser.anythingDoneEndsIt c e h, Chooser.overStaysOver, one]

/-- Nothing is sent before the viewer tapped a quality, however sure Vera is. -/
theorem Chooser.nothingBeforeATap (own : Bool) (known : List Streams) :
    (Chooser.asking own).run (known.map .know) = (.asking own, []) := by
  induction known with
  | nil => rfl
  | cons s rest ih => simp [Chooser.run, Chooser.on, ih]

theorem Chooser.looksAtTheQuality (q : Nat) (s : Streams) (n : Nat) (h : .cast n ∈ (Chooser.look q s).2) :
    s.best q = some n ∧ (s.late || s.all || s.sure q) = true := by
  unfold Chooser.look at h
  split at h <;> split at h <;> simp_all

/-- What is sent is the best stream in the quality that was tapped, of those there are at that moment, and only when it's sure. -/
theorem Chooser.sendsTheQuality (c : Chooser) (e : Choosing) (n : Nat) (h : .cast n ∈ (c.on e).2) :
    ∃ q s, (e = .pick q s ∨ (c = .picked q ∧ e = .know s)) ∧ s.best q = some n ∧ (s.late || s.all || s.sure q) = true := by
  rcases c with _ | (_ | _) | _ <;> cases e <;> first
    | exact ⟨_, _, .inl rfl, Chooser.looksAtTheQuality _ _ n h⟩
    | exact ⟨_, _, .inr ⟨rfl, rfl⟩, Chooser.looksAtTheQuality _ _ n h⟩
    | simp_all [Chooser.on]

theorem Chooser.lookNeverLists (q q' : Nat) (s : Streams) : .list q' ∉ (Chooser.look q s).2 := by
  unfold Chooser.look
  split <;> split <;> simp

/-- The list opens only for who ticked it, and in the quality that was tapped. -/
theorem Chooser.listsTheQuality (c : Chooser) (e : Choosing) (q : Nat) (h : .list q ∈ (c.on e).2) :
    c = .asking true ∧ ∃ s, e = .pick q s := by
  rcases c with _ | (_ | _) | _ <;> cases e <;> first
    | exact absurd h (Chooser.lookNeverLists _ _ _)
    | simp_all [Chooser.on]

/-- Ticked, Vera sends nothing by itself, and a tap waits for nothing. -/
theorem Chooser.tickedNeverSends (e : Choosing) (n : Nat) : .cast n ∉ ((Chooser.asking true).on e).2 := by
  cases e <;> simp [Chooser.on]

theorem Chooser.tickedOpensAtOnce (q : Nat) (s : Streams) : (Chooser.asking true).on (.pick q s) = (.off, [.list q]) := rfl

/-- The tick while Vera looks for a stream calls that off: nothing is sent, and the question is back with it set. -/
theorem Chooser.tickCallsOff (q : Nat) : (Chooser.picked q).on (.own true) = (.asking true, []) := rfl

/-- Another episode's streams, or those of a Play that starts elsewhere, are never sent. -/
theorem Chooser.neverAnotherPlays (asked list : Nat × Bool) (h : list ≠ asked) (q : Nat) (s : Streams) (n : Nat) :
    .cast n ∉ (Chooser.look q (s.of asked list)).2 := by
  intro hc
  have := (Chooser.looksAtTheQuality _ _ n hc).1
  simp [Streams.of, h] at this

/-- It never waits for ever: with every answer in, or after 15 s, a tap has sent its video or the question is back. The tap
    itself counts: with all of that known by then nothing more has to come. (15 s are over later than 4 s.) -/
theorem Chooser.neverWaitsForEver (q q' : Nat) (s : Streams) (h : s.all = true ∨ (s.tooLong = true ∧ s.late = true)) :
    (Chooser.ask.on (.pick q s)).1 ≠ .picked q' ∧ ((Chooser.picked q).on (.know s)).1 ≠ .picked q' := by
  simp only [Chooser.ask, Chooser.on, Chooser.look]
  split <;> split <;> simp_all

/-- While addons still answer, being sure of one quality neither sends another one nor takes its row away. -/
theorem Chooser.sureOfOneOnly (q : Nat) (s : Streams) (hs : s.sure q = false) (hl : s.late = false) (ht : s.tooLong = false)
    (ha : s.all = false) : Chooser.look q s = (.picked q, []) := by
  unfold Chooser.look
  split <;> simp_all

/-- An empty quality never closes the question, nor starts another one in its place. -/
theorem Chooser.emptyQualityAsksAgain (q : Nat) (s : Streams) (hn : s.best q = none) (h : s.all = true) :
    (Chooser.picked q).on (.know s) = (.asking false, []) := by
  simp [Chooser.on, Chooser.look, hn, h]

/-- 4K (2160) is stream 1, 1080p is stream 2 -/
private def two : Nat → Option Nat := fun q => if q = 2160 then some 1 else if q = 1080 then some 2 else none
private def never : Nat → Bool := fun _ => false

example :
    (Chooser.ask.run [.know ⟨false, false, false, two, never⟩, .pick 1080 ⟨false, false, false, two, never⟩, .know ⟨true, false, false, two, never⟩, .own true]).2 = [.cast 2] ∧
    (Chooser.ask.run [.pick 2160 ⟨false, false, false, two, never⟩, .pick 1080 ⟨false, false, true, two, never⟩]).2 = [.cast 2] ∧
    (Chooser.ask.run [.pick 720 ⟨true, false, false, two, never⟩, .know ⟨true, true, false, two, never⟩]) = (.asking false, []) ∧
    (Chooser.ask.run [.pick 2160 ⟨false, false, false, two, never⟩, .own true, .know ⟨true, true, true, two, never⟩, .pick 1080 ⟨true, true, true, two, never⟩]).2 = [.list 1080] ∧
    (Chooser.ask.run [.own true, .own false, .pick 1080 ⟨false, false, true, two, never⟩]).2 = [.cast 2] ∧
    (Chooser.ask.run [.pick 2160 ⟨false, false, false, fun _ => none, never⟩, .away, .know ⟨true, true, true, two, never⟩]).2 = [] := by decide

end CastSession
