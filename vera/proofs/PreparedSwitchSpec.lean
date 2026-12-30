/-
  The loading screen's button (Android phone): a lighter copy when the connection is too slow, the same quality from another
  server when the server is, and never a copy that didn't answer first.

  What it should do:
    A1  Nothing is offered on a start that is fine, offline, dismissed, or behind the "taking too long" screen.
    A2  A speed measured before counts only when it's surely this network's: measured since the app started on this very
        Wi-Fi or cable, or in the last half hour. What comes in now outweighs it.
    A3  "Another source" is offered once, across the playback and all that take over from it. After that a slow start
        offers a lighter copy, so a wrong guess costs one tap and never goes round.
    A4  A button shows only for a copy that answered with its file, and only if the start is still as bad as when the copy
        was asked. Once shown it isn't replaced by another.
    A5  At most 3 copies are asked for a button and 6 for a playback.
    A6  Two links of one proxy aren't two servers unless their files come from two hosts.

  Code: `playback/VeraSlowStart.kt` (`classifyStartup`: section 1), `VeraNetSpeedCore.peekRaw` (`fresh`),
  `PlaybackHealthEngine.onPrepareSwitchResult` (section 2), `vera/picker/route-health.js` (`prepareSwitchCandidate`: section 3,
  `veraCompareSource`: section 4), `vera/bridge/playback/retry-close.js` (`triesAfter`: section 5).

  `lean --run vera/proofs/PreparedSwitchSpec.lean > vera/test/fixtures/prepared-switch-spec.json` writes the cases
  `VeraPreparedSwitchTest.kt` and `vera/test/picker/prepare-switch.test.mjs` replay through the shipped code.

  Units: speeds in tenths of a Mbit/s, times in ms.
-/

namespace PreparedSwitch

/-! ## 1. What is wrong with this start? (A1, A2, A3) -/

/-- As in SlowStartSpec.lean. -/
structure Flow where
  flowMs : Nat
  best : Nat
  steadyMs : Nat
  steady : Nat
deriving Repr, DecidableEq

/-- A speed measured before this playback. `steadyNet`: Wi-Fi or a cable; mobile data and a VPN stay "the same network" from
    one place to the next. `here`: measured since the app started, on the network it's on now. -/
structure Known where
  speed : Nat
  ageMs : Nat
  steadyNet : Bool
  here : Bool
deriving Repr, DecidableEq

def freshMs : Nat := 30 * 60 * 1000

def fresh (k : Known) : Bool := (k.steadyNet && k.here) || decide (k.ageMs ≤ freshMs)

/-- The speed that may count, 0 for none. -/
def lineOf : Option Known → Nat
  | some k => if fresh k then k.speed else 0
  | none => 0

structure Start where
  ageMs : Nat
  started : Bool
  online : Bool
  waiting : Bool
  dismissed : Bool
  /-- in the small window, or behind the 40 s "taking too long" screen -/
  hidden : Bool
  file : Nat
  flow : Flow
  known : Option Known
  sourceTries : Nat
  /-- false once every other source was asked in vain -/
  altSource : Bool
  lighter : Bool
deriving Repr, DecidableEq

def idle (s : Start) : Bool := s.started || !s.online || s.waiting || s.dismissed || s.hidden || s.file == 0

def measured (f : Flow) : Nat := if 1000 ≤ f.steadyMs then f.steady else f.best

/-- SlowStartSpec.lean's `slowStart`, of a start that isn't `idle`. -/
def tooSlow (s : Start) : Bool :=
  decide (5000 ≤ s.ageMs) && decide (2000 ≤ s.flow.flowMs) && decide (0 < measured s.flow) &&
  (decide (s.flow.best * 100 < s.file * 40) || (decide (2000 ≤ s.flow.steadyMs) && decide (s.flow.steady * 100 < s.file * 65)))

def observedFast (f : Flow) (file : Nat) : Bool :=
  decide (file * 65 ≤ f.best * 100) || (decide (1000 ≤ f.steadyMs) && decide (file * 65 ≤ f.steady * 100))

/-- NetBudgetSpec.lean's `lineCarries`. -/
def lineCarries (file line : Nat) : Bool := decide (0 < line) && decide (file * 9 ≤ line * 10)

inductive Reason | none | knownSlow | zeroBytes | slowServer | slowStart
deriving Repr, DecidableEq

