/-
  A connection too slow for the chosen stream (Android phone and TV): the offer on the loading screen, which lighter
  stream it names, what may replace that stream, how long a stop waits, how much is kept behind the picture, and what
  a switch may leave in the viewer's memory.

  What it should do:
    D1  While a video hasn't started, a connection measured far too slow is told within seconds. Never on nothing
        received, an unknown bitrate, no network, or after the viewer closed the offer.
    D2  The offer is the first stream of the picker's own order that fits what was measured, lighter copies of the same
        resolution included. While the video loads, nothing that fits means no offer. During a stop the old rule's
        lightest stream stays the last resort, so that offer is never lost.
    D3  When the offered link fails, its replacement keeps to the same limit.
    D4  A stop on a slow connection waits for more video than usual (12 s, not 3), so there are fewer stops, and always
        ends: enough loaded, the memory full, or 15 s gone. The usual offer never comes later for it.
    D5  The seconds kept behind the picture never take a quarter or more of the memory.
    D6  A switch made because of a slow start is not the viewer's choice of stream: it is neither remembered nor blamed
        on the stream they left, and it doesn't choose the next episode's.

  Code: `playback/VeraSlowStart.kt` (`VeraSlowStart`: sections 1, 2, 4, 5), `VeraThroughput.startFlow` (the measuring),
  `PlaybackHealthEngine` (when it's asked), `VeraLoadControl`; `vera/bridge/plugin-api.js` (`veraLighterStreams`,
  `veraQualityLink`: sections 2, 3) and `vera/picker/route-health.js` (`veraLast.lend`: section 6).

  `lean --run vera/proofs/SlowStartSpec.lean > vera/test/fixtures/slow-start-spec.json` writes the cases
  `VeraSlowStartSpecTest.kt` and `vera/test/picker/slow-start-spec.test.mjs` replay through the shipped code.

  Units: speeds in tenths of a Mbit/s and times in ms, whole numbers, as `VeraNetSpeedCore` keeps them.
-/

namespace SlowStart

/-! ## 1. Is this connection far too slow? (D1) -/

/-- What the data source measured since the video began to load. `flowMs` only counts time in which data came. -/
structure Flow where
  flowMs : Nat
  /-- the best whole second of any connection -/
  best : Nat
  /-- how long, and how fast, once each connection's own first second is left out (a new connection starts slowly) -/
  steadyMs : Nat
  steady : Nat
deriving Repr, DecidableEq

structure Moment where
  ageMs : Nat
  /-- it has played, or could now. A first picture alone is no start: the player draws it as soon as it has it, and
      goes on loading behind it -/
  started : Bool
  online : Bool
  /-- waiting for the network to come back -/
  waiting : Bool
  dismissed : Bool
  /-- the file's bitrate, 0 when unknown -/
  file : Nat
  flow : Flow
deriving Repr, DecidableEq

def fromAge : Nat := 5000
def fromFlow : Nat := 2000
def fromSteady : Nat := 2000

/-- Best second under 0.4 of the file's rate, or two steady seconds under 0.65 of it. -/
def farBelow (file : Nat) (f : Flow) : Bool :=
  decide (f.best * 10 < file * 4) || (decide (fromSteady ≤ f.steadyMs) && decide (f.steady * 100 < file * 65))

/-- The speed the offer goes by: the steady one once there's a second of it, else the best second. -/
def measured (f : Flow) : Nat := if 1000 ≤ f.steadyMs then f.steady else f.best

def slowStart (m : Moment) : Bool :=
  !m.started && m.online && !m.waiting && !m.dismissed && decide (0 < m.file) && decide (fromAge ≤ m.ageMs) &&
    decide (fromFlow ≤ m.flow.flowMs) && decide (0 < measured m.flow) && farBelow m.file m.flow

theorem never_on_nothing (m : Moment) (h : measured m.flow = 0) : slowStart m = false := by simp [slowStart, h]
theorem never_on_silence (m : Moment) (h : m.flow.flowMs < fromFlow) : slowStart m = false := by
  have : ¬ fromFlow ≤ m.flow.flowMs := by omega
  simp [slowStart, this]
