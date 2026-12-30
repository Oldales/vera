/- One load sent to a Cast device (CastLoad.kt). With a subtitle attached, the device refuses a video whose host sends
   no CORS headers, so a load that never played is sent once more without subtitles. A video whose sound the phone
   converts (CastRelaySpec) is sent once more straight from its own link when that fails, from where it got to: the phone
   can lose the Wi-Fi half-way. The other way round, one sent from its own link that dies before its first picture is
   looked into and sent through the phone once: some TVs do that with AAC of more than two channels, and the file's name
   seldom says so. What the device still says about the load before this one must not end this one.
   A reload sends the video that plays now once more, at the same place, with other subtitles. When it fails, the cast
   goes back to the last load that worked, once: subtitles that can't be shown never cost the viewer the video. -/
namespace CastLoad

inductive Event
  | accepted            -- the device's answer to this load
  | refused             -- also a load that could not be sent
  | calledOff           -- stopped before it started
  | active (playing : Bool)  -- a status naming this load's video. `playing`: its place has moved on 1 s (`Moving`). The TV's word
                            -- PLAYING alone isn't that: it can come seconds before the first picture, or just before an error
  | error               -- idle statuses
  | finished
  | canceled
  | interrupted
  | unasked             -- the device had time to ask the phone for the converted video, and didn't
  | takenOver           -- the device plays another app's video
  | unanswered          -- 25 s without the device's answer
  | lost                -- the connection was gone, and the device is back without this load, which it hadn't answered
  deriving DecidableEq

inductive Step | none | direct | throughPhone | withoutSubtitles | goBack | sameAgain | ended | stopped | failed
  deriving DecidableEq

/-- What is known of the video's own link. -/
inductive Own
  | untried  -- it was sent without looking into the file, or the file looked plain: the phone can still try it
  | known    -- the phone looked: it converts it already, or can't, or it's nothing it could look into
  | failed   -- it died before its first picture, which is why the phone converts it now
  deriving DecidableEq

/-- How a load that worked was sent: what a failed reload goes back to. -/
structure Working where
  subtitles : Bool
  converted : Bool
  own : Own := .known
  deriving DecidableEq

structure Load where
  subtitles : Bool               -- a subtitle is on: one the phone serves along with its own video can be listed while it's off
  converted : Bool := false
  own : Own := .known
  answered : Bool := false
  begun : Bool := false
  played : Bool := false
  over : Bool := false
  back : Option Working := none  -- only a reload not yet seen playing has one: the last load that worked
  lost : Bool := false           -- one was lost with the connection already since the viewer last asked for something
  deriving DecidableEq

/-- `heard`: the device said so, rather than nothing at all for 25 s. -/
def fail (l : Load) (heard : Bool := true) : Load × Step :=
  ({ l with over := true },
    if l.back.isSome then .goBack else
    if l.converted ∧ l.own ≠ .failed then .direct else if l.played then .failed else
    if ¬l.converted ∧ l.own = .untried ∧ heard then .throughPhone else
    if l.subtitles then .withoutSubtitles else .failed)

def step (l : Load) (e : Event) : Load × Step :=
  if l.over then (l, .none) else
  match e with
  | .accepted => ({ l with answered := true, begun := true }, .none)
  | .refused => fail l
  | .calledOff => ({ l with over := true }, .stopped)
  | .active playing =>
    ({ l with
        begun := true, played := l.played || (l.answered && playing),
        back := if l.answered && playing then none else l.back }, .none)
  | .error => if l.begun then fail l else (l, .none)
  | .finished => if l.begun then ({ l with over := true }, .ended) else (l, .none)
  | .canceled => if l.begun then ({ l with over := true }, .stopped) else (l, .none)
  | .interrupted => if l.answered then ({ l with over := true }, .stopped) else (l, .none)
  | .unasked => if l.converted && (l.back.isSome || !l.played) then fail l else (l, .none)
  | .takenOver => if l.answered || l.back.isSome then ({ l with over := true }, .stopped) else (l, .none)
  | .unanswered => if l.begun then (l, .none) else fail l false
  | .lost => if l.answered then (l, .none) else if l.lost then fail l false else ({ l with over := true }, .sameAgain)

/-- The load sent after this one, if any. -/
def again (l : Load) : Step → Option Load
  | .direct => some { subtitles := l.subtitles, lost := l.lost }
  | .throughPhone => some { subtitles := l.subtitles, converted := true, own := .failed, lost := l.lost }
  -- (a link that died with a subtitle can have died of it)
  | .withoutSubtitles => some { subtitles := false, own := if l.own = .failed then .known else l.own, lost := l.lost }
  | .goBack => l.back.map fun w =>
    { subtitles := w.subtitles, converted := w.converted, own := w.own, played := true, lost := l.lost }
  | .sameAgain => some { l with answered := false, begun := false, over := false, lost := true }
  | _ => none

/-- The phone looked into the file and can't serve it, or not change its sound: what is done instead of `throughPhone`. -/
def otherwise (l : Load) : Load × Step := fail { l with own := .known }

/-- The other way to send the video, from its own link or through the phone, if that wasn't tried. -/
def otherWay : Bool → Own → Bool
  | true, .failed => false
  | true, _ => true
  | false, .untried => true
  | false, _ => false

/-- How many more times a cast can still be sent. A reload can go back, or play and then fail like any other load. -/
def triesLeft (l : Load) : Nat :=
  (!l.lost).toNat + match l.back with
  | none => (otherWay l.converted l.own).toNat + l.subtitles.toNat
  | some w => max (1 + (otherWay w.converted w.own).toNat + w.subtitles.toNat) ((otherWay l.converted l.own).toNat + l.subtitles.toNat)

/-- A cast is only ever sent again because it failed, or, once, because it got lost with the connection. -/
theorem againOnlyAfterAFailure (l : Load) (e : Event) (l' : Load) (h : again l (step l e).2 = some l') :
    (∃ heard, (step l e).2 = (fail l heard).2) ∨ (step l e).2 = .sameAgain ∧ l.lost = false := by
  revert h
  unfold step
  split
  · simp [again]
  · cases e with
    | lost =>
      simp only
      split
      · simp [again]
      · split
        · exact fun _ => .inl ⟨_, rfl⟩
        · next h => exact fun _ => .inr ⟨rfl, by simpa using h⟩
    | _ => simp only <;> (try split) <;> first | exact fun _ => .inl ⟨_, rfl⟩ | simp [again]

/-- Each new try has fewer left, so a cast always comes to an end (`boundedForEachAction` counts the loads). -/
theorem triesRunOut (l : Load) (e : Event) (l' : Load) (h : again l (step l e).2 = some l') : triesLeft l' < triesLeft l := by
  rcases againOnlyAfterAFailure l e l' h with ⟨heard, hf⟩ | ⟨hf, hl⟩
  case inr => rw [hf] at h; simp only [again, Option.some.injEq] at h; subst h; simp [triesLeft, hl]
  rw [hf] at h
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  cases k with
  | some v => simp [fail, again] at h; subst h; simp [triesLeft]; omega
  | none =>
    cases s <;> cases c <;> cases w <;> cases p <;> cases heard <;> simp [fail, again] at h <;> subst h <;>
      simp [triesLeft, otherWay] <;> omega

