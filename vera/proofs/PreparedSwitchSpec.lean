/- A2 startup offers and prepared switches (Android phone & TV player: VeraSlowStart.kt, VeraPlayback.kt,
   PlaybackHealthEngine.kt, VeraNetSpeed.kt; page: vera/bridge/plugin-api.js, vera/picker/route-health.js).
   Before frame 1, the loading screen chooses at most one honest offer:
   - known-slow network (~2 s) only when VeraNetSpeed's raw speed is fresh (same handle seen in this run or <= 30 min)
     and no contradicting fast bytes arrived, and strictly below 0.40 x file bitrate;
   - dead / 0-byte server (>= 6 s, online, zero bytes flowed, first source try);
   - slow server on a fast known line (>= 5 s, >= 2 s flowed, slowStart holds, LINE_CARRIED, first source try);
   - lighter copy (fits headroom) or honest lightest fallback (nothing fits headroom);
   - hidden when curtainTimedOut, offline, waiting, dismissed, already playing, or in PiP.
   Before showing any offer, candidates are probed sequentially (512 B Range, max 3 per offer, max 6 per playback, zero
   parallel hedge). A prepared target expires in 60 s and is bound to viewer, 18+ state, and playbackId. -/

namespace PreparedSwitch

/-! ## 1. Offer classification -/

def knownSlowAgeMs : Nat := 2000
def zeroBytesAgeMs : Nat := 6000
def slowStartAgeMs : Nat := 5000
def slowStartFlowMs : Nat := 2000
def freshWifiMaxAgeMs : Nat := 30 * 60 * 1000
def knownSlowPercent : Nat := 40
def obsFastPercent : Nat := 65

def lineCarries (fileTenths knownTenths : Nat) : Bool :=
  decide (0 < fileTenths) && decide (0 < knownTenths) && decide (fileTenths * 9 ≤ knownTenths * 10)

def knownFreshStrict (sameHandleInSession : Bool) (ageMs : Nat) : Bool :=
  sameHandleInSession || decide (ageMs ≤ freshWifiMaxAgeMs)

inductive Reason
  | none
  | knownSlow
  | zeroBytes
  | slowServer
  | slowStart
  deriving DecidableEq, Repr

inductive OfferKind
  | none
  | lighterFit
  | lightestFallback
  | anotherSource
  deriving DecidableEq, Repr

structure StartupInput where
  elapsedMs : Nat
  started : Bool
  online : Bool
  waiting : Bool
  dismissed : Bool
  inPip : Bool
  curtainTimedOut : Bool
  flowingMs : Nat
  fileTenths : Nat
  knownTenths : Nat          -- raw VeraNetSpeed estimate (tenths of Mb/s), 0 if none
  knownSameSession : Bool    -- true only if handle was already observed this app run
  knownAgeMs : Nat
  knownLineFresh : Bool      -- <= 24h same handle (for LINE_CARRIED)
  obsFast : Bool             -- observed bytes >= 0.65 * file
  slowBytes : Bool           -- A1 slowStart byte check (t >= 5s, flowing >= 2s, best < 0.4f or steady < 0.65f)
  sourceTries : Nat          -- "Try another source" taps in this switch chain
  hasAltSource : Bool        -- an alternate-host copy exists
  hasLighter : Bool          -- any lighter copy exists
  hasFittingLighter : Bool   -- at least one lighter copy fits headroom
  deriving DecidableEq

def classifyReason (x : StartupInput) : Reason :=
  if x.started || !x.online || x.waiting || x.dismissed || x.inPip || x.curtainTimedOut || x.fileTenths == 0 then
    .none
  else if x.elapsedMs ≥ knownSlowAgeMs &&
          x.knownTenths > 0 &&
          knownFreshStrict x.knownSameSession x.knownAgeMs &&
          x.knownTenths * 100 < x.fileTenths * knownSlowPercent &&
          !x.obsFast &&
          x.hasLighter then
    .knownSlow
  else if x.elapsedMs ≥ zeroBytesAgeMs &&
          x.flowingMs == 0 &&
          x.sourceTries == 0 &&
          x.hasAltSource then
    .zeroBytes
  else if x.elapsedMs ≥ slowStartAgeMs &&
          x.flowingMs ≥ slowStartFlowMs &&
          x.slowBytes &&
          x.knownLineFresh &&
          lineCarries x.fileTenths x.knownTenths &&
          x.sourceTries == 0 &&
          x.hasAltSource then
    .slowServer
  else if x.elapsedMs ≥ slowStartAgeMs &&
          x.flowingMs ≥ slowStartFlowMs &&
          x.slowBytes &&
          x.hasLighter then
    .slowStart
  else
    .none

