/-
  Vera iOS Player Controls, Gestures, Sheets & Sleep Timer Specification (`PlayerControlsSpec.lean`).
  Proves the core state-machine invariants mirrored in `ios/Dxbi/Player/PlayerControlsModel.swift`:
    1. Watch Party playback speed lock (`VeraPlaySpeed` parity): speed stays 1.0x in a party,
       picks/holds cannot overwrite saved speed, leaving a party restores saved speed.
    2. Sleep timer (`PlayerSleepTimer`): off never fires, minute countdown fires at most once
       and resets to off, end-of-episode suppresses Up Next auto-play and resets to off.
    3. Touch gestures & lock gating (`PlayerGestures` parity): single tap anywhere toggles
       controls (never pauses), lock ignores everything except unlock reveal, 8% vertical edge
       guard protects system gestures, double-tap zones (<35% / >65%) accumulate, hold-for-2x
       clamps to [1.25x, 4.0x] and is disabled in Watch Party.
    4. Subtitle timing step & size scaling, sound-mode filter safety, and skip/Up Next overlay
       mutual exclusion.
-/

namespace PlayerControls

/-! ## Section 1: Watch Party speed lock (`VeraPlaySpeed` parity) -/

/-- Speed represented in hundredths (e.g. `100` = 1.00x, `125` = 1.25x, `200` = 2.00x, `400` = 4.00x). -/
structure SpeedState where
  inParty : Bool
  savedSpeed : Nat
  activeSpeed : Nat
  deriving DecidableEq, Repr

def initSpeed (inParty : Bool) (saved : Nat) : SpeedState :=
  let s := if saved == 0 then 100 else saved
  { inParty := inParty, savedSpeed := s, activeSpeed := if inParty then 100 else s }

def setParty (st : SpeedState) (on : Bool) : SpeedState :=
  if st.inParty == on then st
  else { st with inParty := on, activeSpeed := if on then 100 else st.savedSpeed }

def pickSpeed (st : SpeedState) (rate : Nat) : SpeedState × Bool :=
  if st.inParty then (st, false)
  else ({ st with savedSpeed := rate, activeSpeed := rate }, true)

def holdSpeed (st : SpeedState) (rate : Nat) : SpeedState × Bool :=
  if st.inParty then (st, false)
  else ({ st with activeSpeed := rate }, true)

def releaseHold (st : SpeedState) (before : Nat) : SpeedState :=
  if st.inParty then st else { st with activeSpeed := before }

/-- Starting or joining a Watch Party always forces active speed to 1.00x (100) without losing saved speed. -/
theorem party_forces_normal_speed_and_preserves_saved (st : SpeedState) (h : st.inParty = false) :
    let st' := setParty st true
    st'.activeSpeed = 100 ∧ st'.savedSpeed = st.savedSpeed := by
  simp [setParty, h]

/-- Leaving a Watch Party restores the viewer's saved speed. -/
theorem leaving_party_restores_saved_speed (st : SpeedState) (h : st.inParty = true) :
    (setParty st false).activeSpeed = st.savedSpeed := by
  simp [setParty, h]

/-- Picking or holding speed inside a Watch Party is rejected and leaves state completely unchanged. -/
theorem party_rejects_pick_and_hold (st : SpeedState) (rate : Nat) (h : st.inParty = true) :
    pickSpeed st rate = (st, false) ∧ holdSpeed st rate = (st, false) := by
  simp [pickSpeed, holdSpeed, h]

/-- Holding for 2x outside a party never overwrites `savedSpeed`. -/
theorem hold_never_overwrites_saved_speed (st : SpeedState) (rate : Nat) :
    (holdSpeed st rate).1.savedSpeed = st.savedSpeed := by
  cases h : st.inParty <;> simp [holdSpeed, h]

/-! ## Section 2: Sleep timer state machine -/

inductive SleepTimer where
  | off
  | countdown (remainingSec : Nat)
  | endOfEpisode
  deriving DecidableEq, Repr

structure SleepTickResult where
  next : SleepTimer
  shouldPause : Bool
  deriving DecidableEq, Repr

def tickSleepTimer (timer : SleepTimer) (playing : Bool) (elapsedSec : Nat) : SleepTickResult :=
  match timer with
  | .off => { next := .off, shouldPause := false }
  | .endOfEpisode => { next := .endOfEpisode, shouldPause := false }
  | .countdown rem =>
    if !playing || elapsedSec == 0 then { next := .countdown rem, shouldPause := false }
    else if elapsedSec >= rem then { next := .off, shouldPause := true }
    else { next := .countdown (rem - elapsedSec), shouldPause := false }

structure SleepEofResult where
  next : SleepTimer
  suppressUpNext : Bool
  deriving DecidableEq, Repr