/-- So does what is done instead when the phone can't: nothing sends the video through it then. -/
theorem otherwiseIsNoNewTry (l l' : Load) (ho : l.own = .untried) (hc : l.converted = false) (hb : l.back = none)
    (h : again (otherwise l).1 (otherwise l).2 = some l') : (otherwise l).2 ≠ .throughPhone ∧ triesLeft l' < triesLeft l := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at ho hc hb
  subst ho hc hb
  cases s <;> cases p <;> simp [otherwise, fail, again] at h ⊢ <;> subst h <;> simp [triesLeft, otherWay]

/-- The phone is tried once, only for a video that never played and that it doesn't convert already, and only when the
    device said that it failed. -/
theorem throughPhoneOnlyWhenItNeverPlayed (l : Load) (e : Event) (h : (step l e).2 = .throughPhone) :
    l.converted = false ∧ l.own = .untried ∧ l.played = false ∧ l.back = none ∧ (e = .error ∨ e = .refused) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  revert h
  cases k <;> cases c <;> cases w <;> cases b <;> cases p <;> cases o <;> cases s <;> cases e <;> simp [step, fail] <;>
    cases a <;> cases z <;> simp

/-- Before the subtitles are given up, and before the video is: a file whose name says nothing about its sound. -/
theorem thePhoneBeforeGivingUp (l : Load) (hc : l.converted = false) (hw : l.own = .untried) (hp : l.played = false)
    (hb : l.back = none) (ho : l.over = false) :
    (step l .refused).2 = .throughPhone ∧ (l.begun = true → (step l .error).2 = .throughPhone) ∧
    (again l .throughPhone).map (·.subtitles) = some l.subtitles := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at hc hw hp hb ho
  subst hc hw hp hb ho
  refine ⟨?_, ?_, ?_⟩ <;> simp +contextual [step, fail, again]

/-- And never back and forth: once its own link has died, a video the phone sends doesn't go from that link again, but for
    one last time without the subtitle. -/
theorem neverBackToALinkThatDied (l : Load) (e : Event) (h : l.own = .failed) (hb : l.back = none) :
    (step l e).2 ∉ [Step.direct, .throughPhone] ∧
    ∀ l', (step l e).2 ≠ .sameAgain → again l (step l e).2 = some l' → l.subtitles = true ∧ l'.subtitles = false ∧ l'.converted = false := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h hb
  subst h hb
  cases s <;> cases c <;> cases a <;> cases b <;> cases p <;> cases o <;> cases e <;>
    simp [step, fail, again] <;> cases z <;> simp <;> intro l' h <;> subst h <;> simp

/-- It can happen: AAC with six channels and a subtitle. Its own link dies, the phone sends it with the subtitle, and it
    plays. Or the phone can't, and it's tried without the subtitle. Or the phone's fails too. -/
example :
    let first : Load := (step { subtitles := true, own := .untried } .accepted).1
    let phone : Load := { subtitles := true, converted := true, own := .failed }
    (step first .error).2 = .throughPhone ∧ again first .throughPhone = some phone ∧
    (step (step (step phone .accepted).1 (.active true)).1 .error).2 = .failed ∧
    (otherwise first).2 = .withoutSubtitles ∧
    (step phone .refused).2 = .withoutSubtitles ∧ again phone .withoutSubtitles = some { subtitles := false } := by decide

/-- A video that played from its own link isn't tried again. (A reload not seen playing yet goes back: `goesBackOnce`.) -/
theorem noRetryOncePlayed (l : Load) (e : Event) (h : l.played = true) (hc : l.converted = false) (hb : l.back = none)
    (he : e ≠ .lost) :
    again l (step l e).2 = none := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h hc hb
  subst h hc hb
  cases s <;> cases a <;> cases b <;> cases o <;> cases e <;> simp_all [step, fail, again]

/-- One through the phone that fails, before it played or half-way, still has its own link to go on from. -/
theorem convertedNeverJustFails (l : Load) (e : Event) (h : l.converted = true) (hw : l.own ≠ .failed) :
    (step l e).2 ≠ .failed := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h
  subst h
  cases w <;> simp at hw <;> cases k <;> cases a <;> cases b <;> cases p <;> cases o <;> cases z <;> cases e <;> simp [step, fail]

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
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h
  subst h
  cases k <;> cases c <;> cases b <;> cases p <;> cases o <;> cases z <;> cases e <;> simp_all [step, fail]

/-- A refusal is always heard: first converted, then with subtitles, then without. -/
theorem refusalHeard : (step { subtitles := true, converted := true } .refused).2 = .direct ∧
    (step { subtitles := true } .refused).2 = .withoutSubtitles ∧
    (step { subtitles := false } .refused).2 = .failed := by decide

/-- A device that can't reach the phone still gets the video, and one playing already is left alone. -/
theorem unaskedGoesDirect (l : Load) (h : l.over = false) (hb : l.back = none) (hw : l.own ≠ .failed) :
    (step l .unasked).2 = if l.converted && !l.played then .direct else .none := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h hb
  subst h hb
  cases w <;> simp at hw <;> cases s <;> cases c <;> cases p <;> simp [step, fail]

/-- Anything but `none` ends the load, and an ended load says nothing more. -/
theorem endsOnce (l : Load) (e : Event) (h : (step l e).2 ≠ .none) (next : Event) :
    (step (step l e).1 next).2 = .none := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  revert h
  cases k <;> cases c <;> cases a <;> cases b <;> cases p <;> cases o <;> cases z <;> cases e <;> simp [step, fail]

/-! ## Reloads: the same playback, with other subtitles -/

/-- What to go back to if the next reload fails: a load seen playing, or, while a reload hasn't been seen playing, the one
    it was itself to go back to. -/
def working (l : Load) : Option Working :=
  if l.over then none else
  match l.back with
  | some w => some w
  | none => if l.played then some { subtitles := l.subtitles, converted := l.converted, own := l.own } else none

/-- The reload that sends `w`. Before the first picture there is nothing to go back to: the choice waits for it. -/
def reload (l : Load) (w : Working) : Option Load :=
  (working l).map fun b => { subtitles := w.subtitles, converted := w.converted, own := w.own, played := true, back := some b }

/-- There is a reload exactly when some load of this playback was seen playing. -/
theorem reloadNeedsAWorkingLoad (l : Load) (w : Working) :
    (reload l w).isSome = (!l.over && (l.back.isSome || l.played)) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  cases k <;> cases p <;> cases o <;> simp [reload, working]

/-- However a reload fails (refused, an error, a device that never asks the phone for it), it goes back to the load that
    worked: not to the first load's other tries, and not to an error. -/
theorem reloadFailsBack (l : Load) (h : l.back.isSome = true) (ho : l.over = false) :
    (step l .refused).2 = .goBack ∧ (l.begun = true → (step l .error).2 = .goBack) ∧
    (l.converted = true → (step l .unasked).2 = .goBack) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h ho
  subst ho
  refine ⟨?_, ?_, ?_⟩ <;> intros <;> simp_all [step, fail]

/-- A reload never ends the cast by itself: that takes the video's end, someone stopping it, or another app. -/
theorem reloadNeverEndsTheCast (l : Load) (e : Event) (h : l.back.isSome = true) :
    (step l e).2 ∉ [Step.failed, .direct, .throughPhone, .withoutSubtitles] ∧
    ((step l e).2 ∈ [Step.ended, .stopped] → e ∈ [Event.finished, .canceled, .interrupted, .calledOff, .takenOver]) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  cases k <;> cases o <;> cases c <;> cases a <;> cases b <;> cases z <;> cases e <;> simp_all [step, fail]

/-- It goes back once: the load gone back to is sent as it was when it worked, and isn't a reload. -/
theorem goesBackOnce (l r : Load) (w b : Working) (e : Event) (hw : working l = some b) (hr : reload l w = some r)
    (h : (step r e).2 = .goBack) :
    again r (step r e).2 = some { subtitles := b.subtitles, converted := b.converted, own := b.own, played := true, lost := r.lost } := by
  simp only [reload, hw, Option.map_some, Option.some.injEq] at hr
  subst hr
  rw [h]; rfl

/-- What a failed reload went back to has shown its picture before, so it isn't tried without subtitles either. -/
theorem goneBackKeepsItsSubtitles (s c : Bool) (w : Own) (e : Event) :
    (step { subtitles := s, converted := c, own := w, played := true } e).2 ∉ [Step.withoutSubtitles, .throughPhone, .goBack] := by
  cases c <;> cases w <;> cases e <;> simp [step, fail]

/-- Once seen playing, a reload is the load that works, and the next reload goes back to it. -/
theorem playingMakesItTheWorkingLoad (l : Load) (ho : l.over = false) (ha : l.answered = true) :
    (step l (.active true)).1.back = none ∧
    working (step l (.active true)).1 = some { subtitles := l.subtitles, converted := l.converted, own := l.own } := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at ho ha
  subst ho ha
  simp [step, working]

/-- Two quick changes: the second goes back to what worked, not to the first, which was never seen playing. -/
theorem quickChangesGoBackToWhatWorked (l r : Load) (w w' : Working) (hr : reload l w = some r) :
    (reload r w').map (·.back) = some (working l) := by
  cases hw : working l <;> simp [reload, hw] at hr
  subst hr
  simp [reload, working]

/-- It can happen: a video playing with nothing attached, a reload with subtitles the device refuses, then back. -/
example :
    let playing := (step (step { subtitles := false } .accepted).1 (.active true)).1
    ∃ r, reload playing ⟨true, false, .known⟩ = some r ∧ (step r .refused).2 = .goBack ∧
      again r .goBack = some { subtitles := false, played := true } := ⟨_, rfl, by decide, by decide⟩

/-- A subtitle the device has is switched on or off without a load (`CastSession.reloadOnlyForWhatIsntThere`). -/
def switched (l : Load) (on : Bool) : Load := { l with subtitles := on }

/-- What is sent after that goes by what's on by then: from its own link with the subtitle switched on meanwhile, and
    without one more try for a subtitle that was switched off. -/
theorem retryKnowsTheSwitch (l : Load) (on : Bool) (ho : l.over = false) (hc : l.converted = true) (hb : l.back = none)
    (hw : l.own ≠ .failed) :
    ((step (switched l on) .refused).2 = .direct ∧
      (again (switched l on) .direct).map (fun d => (step d .refused).2) = some (if on then .withoutSubtitles else .failed)) ∧
    (l.played = true → working (switched l on) = some { subtitles := on, converted := true, own := l.own }) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at ho hc hb
  subst ho hc hb
  cases w <;> simp at hw <;> cases on <;> cases p <;> simp [switched, step, fail, again, working]

/-! ## How often a cast is sent -/

/-- What comes in while a cast lasts: the device's words about the newest load, or the viewer changing subtitles. -/
inductive Input
  | event (e : Event)
  | change (w : Working)
  | switch (on : Bool)

/-- How many loads are sent after `l`. -/
def sends (l : Load) : List Input → Nat
  | [] => 0
  | .event e :: rest =>
    match again l (step l e).2 with
    | some next => 1 + sends next rest
    | none => sends (step l e).1 rest
  | .change w :: rest =>
    match reload l w with
    | some next => 1 + sends next rest
    | none => sends l rest
  | .switch on :: rest => sends (switched l on) rest

def changes : List Input → Nat
  | [] => 0
  | .event _ :: rest => changes rest
  | .change _ :: rest => changes rest + 1
  | .switch _ :: rest => changes rest + 1

/-- Nothing the device says gives a load more tries. -/
theorem noNewTries (l : Load) (e : Event) : triesLeft (step l e).1 ≤ triesLeft l := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  cases k <;> cases o <;> cases e <;> simp only [step, fail] <;> (repeat' split) <;> simp_all [triesLeft] <;> omega

theorem triesAtMostFour (l : Load) : triesLeft l ≤ 4 := by
  have one : ∀ b : Bool, b.toNat ≤ 1 := by decide
  have h1 := one l.subtitles
  have h2 := one (otherWay l.converted l.own)
  have h5 := one (!l.lost)
  unfold triesLeft
  split
  · omega
  · next v _ => have h3 := one v.subtitles; have h4 := one (otherWay v.converted v.own); omega

theorem sentAtMost (l : Load) (inputs : List Input) : sends l inputs ≤ triesLeft l + 5 * changes inputs := by
  induction inputs generalizing l with
  | nil => simp [sends]
  | cons i rest ih =>
    cases i with
    | event e =>
      simp only [sends, changes]
      split
      · next next h => have := triesRunOut l e next h; have := ih next; omega
      · have := noNewTries l e; have := ih (step l e).1; omega
    | change w =>
      simp only [sends, changes]
      split
      · next next _ => have := triesAtMostFour next; have := ih next; omega
      · have := ih l; omega
    | switch on =>
      simp only [sends, changes]
      have := triesAtMostFour (switched l on); have := ih (switched l on); omega

/-- Play sends a video three times at most, and each change of subtitles four times at most, whatever the device says: and
    once more each when the connection took a load with it. -/
theorem boundedForEachAction (s c : Bool) (w : Own) (inputs : List Input) :
    1 + sends { subtitles := s, converted := c, own := w } inputs ≤ 4 + 5 * changes inputs := by
  have := sentAtMost { subtitles := s, converted := c, own := w } inputs
  have : triesLeft { subtitles := s, converted := c, own := w } ≤ 3 := by cases s <;> cases c <;> cases w <;> decide
  omega

/-- Both limits are reached: play three times, and a change that is sent, goes back, goes direct and drops the subtitles. -/
example : 1 + sends { subtitles := true, converted := true } [.event .refused, .event .refused, .event .refused] = 3 := by decide
example : 1 + sends { subtitles := true, own := .untried } [.event .refused, .event .refused, .event .refused] = 3 := by decide
example : sends { subtitles := true, converted := true, answered := true, begun := true, played := true }
    [.change ⟨true, true, .known⟩, .event .refused, .event .refused, .event .refused, .event .refused] = 4 := by decide

example : 1 + sends { subtitles := true, converted := true } [.event .lost, .event .refused, .event .lost, .event .refused] = 4 := by decide

/-! ## What is sent along: the place, playing or paused, the speed, the subtitle -/

/-- The subtitle chosen (none: off) and how much later it is shown, in ms. -/
structure Choice where
  track : Option Nat
  offset : Int
  deriving DecidableEq

structure Now where
  place : Nat
  playing : Bool  -- what the viewer wants, not what a device that is loading says
  speed : Nat     -- in hundredths
  choice : Choice
  deriving DecidableEq

/-- A load, what goes with it, and the choice the last working load had. -/
structure Sent where
  load : Load
  now : Now
  worked : Choice
  deriving DecidableEq

def Sent.change (s : Sent) (w : Working) (c : Choice) : Option Sent :=
  (reload s.load w).map fun l =>
    { load := l, now := { s.now with choice := c }, worked := if s.load.back.isSome then s.worked else s.now.choice }

def Sent.retry (s : Sent) (after : Step) : Option Sent :=
  (again s.load after).map fun l =>
    { s with
      load := l
      now := match after with
        | .goBack => { s.now with choice := s.worked }
        | .withoutSubtitles => { s.now with choice := { s.now.choice with track := none } }
        | _ => s.now }

/-- The place the device tells. Until it answers, that is still about the load before, or 0. -/
def Sent.at (s : Sent) (place : Nat) : Sent :=
  if s.load.answered && place != 0 then { s with now := { s.now with place := place } } else s

/-- A reload changes the subtitle and nothing else, and the video still counts as one that played. -/
theorem reloadKeepsEverythingElse (s r : Sent) (w : Working) (c : Choice) (h : s.change w c = some r) :
    r.now.place = s.now.place ∧ r.now.playing = s.now.playing ∧ r.now.speed = s.now.speed ∧ r.now.choice = c ∧
    r.load.played = true := by
  cases hw : working s.load <;> simp [Sent.change, reload, hw] at h
  subst h
  simp

/-- Every further try goes on from the same place, playing or paused as it was, at the same speed. -/
theorem retryKeepsThePlace (s r : Sent) (after : Step) (h : s.retry after = some r) :
    r.now.place = s.now.place ∧ r.now.playing = s.now.playing ∧ r.now.speed = s.now.speed := by
  cases ha : again s.load after <;> simp [Sent.retry, ha] at h
  subst h
  cases after <;> simp

/-- Whatever place the device tells before it answers a load, the place kept is the real one. -/
theorem placeKeptWhilePending (s : Sent) (h : s.load.answered = false) (place : Nat) : s.at place = s := by
  simp [Sent.at, h]

/-- A reload that is refused leaves the cast as it was: the place, playing or paused, the speed and the old subtitle. -/
theorem refusedReloadChangesNothing (s r b : Sent) (w : Working) (c : Choice) (place : Nat) (hs : s.load.back = none)
    (hr : s.change w c = some r) (hb : (r.at place).retry (step (r.at place).load .refused).2 = some b) :
    b.now = s.now ∧ b.load.subtitles = s.load.subtitles ∧ b.load.converted = s.load.converted ∧ b.load.own = s.load.own := by
  obtain ⟨⟨s1, c1, w1, a1, b1, p1, o1, k1, z1⟩, now, wk⟩ := s
  simp only at hs
  subst hs
  cases o1 <;> cases p1 <;> simp [Sent.change, reload, working] at hr
  subst hr
  simp [Sent.at, Sent.retry, step, fail, again] at hb
  subst hb
  simp

/-- It can happen: paused at 61 s, at 1.25 speed, a new subtitle is refused, and the old one is back at 61 s, still paused. -/
example :
    let s : Sent := { load := { subtitles := true, answered := true, begun := true, played := true },
                      now := ⟨61000, false, 125, ⟨some 1, 0⟩⟩, worked := ⟨none, 0⟩ }
    ∃ r, s.change ⟨true, false, .known⟩ ⟨some 2, 250⟩ = some r ∧ (r.retry .goBack).map (·.now) = some s.now := ⟨_, rfl, by decide⟩

/-! ## PLAYING isn't playing -/

/-- What the TV says about this load: where it is (its own word, not the place the phone works out from the last one), when
    that was heard, both in ms, whether it says PLAYING, and at what speed, in hundredths. -/
structure Look where
  place : Nat
  time : Nat
  playing : Bool
  speed : Nat := 100
  deriving DecidableEq

/-- `start`: where the load began, or where the last jump went. -/
structure Moving where
  start : Nat := 0
  last : Option Look := none
  seen : Bool := false
  deriving DecidableEq

def enough : Nat := 1000
def late : Nat := 500  -- how much longer than the one before a status can take to arrive

/-- From `a` to `b` the video stood still, or played: no further than there was time for. Anything else is a jump: a seek,
    wherever it was asked for, or a TV that starts at the nearest whole picture. -/
def wentOn (a b : Look) : Bool :=
  b.place == a.place || (a.playing && decide (a.place ≤ b.place ∧ (b.place - a.place) * 100 ≤ (b.time - a.time + late) * a.speed))

/-- `active true` is sent once `seen`. A jump starts the measuring over, and nothing undoes what was seen. -/
def Moving.look (m : Moving) (l : Look) : Moving :=
  if m.seen then m else
  match m.last with
  | none => { start := l.place, last := some l }
  | some before =>
    if wentOn before l then { m with last := some l, seen := decide (m.start + enough ≤ l.place) }
    else { start := l.place, last := some l }

/-- A seek asked for on the phone: where the TV is next is where the measuring starts. -/
def Moving.jump (m : Moving) : Moving := if m.seen then m else {}

/-- What happens to a load, one after the other: a look, or (none) a seek from the phone. -/
def Moving.after (m : Moving) (events : List (Option Look)) : Moving :=
  events.foldl (fun m e => match e with | some l => m.look l | none => m.jump) m

/-- However often the TV says PLAYING, while its place stays the same nothing is seen. -/
theorem theWordIsntEnough (place : Nat) (looks : List Look) (h : ∀ l ∈ looks, l.place = place) :
    (Moving.after {} (looks.map some)).seen = false := by
  have key : ∀ (looks : List Look) (m : Moving), (∀ l ∈ looks, l.place = place) → m.seen = false →
      (∀ b, m.last = some b → m.start = place) → (m.after (looks.map some)).seen = false := by
    intro looks
    induction looks with
    | nil => intro m _ hs _; exact hs
    | cons l rest ih =>
      intro m h hs hm
      have hl := h l (by simp)
      have ⟨h1, h2⟩ : (m.look l).seen = false ∧ (m.look l).start = place := by
        cases hb : m.last with
        | none => simp [Moving.look, hs, hb, hl]
        | some before =>
          have := hm before hb
          by_cases hw : wentOn before l <;> simp [Moving.look, hs, hb, hw, hl, this, enough]
      exact ih (m.look l) (fun x hx => h x (by simp [hx])) h1 fun _ _ => h2
  exact key looks {} h rfl (by simp)

/-- A jump, however far, isn't playing either: the measuring starts where it went. -/
theorem aJumpIsntEnough (m : Moving) (before l : Look) (hs : m.seen = false) (hb : m.last = some before)
    (h : wentOn before l = false) : m.look l = { start := l.place, last := some l } := by simp [Moving.look, hs, hb, h]

/-- Standing still, for however long, takes nothing away: what played before a pause counts with what plays after it. -/
theorem aPauseTakesNothingAway (m : Moving) (before l : Look) (hs : m.seen = false) (hb : m.last = some before)
    (hp : l.place = before.place) (h : before.place < m.start + enough) : m.look l = { m with last := some l } := by
  have : ¬ m.start + enough ≤ before.place := by omega
  simp [Moving.look, hs, hb, wentOn, hp, this]

/-- The measuring never starts ahead of where the TV is. -/
theorem startsBehind (events : List (Option Look)) (m : Moving) (h : ∀ l, m.last = some l → m.start ≤ l.place) :
    ∀ l, (m.after events).last = some l → (m.after events).start ≤ l.place := by
  induction events generalizing m with
  | nil => exact h
  | cons e rest ih =>
    cases e with
    | none =>
      refine ih m.jump ?_
      cases hs : m.seen <;> simp [Moving.jump, hs]
      exact h
    | some l =>
      refine ih (m.look l) ?_
      cases hs : m.seen
      · cases hb : m.last with
        | none => simp [Moving.look, hs, hb]
        | some before =>
          have := h before hb
          by_cases hw : wentOn before l
          · have : before.place ≤ l.place := by simp [wentOn] at hw; omega
            simp [Moving.look, hs, hb, hw]; omega
          · simp [Moving.look, hs, hb, hw]
      · simpa [Moving.look, hs] using h

/-- Whatever came before, pauses and seeks in any number: a second that plays is seen. -/
theorem playingIsSeen (events : List (Option Look)) (a b : Look) (ha : a.playing = true) (hp : a.place + enough ≤ b.place)
    (ht : (b.place - a.place) * 100 ≤ (b.time - a.time + late) * a.speed) :
    (((Moving.after {} events).look a).look b).seen = true := by
  have inv := startsBehind (events ++ [some a]) {} (by simp)
  have on : wentOn a b = true := by
    have : a.place ≤ b.place := by omega
    simp [wentOn, ha, ht, this]
  simp only [Moving.after, List.foldl_append, List.foldl_cons, List.foldl_nil] at inv ⊢
  generalize events.foldl (fun m e => match e with | some l => m.look l | none => m.jump) ({} : Moving) = m at inv ⊢
  have last : m.seen = false → (m.look a).last = some a := by
    intro hs
    cases hb : m.last with
    | none => simp [Moving.look, hs, hb]
    | some before => by_cases hw : wentOn before a <;> simp [Moving.look, hs, hb, hw]
  cases hs : (m.look a).seen
  · have h0 : m.seen = false := by
      cases h : m.seen
      · rfl
      · simp [Moving.look, h] at hs
    have h1 := last h0
    have h2 := inv a h1
    have : (m.look a).start + enough ≤ b.place := by omega
    rw [Moving.look]
    simp [hs, h1, on, this]
  · rw [Moving.look]
    simp [hs]

/-- Once seen it stays seen: nothing the TV says or the viewer does later makes it a video that never played. -/
theorem seenStays (m : Moving) (l : Look) (h : m.seen = true) : m.look l = m ∧ m.jump = m := by
  simp [Moving.look, Moving.jump, h]

/-- What a real TV did: PLAYING at 10:00 for 3 s, and then an error, which is still a video that never played. And the same
    start going on to play: at once, with a pause in between, or after a seek of 10 s, which alone isn't enough. -/
example :
    let start : List Look := [⟨600000, 0, true, 100⟩, ⟨600000, 1000, true, 100⟩, ⟨600000, 3000, true, 100⟩]
    let seen (more : List Look) : Bool := (Moving.after {} ((start ++ more).map some)).seen
    seen [] = false ∧
    (step (step (step { subtitles := true } .accepted).1 (.active (seen []))).1 .error).2 = .withoutSubtitles ∧
    seen [⟨600700, 4000, true, 100⟩] = false ∧
    seen [⟨600700, 4000, true, 100⟩, ⟨601700, 5000, true, 100⟩] = true ∧
    seen [⟨600700, 4000, false, 100⟩, ⟨600700, 60000, true, 100⟩, ⟨601100, 60400, true, 100⟩] = true ∧
    seen [⟨610000, 4000, true, 100⟩] = false ∧
    seen [⟨610000, 4000, true, 100⟩, ⟨611000, 5000, true, 100⟩] = true := by decide

/-! ## Which load a status is about -/

/-- A playback and the load of it. How the device hands them back (customData, or in the address) isn't settled here. -/
structure Tag where
  playback : Nat
  load : Nat
  deriving DecidableEq

inductive About
  | vera (tag : Tag)
  | nothing     -- no video named, or one that can't be told
  | otherApp
  deriving DecidableEq

inductive Why | error | finished | canceled | interrupted
  deriving DecidableEq

inductive Status
  | active (playing : Bool)  -- as in `Event`: its place has moved on
  | idle (why : Option Why)
  deriving DecidableEq

def Why.event : Why → Event
  | .error => .error | .finished => .finished | .canceled => .canceled | .interrupted => .interrupted

/-- What a status means for this load; `none`: nothing. A load is pending until it has begun: there is no second flag. -/
def meaning (now : Tag) (l : Load) : About → Status → Option Event
  | .vera tag, .active playing => if tag = now then some (.active playing) else none
  | .vera tag, .idle why => if tag = now then why.map Why.event else none
  | .nothing, .active _ => none
  | .nothing, .idle why => if l.begun then some ((why.map Why.event).getD .canceled) else none
  | .otherApp, .active _ => some .takenOver
  | .otherApp, .idle _ => none

def hear (now : Tag) (l : Load) (about : About) (status : Status) : Load × Step :=
  match meaning now l about status with
  | some e => step l e
  | none => (l, .none)

/-- A status naming this load counts as what it says. -/
theorem thisLoadIsHeard (now : Tag) (l : Load) :
    (∀ playing, hear now l (.vera now) (.active playing) = step l (.active playing)) ∧
    (∀ why : Why, hear now l (.vera now) (.idle (some why)) = step l why.event) := by simp [hear, meaning]

/-- One naming any other load of Vera's, of this playback or another, changes nothing. -/
theorem olderLoadIgnored (now tag : Tag) (l : Load) (status : Status) (h : tag ≠ now) :
    hear now l (.vera tag) status = (l, .none) := by cases status <;> simp [hear, meaning, h]

/-- One naming nothing changes nothing while the load is pending. -/
theorem nothingIgnoredWhilePending (now : Tag) (l : Load) (status : Status) (h : l.begun = false) :
    hear now l .nothing status = (l, .none) := by cases status <;> simp [hear, meaning, h]

/-- An idle device with nothing on it, and no load pending: the cast is over where it got to. Without a reason that isn't
    the video's end, so it isn't marked as watched. -/
theorem nothingLeftEndsIt (now : Tag) (l : Load) (hb : l.begun = true) (ho : l.over = false) :
    (hear now l .nothing (.idle none)).2 = .stopped ∧
    (hear now l .nothing (.idle (some .finished))).2 = .ended := by simp [hear, meaning, step, Why.event, hb, ho]

/-- Another app's video on the device: never an error, and never one more try. -/
theorem otherAppNeverAnError (now : Tag) (l : Load) (status : Status) :
    (hear now l .otherApp status).2 = .none ∨ (hear now l .otherApp status).2 = .stopped := by
  cases status <;> simp only [hear, meaning, step] <;> (repeat' split) <;> simp

/-- Once this load is answered, or was a reload of a cast that played, it ends the cast there: the place is saved. -/
theorem otherAppEndsTheCast (now : Tag) (l : Load) (playing : Bool) (ho : l.over = false)
    (h : l.answered = true ∨ l.back.isSome = true) : (hear now l .otherApp (.active playing)).2 = .stopped := by
  rcases h with h | h <;> simp [hear, meaning, step, ho, h]

/-- What another app was playing before Vera's first load is answered isn't a takeover. -/
theorem playedBeforeUsIgnored (now : Tag) (l : Load) (status : Status) (ha : l.answered = false) (hb : l.back = none) :
    hear now l .otherApp status = (l, .none) := by cases status <;> simp [hear, meaning, step, ha, hb]

/-- All of these can happen to one reload, load 2 of playback 7: the first load's end and an empty device leave it
    alone, its own error sends it back, and another app ends it. -/
example :
    let r : Load := { subtitles := true, played := true, back := some ⟨false, false, .known⟩ }
    hear ⟨7, 2⟩ r (.vera ⟨7, 1⟩) (.idle (some .interrupted)) = (r, .none) ∧
    hear ⟨7, 2⟩ r .nothing (.idle none) = (r, .none) ∧
    (hear ⟨7, 2⟩ (step r .accepted).1 (.vera ⟨7, 2⟩) (.idle (some .error))).2 = .goBack ∧
    (hear ⟨7, 2⟩ r .otherApp (.active true)).2 = .stopped := by decide

/-! ## One failure, told twice -/

/-- The device can both refuse a load and report an error for it. In either order exactly one of them counts. -/
theorem failureCountsOnce (l : Load) (h : l.over = false) :
    ((step l .refused).2 ≠ .none ∧ (step (step l .refused).1 .error).2 = .none) ∧
    ((step l .error).2 = .none ↔ (step (step l .error).1 .refused).2 ≠ .none) := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at h
  subst h
  cases k <;> cases c <;> cases w <;> cases b <;> cases p <;> cases s <;> simp [step, fail]

/-- And the late one can't fail the load sent since: it names the older load, or nothing while the new one is pending. -/
theorem lateErrorSparesTheNextLoad (l next : Load) (after : Step) (playback n : Nat) (h : again l after = some next) :
    hear ⟨playback, n + 1⟩ next (.vera ⟨playback, n⟩) (.idle (some .error)) = (next, .none) ∧
    hear ⟨playback, n + 1⟩ next .nothing (.idle (some .error)) = (next, .none) := by
  refine ⟨olderLoadIgnored _ _ _ _ (by simp), nothingIgnoredWhilePending _ _ _ ?_⟩
  cases after <;> simp [again] at h
  · subst h; rfl
  · subst h; rfl
  · subst h; rfl
  · obtain ⟨w, _, h⟩ := h; subst h; rfl
  · subst h; rfl

/-! ## An answer lost with the connection -/

/-- When the connection drops, the answer of a pending load is lost, which isn't the device's refusal: nothing is done
    until it is back (CastSessionSpec). Then the device is playing this load, or never got it. -/
def afterReconnect (l : Load) (namesThisLoad : Bool) : Option Event :=
  if l.answered then none else if namesThisLoad then some .accepted else some .lost

/-- So a pending load never stays pending after a reconnect, and an answered one is left alone. -/
theorem settledAfterReconnect (l : Load) (names : Bool) (ho : l.over = false) :
    (l.answered = true ∧ afterReconnect l names = none) ∨
    ∃ e, afterReconnect l names = some e ∧ ((step l e).1.answered = true ∨ (step l e).2 ≠ .none) := by
  cases ha : l.answered
  · cases names
    · refine .inr ⟨.lost, by simp [afterReconnect, ha], .inr ?_⟩
      simp only [step, ho, ha, fail]
      (repeat' split) <;> simp_all
    · exact .inr ⟨.accepted, by simp [afterReconnect, ha], .inl (by simp [step, ho])⟩
  · exact .inl ⟨rfl, by simp [afterReconnect, ha]⟩

/-- Lost once, the very same load is sent again: through the phone or not, with its subtitle, and a reload still knows what
    to go back to. Only when that one is lost too does it count as a refusal, and then the phone isn't asked to look into
    the file: nothing says that its sound is why. -/
theorem lostIsSentAgainOnce (l : Load) (ho : l.over = false) (ha : l.answered = false) :
    (l.lost = false → (step l .lost).2 = .sameAgain ∧
      again l .sameAgain = some { l with answered := false, begun := false, over := false, lost := true }) ∧
    (l.lost = true → step l .lost = fail l false ∧ (step l .lost).2 ≠ .throughPhone) := by
  refine ⟨fun h => by simp [step, ho, ha, h, again], fun h => ?_⟩
  have : step l .lost = fail l false := by simp [step, ho, ha, h]
  refine ⟨this, ?_⟩
  rw [this]
  simp only [fail]
  (repeat' split) <;> simp_all

/-- It can happen: a reload lost with the connection is sent again, and lost once more it goes back. -/
example :
    let r : Load := { subtitles := true, played := true, back := some ⟨false, false, .known⟩ }
    let r' : Load := { r with lost := true }
    afterReconnect r false = some .lost ∧ again r (step r .lost).2 = some r' ∧ (step r' .lost).2 = .goBack := by decide

/-! ## No answer at all -/

/-- 25 s without an answer or a status naming the load count as a refusal. Once the device names it, it may take as long
    as it needs: a slow video isn't a failed one. (The rule itself, true by definition of `step`. A link the phone could
    still try isn't sent through it then: that takes longer still, and nothing says the sound is why.) -/
theorem noAnswerIsARefusal (l : Load) (ho : l.over = false) :
    (l.begun = false → l.own ≠ .untried → step l .unanswered = step l .refused) ∧ (l.begun = true → step l .unanswered = (l, .none)) := by
  constructor <;> intro h <;> simp +contextual [step, fail, ho, h]

/-! ## Load numbers -/

/-- Where the newest load number of one playback is: in memory (lost when the app closes), in what is kept on the phone
    while casting, and in what the phone's player was opened with, when it plays there. 0: not there. -/
structure Numbers where
  memory : Nat := 0
  kept : Nat := 0
  player : Nat := 0
  sent : List Nat := []  -- newest first
  deriving DecidableEq

inductive Move
  | send (tv : Nat)  -- a load, first or reload. `tv`: the number the device names for this playback, 0 if none
  | toPhone          -- "Watch on phone": what was kept goes, so the player takes the number along
  | restart

/-- The next number is above every one there is. -/
def Numbers.next (n : Numbers) (tv : Nat) : Nat := max (max n.memory n.kept) (max n.player tv) + 1

/-- The number is kept before the load is sent: the app can close in between, and then a number is only skipped. -/
def Numbers.move (n : Numbers) : Move → Numbers
  | .send tv => { memory := n.next tv, kept := n.next tv, player := 0, sent := n.next tv :: n.sent }
  | .toPhone => { n with memory := 0, kept := 0, player := max (max n.memory n.kept) n.player }
  | .restart => { n with memory := 0 }

def Numbers.moves (n : Numbers) (moves : List Move) : Numbers := moves.foldl Numbers.move n

/-- What makes it work: the newest number sent is always in one of the two places that outlive the app. -/
def Numbers.Safe (n : Numbers) : Prop := n.sent.Pairwise (· > ·) ∧ ∀ m ∈ n.sent, m ≤ n.kept ∨ m ≤ n.player

theorem numbersStaySafe (n : Numbers) (moves : List Move) (h : n.Safe) : (n.moves moves).Safe := by
  induction moves generalizing n with
  | nil => exact h
  | cons move rest ih =>
    refine ih (n.move move) ?_
    obtain ⟨h1, h2⟩ := h
    cases move with
    | send tv =>
      refine ⟨List.pairwise_cons.2 ⟨fun m hm => ?_, h1⟩, fun m hm => ?_⟩
      · have := h2 m hm; simp only [Numbers.next]; omega
      · rcases List.mem_cons.1 hm with rfl | hm
        · exact .inl (Nat.le_refl _)
        · have := h2 m hm; simp only [Numbers.move, Numbers.next]; omega
    | toPhone => exact ⟨h1, fun m hm => by have := h2 m hm; simp only [Numbers.move]; omega⟩
    | restart => exact ⟨h1, h2⟩

/-- No number is ever given twice in one playback: each is above all before it, however often the video goes to the phone
    and back and the app closes, and whatever the TV says. -/
theorem numbersOnlyGoUp (moves : List Move) : (({} : Numbers).moves moves).sent.Pairwise (· > ·) :=
  (numbersStaySafe {} moves ⟨.nil, by simp⟩).1

/-- So a status about any load sent before the switch or the restart changes nothing for the one sent after it. -/
theorem statusFromBeforeIgnored (moves : List Move) (tv old playback : Nat) (l : Load) (status : Status)
    (h : old ∈ (({} : Numbers).moves moves).sent) :
    hear ⟨playback, (({} : Numbers).moves moves).next tv⟩ l (.vera ⟨playback, old⟩) status = (l, .none) := by
  refine olderLoadIgnored _ _ _ _ ?_
  have := (numbersStaySafe {} moves ⟨.nil, by simp⟩).2 old h
  simp only [ne_eq, Tag.mk.injEq, true_and, Numbers.next]
  omega

/-- The TV's own number is the second net: with nothing left on the phone, the next is still above what the TV plays. -/
theorem aboveTheTvsOwn (n : Numbers) (tv : Nat) : tv < n.next tv := by simp only [Numbers.next]; omega

/-- It can happen: two loads, to the phone, a restart there, back to the TV, a restart, one more: 1, 2, 3, 4. -/
example : (({} : Numbers).moves [.send 0, .send 1, .toPhone, .restart, .send 0, .restart, .send 3]).sent = [4, 3, 2, 1] := by
  decide

/-- Keeping the number only after sending wouldn't do, not even with the TV's: load 2 is on its way when the app closes,
    1 is kept and 1 is what the TV still names, so the next would be 2 again. -/
example : ({ kept := 1, sent := [2, 1] } : Numbers).next 1 = 2 := by decide

/-! ## Picking a cast up without a load of its own: after a restart, or a reconnect that finds nothing in memory -/

/-- The load the TV plays, as `kept` before the app closed. The TV names it, so it is answered. A reload that wasn't seen
    playing still knows what to go back to, unless it plays now. -/
def pickedUp (kept : Load) (playing : Bool) : Load :=
  { kept with
    answered := true, begun := true, over := false
    played := kept.played || playing, back := if playing then none else kept.back }

/-- The load before the kept one, when the TV never got the newest: the one it was to go back to. If that isn't known
    there is nothing to try again with. -/
def older (kept : Load) : Load :=
  match kept.back with
  | some w => { subtitles := w.subtitles, converted := w.converted, own := w.own, played := true }
  | none => { subtitles := false, played := kept.played }

/-- The cast follows the number the TV names, not the kept one. A video that isn't this playback's, or has no label of
    Vera's, isn't followed at all. -/
def pickUp (keptTag : Tag) (kept : Load) (about : About) (playing : Bool) : Option (Tag × Load) :=
  match about with
  | .vera tag =>
    if tag.playback = keptTag.playback then
      some (tag, pickedUp (if tag.load = keptTag.load then kept else older kept) playing)
    else none
  | _ => none

/-- A cast picked up is in the state it would be in had the app stayed and heard the same. -/
theorem pickedUpAsIfNeverGone (kept : Load) (playing : Bool) (h : kept.over = false) :
    pickedUp kept playing = (step (step kept .accepted).1 (.active playing)).1 := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := kept
  simp only at h
  subst h
  simp [pickedUp, step]

theorem pickedUpIsAnswered {keptTag now : Tag} {kept l : Load} {about : About} {playing : Bool}
    (h : pickUp keptTag kept about playing = some (now, l)) :
    about = .vera now ∧ l.answered = true ∧ l.begun = true ∧ l.over = false ∧ (playing = true → l.played = true) := by
  cases about <;> simp [pickUp] at h
  obtain ⟨_, rfl, rfl⟩ := h
  simp +contextual [pickedUp]

/-- What the TV says next about it counts, playing or paused, and so does the place it tells. -/
theorem pickedUpIsHeard (keptTag now : Tag) (kept l : Load) (about : About) (playing : Bool)
    (h : pickUp keptTag kept about playing = some (now, l)) :
    (∀ playing', hear now l about (.active playing') = step l (.active playing')) ∧
    (∀ why : Why, (hear now l about (.idle (some why))).2 ≠ .none) ∧
    (∀ s : Sent, s.load = l → ∀ place, place ≠ 0 → (s.at place).now.place = place) := by
  obtain ⟨rfl, ha, hb, ho, _⟩ := pickedUpIsAnswered h
  refine ⟨(thisLoadIsHeard now l).1, fun why => ?_, fun s hs place hp => by simp [Sent.at, hs, ha, hp]⟩
  rw [(thisLoadIsHeard now l).2]
  cases why <;> simp only [Why.event, step, ho, hb, ha, fail] <;> (repeat' split) <;> simp_all

/-- The limit of 25 s without an answer can't end it, whatever has been heard since. -/
theorem pickedUpNeedsNoAnswer (keptTag now : Tag) (kept l : Load) (about : About) (playing : Bool)
    (h : pickUp keptTag kept about playing = some (now, l)) (since : List Event) :
    (step (since.foldl (fun l e => (step l e).1) l) .unanswered).2 = .none := by
  have key : ∀ (since : List Event) (l : Load), l.begun = true →
      (since.foldl (fun l e => (step l e).1) l).begun = true := by
    intro since
    induction since with
    | nil => exact fun _ h => h
    | cons e rest ih =>
      intro l hb
      refine ih _ ?_
      cases e <;> simp only [step, fail] <;> (repeat' split) <;> simp [hb]
  have quiet : ∀ l : Load, l.begun = true → (step l .unanswered).2 = .none := by
    intro l hb
    cases ho : l.over <;> simp [step, ho, hb]
  exact quiet _ (key since l (pickedUpIsAnswered h).2.2.1)

/-- A reload replaces it as it would any other: it is pending, and the picked-up load can't speak for it. -/
theorem laterLoadReplacesThePickedUp (keptTag now : Tag) (kept l : Load) (about : About) (playing : Bool)
    (h : pickUp keptTag kept about playing = some (now, l)) (hp : l.played = true) (w : Working) (n : Numbers) :
    ∃ r, reload l w = some r ∧ r.begun = false ∧ r.back.isSome = true ∧
      ∀ status, hear ⟨now.playback, n.next now.load⟩ r (.vera now) status = (r, .none) := by
  have hs := reloadNeedsAWorkingLoad l w
  rw [(pickedUpIsAnswered h).2.2.2.1, hp] at hs
  simp only [Bool.or_true, Bool.not_false, Bool.and_true] at hs
  obtain ⟨r, hr⟩ := Option.isSome_iff_exists.1 hs
  refine ⟨r, hr, ?_, ?_, fun status => olderLoadIgnored _ _ _ _ fun he => ?_⟩
  · cases hw : working l <;> simp [reload, hw] at hr; subst hr; rfl
  · cases hw : working l <;> simp [reload, hw] at hr; subst hr; rfl
  · have h1 := aboveTheTvsOwn n now.load
    have h2 := congrArg Tag.load he
    simp only at h2
    omega

/-- True by definition, and the rule for a TV without a label of ours: there is no load to follow, so nothing the TV says
    has a meaning, a place or a step. The controls work without one (`unlabelledIsNeverSaved` in CastSessionSpec). -/
theorem noLabelNoLoad (keptTag : Tag) (kept : Load) (playing : Bool) :
    pickUp keptTag kept .otherApp playing = none ∧ pickUp keptTag kept .nothing playing = none := ⟨rfl, rfl⟩

/-- A load as it can be sent now: through the phone only when there is a relay to go through. -/
def fedBy (relay : Bool) (l : Load) : Load := { l with converted := l.converted && relay }

/-- The relay closed with the app, and there is no new one. When the TV runs out of what it had, the video goes on from
    its own link; and a reload that fails goes back to that link too, not to a relay that isn't there. -/
theorem relayGoneMeansTheLink (l r : Load) (w : Working) (hb : l.begun = true) (ho : l.over = false) (hk : l.back = none)
    (hc : l.converted = true) (hw : l.own ≠ .failed) (hr : reload l w = some r) :
    (step l .error).2 = .direct ∧
    (again r (step r .refused).2).map (fedBy false) = some { subtitles := l.subtitles, own := l.own, played := true } := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  simp only at hb ho hk hc
  subst hb ho hk hc
  cases p <;> simp [reload, working] at hr
  subst hr
  simp only [ne_eq] at hw
  simp [step, fail, again, fedBy, hw]

/-- Sending the link instead never adds a try, so the limits above hold. -/
theorem theLinkAddsNoTries (relay : Bool) (l : Load) : triesLeft (fedBy relay l) ≤ triesLeft l := by
  obtain ⟨s, c, w, a, b, p, o, k, z⟩ := l
  cases k <;> cases c <;> cases relay <;> cases w <;> simp [fedBy, triesLeft, otherWay] <;> omega

/-- `CastLoad.withoutLink`: what is done instead when the TV may not get the video's own link, because it may not be able to
    show its picture (Dolby Vision's Profile 7, which the phone showed as plain HDR10). Such a cast starts through the phone. -/
def withoutLink (relay : Bool) (l : Load) : Step → Step
  | .direct | .withoutSubtitles => .failed
  | .goBack => if relay && l.back.any (·.converted) then .goBack else .failed
  | s => s

/-- Then nothing sends that link, whatever happened to a load that went through the phone: the next one does too, and one
    to go back to has its relay still. -/
theorem barredLinkIsNeverSent (relay : Bool) (l l' : Load) (after : Step) (hc : l.converted = true)
    (h : again l (withoutLink relay l after) = some l') :
    l'.converted = true ∧ (withoutLink relay l after = .goBack → fedBy relay l' = l') := by
  cases after with
  | goBack =>
    cases hb : l.back with
    | none => simp [withoutLink, again, hb] at h
    | some w =>
      cases relay <;> cases hw : w.converted <;> simp [withoutLink, again, hb, hw] at h
      subst h
      simp [fedBy]
  | sameAgain => simp [withoutLink, again] at h; subst h; simp [withoutLink, hc]
  | throughPhone => simp [withoutLink, again] at h; subst h; simp [withoutLink]
  | _ => simp [withoutLink, again] at h

/-- All of these can happen, for playback 7 with load 3 kept: the TV plays it; the TV is paused in load 2, because the
    reload never got there; the TV plays another playback, or another app's video. -/
example :
    let kept : Load := { subtitles := true, played := true, back := some ⟨false, false, .known⟩ }
    pickUp ⟨7, 3⟩ kept (.vera ⟨7, 3⟩) true =
      some (⟨7, 3⟩, { subtitles := true, answered := true, begun := true, played := true }) ∧
    pickUp ⟨7, 3⟩ kept (.vera ⟨7, 2⟩) false =
      some (⟨7, 2⟩, { subtitles := false, answered := true, begun := true, played := true }) ∧
    pickUp ⟨7, 3⟩ kept (.vera ⟨8, 1⟩) true = none ∧ pickUp ⟨7, 3⟩ kept .otherApp true = none := by decide

end CastLoad