theorem never_unknown_bitrate (m : Moment) (h : m.file = 0) : slowStart m = false := by simp [slowStart, h]
theorem never_offline (m : Moment) (h : m.online = false) : slowStart m = false := by simp [slowStart, h]
theorem never_while_waiting (m : Moment) (h : m.waiting = true) : slowStart m = false := by simp [slowStart, h]
theorem never_after_dismissing (m : Moment) (h : m.dismissed = true) : slowStart m = false := by simp [slowStart, h]
theorem never_once_playing (m : Moment) (h : m.started = true) : slowStart m = false := by simp [slowStart, h]
theorem never_before_five_seconds (m : Moment) (h : m.ageMs < fromAge) : slowStart m = false := by
  have : ¬ fromAge ≤ m.ageMs := by omega
  simp [slowStart, this]

/-- A connection that carried the file for a second, and steadily, is never called slow. -/
theorem never_when_it_carries (m : Moment) (hb : m.file ≤ m.flow.best) (hs : m.file ≤ m.flow.steady) :
    slowStart m = false := by
  by_cases h0 : m.file = 0
  · exact never_unknown_bitrate m h0
  · have h1 : ¬ m.flow.best * 10 < m.file * 4 := by omega
    have h2 : ¬ m.flow.steady * 100 < m.file * 65 := by omega
    simp [slowStart, farBelow, h1, h2]

/-- And it does speak up: 3 Mbit/s for a 20 Mbit/s file is said at the first look after 5 s. -/
theorem far_too_slow_is_said :
    slowStart ⟨5000, false, true, false, false, 200, ⟨4200, 31, 3200, 30⟩⟩ = true := by decide

/-! ## 2. Which stream it names (D2) -/

structure Stream where
  id : Nat
  /-- 0 when unknown -/
  rate : Nat
deriving Repr, DecidableEq, Inhabited

inductive Network | wifi | ethernet | mobile | vpn | other
deriving Repr, DecidableEq

def headroom : Network → Nat
  | .wifi | .ethernet => 70
  | _ => 60

/-- A known bitrate within the headroom of what was measured. -/
def fits (n : Network) (speed : Nat) (s : Stream) : Bool :=
  decide (0 < s.rate) && decide (s.rate * 100 ≤ speed * headroom n)

/-- The offer on the loading screen: the first in the picker's order that is lighter than the file and fits, or none. -/
def offer (n : Network) (speed file : Nat) (l : List Stream) : Option Stream :=
  l.find? fun s => decide (s.rate < file) && fits n speed s

theorem offer_fits {n speed file l s} (h : offer n speed file l = some s) :
    s.rate < file ∧ 0 < s.rate ∧ s.rate * 100 ≤ speed * headroom n := by
  have := List.find?_some h
  simpa [fits] using this

/-- Nothing the picker puts before the offer would have done. -/
theorem offer_is_best {n speed file l s} (h : offer n speed file l = some s) :
    ∃ before after, l = before ++ s :: after ∧ ∀ x ∈ before, ¬ (x.rate < file ∧ fits n speed x = true) := by
  obtain ⟨_, before, after, hl, hb⟩ := List.find?_eq_some_iff_append.mp h
  refine ⟨before, after, hl, fun x hx => ?_⟩
  have := hb x hx
  simp only [Bool.not_eq_eq_eq_not, Bool.not_true, Bool.and_eq_false_iff, decide_eq_false_iff_not] at this
  rintro ⟨h1, h2⟩
  rcases this with h | h
  · exact h h1
  · rw [h2] at h; exact absurd h (by decide)

theorem silent_when_nothing_fits {n speed file l} (h : ∀ s ∈ l, fits n speed s = false) :
    offer n speed file l = none := by
  simp only [offer, List.find?_eq_none]
  intro s hs; simp [h s hs]

/-! ### What the page sends: not every stream, only those an offer could name -/

/-- `veraLadder`'s first step: in the picker's order, each one lighter than all before it (and than what plays). -/
def records (below : Nat) : List Stream → List Stream
  | [] => []
  | s :: t => if 0 < s.rate ∧ s.rate < below then s :: records s.rate t else records below t