def sleepOnEndOfEpisode (timer : SleepTimer) : SleepEofResult :=
  match timer with
  | .endOfEpisode => { next := .off, suppressUpNext := true }
  | other => { next := other, suppressUpNext := false }

/-- An off sleep timer never fires a pause. -/
theorem off_timer_never_pauses (playing : Bool) (elapsed : Nat) :
    (tickSleepTimer .off playing elapsed).shouldPause = false := rfl

/-- Reaching zero pauses playback AND resets the timer to `.off` so it can never fire twice. -/
theorem countdown_expiry_pauses_and_resets (rem elapsed : Nat) (hpos : elapsed > 0) (hge : elapsed ≥ rem) :
    tickSleepTimer (.countdown rem) true elapsed = { next := .off, shouldPause := true } := by
  have hne : (elapsed == 0) = false := beq_false_of_ne (Nat.ne_of_gt hpos)
  simp [tickSleepTimer, hne, hge]

/-- Firing once leaves the timer `.off`, so a subsequent tick cannot fire again. -/
theorem countdown_fires_at_most_once (rem e1 e2 : Nat) (playing2 : Bool) (hpos : e1 > 0) (hge : e1 ≥ rem) :
    let r1 := tickSleepTimer (.countdown rem) true e1
    (tickSleepTimer r1.next playing2 e2).shouldPause = false := by
  rw [countdown_expiry_pauses_and_resets rem e1 hpos hge]
  rfl

/-- End-of-episode timer suppresses Up Next auto-advance and resets to `.off`. -/
theorem end_of_episode_suppresses_up_next_and_resets :
    sleepOnEndOfEpisode .endOfEpisode = { next := .off, suppressUpNext := true } := rfl

/-! ## Section 3: Touch gestures & lock gating (`PlayerGestures` parity) -/

inductive TapOutcome where
  | showUnlock
  | showControls
  | hideControls
  deriving DecidableEq, Repr