def offerFor (r : Reason) (hasLighter hasFittingLighter : Bool) : OfferKind :=
  match r with
  | .none => .none
  | .zeroBytes => .anotherSource
  | .slowServer => .anotherSource
  | .knownSlow | .slowStart =>
    if hasFittingLighter then .lighterFit
    else if hasLighter then .lightestFallback
    else .none

def classifyStartupOffer (x : StartupInput) : OfferKind :=
  offerFor (classifyReason x) x.hasLighter x.hasFittingLighter

theorem timeout_hides_pill (x : StartupInput) (h : x.curtainTimedOut = true) :
    classifyStartupOffer x = .none := by
  simp [classifyStartupOffer, classifyReason, offerFor, h]

theorem knownSlow_requires_fresh_and_not_fast_bytes (x : StartupInput)
    (h : knownFreshStrict x.knownSameSession x.knownAgeMs = false ∨ x.obsFast = true) :
    classifyReason x ≠ .knownSlow := by
  unfold classifyReason
  rcases h with hf | ho
  · simp only [hf, Bool.and_false, Bool.false_and]
    repeat (first | split | contradiction | simp)
  · simp only [ho, Bool.not_true, Bool.and_false, Bool.false_and]
    repeat (first | split | contradiction | simp)

theorem zeroBytes_never_offline_or_flowing (x : StartupInput)
    (h : x.online = false ∨ x.flowingMs > 0 ∨ x.elapsedMs < zeroBytesAgeMs) :
    classifyReason x ≠ .zeroBytes := by
  unfold classifyReason
  rcases h with ho | hf | he
  · simp [ho]
  · have hne : (x.flowingMs == 0) = false := beq_false_of_ne (by omega)
    simp only [hne, Bool.and_false, Bool.false_and]
    repeat (first | split | contradiction | simp)
  · have hlt : ¬ x.elapsedMs ≥ zeroBytesAgeMs := by omega
    simp only [hlt, decide_false, Bool.false_and]
    repeat (first | split | contradiction | simp)

theorem slowServer_requires_line_carries_and_first_try (x : StartupInput)
    (h : classifyReason x = .slowServer) :
    lineCarries x.fileTenths x.knownTenths = true ∧ x.sourceTries = 0 := by
  unfold classifyReason at h
  split at h
  · contradiction
  · split at h
    · contradiction
    · split at h
      · contradiction
      · split at h
        · rename_i hs
          simp only [Bool.and_eq_true, beq_iff_eq] at hs
          exact ⟨hs.1.1.2, hs.1.2⟩
        · split at h <;> contradiction

theorem second_strike_breaks_source_loop (x : StartupInput)
    (ht : x.sourceTries ≥ 1) (hf : x.flowingMs ≥ slowStartFlowMs) :
    classifyStartupOffer x ≠ .anotherSource := by
  have hne : (x.sourceTries == 0) = false := beq_false_of_ne (by omega)
  have hfne : (x.flowingMs == 0) = false := beq_false_of_ne (by unfold slowStartFlowMs at hf; omega)
  have hzr : classifyReason x ≠ .zeroBytes := by
    unfold classifyReason
    simp only [hne, hfne, Bool.and_false, Bool.false_and]
    repeat (first | split | contradiction | simp)
  have hsr : classifyReason x ≠ .slowServer := by
    unfold classifyReason
    simp only [hne, Bool.and_false, Bool.false_and]
    repeat (first | split | contradiction | simp)
  unfold classifyStartupOffer
  cases hr : classifyReason x with
  | none => simp [offerFor]
  | knownSlow => unfold offerFor; cases x.hasFittingLighter <;> cases x.hasLighter <;> simp
  | slowStart => unfold offerFor; cases x.hasFittingLighter <;> cases x.hasLighter <;> simp
  | zeroBytes => exact absurd hr hzr
  | slowServer => exact absurd hr hsr