/-- Whatever the connection turns out to be, the records name the same stream as the whole list. -/
theorem records_same_offer (n speed) (l : List Stream) :
    ∀ file, offer n speed file (records file l) = offer n speed file l := by
  induction l with
  | nil => intro file; rfl
  | cons s t ih =>
    intro file
    by_cases hk : 0 < s.rate ∧ s.rate < file
    · by_cases hf : fits n speed s = true
      · simp [offer, records, hk, hf]
      · have hf' : fits n speed s = false := by simpa using hf
        have over : speed * headroom n < s.rate * 100 := by
          simp only [fits, Bool.and_eq_false_iff, decide_eq_false_iff_not] at hf'
          omega
        -- (what doesn't fit bounds nothing that does: below `file` and below `s` are the same question)
        have same : (fun x : Stream => decide (x.rate < file) && fits n speed x) =
            (fun x : Stream => decide (x.rate < s.rate) && fits n speed x) := by
          funext x
          by_cases hx : fits n speed x = true
          · have : 0 < x.rate ∧ x.rate * 100 ≤ speed * headroom n := by simpa [fits] using hx
            have h1 : x.rate < s.rate := by omega
            have h2 : x.rate < file := by omega
            simp [h1, h2]
          · simp [hx]
        have := ih s.rate
        simp only [offer] at this ⊢
        simp only [records, hk, and_self, ite_true, List.find?_cons, hf', Bool.and_false]
        rw [same]; exact this
    · have hno : (decide (s.rate < file) && fits n speed s) = false := by
        simp only [fits]
        by_cases h0 : 0 < s.rate
        · have : ¬ s.rate < file := fun h => hk ⟨h0, h⟩
          simp [this]
        · simp [h0]
      have := ih file
      simp only [offer] at this ⊢
      simp only [records, hk, ite_false, List.find?_cons, hno]
      exact this

/-- The second step leaves out one hardly lighter than the last kept (over 85% of it), never the lightest. -/
def thin (last : Nat) : List Stream → List Stream
  | [] => []
  | [s] => [s]
  | s :: u :: t => if s.rate * 100 ≤ last * 85 then s :: thin s.rate (u :: t) else thin last (u :: t)

theorem thin_from_list (l : List Stream) : ∀ last, ∀ s ∈ thin last l, s ∈ l := by
  induction l with
  | nil => intro _ s h; simp [thin] at h
  | cons a t ih =>
    intro last s h
    cases t with
    | nil => simpa [thin] using h
    | cons u t =>
      simp only [thin] at h
      split at h
      · rcases List.mem_cons.mp h with h | h
        · simp [h]
        · exact List.mem_cons_of_mem _ (ih _ s h)
      · exact List.mem_cons_of_mem _ (ih _ s h)

theorem thin_keeps_lightest (l : List Stream) : ∀ last, (thin last l).getLast? = l.getLast? := by
  induction l with
  | nil => intro _; rfl
  | cons a t ih =>
    intro last
    cases t with
    | nil => rfl
    | cons u t =>
      simp only [thin]
      split
      · have := ih a.rate
        rw [List.getLast?_cons, this]; simp [List.getLast?_cons]
      · rw [ih last]; simp [List.getLast?_cons]

theorem records_bounded (l : List Stream) : ∀ b, ∀ s ∈ records b l, 0 < s.rate ∧ s.rate < b := by
  induction l with
  | nil => intro _ s h; simp [records] at h
  | cons a t ih =>
    intro b s h
    simp only [records] at h
    split at h
    · rename_i hk
      rcases List.mem_cons.mp h with h | h
      · subst h; exact hk
      · have := ih _ s h; omega
    · exact ih _ s h

theorem records_last_is_lightest (l : List Stream) :
    ∀ b z, (records b l).getLast? = some z → ∀ s ∈ records b l, z.rate ≤ s.rate := by
  induction l with
  | nil => intro _ _ h; simp [records] at h
  | cons a t ih =>
    intro b z hz s hs
    simp only [records] at hz hs
    split at hz
    · rename_i hk
      simp only [hk, and_self, ite_true] at hs
      by_cases hr : records a.rate t = []
      · simp [hr] at hz hs; simp [hz, hs]
      · have hz' : (records a.rate t).getLast? = some z := by
          rw [List.getLast?_cons] at hz
          cases hg : (records a.rate t).getLast? with
          | none => exact absurd (List.getLast?_eq_none_iff.mp hg) hr
          | some y => simpa [hg] using hz
        rcases List.mem_cons.mp hs with h | h
        · have := records_bounded t _ z (List.mem_of_getLast? hz'); subst h; omega
        · exact ih _ _ hz' s h
    · rename_i hk
      simp only [hk, ite_false] at hs
      exact ih _ _ hz s hs

/-- So when any stream of the whole list would do, there is an offer. -/
theorem thin_keeps_an_offer {n speed file l} (h : (offer n speed file l).isSome) :
    (offer n speed file (thin file (records file l))).isSome := by
  rw [← records_same_offer] at h
  obtain ⟨s, hs⟩ := Option.isSome_iff_exists.mp h
  have hmem : s ∈ records file l := List.mem_of_find?_eq_some hs
  have hf := offer_fits hs
  cases hg : (records file l).getLast? with
  | none => rw [List.getLast?_eq_none_iff.mp hg] at hmem; simp at hmem
  | some z =>
    have hz : z ∈ thin file (records file l) := List.mem_of_getLast? (by rw [thin_keeps_lightest]; exact hg)
    have hle := records_last_is_lightest l file z hg s hmem
    have hb := records_bounded l file z (List.mem_of_getLast? hg)
    simp only [offer, List.find?_isSome]
    refine ⟨z, hz, ?_⟩
    simp only [fits, Bool.and_eq_true, decide_eq_true_eq]
    omega

/-! ### The offer after stops (as before, with the network's headroom and the page's list first) -/

def lightest : List Stream → Option Stream
  | [] => none
  | s :: t => match lightest t with
    | some z => if z.rate < s.rate then some z else some s
    | none => some s

/-- `menu`: the lighter rows of the Quality menu, best first. -/
def stallOffer (n : Network) (speed file : Nat) (ladder menu : List Stream) : Option Stream :=
  offer n speed file ladder <|> menu.find? (fits n speed) <|> lightest (menu.filter (0 < ·.rate)) <|> menu.head?

/-- Where the old rule had something to offer, there still is something. -/
theorem stall_offer_never_lost (n speed file ladder menu) (h : menu ≠ []) :
    (stallOffer n speed file ladder menu).isSome := by
  cases menu with
  | nil => exact absurd rfl h
  | cons a t =>
    simp only [stallOffer, List.head?_cons]
    cases offer n speed file ladder <;> cases List.find? (fits n speed) (a :: t) <;>
      cases lightest (List.filter (0 < ·.rate) (a :: t)) <;> simp

/-! ## 3. The offered link fails (D3) -/

/-- What a replacement may weigh, 0 for no limit: the measured budget, or the tapped stream's own rate when that was
    the last resort over it. -/
def limitOf (budget tapped : Nat) : Nat := if budget = 0 then 0 else max budget tapped

def mayReplace (limit : Nat) (s : Stream) : Bool := limit == 0 || (decide (0 < s.rate) && decide (s.rate ≤ limit))

theorem replacement_never_heavier {budget tapped s} (hb : 0 < budget)
    (h : mayReplace (limitOf budget tapped) s = true) : 0 < s.rate ∧ (s.rate ≤ budget ∨ s.rate ≤ tapped) := by
  have h0 : ¬ budget = 0 := by omega
  have h1 : ¬ max budget tapped = 0 := by omega
  simp only [limitOf, h0, ite_false, mayReplace, Bool.or_eq_true, beq_iff_eq, h1, false_or, Bool.and_eq_true,
    decide_eq_true_eq] at h
  omega

theorem replacement_within_budget {budget tapped s} (hb : 0 < budget) (ht : tapped ≤ budget)
    (h : mayReplace (limitOf budget tapped) s = true) : 0 < s.rate ∧ s.rate ≤ budget := by
  have := replacement_never_heavier hb h
  omega

theorem unknown_never_replaces {budget tapped s} (hb : 0 < budget) (hs : s.rate = 0) :
    mayReplace (limitOf budget tapped) s = false := by
  cases h : mayReplace (limitOf budget tapped) s with
  | false => rfl
  | true => have := replacement_never_heavier hb h; omega

/-- A pick from the Quality menu carries no budget: any copy may stand in, as before. -/
theorem own_pick_as_before (tapped s) : mayReplace (limitOf 0 tapped) s = true := by simp [mayReplace, limitOf]

/-! ## 4. How long a wait lasts (D4) -/

def waitAhead : Nat := 12000
def startAhead : Nat := 5000
def waitCap : Nat := 15000

structure Wait where
  /-- Media3's own rule (1 s to start, 3 s after a stop) is content -/
  ready : Bool
  /-- a stop in the middle, not a start or a seek -/
  stopped : Bool
  /-- this playback came from the loading screen's offer and hasn't begun -/
  fresh : Bool
  /-- the connection is measured slower than the file; false when unknown -/
  slow : Bool
  /-- no more room: loading stopped by itself -/
  full : Bool
  aheadMs : Nat
  waitedMs : Nat
deriving Repr, DecidableEq

def need (w : Wait) : Nat := if w.stopped then (if w.slow then waitAhead else 0) else if w.fresh then startAhead else 0

/-- Nothing more is asked once enough is there, the memory is full or the time is up. -/
def goesOn (w : Wait) : Bool :=
  w.ready && (decide (need w ≤ w.aheadMs) || w.full || decide (waitCap ≤ w.waitedMs))

/-- Never before the player itself would. -/
theorem never_before_ready (w : Wait) (h : w.ready = false) : goesOn w = false := by simp [goesOn, h]

/-- Exactly as before on a start and a seek (without an offer), a fast connection, or an unknown one. -/
theorem otherwise_unchanged (w : Wait) (h1 : w.stopped = false ∨ w.slow = false)
    (h2 : w.stopped = true ∨ w.fresh = false) : goesOn w = w.ready := by
  have hn : need w = 0 := by
    unfold need
    rcases h1 with h | h <;> rcases h2 with h' | h' <;> simp_all
  simp [goesOn, hn]

/-- Never endless: enough there, no more room, or 15 s gone. -/
theorem always_ends (w : Wait) (hr : w.ready = true)
    (h : waitAhead ≤ w.aheadMs ∨ w.full = true ∨ waitCap ≤ w.waitedMs) : goesOn w = true := by
  have hn : need w ≤ waitAhead := by unfold need; split <;> (try split) <;> decide
  simp only [goesOn, hr, Bool.true_and, Bool.or_eq_true, decide_eq_true_eq]
  rcases h with h | h | h
  · left; left; omega
  · left; right; exact h
  · right; exact h

/-- The offer to switch comes at 10 s of one stop, or 2 s into the second. On a connection of `r` for a file of `f`,
    old stops lasted 3 s of video (`3f/r`) and then played for `3f/(f-r)`: together never under 12 s. So a long first
    stop, whose offer comes at 10 s, never makes it later. -/
theorem offer_not_later (f r : Int) (h0 : 0 < r) (h1 : r < f) :
    12 * (r * (f - r)) ≤ 3 * f * (f - r) + 3 * f * r := by
  have _ := h0
  have _ := h1
  have hsq : 0 ≤ (f - 2 * r) * (f - 2 * r) := by
    rcases Int.le_total 0 (f - 2 * r) with h | h
    · exact Int.mul_nonneg h h
    · exact Int.mul_nonneg_of_nonpos_of_nonpos h h
  have e1 : (f - 2 * r) * (f - 2 * r) = f * f - 4 * (r * f) + 4 * (r * r) := by grind
  have e2 : 12 * (r * (f - r)) = 12 * (r * f) - 12 * (r * r) := by grind
  have e3 : 3 * f * (f - r) + 3 * f * r = 3 * (f * f) := by grind
  omega

/-- And a new stop that loads its 12 s of video within those 10 s means the connection was faster than the file. -/
theorem short_stop_means_fast (f r : Nat) (h : waitAhead * f ≤ 10000 * r) (h0 : 0 < f) : f < r := by
  simp only [waitAhead] at h; omega

/-! ## 5. The seconds kept behind (D5) -/

def backMs : Nat := 10000

/-- 10 s of a file, in bytes: a tenth of a Mbit/s is 12,500 bytes a second. -/
def backBytes (file : Nat) : Nat := file * 12500 * 10

/-- `budget` or `file` 0: unknown, and the release's name decides as before (`heavy`: 4K or a remux). -/
def back (budget file : Nat) (heavy : Bool) : Nat :=
  if budget = 0 ∨ file = 0 then (if heavy then 0 else backMs)
  else if backBytes file * 4 < budget then backMs else 0

theorem back_under_a_quarter {budget file heavy} (hb : 0 < budget) (hf : 0 < file) (h : back budget file heavy ≠ 0) :
    backBytes file * 4 < budget := by
  have h1 : ¬ (budget = 0 ∨ file = 0) := by omega
  simp only [back, h1, ite_false] at h
  split at h
  · assumption
  · exact absurd rfl h

theorem back_unknown_as_before (budget file heavy) (h : budget = 0 ∨ file = 0) :
    back budget file heavy = if heavy then 0 else backMs := by simp [back, h]

/-! ## 6. What a switch leaves behind (D6) -/

structure Playing where
  stream : Nat
  /-- lent: the connection chose it, not the viewer. `origin` is what they had chosen, when that's known -/
  lent : Bool
  origin : Option Nat
deriving Repr, DecidableEq

structure Memory where
  remembered : Option Nat
  /-- the language the series goes by -/
  language : Option Nat := none
  blamed : List Nat
  playing : Option Playing
deriving Repr, DecidableEq

def chose (m : Memory) (s : Nat) : Memory := { m with playing := some ⟨s, false, some s⟩ }
def lend (m : Memory) (s : Nat) : Memory := { m with playing := some ⟨s, true, m.playing.bind (·.origin)⟩ }
/-- `heard`: the language of borrowed sound that played at the end, when the player tells (BorrowAudioSpec, choiceAfter; what
    a chosen stream's own file adds to it is there). One that `played` (10 s) and failed later isn't blamed, lent or not. -/
def closed (m : Memory) (played failed : Bool) (heard : Option Nat := none) : Memory := match m.playing with
  | none => m
  | some p => { remembered := if played && !p.lent then some p.stream else m.remembered,
                language := if played then heard.orElse (fun _ => m.language) else m.language,
                blamed := if failed && !played then p.stream :: m.blamed else m.blamed, playing := none }
/-- The stream the next episode is matched to. -/
def nextLike (m : Memory) : Option Nat := m.playing.bind (·.origin)

theorem lent_is_not_remembered (m : Memory) (s : Nat) (played failed : Bool) :
    (closed (lend m s) played failed).remembered = m.remembered := by simp [closed, lend]

/-- The sound they picked under it is their choice all the same; without one, the language stays as it was. -/
theorem lent_keeps_the_language_heard (m : Memory) (s l : Nat) :
    (closed (lend m s) true false (some l)).language = some l ∧
    (closed (lend m s) true false (some l)).remembered = m.remembered := by simp [closed, lend]
theorem lent_alone_leaves_the_language (m : Memory) (s : Nat) (played failed : Bool) :
    (closed (lend m s) played failed).language = m.language := by cases played <;> simp [closed, lend]

theorem lent_failure_blames_only_itself (m : Memory) (s : Nat) :
    (closed (lend m s) false true).blamed = s :: m.blamed := by simp [closed, lend]
theorem lent_that_played_blames_nobody (m : Memory) (s : Nat) (failed : Bool) :
    (closed (lend m s) true failed).blamed = m.blamed := by simp [closed, lend]

theorem next_follows_the_choice (m : Memory) (chosen : Nat) (lends : List Nat) :
    nextLike (lends.foldl lend (chose m chosen)) = some chosen := by
  have gen : ∀ (l : List Nat) (k : Memory), nextLike (l.foldl lend k) = nextLike k := by
    intro l; induction l with
    | nil => intro k; rfl
    | cons a t ih => intro k; rw [List.foldl_cons, ih]; simp [nextLike, lend]
  rw [gen]; rfl

/-- Several switches in a row still leave the memory as it was. -/
theorem lends_leave_memory (m : Memory) (lends : List Nat) (h : lends ≠ []) (played failed : Bool) :
    (closed (lends.foldl lend m) played failed).remembered = m.remembered := by
  have rem : ∀ (l : List Nat) (k : Memory), (l.foldl lend k).remembered = k.remembered := by
    intro l; induction l with
    | nil => intro k; rfl
    | cons a t ih => intro k; rw [List.foldl_cons, ih]; rfl
  obtain ⟨init, z, rfl⟩ : ∃ init z, lends = init ++ [z] := ⟨_, _, (List.dropLast_concat_getLast h).symm⟩
  rw [List.foldl_append]
  simp only [List.foldl_cons, List.foldl_nil]
  rw [lent_is_not_remembered, rem]

/-- What the viewer picks themselves afterwards is remembered again. -/
theorem own_choice_after_is_remembered (m : Memory) (s t : Nat) :
    (closed (chose (lend m s) t) true false).remembered = some t := by simp [closed, chose, lend]

/-! ## Cases for the shipped code -/

def nextRand (s : Nat) : Nat := (s * 1103515245 + 12345) % 2147483648
def rand (n : Nat) : StateM Nat Nat := do
  let s := nextRand (← get)
  set s
  pure (s / 65536 % n)
def oneOf (l : List Nat) : StateM Nat Nat := do pure (l.getD (← rand l.length) 0)
def flip : StateM Nat Bool := do pure ((← rand 2) == 1)
def rarely : StateM Nat Bool := do pure ((← rand 12) == 0)

def networkName : Network → String
  | .wifi => "wifi" | .ethernet => "ethernet" | .mobile => "mobile data" | .vpn => "vpn" | .other => "other"

def near (file : Nat) : StateM Nat Nat := do
  let part ← oneOf [0, 20, 40, 65, 100]
  pure (file * part / 100 + (← rand 3) - 1)

def genMoment : StateM Nat String := do
  let file ← oneOf [0, 40, 100, 200, 250, 603, 200, 250]
  let flowMs ← oneOf [0, 1999, 2000, 2600, 7000]
  let best ← near file
  let steadyMs ← oneOf [0, 999, 1000, 1999, 2000, 5000]
  let steady ← near file
  let flow : Flow := { flowMs, best, steadyMs, steady }
  let ageMs ← oneOf [0, 4999, 5000, 5500, 5500, 9000]
  let started ← rarely
  let offline ← rarely
  let waiting ← rarely
  let dismissed ← rarely
  let m : Moment := { ageMs, started, online := !offline, waiting, dismissed, file, flow }
  pure s!"\{\"age\":{m.ageMs},\"started\":{m.started},\"online\":{m.online},\"waiting\":{m.waiting},\"dismissed\":{m.dismissed},\"file\":{file},\"flow\":{flow.flowMs},\"best\":{flow.best},\"steadyMs\":{flow.steadyMs},\"steady\":{flow.steady},\"measured\":{measured flow},\"slow\":{slowStart m}}"

def ids (l : List Stream) : String := s!"[{",".intercalate (l.map fun s => toString s.id)}]"

def genOffer : StateM Nat String := do
  let mut l : Array Stream := #[]
  for i in [0:(← rand 12) + 1] do
    let unknown ← rarely
    let r ← rand 400
    l := l.push ⟨i, if unknown then 0 else r + 1⟩
  let n := [Network.wifi, .ethernet, .mobile, .vpn, .other].getD (← rand 5) .wifi
  let speed ← rand 400
  let file ← oneOf [90, 200, 400]
  let all := l.toList
  let sent := thin file (records file all)
  let got := match offer n speed file sent with | some s => toString s.id | none => "null"
  pure s!"\{\"net\":\"{networkName n}\",\"speed\":{speed},\"file\":{file},\"rates\":[{",".intercalate (all.map fun s => toString s.rate)}],\"sent\":{ids sent},\"offer\":{got}}"

def genWait : StateM Nat String := do
  let notReady ← rarely
  let stopped ← flip
  let fresh ← flip
  let slow ← flip
  let full ← rarely
  let aheadMs ← oneOf [0, 1000, 3000, 4999, 5000, 11999, 12000, 30000]
  let waitedMs ← oneOf [0, 3000, 14999, 15000, 40000]
  let w : Wait := { ready := !notReady, stopped, fresh, slow, full, aheadMs, waitedMs }
  pure s!"\{\"ready\":{w.ready},\"stopped\":{w.stopped},\"fresh\":{w.fresh},\"slow\":{w.slow},\"full\":{w.full},\"ahead\":{w.aheadMs},\"waited\":{w.waitedMs},\"go\":{goesOn w}}"

def backCases : List String := Id.run do
  let mib := 1048576
  let mut out := []
  for budget in [0, 32 * mib, 64 * mib, 96 * mib, 144 * mib, 192 * mib] do
    for file in [0, 40, 67, 68, 134, 135, 201, 202, 301, 302, 303, 402, 403, 800] do
      for heavy in [false, true] do
        out := out ++ [s!"\{\"budget\":{budget},\"file\":{file},\"heavy\":{heavy},\"back\":{back budget file heavy}}"]
  out

def many (n seed : Nat) (g : StateM Nat String) : String :=
  let (all, _) := (do
    let mut acc : Array String := #[]
    for _ in [0:n] do acc := acc.push (← g)
    pure acc : StateM Nat (Array String)).run seed
  ",\n".intercalate all.toList

end SlowStart

open SlowStart in
def main : IO Unit :=
  IO.println s!"\{\"spec\":\"vera/proofs/SlowStartSpec.lean\",\n\"moments\":[\n{many 500 3 genMoment}],\n\"offers\":[\n{many 300 5 genOffer}],\n\"waits\":[\n{many 300 7 genWait}],\n\"back\":[\n{",\n".intercalate backCases}]}"