def Reason.source : Reason → Bool | .zeroBytes | .slowServer => true | _ => false

def classify (s : Start) : Reason :=
  if idle s then .none
  else if s.lighter && decide (2000 ≤ s.ageMs) && decide (0 < lineOf s.known) && decide (lineOf s.known * 100 < s.file * 40) &&
      !observedFast s.flow s.file then .knownSlow
  else if s.altSource && s.sourceTries == 0 && decide (6000 ≤ s.ageMs) && s.flow.flowMs == 0 then .zeroBytes
  else if s.altSource && s.sourceTries == 0 && tooSlow s && lineCarries s.file (lineOf s.known) then .slowServer
  else if s.lighter && tooSlow s then .slowStart
  else .none

theorem idle_offers_nothing (s : Start) (h : idle s = true) : classify s = .none := by simp [classify, h]

/-- Each reason holds what its words say. -/
theorem knownSlow_is (s : Start) (h : classify s = .knownSlow) :
    s.lighter = true ∧ 2000 ≤ s.ageMs ∧ (∃ k, s.known = some k ∧ fresh k = true ∧ k.speed * 100 < s.file * 40) ∧
    observedFast s.flow s.file = false := by
  unfold classify at h
  repeat' split at h
  all_goals simp_all
  rename_i hh
  cases hk : s.known with
  | none => simp [hk, lineOf] at hh
  | some k => cases hf : fresh k <;> simp_all [lineOf]

theorem zeroBytes_is (s : Start) (h : classify s = .zeroBytes) :
    s.online = true ∧ 6000 ≤ s.ageMs ∧ s.flow.flowMs = 0 ∧ s.sourceTries = 0 := by
  unfold classify at h
  repeat' split at h
  all_goals simp_all [idle]

theorem slowServer_is (s : Start) (h : classify s = .slowServer) :
    tooSlow s = true ∧ s.sourceTries = 0 ∧ ∃ k, s.known = some k ∧ fresh k = true ∧ s.file * 9 ≤ k.speed * 10 := by
  unfold classify at h
  repeat' split at h
  all_goals simp_all
  rename_i hh
  cases hk : s.known with
  | none => simp [hk, lineOf, lineCarries] at hh
  | some k => cases hf : fresh k <;> simp_all [lineOf, lineCarries]

/-- A stale speed is no speed at all. -/
theorem stale_counts_for_nothing (s : Start) (k : Known) (hk : s.known = some k) (h : fresh k = false) :
    classify s = classify { s with known := none } := by
  simp [classify, idle, tooSlow, lineOf, hk, h]

/-- Yesterday's café: a speed from before the app started, older than half an hour, never counts, also on Wi-Fi. -/
theorem from_before_is_stale (k : Known) (h : k.here = false) (old : freshMs < k.ageMs) : fresh k = false := by
  simp [fresh, h]; omega

theorem mobile_grows_old (k : Known) (h : k.steadyNet = false) (old : freshMs < k.ageMs) : fresh k = false := by
  simp [fresh, h]; omega

/-- (A3) One other source, then no more. -/
theorem second_time_no_source (s : Start) (h : 0 < s.sourceTries) : (classify s).source = false := by
  have h0 : (s.sourceTries == 0) = false := by simp; omega
  unfold classify
  simp only [h0]
  repeat' split
  all_goals simp_all [Reason.source]

/-- ...and a start that is slow still gets its lighter copy. -/
theorem second_time_lighter (s : Start) (h : 0 < s.sourceTries) (hi : idle s = false) (hs : tooSlow s = true)
    (hl : s.lighter = true) : classify s = .knownSlow ∨ classify s = .slowStart := by
  have h0 : (s.sourceTries == 0) = false := by simp; omega
  unfold classify
  simp only [h0]
  repeat' split
  all_goals simp_all

/-! ## 2. The answer comes: does the button show? (A4) -/

/-- What came in still says so. -/
def stillSo (s : Start) : Reason → Bool
  | .none => false
  | .zeroBytes => s.flow.flowMs == 0
  | .knownSlow => !observedFast s.flow s.file
  | .slowServer | .slowStart => tooSlow s

/-- What's on the screen, if anything: the copy's number. -/
def shows (s : Start) (shown : Option Nat) (r : Reason) (copy : Option Nat) : Option Nat :=
  if shown.isSome then shown else if s.started || s.dismissed || !stillSo s r then none else copy