theorem lightest_fallback_honest (x : StartupInput)
    (hr : classifyReason x = .knownSlow ∨ classifyReason x = .slowStart)
    (hl : x.hasLighter = true) (hnf : x.hasFittingLighter = false) :
    classifyStartupOffer x = .lightestFallback := by
  unfold classifyStartupOffer
  rcases hr with h | h <;> simp [h, offerFor, hl, hnf]

/-! ## 2. Prepared switch cache & probe budgets -/

def preparedTtlMs : Nat := 60000
def maxProbesPerOffer : Nat := 3
def maxProbesPerPlayback : Nat := 6

structure PreparedEntry where
  playbackId : Nat
  viewer : Nat
  adultOn : Bool
  atMs : Nat
  deriving DecidableEq

structure SwitchNow where
  playbackId : Nat
  viewer : Nat
  adultOn : Bool
  own : Bool
  clockMs : Nat
  deriving DecidableEq

def usable (e : PreparedEntry) (n : SwitchNow) : Bool :=
  decide (e.playbackId = n.playbackId) &&
  decide (e.viewer = n.viewer) &&
  decide (e.adultOn = n.adultOn) &&
  n.own &&
  decide (n.clockMs < e.atMs + preparedTtlMs)

theorem prepared_ttl_60s (e : PreparedEntry) (n : SwitchNow) (h : n.clockMs ≥ e.atMs + preparedTtlMs) :
    usable e n = false := by
  have hlt : ¬ n.clockMs < e.atMs + preparedTtlMs := by omega
  simp [usable, hlt]

theorem prepared_viewer_and_adult (e : PreparedEntry) (n : SwitchNow) (h : usable e n = true) :
    e.viewer = n.viewer ∧ e.adultOn = n.adultOn ∧ n.own = true := by
  simp only [usable, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨h.1.1.1.2, h.1.1.2, h.1.2⟩

structure ProbeBudget where
  offerUsed : Nat
  playbackUsed : Nat
  deriving DecidableEq

def ProbeBudget.empty : ProbeBudget := { offerUsed := 0, playbackUsed := 0 }

def ProbeBudget.startOffer (b : ProbeBudget) : ProbeBudget := { b with offerUsed := 0 }

def ProbeBudget.canProbe (b : ProbeBudget) : Bool :=
  decide (b.offerUsed < maxProbesPerOffer) && decide (b.playbackUsed < maxProbesPerPlayback)

def ProbeBudget.step (b : ProbeBudget) : ProbeBudget :=
  if b.canProbe then
    { offerUsed := b.offerUsed + 1, playbackUsed := b.playbackUsed + 1 }
  else b

theorem probe_budget_bounded (b : ProbeBudget)
    (ho : b.offerUsed ≤ maxProbesPerOffer) (hp : b.playbackUsed ≤ maxProbesPerPlayback) :
    (b.step).offerUsed ≤ maxProbesPerOffer ∧ (b.step).playbackUsed ≤ maxProbesPerPlayback := by
  unfold ProbeBudget.step
  split
  · rename_i hc
    simp only [ProbeBudget.canProbe, Bool.and_eq_true, decide_eq_true_eq] at hc
    exact ⟨Nat.succ_le_of_lt hc.1, Nat.succ_le_of_lt hc.2⟩
  · exact ⟨ho, hp⟩

theorem startOffer_preserves_playback (b : ProbeBudget)
    (hp : b.playbackUsed ≤ maxProbesPerPlayback) :
    (b.startOffer).offerUsed = 0 ∧ (b.startOffer).playbackUsed ≤ maxProbesPerPlayback :=
  ⟨rfl, hp⟩

inductive ProbeStatus
  | alive
  | dead
  deriving DecidableEq

def pickFirstAlive (probe : Nat → ProbeStatus) : List Nat → Option Nat
  | [] => none
  | c :: rest => match probe c with
    | .alive => some c
    | .dead => pickFirstAlive probe rest

theorem dead_candidates_no_offer (probe : Nat → ProbeStatus) : ∀ (cs : List Nat),
    (∀ c ∈ cs, probe c ≠ .alive) → pickFirstAlive probe cs = none
  | [], _ => rfl
  | c :: rest, h => by
    have hc := h c (by simp)
    unfold pickFirstAlive
    cases hp : probe c with
    | alive => exact absurd hp hc
    | dead => exact dead_candidates_no_offer probe rest (fun d hd => h d (by simp [hd]))

end PreparedSwitch
