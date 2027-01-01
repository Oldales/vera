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
    4. Subtitle timing step & size scaling, and skip/Up Next overlay mutual exclusion.
    5. Up Next's place, countdown and "Watch credits", parts skipped on their own, and what the end goes on to.
    6. A watch party's guest waits at the end for the host.
    7. The subtitles a title remembers: only ever a better fit, never another language.
    9. Remove black bars: a picture that opens up is never left cut, and only bars leave the screen.
    10. The layer's clock runs by itself, and picture in picture's time range is placed on it.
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

/-- What is on the screen as the Up Next card comes: the controls and an open sheet both make way for it, as in Android's
    `showUpNext` (`controls.hide()`). Only a finger on the seek bar keeps things as they are. -/
def upNextArrives (scrubbing controlsVisible sheetOpen : Bool) : Bool × Bool :=
  if scrubbing then (controlsVisible, sheetOpen) else (false, false)

/-- So a card that comes is seen, whatever was open (unless locked, or under the gestures guide). -/
theorem up_next_is_seen_as_it_comes (controlsVisible sheetOpen : Bool) :
    let after := upNextArrives false controlsVisible sheetOpen
    showUpNextCard true false after.1 false after.2 false = true := by
  rfl

/-- Nothing moves under a finger on the seek bar. -/
theorem up_next_leaves_scrubbing_alone (controlsVisible sheetOpen : Bool) :
    upNextArrives true controlsVisible sheetOpen = (controlsVisible, sheetOpen) := by
  rfl

/-- The controls go by themselves after a while of playing. `assisted`: VoiceOver or Switch Control is on. -/
def controlsLeave (paused scrubbing sheetOpen guideOpen assisted : Bool) : Bool :=
  !paused && !scrubbing && !sheetOpen && !guideOpen && !assisted

/-- With VoiceOver or Switch Control on, no control goes away on its own. -/
theorem assisted_controls_stay (paused scrubbing sheetOpen guideOpen : Bool) :
    controlsLeave paused scrubbing sheetOpen guideOpen true = false := by
  simp [controlsLeave]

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

/-! ## Section 5: Up Next, skipping and the end of a video (`PlayerActivity.kt` parity, times in ms) -/

/-- Up Next eligibility: never for a watch party's guest, nor with the sleep timer on "End of episode". -/
def upNextEligible (hasNext isGuest : Bool) (countdownSec : Nat) (timer : SleepTimer) : Bool :=
  hasNext && !isGuest && decide (countdownSec > 0) && (timer != .endOfEpisode)

theorem end_of_episode_timer_suppresses_up_next (hasNext isGuest : Bool) (c : Nat) :
    upNextEligible hasNext isGuest c .endOfEpisode = false := by
  simp [upNextEligible]

theorem guest_never_gets_up_next (hasNext : Bool) (c : Nat) (timer : SleepTimer) :
    upNextEligible hasNext true c timer = false := by
  simp [upNextEligible]