theorem never_swapped (s : Start) (c : Nat) (r : Reason) (copy : Option Nat) : shows s (some c) r copy = some c := by
  simp [shows]

theorem none_answered_none_shown (s : Start) (r : Reason) : shows s none r none = none := by simp [shows]

theorem gone_well_meanwhile (s : Start) (copy : Option Nat) (h : 0 < s.flow.flowMs) : shows s none .zeroBytes copy = none := by
  have : (s.flow.flowMs == 0) = false := by simp; omega
  simp [shows, stillSo, this]

/-! ## 3. Which copy (A4, A5) -/

/-- `unknown`: it took too long, or can't be asked. Play goes on with such a link; a button doesn't promise it. -/
inductive Answer | file | dead | unknown
deriving Repr, DecidableEq

structure Copy where
  id : Nat
  allowed : Bool
  answer : Answer
  /-- answered within the last minute already: asked again for nothing -/
  cached : Bool
deriving Repr, DecidableEq

def perOffer : Nat := 3
def perPlayback : Nat := 6

/-- The first that answers with its file, and how many were asked. -/
def pick (before : Nat) : Nat → List Copy → Option Nat × Nat
  | asked, [] => (none, asked)
  | asked, c :: rest =>
    if !c.allowed then pick before asked rest
    else if c.cached then if c.answer = .file then (some c.id, asked) else pick before asked rest
    else if perOffer ≤ asked ∨ perPlayback ≤ before + asked then (none, asked)
    else if c.answer = .file then (some c.id, asked + 1) else pick before (asked + 1) rest

theorem picked_answered (before : Nat) : ∀ (l : List Copy) (asked i : Nat), (pick before asked l).1 = some i →
    ∃ c ∈ l, c.id = i ∧ c.allowed = true ∧ c.answer = .file := by
  intro l
  induction l with
  | nil => intro asked i h; simp [pick] at h
  | cons c rest ih =>
    intro asked i h
    have up : ∀ a, (pick before a rest).1 = some i → ∃ d ∈ c :: rest, d.id = i ∧ d.allowed = true ∧ d.answer = .file := by
      intro a ha
      obtain ⟨d, hd, hr⟩ := ih a i ha
      exact ⟨d, List.mem_cons_of_mem _ hd, hr⟩
    unfold pick at h
    repeat' split at h
    all_goals first | exact up _ h | (simp at h; done) | exact ⟨c, by simp, by simp_all⟩

theorem asked_bounded (before : Nat) : ∀ (l : List Copy) (asked : Nat), asked ≤ perOffer → before + asked ≤ perPlayback →
    (pick before asked l).2 ≤ perOffer ∧ before + (pick before asked l).2 ≤ perPlayback := by
  intro l
  induction l with
  | nil => intro asked h1 h2; exact ⟨h1, h2⟩
  | cons c rest ih =>
    intro asked h1 h2
    unfold pick
    repeat' split
    all_goals first | exact ih _ h1 h2 | exact ⟨h1, h2⟩ | skip
    all_goals rename_i hn _
    all_goals simp only [not_or, Nat.not_le] at hn
    · exact ⟨hn.1, by omega⟩
    · exact ih _ hn.1 (by omega)

/-! ## 4. Another server? (A6)

  A link's own host, and the host its file came from, 0 when that isn't known. -/

structure Link where
  host : Nat
  final : Nat
  addon : Nat
deriving Repr, DecidableEq

/-- 1: the files come from two hosts. 2: two hosts in the links. 3: one proxy, not known yet. 4: one server, another addon or
    link host, only when nothing comes at all. 0: no other source. -/
def tier (cur cand : Link) (sameServer : Bool) : Nat :=
  if cur.host = 0 ∨ cand.host = 0 then 0
  else if cur.final ≠ 0 ∧ cand.final ≠ 0 ∧ cur.final ≠ cand.final then 1
  else if (cur.final = 0 ∨ cand.final = 0) ∧ cur.host ≠ cand.host then 2
  else if (cur.final = 0 ∨ cand.final = 0) ∧ cur.final ≠ 0 then 3
  else if sameServer ∧ (cur.host ≠ cand.host ∨ cur.addon ≠ cand.addon) then 4 else 0

theorem one_file_host_is_no_other_source (cur cand : Link) (h : cur.final = cand.final) (hk : cur.final ≠ 0) :
    tier cur cand false = 0 := by
  have : cand.final ≠ 0 := h ▸ hk
  simp [tier, h, this]