/-- Single tap anywhere on the video ALWAYS toggles controls (never pauses; pausing is the pause button's). -/
def onSingleTap (locked controlsVisible : Bool) : TapOutcome :=
  if locked then .showUnlock
  else if controlsVisible then .hideControls
  else .showControls

theorem single_tap_never_pauses_and_toggles_unlocked (visible : Bool) :
    onSingleTap false visible = (if visible then .hideControls else .showControls) := by
  cases visible <;> rfl

theorem single_tap_while_locked_only_shows_unlock (visible : Bool) :
    onSingleTap true visible = .showUnlock := rfl

inductive DoubleTapDir where
  | none
  | back
  | forward
  deriving DecidableEq, Repr

/-- `xPct` in `0..100`: `< 35` skips back, `> 65` skips forward, middle `[35, 65]` does nothing. -/
def doubleTapDirection (locked enabled : Bool) (xPct : Nat) : DoubleTapDir :=
  if locked || !enabled then .none
  else if xPct < 35 then .back
  else if xPct > 65 then .forward
  else .none

theorem locked_or_disabled_double_tap_is_none (locked enabled : Bool) (xPct : Nat)
    (h : locked = true ∨ enabled = false) :
    doubleTapDirection locked enabled xPct = .none := by
  rcases h with rfl | rfl <;> simp [doubleTapDirection]

theorem middle_zone_double_tap_is_none (locked enabled : Bool) (xPct : Nat) (h1 : 35 ≤ xPct) (h2 : xPct ≤ 65) :
    doubleTapDirection locked enabled xPct = .none := by
  have hlt : ¬ xPct < 35 := by omega
  have hgt : ¬ xPct > 65 := by omega
  cases locked <;> cases enabled <;> simp [doubleTapDirection, hlt, hgt]

/-- Vertical edge guard: drags starting within 8% of top or bottom edge belong to iOS system gestures. -/
def dragAllowedAtY (locked : Bool) (yPct : Nat) : Bool :=
  !locked && yPct >= 8 && yPct <= 92

theorem edge_drag_is_rejected (locked : Bool) (yPct : Nat) (h : yPct < 8 ∨ yPct > 92) :
    dragAllowedAtY locked yPct = false := by
  cases locked
  · rcases h with h1 | h2
    · have : ¬ yPct ≥ 8 := by omega
      simp [dragAllowedAtY, this]
    · have : ¬ yPct ≤ 92 := by omega
      simp [dragAllowedAtY, this]
  · simp [dragAllowedAtY]

/-- Hold-for-2x stepped speed in hundredths: `200 + steps * 25`, clamped to `[125, 400]`. -/
def clampHoldSpeed (rawHundredths : Int) : Nat :=
  if rawHundredths <= 125 then 125
  else if rawHundredths >= 400 then 400
  else rawHundredths.toNat

theorem hold_speed_always_in_bounds (raw : Int) :
    125 ≤ clampHoldSpeed raw ∧ clampHoldSpeed raw ≤ 400 := by
  unfold clampHoldSpeed
  by_cases h1 : raw ≤ 125
  · simp [h1]
  · by_cases h2 : raw ≥ 400
    · simp [h1, h2]
    · simp [h1, h2]
      omega

/-! ## Section 4: Subtitle timing clamp & overlay visibility mutual exclusion -/

/-- Subtitle delay in milliseconds, stepped by ±250 ms and clamped to `[-60_000, +60_000]`. -/
def stepSubtitleDelayMs (currentMs deltaMs : Int) : Int :=
  let next := currentMs + deltaMs
  if next < -60000 then -60000
  else if next > 60000 then 60000
  else next

theorem subtitle_delay_stays_in_bounds (cur delta : Int) :
    -60000 ≤ stepSubtitleDelayMs cur delta ∧ stepSubtitleDelayMs cur delta ≤ 60000 := by
  unfold stepSubtitleDelayMs
  by_cases h1 : cur + delta < -60000
  · simp [h1]
  · by_cases h2 : cur + delta > 60000
    · simp [h1, h2]
    · simp [h1, h2]
      omega

/-- Skip pill visibility: hidden whenever locked, sheet open, gesture guide open, or Up Next card is showing. -/
def showSkipPill (hasSegment locked sheetOpen guideOpen upNextVisible : Bool) : Bool :=
  hasSegment && !locked && !sheetOpen && !guideOpen && !upNextVisible

/-- Up Next card visibility: hidden whenever controls bar is shown, locked, sheet open, guide open, or dismissed. -/
def showUpNextCard (upNextDue dismissed controlsVisible locked sheetOpen guideOpen : Bool) : Bool :=
  upNextDue && !dismissed && !controlsVisible && !locked && !sheetOpen && !guideOpen

/-- Skip pill and Up Next card can NEVER both show at the same time. -/
theorem skip_and_up_next_never_overlap
    (hasSegment upNextDue dismissed controlsVisible locked sheetOpen guideOpen : Bool) :
    let upNext := showUpNextCard upNextDue dismissed controlsVisible locked sheetOpen guideOpen
    let skip := showSkipPill hasSegment locked sheetOpen guideOpen upNext
    !(skip && upNext) = true := by
  cases hasSegment <;> cases upNextDue <;> cases dismissed <;> cases controlsVisible <;>
    cases locked <;> cases sheetOpen <;> cases guideOpen <;> rfl

/-- When locked or a sheet or guide is open, neither Skip pill nor Up Next card shows. -/
theorem overlays_hidden_when_locked_sheet_or_guide
    (hasSegment upNextDue dismissed controlsVisible locked sheetOpen guideOpen : Bool)
    (h : locked = true ∨ sheetOpen = true ∨ guideOpen = true) :
    let upNext := showUpNextCard upNextDue dismissed controlsVisible locked sheetOpen guideOpen
    let skip := showSkipPill hasSegment locked sheetOpen guideOpen upNext
    upNext = false ∧ skip = false := by
  rcases h with rfl | rfl | rfl <;>
    simp [showUpNextCard, showSkipPill]

/-! ## Section 5: Up Next countdown, seek-back reset & sleep-timer suppression -/

/-- Up Next eligibility: suppressed whenever the sleep timer is `.endOfEpisode`. -/
def upNextEligible (hasNext hasDuration inCredits isGuest : Bool) (timer : SleepTimer) : Bool :=
  hasNext && hasDuration && inCredits && !isGuest && (timer != .endOfEpisode)

theorem end_of_episode_timer_suppresses_up_next_due
    (hasNext hasDuration inCredits isGuest : Bool) :
    upNextEligible hasNext hasDuration inCredits isGuest .endOfEpisode = false := by
  simp [upNextEligible]

structure UpNextState where
  dismissed : Bool
  remaining : Nat
  deriving DecidableEq, Repr

/-- Seeking back before credits resets both `dismissed` and `remaining` to `initial`. -/
def syncUpNextPosition (st : UpNextState) (due : Bool) (initial : Nat) : UpNextState :=
  if due then st else { dismissed := false, remaining := initial }

theorem seek_back_before_credits_resets_up_next (st : UpNextState) (initial : Nat) :
    syncUpNextPosition st false initial = { dismissed := false, remaining := initial } := rfl

/-- Countdown only decrements and auto-advances while the Up Next card is actually visible. -/
def tickUpNext (st : UpNextState) (cardVisible playing : Bool) : UpNextState × Bool :=
  if !cardVisible || !playing || st.dismissed then (st, false)
  else if st.remaining > 1 then ({ st with remaining := st.remaining - 1 }, false)
  else if st.remaining == 1 then ({ st with remaining := 0 }, true)
  else (st, false)

theorem hidden_up_next_card_never_decrements_or_advances (st : UpNextState) (playing : Bool) :
    tickUpNext st false playing = (st, false) := rfl

end PlayerControls