/-- Where the card comes: 10 s into the credits (sooner when the countdown wouldn't fit before the end), else `window`
    before the end (0: the card is off). Videos under 30 s have none. -/
def upNextAt (credits : Option Nat) (duration countdownSec window : Nat) : Option Nat :=
  if duration < 30000 then none
  else match credits with
    | some c => some (min (c + 10000) (max c (duration - (countdownSec + 2) * 1000)))
    | none => if window = 0 then none else some (duration - window)

/-- How long before the end the card comes when nobody knows where the credits are (`veraUpNextCardWindowMs`,
    `veraNextCardWindowSec`, `upNextWindow`), in ms: the setting `card`, at most a third of the video, and in a short episode
    the countdown and a second for each minute after the second. Past 15 minutes that grows fast, so 20 minutes have it all. -/
def cardWindow (duration card countdown : Nat) : Nat :=
  if duration < 30000 ∨ card = 0 then 0
  else min (min card (duration / 3)) (countdown + (duration - 120000) / 60 + (duration - 900000) / 7)

/-- What someone picked is never made longer. -/
theorem window_keeps_to_the_setting (d card cd : Nat) : cardWindow d card cd ≤ card := by
  unfold cardWindow; split <;> omega

/-- A longer episode never has a shorter one: no step back at 2, 15 or 20 minutes. -/
theorem window_grows_with_the_episode (d e card cd : Nat) (h : d ≤ e) : cardWindow d card cd ≤ cardWindow e card cd := by
  unfold cardWindow; split <;> split <;> omega

/-- From 20 minutes on the setting counts as it is (its longest is 60 s), whatever the countdown and the speed it plays at. -/
theorem full_setting_from_twenty_minutes (d card cd : Nat) (h : 1200000 ≤ d) (hc : card ≤ 60000) :
    cardWindow d card cd = card := by
  unfold cardWindow; split <;> omega

/-- An episode of 11 minutes: 19 s with the standard 50 s and a countdown of 10 s. It was 50, longer than most of their credits. -/
theorem eleven_minutes : cardWindow 660000 50000 10000 = 19000 := by decide

/-- A credits time counts from 60% of the video to 5 s before its end (`veraValidSegment`, `veraFinished`, `validPart`). -/
def creditsCount (c duration : Nat) : Bool := decide (3 * duration < 5 * c) && decide (c + 5000 ≤ duration)

/-- Two episodes in one file: the credits of the first one on its own (at most `part` long, with up to a fifth of it more in the
    file, for a title card in between) never count as the file's. Half way let them through. -/
theorem first_of_two_never_counts (c part duration : Nat) (hc : c ≤ part) (hd : 2 * part ≤ duration + part / 5) :
    creditsCount c duration = false := by
  unfold creditsCount; simp; omega

/-- With credits times the card never comes before the credits, nor later than 10 s into them. -/
theorem card_comes_in_the_credits (c duration countdown window a : Nat)
    (h : upNextAt (some c) duration countdown window = some a) : c ≤ a ∧ a ≤ c + 10000 := by
  unfold upNextAt at h
  by_cases hd : duration < 30000
  · simp [hd] at h
  · simp [hd] at h
    omega

/-- The card switched off (no credits times): it never comes on its own. -/
theorem card_off_never_comes (duration countdown : Nat) : upNextAt none duration countdown 0 = none := by
  simp [upNextAt]

structure UpNextState where
  isOpen : Bool
  dismissed : Bool
  openedAt : Option Nat
  total : Nat
  left : Nat
  deriving DecidableEq, Repr

def closedUpNext : UpNextState := { isOpen := false, dismissed := false, openedAt := none, total := 0, left := 0 }

/-- Where the card would have to be left behind for "Watch credits" to be forgotten -/
def forgetBefore (st : UpNextState) (at_ : Nat) : Nat :=
  match st.openedAt with
  | some o => min at_ o
  | none => at_

/-- One look at the position. `playableSec`: what's left to play at this speed. -/
def syncUpNext (st : UpNextState) (pos at_ countdownSec playableSec : Nat) : UpNextState :=
  if pos + 2000 < forgetBefore st at_ then closedUpNext
  else if at_ ≤ pos ∧ st.dismissed = false ∧ st.isOpen = false then
    { isOpen := true, dismissed := false, openedAt := some pos,
      total := max 1 (min countdownSec playableSec), left := max 1 (min countdownSec playableSec) }
  else st

/-- Going back to well before the card's place starts it afresh. -/
theorem seek_back_resets_up_next (st : UpNextState) (pos at_ c p : Nat) (h : pos + 2000 < forgetBefore st at_) :
    syncUpNext st pos at_ c p = closedUpNext := by
  simp [syncUpNext, h]

/-- "Watch credits" stays while the video is within 2 s of where the card came, or after it. -/
theorem watch_credits_stays (st : UpNextState) (pos at_ c p : Nat) (hd : st.dismissed = true)
    (h : ¬ pos + 2000 < forgetBefore st at_) : syncUpNext st pos at_ c p = st := by
  simp [syncUpNext, h, hd]

/-- The countdown is never longer than what's left to play. -/
theorem countdown_never_passes_the_end (st : UpNextState) (pos at_ c p : Nat) (hp : 1 ≤ p)
    (hclosed : st.isOpen = false) (hopen : (syncUpNext st pos at_ c p).isOpen = true) :
    (syncUpNext st pos at_ c p).left ≤ p := by
  unfold syncUpNext at *
  by_cases h1 : pos + 2000 < forgetBefore st at_
  · simp [h1, closedUpNext] at hopen
  · by_cases h2 : at_ ≤ pos ∧ st.dismissed = false ∧ st.isOpen = false
    · simp only [h1, h2, ite_false, and_self, ite_true]
      omega
    · simp only [h1, h2, ite_false] at hopen
      simp [hclosed] at hopen

/-- Countdown only decrements and auto-advances while the Up Next card is actually visible. -/
def tickUpNext (st : UpNextState) (cardVisible playing : Bool) : UpNextState × Bool :=
  if !cardVisible || !playing || st.dismissed then (st, false)
  else if st.left > 1 then ({ st with left := st.left - 1 }, false)
  else if st.left == 1 then ({ st with left := 0 }, true)
  else (st, false)

theorem hidden_up_next_card_never_decrements_or_advances (st : UpNextState) (playing : Bool) :
    tickUpNext st false playing = (st, false) := rfl

/-- A locked screen hides the card, so it never goes on by itself before the episode's end. -/
theorem locked_screen_never_counts_down (st : UpNextState) (due dismissed controls sheet guide playing : Bool) :
    tickUpNext st (showUpNextCard due dismissed controls true sheet guide) playing = (st, false) := by
  simp [showUpNextCard, tickUpNext]

inductive AutoSkip where
  | off
  | intro
  | all
  deriving DecidableEq, Repr

/-- Skips a part on its own. Credits that run to the end only after the video played before them (`armed`): a video
    opened in its credits isn't left at once. -/
def skipsItself (mode : AutoSkip) (guest isCredits runsToEnd armed : Bool) : Bool :=
  !guest && (mode == .all || (mode == .intro && !isCredits)) && (!runsToEnd || armed)

theorem guest_never_skips_on_its_own (mode : AutoSkip) (c r a : Bool) : skipsItself mode true c r a = false := by
  simp [skipsItself]

theorem opened_in_credits_never_leaves_at_once (mode : AutoSkip) (g c : Bool) :
    skipsItself mode g c true false = false := by
  simp [skipsItself]

/-- Whether the end (or credits skipped on their own) goes on to the next episode. The card being off doesn't matter. -/
def goesOn (hasNext guest dismissed : Bool) (countdownSec : Nat) (timer : SleepTimer) : Bool :=
  upNextEligible hasNext guest countdownSec timer && !dismissed

theorem watch_credits_ends_here (hasNext guest : Bool) (c : Nat) (timer : SleepTimer) :
    goesOn hasNext guest true c timer = false := by
  simp [goesOn]

theorem end_of_episode_timer_ends_here (hasNext guest dismissed : Bool) (c : Nat) :
    goesOn hasNext guest dismissed c .endOfEpisode = false := by
  simp [goesOn, upNextEligible]

/-! ## Section 6: A watch party's guest at the end of the video -/

inductive EndOutcome where
  | close
  | wait
  deriving DecidableEq, Repr

/-- The host moves everyone on: a guest's player stays until then. -/
def onVideoEnd (guest : Bool) : EndOutcome := if guest then .wait else .close

/-- The party changed (left, ended, or this viewer hosts it now): a player that waited at the end closes. -/
def closesOnPartyChange (wasGuest isGuest waiting : Bool) : Bool := wasGuest && !isGuest && waiting

theorem guest_waits_at_the_end : onVideoEnd true = .wait := rfl

theorem still_guest_keeps_waiting (wasGuest waiting : Bool) : closesOnPartyChange wasGuest true waiting = false := by
  simp [closesOnPartyChange]

theorem leaving_closes_a_waiting_player : closesOnPartyChange true false true = true := rfl

/-! ## Section 7: The subtitles a title remembers (`PlayerTrackController.fitOf`, `SubtitleAutoSpec.lean`'s order) -/

/-- 0: another language, 1: signs only though a full one was picked, 3: the language from elsewhere, 4: just that -/
def savedFit (sameLanguage isSigns wantsSigns sameSource : Bool) : Nat :=
  if !sameLanguage then 0
  else if isSigns && !wantsSigns then 1
  else if isSigns == wantsSigns && sameSource then 4
  else 3

inductive SavedStep where
  | leave
  | off
  | show
  deriving DecidableEq, Repr

/-- `shown`: how well the one that's on fits (none: off). Only ever up the order, and never another language. -/
def savedStep (shown : Option Nat) (best : Nat) : SavedStep :=
  if best > shown.getD 0 then .show
  else if shown = some 0 then .off
  else .leave

theorem another_language_never_stays (best : Nat) : savedStep (some 0) best ≠ .leave := by
  unfold savedStep
  by_cases h : best > 0 <;> simp [h]

theorem the_right_one_stays (best : Nat) (h : best ≤ 4) : savedStep (some 4) best = .leave := by
  have : ¬ best > 4 := by omega
  simp [savedStep, this]

theorem another_language_is_never_shown (isSigns wantsSigns sameSource : Bool) (shown : Option Nat) :
    savedStep shown (savedFit false isSigns wantsSigns sameSource) ≠ .show := by
  cases shown with
  | none => simp [savedStep, savedFit]
  | some n => by_cases h : n = 0 <;> simp [savedStep, savedFit, h]

/-! ## Section 8: Episode switching, auto-skip order, EOF rewind pause, reload track picks, orientation hold -/

/-- Switching episodes is forbidden while closing, for a watch party guest, for an unreleased episode, or for the current one. -/
def canSwitchEpisode (closing isGuest upcoming isCurrent : Bool) : Bool :=
  !closing && !isGuest && !upcoming && !isCurrent

theorem guest_cannot_switch_episode (closing upcoming isCurrent : Bool) :
    canSwitchEpisode closing true upcoming isCurrent = false := by
  simp [canSwitchEpisode]

theorem upcoming_episode_cannot_switch (closing isGuest isCurrent : Bool) :
    canSwitchEpisode closing isGuest true isCurrent = false := by
  simp [canSwitchEpisode]

inductive UpdateAction where
  | autoSkip
  | openUpNext
  | none
  deriving DecidableEq, Repr

/-- Auto-skip runs before Up Next (`PlayerActivity.kt:386`): when credits auto-skip is due,
    it fires before Up Next opens and suppresses it. -/
def updateOrder (skipDue upNextDue : Bool) : UpdateAction :=
  if skipDue then .autoSkip
  else if upNextDue then .openUpNext
  else .none

theorem auto_skip_wins_over_up_next (upNextDue : Bool) :
    updateOrder true upNextDue = .autoSkip := rfl

/-- Seeking back from end-of-episode (e.g. a party guest receiving `pause` then `seek`)
    keeps playback paused when `preservePause` is set. -/
def pauseAfterPlayAgain (wasPaused preservePause : Bool) : Bool :=
  if preservePause then wasPaused else false

theorem party_seek_from_eof_preserves_pause :
    pauseAfterPlayAgain true true = true := rfl

inductive KeptSub where
  | none
  | off
  | track (id : Nat)
  deriving DecidableEq, Repr

/-- Picking a subtitle while a reconnect/reload is still pending updates `keptSubtitle`
    instead of clearing it, so `putBackTracks` applies the user's pick after tracks reload. -/
def keptAfterSubtitlePick (reloading : Bool) (picked : Option Nat) : KeptSub :=
  if !reloading then .none
  else match picked with
    | none => .off
    | some id => .track id

theorem subtitle_pick_during_reload_is_kept (id : Nat) :
    keptAfterSubtitlePick true (some id) = .track id := rfl

theorem subtitle_off_during_reload_is_kept :
    keptAfterSubtitlePick true none = .off := rfl

inductive HeldOrientation where
  | free
  | portrait
  | landscape
  deriving DecidableEq, Repr

/-- Once the physical device rotates into the manually held family, the hold releases so the
    player follows physical rotation again (`PhoneControls.kt:198`). -/
def releaseHeldOrientation (held : HeldOrientation) (devicePortrait deviceLandscape : Bool) : HeldOrientation :=
  match held with
  | .free => .free
  | .portrait => if devicePortrait then .free else .portrait
  | .landscape => if deviceLandscape then .free else .landscape

theorem turning_into_held_portrait_releases_hold (l : Bool) :
    releaseHeldOrientation .portrait true l = .free := rfl

theorem turning_into_held_landscape_releases_hold (p : Bool) :
    releaseHeldOrientation .landscape p true = .free := rfl

theorem opposite_orientation_keeps_hold :
    releaseHeldOrientation .portrait false true = .portrait ∧
    releaseHeldOrientation .landscape true false = .landscape := ⟨rfl, rfl⟩


/-! ## Section 9: Remove black bars (`PictureZoom.kt` parity; the bars come from mpv's video output)

    Bars are in thousandths of the picture's height or width, times in ms. Android measures once; here the video output
    goes on saying when they change, so a film that opens up (IMAX scenes) is never left cut. -/

/-- A difference this small isn't worth moving the picture for. -/
def barSliver : Nat := 4
/-- Wider bars have to stay this long: a dark scene can look like them for a moment. -/
def barHoldMs : Nat := 4000

/-- The same on both sides, or it's a dark edge of this picture rather than bars. -/
def evenBar (one other : Nat) : Nat := min one other

theorem even_bar_is_never_more_than_either (a b : Nat) : evenBar a b ≤ a ∧ evenBar a b ≤ b :=
  ⟨Nat.min_le_left a b, Nat.min_le_right a b⟩

/-- One axis: what is cut now, and wider bars that are waited for: how wide at least, since when, and how wide at last.
    The video output says a width once, so the last one is kept. The time only goes on while the video plays: a paused
    picture says nothing about the next one. -/
structure BarCut where
  cut : Option Nat
  waiting : Option (Nat × Nat × Nat)
  deriving DecidableEq, Repr

def noCut : BarCut := { cut := none, waiting := none }

/-- The video output says the bars are `m` wide. -/
def hearBars (st : BarCut) (m now : Nat) : BarCut :=
  match st.cut with
  | none => { cut := some m, waiting := none }
  | some c =>
    if m + barSliver < c then { cut := some m, waiting := none }
    else if c + barSliver < m then
      match st.waiting with
      | none => { cut := some c, waiting := some (m, now, m) }
      | some (w, since, _) => { cut := some c, waiting := some (min w m, since, m) }
    else { cut := some c, waiting := none }

/-- Looked at once a second: wider bars that stayed are cut. Wider ones still, from later on, have to stay as long. -/
def settleBars (st : BarCut) (now : Nat) : BarCut :=
  match st.waiting with
  | none => st
  | some (w, since, last) =>
    if since + barHoldMs ≤ now then
      { cut := some w, waiting := if w + barSliver < last then some (last, now, last) else none }
    else st

theorem first_bars_are_cut_at_once (m now : Nat) : (hearBars noCut m now).cut = some m := rfl

/-- Whatever was cut before, no more than a sliver of the picture just measured is. -/
theorem hearing_never_leaves_the_picture_cut (st : BarCut) (m now c : Nat)
    (h : (hearBars st m now).cut = some c) : c ≤ m + barSliver := by
  unfold hearBars at h
  split at h
  · simp at h; omega
  · split at h
    · simp at h; omega
    · split at h
      · split at h <;> (simp at h; omega)
      · simp at h; omega

theorem wider_bars_wait (c m now : Nat) (w : Option (Nat × Nat × Nat)) (h : c + barSliver < m) :
    (hearBars { cut := some c, waiting := w } m now).cut = some c := by
  have h' : ¬ m + barSliver < c := by omega
  unfold hearBars
  simp only [h', h, ite_true, ite_false]
  cases w <;> rfl

/-- What is waited for is never wider than the bars just heard of. -/
theorem waiting_is_never_wider_than_heard (st : BarCut) (m now w since last : Nat)
    (h : (hearBars st m now).waiting = some (w, since, last)) : w ≤ m := by
  unfold hearBars at h
  split at h
  · simp at h
  · split at h
    · simp at h
    · split at h
      · split at h
        · simp at h; omega
        · simp at h; omega
      · simp at h

theorem bars_that_did_not_stay_are_not_cut (c w since last now : Nat) (h : now < since + barHoldMs) :
    settleBars { cut := some c, waiting := some (w, since, last) } now = { cut := some c, waiting := some (w, since, last) } := by
  have h' : ¬ since + barHoldMs ≤ now := by omega
  simp [settleBars, h']

/-- The stream is opened again, maybe at another scene: what was waited for has its whole wait to do again. -/
def waitAnew (st : BarCut) (now : Nat) : BarCut :=
  { st with waiting := st.waiting.map fun (w, _, last) => (w, now, last) }

/-- Bars from before never cut the picture sooner than bars that are first seen now, and what is cut stays as it was. -/
theorem waiting_anew_waits_as_long (c w since last from_ now : Nat) (h : now < from_ + barHoldMs) :
    (settleBars (waitAnew { cut := some c, waiting := some (w, since, last) } from_) now).cut = some c := by
  have h' : ¬ from_ + barHoldMs ≤ now := by omega
  simp [waitAnew, settleBars, h']

theorem bars_that_stayed_are_cut (c w since last now : Nat) (h : since + barHoldMs ≤ now) :
    (settleBars { cut := some c, waiting := some (w, since, last) } now).cut = some w := by
  simp [settleBars, h]

/-- Narrower bars for a moment on the way there (a dissolve) don't leave the rest on the screen: bars that stay are all cut
    after two waits, though the video output says nothing more. -/
theorem steady_bars_go_in_the_end (c w since last t1 t2 : Nat) (h1 : since + barHoldMs ≤ t1) (h2 : t1 + barHoldMs ≤ t2) :
    ∃ cut, (settleBars (settleBars { cut := some c, waiting := some (w, since, last) } t1) t2).cut = some cut ∧ last ≤ cut + barSliver := by
  by_cases h : w + barSliver < last
  · exact ⟨last, by simp [settleBars, h1, h2, h], by omega⟩
  · exact ⟨w, by simp [settleBars, h1, h], by omega⟩

/-- How much larger (in thousandths) the video is shown: until the picture between the bars reaches the screen's first
    edge, never smaller than it was and never more than twice. `shown` is the video on the screen, bars included. -/
def barScale (viewW viewH shownW shownH sideways upright : Nat) : Nat :=
  max 1000 (min 2000 (min (viewW * 1000000 / (shownW * (1000 - 2 * sideways)))
                          (viewH * 1000000 / (shownH * (1000 - 2 * upright)))))

theorem bar_scale_is_between_one_and_two (vw vh sw sh s u : Nat) :
    1000 ≤ barScale vw vh sw sh s u ∧ barScale vw vh sw sh s u ≤ 2000 := by
  unfold barScale
  omega

/-- Made larger, the picture between the bars still fits the screen both ways: only bars leave it. -/
theorem only_bars_leave_the_screen (vw vh sw sh s u : Nat) (h : 1000 < barScale vw vh sw sh s u) :
    barScale vw vh sw sh s u * (sw * (1000 - 2 * s)) ≤ vw * 1000000 ∧
    barScale vw vh sw sh s u * (sh * (1000 - 2 * u)) ≤ vh * 1000000 := by
  have hx : barScale vw vh sw sh s u ≤ vw * 1000000 / (sw * (1000 - 2 * s)) := by
    unfold barScale at h ⊢; omega
  have hy : barScale vw vh sw sh s u ≤ vh * 1000000 / (sh * (1000 - 2 * u)) := by
    unfold barScale at h ⊢; omega
  exact ⟨Nat.le_trans (Nat.mul_le_mul_right _ hx) (Nat.div_mul_le_self _ _),
         Nat.le_trans (Nat.mul_le_mul_right _ hy) (Nat.div_mul_le_self _ _)⟩

/-- A 2.39:1 film in a 16:9 file on a 19.5:9 phone: 1.22 times as large, from edge to edge. -/
theorem wide_film_on_a_phone : barScale 2167 1000 1778 1000 0 128 = 1218 := by decide

/-- Subtitles are drawn into the picture, so what is cut below would take them along. Their margin (in 720ths of the
    picture's height) grows by that part, rounded up. `drawn`: the picture's height on the screen, made larger. -/
def subtitleLift (viewH drawn : Nat) : Nat :=
  ((drawn - viewH) * 360 + (drawn - 1)) / drawn

/-- The lift is at least what is cut below (half of what doesn't fit), so a line keeps its own margin above the edge. -/
theorem lifted_subtitles_stay_on_the_screen (viewH drawn : Nat) (h : 0 < drawn) :
    (drawn - viewH) * 360 ≤ subtitleLift viewH drawn * drawn := by
  unfold subtitleLift
  have hm := Nat.mod_lt ((drawn - viewH) * 360 + (drawn - 1)) h
  have hd := Nat.div_add_mod ((drawn - viewH) * 360 + (drawn - 1)) drawn
  rw [Nat.mul_comm] at hd
  omega

theorem uncut_picture_leaves_subtitles_alone (viewH drawn : Nat) (h : drawn ≤ viewH) (hd : 0 < drawn) :
    subtitleLift viewH drawn = 0 := by
  unfold subtitleLift
  have : drawn - viewH = 0 := by omega
  rw [this, Nat.zero_mul, Nat.zero_add]
  exact Nat.div_eq_of_lt (by omega)

/-- The film above on the phone: without it, the usual margin of 22 is all off the screen. -/
theorem wide_film_lift : subtitleLift 1000 1218 = 65 := by decide

/-! ## Section 10: The layer's clock and picture in picture (ms)

    The clock runs with the phone's and is never set: mpv stamps each frame with it (MPVKit's `vo_avfoundation`), so a jump
    in it holds frames back. Picture in picture gets a time range that starts where the video's 0:00 would be on it. -/

def pipRangeStart (clock position : Int) : Int := clock - position

theorem pip_shows_the_place (clock position : Int) : clock - pipRangeStart clock position = position := by
  unfold pipRangeStart; omega

def pipDriftMs : Nat := 250

/-- The window counts on by itself while it plays, and holds its place while paused. -/
def pipNeedsRange (paused : Bool) (clock start sentPosition position : Int) : Bool :=
  let shown := if paused then sentPosition else clock - start
  decide (pipDriftMs < (shown - position).natAbs)

theorem pip_is_left_alone_at_normal_speed (sentClock position elapsed : Int) :
    pipNeedsRange false (sentClock + elapsed) (pipRangeStart sentClock position) position (position + elapsed) = false := by
  unfold pipNeedsRange pipRangeStart
  have : sentClock + elapsed - (sentClock - position) - (position + elapsed) = 0 := by omega
  simp [this]

theorem pip_hears_of_a_jump_while_paused :
    pipNeedsRange true 90000 0 10000 40000 = true := by decide

end PlayerControls