/-- A proxy's host is never held against the host a file came from. -/
theorem one_proxy_is_asked_first (cur cand : Link) (hh : cur.host = cand.host) (hc : cand.final = 0) :
    tier cur cand false = 0 ∨ tier cur cand false = 3 := by
  unfold tier; repeat' split
  all_goals simp_all

/-! ## 5. How often another source was tried (A3) -/

inductive Switch | source | lighter | retry | ownPick
deriving Repr, DecidableEq

def triesAfter (tries : Nat) : Switch → Nat
  | .source => tries + 1
  | .lighter | .retry => tries
  | .ownPick => 0

theorem no_way_round (tries : Nat) (l : List Switch) (h : 0 < tries) (own : Switch.ownPick ∉ l) : 0 < l.foldl triesAfter tries := by
  induction l generalizing tries with
  | nil => exact h
  | cons s rest ih =>
    simp only [List.mem_cons, not_or] at own
    refine ih _ ?_ own.2
    cases s <;> simp_all [triesAfter]

/-! ## The cases for the code -/

def reasonKey : Reason → String
  | .none => "" | .knownSlow => "known_slow" | .zeroBytes => "zero_bytes" | .slowServer => "slow_server" | .slowStart => "slow_start"

def bit (b : Bool) : String := if b then "1" else "0"

def flows : List Flow :=
  [⟨0, 0, 0, 0⟩, ⟨1900, 30, 900, 30⟩, ⟨2000, 99, 900, 0⟩, ⟨2000, 100, 900, 0⟩, ⟨4000, 120, 2000, 162⟩, ⟨4000, 163, 3000, 160⟩, ⟨3000, 162, 1000, 163⟩]

def knowns : List (Option Known) :=
  [none, some ⟨99, 1000, true, true⟩, some ⟨100, 1000, true, false⟩, some ⟨99, freshMs, false, true⟩,
    some ⟨30, freshMs + 1, true, false⟩, some ⟨30, freshMs + 1, true, true⟩, some ⟨30, freshMs + 1, false, true⟩,
    some ⟨224, 1000, true, false⟩, some ⟨225, 1000, true, false⟩, some ⟨800, freshMs + 1, false, true⟩]

def starts : List Start :=
  [1999, 2000, 4999, 5000, 5999, 6000].flatMap fun ageMs => flows.flatMap fun flow => knowns.flatMap fun known =>
    [0, 1].flatMap fun sourceTries => [(true, true), (false, true), (true, false), (false, false)].map fun (altSource, lighter) =>
      { ageMs, started := false, online := true, waiting := false, dismissed := false, hidden := false, file := 250, flow, known,
        sourceTries, altSource, lighter }

def startJson (s : Start) : String :=
  let k := match s.known with | none => "null" | some k => s!"[{k.speed},{k.ageMs},{bit k.steadyNet},{bit k.here}]"
  s!"[{s.ageMs},[{s.flow.flowMs},{s.flow.best},{s.flow.steadyMs},{s.flow.steady}],{k},{s.sourceTries},{bit s.altSource},{bit s.lighter},\"{reasonKey (classify s)}\"]"

def links : List (Link × Link × Bool) :=
  [⟨0, 0, 1⟩, ⟨1, 0, 1⟩, ⟨1, 1, 1⟩, ⟨1, 5, 1⟩].flatMap fun cur =>
    [⟨0, 0, 1⟩, ⟨1, 0, 1⟩, ⟨1, 0, 2⟩, ⟨2, 0, 1⟩, ⟨1, 5, 1⟩, ⟨1, 5, 2⟩, ⟨2, 5, 1⟩, ⟨1, 6, 1⟩, ⟨2, 2, 2⟩].flatMap fun cand =>
      [false, true].map fun same => (cur, cand, same)

def linkJson : Link × Link × Bool → String
  | (a, b, same) => s!"[[{a.host},{a.final},{a.addon}],[{b.host},{b.final},{b.addon}],{bit same},{tier a b same}]"

end PreparedSwitch

open PreparedSwitch in
def main : IO Unit := do
  IO.println ("{\"starts\":[\n" ++ ",\n".intercalate (starts.map startJson) ++ "\n],\"links\":[\n" ++ ",\n".intercalate (links.map linkJson) ++ "\n]}")
