/-
  Vera Recommendation System Specification (Lean 4)

  Formalizes Vera's recommendation pipeline (`vera/taste.js`, `vera/search.js`, `vera/ai.js`). Every guarantee
  listed here is a theorem below (names in brackets):

    1. Library item classification [`saved_with_core_lastWatched_still_watchlist`, `dismissed_never_positive_seed`,
       `dropped_never_positive_seed`, `classified_dropped_iff`, `temp_without_activity_not_watched_history`,
       `fallback_usable_not_dismissed_dropped_unmarked`, `dropped_zero_usable_weight`,
       `dismissed_zero_usable_weight`]: a non-removed, non-temp row with no watch activity is a saved watchlist
       seed even when Stremio Core's `AddToLibrary` stamped `lastWatched = now`; a removed/temp row with no
       activity is ignored (never watched history); a dismissed or dropped row never gets positive seed weight,
       neither as an active watch nor through `forYou()`'s `usable` fallback; the dropped lists are exactly the
       rows classified `.dropped` (never a dismissed or unmarked one).
    2. One dismissal rule for library rows and Home signals [`library_dismissed_implies_signal_dismissed`,
       `title_dismissed_implies_signal_dismissed`, `no_signal_not_dismissed`,
       `core_add_to_library_never_clears_dismissal`, `watched_after_dismiss_not_dismissed`,
       `qualifying_dwell_clears_dismissal`, `finished_or_caughtUp_not_dismissed`]: a dismissal is cleared only by
       genuine watch activity over a minute after it, a qualifying (>= 5 s) title-page visit over a minute after
       it, or progress that was already well into the title.
    3. Passive Home signal capture & merge [`short_revisit_never_clears_dismissal`,
       `revisit_within_minute_never_clears_dismissal`, `qualifying_revisit_after_minute_clears`,
       `merge_without_qualifying_dwell_stays_dismissed`, `merge_qualifying_dwell_monotone`,
       `dismissal_boundary_exact_minute`, `dismissal_boundary_past_minute`, `legacy_record_stays_dismissed`,
       `undismissed_long_dwell_interested`, `dismissed_signal_never_interested`, `signalAdj_bounded`]:
       a short revisit (or a cross-device merge of a long old visit with a newer short one) never clears a
       dismissal; the minute boundary is exact.
    4. Candidate eligibility [`in_library_never_recommended`, `hidden_never_recommended`,
       `dismissed_never_recommended`, `adult_never_recommended`, `future_release_never_recommended`,
       `undated_base_eligible`, `fresh_implies_base_eligible`, `fresh_needs_date`].
    5. Two-timescale taste weighting [`saved_marked_bulk_zero_short`, `gate_closed_returns_long`,
       `zero_short_returns_long`, `two_timescale_conserves_mass`, `two_timescale_total_is_long`]: at or below
       `minShortMass` the long weights come back unchanged (never vacuously: `S = 0` is its own theorem); above
       it, with `S > 0`, total mass equals the long-scale mass exactly.
    6. Ordering passes [`demoteCrossRow_length`, `demoteCrossRow_mem`, `demoteCrossRow_partition`,
       `demoteCrossRow_nothing_claimed_id`, `demoteCrossRow_empty_claimed_id`, `spaceStems_length`,
       `pickStep_avoids_collision`, `relFloor_nonneg`, `calibrate_strictly_monotone`, `calibrate_tie_equal`].
    7. Franchise cap (REV 166) [`capStems_sublist`, `capStems_keeps_unstemmed`, `capStems_count_le`,
       `capStemsGo_keeps_room`, `franchiseCap_watched_one`, `franchiseCap_le_two`]: a For you row only drops titles
       (order kept), never one with no franchise stem, and never one whose franchise still has room; it keeps at most
       one title of a franchise the profile already watches and at most two of any other. Franchise keys
       [`franchiseKey_prefix`, `franchiseKey_two`, `franchiseKey_shared_first_two`]: a key is a whole-word prefix of
       the stem; two titles of 3+ words sharing their first two words (neither small), one of them in the row and the
       other in the row or watched (REV 167), get the same key.
    8. Multi-interest cluster scoring & negative taste contrast (RecSys v3) [`clusterFitMax_nil`,
       `clusterFitMax_ge_mem`, `clusterFitMax_append_ge_left`, `clusterFitMax_le_bound`,
       `negativeContrast_zero_neg`, `negativeContrast_bounds`, `negativeContrast_antitone_neg`,
       `negativeContrast_monotone_pos`]: max-cluster affinity preserves every cluster's peak match, and damped
       negative contrast stays within `[0.60, 1.00]`, monotonically softens with negative evidence, and resists
       penalizing genres with strong positive mass.
    9. Time-decayed impression fatigue & explicit feedback [`decayedImpression_zero_if_opened`,
       `decayedImpression_bounds`, `decayedImpression_decays_with_age`, `explicit_disjoint`,
       `explicit_newer_dislike_overrides_like`, `explicit_newer_like_overrides_dislike`,
       `explicit_clear_overrides_like`, `explicit_clear_overrides_dislike`, `explicit_choose_again`,
       `explicit_undo_like`, `explicit_undo_dislike`, `ignored_rating_cap`]. Passive impression fatigue
       decays monotonically toward zero with elapsed days (`14 / (14 + ageDays)`). A new choice wins over
       earlier choices and clears. Undo leaves neither choice active. Ignored prompts stop counting at three.
       The watch diary's listener [`listener_only_on_saved_vote`, `silent_means_unchanged`,
       `heard_is_the_new_vote`, `diary_mirrors_the_signal`, `refused_call_is_silent`] hears of a saved like,
       dislike or clear and of nothing else, with the answer that stands afterwards.
   10. Magnitude-anchored decision calibration [`anchoredCal_le_maxRaw`, `anchoredCal_monotone_raw`,
       `anchoredCal_bounds`]: anchoring percentile stretch by the batch ceiling `maxRaw` guarantees a weak batch can
       never inflate above its own highest raw score.
   11. Exploration slot protection [`insertExplore_preserves_topK`, `insertExplore_length`]: serendipity/exploration
       picks never displace the top-`k` precision anchors.
   12. Series rewatch detection [`seriesRewatch_single_pass_false`, `seriesRewatch_single_episode_false`,
       `seriesRewatch_low_time_false`]: single-pass watches, single-episode loops, and low watch-time totals never
       trigger a series rewatch boost.
   13. For you after a pull (REV 167) [`pull_hides_older`, `rebuilt_shown`, `pull_other_viewer`,
       `account_switch_forgets`]: after a viewer's pull-to-refresh a list made before it never shows again, however
       late it syncs; the list made after it always shows; a pull on one profile changes nothing for another, and an
       account switch forgets every pull.
-/

namespace VeraRecommendation

-- ============================================================================
-- 1. Home signals (`vera/search.js` noteForYouSignal / addSharedForYouSignals, `vera/taste.js`)
-- ============================================================================

structure HomeSignal where
  seen                : Nat
  opens               : Nat
  dwellMs             : Nat   -- the longest single visit (max over visits and devices)
  openAtMs            : Nat   -- the newest visit, whatever its length
  qualifyingDwellAtMs : Nat   -- the newest visit whose own dwell was >= 5 s (0: none, or a legacy record)
  dismissedAt         : Nat   -- 0 if never dismissed
  deriving DecidableEq, Repr

def minuteMs : Nat := 60000
def qualifyingDwellMs : Nat := 5000
def dwellCapMs : Nat := 1800000

/-- The one dismissal test shared by signals and library rows: dismissed, and no qualifying visit over a minute
    after it. Mirrors `veraSearch.tasteSignalActivelyDismissed`. -/
def activelyDismissedAt (dismissedAt qualifyingDwellAt : Nat) : Bool :=
  decide (0 < dismissedAt) && !decide (dismissedAt + minuteMs < qualifyingDwellAt)

def signalActivelyDismissed (s : HomeSignal) : Bool :=
  activelyDismissedAt s.dismissedAt s.qualifyingDwellAtMs

/-- A title-page visit of `ms` at `now` (`noteForYouSignal`, kind "dwell"). `qualifyingDwellAt` moves only when this
    visit's own (rounded, capped) dwell is >= 5 s. -/
def noteDwell (s : HomeSignal) (now ms : Nat) : HomeSignal :=
  let own := min ms dwellCapMs
  { s with
    opens := s.opens + 1
    dwellMs := max s.dwellMs own
    openAtMs := now
    qualifyingDwellAtMs := if qualifyingDwellMs ≤ own then now else s.qualifyingDwellAtMs }

/-- Two devices' records of one title (`addSharedForYouSignals`): counts add, times and dwell take the most. -/
def mergeSignals (a b : HomeSignal) : HomeSignal :=
  { seen := a.seen + b.seen
    opens := a.opens + b.opens
    dwellMs := max a.dwellMs b.dwellMs
    openAtMs := max a.openAtMs b.openAtMs
    qualifyingDwellAtMs := max a.qualifyingDwellAtMs b.qualifyingDwellAtMs
    dismissedAt := max a.dismissedAt b.dismissedAt }

inductive SignalClass where
  | dismissed
  | interested
  | passedOver
  | neutral
  deriving DecidableEq, Repr

def classifySignal (s : HomeSignal) : SignalClass :=
  if signalActivelyDismissed s then .dismissed
  else if s.dwellMs >= 5000 then .interested
  else if (s.opens == 0 && s.seen >= 4) || (s.opens >= 1 && s.dwellMs < 2500) then .passedOver
  else .neutral

/-- Signal score adjustment in milli-units (-500 .. +500). -/
def signalAdjMilli (s : HomeSignal) : Int :=
  if signalActivelyDismissed s then -500
  else if s.dwellMs >= 5000 then 80
  else if s.opens >= 1 && s.dwellMs < 2500 then -100
  else if s.opens == 0 && s.seen >= 5 then -240
  else if s.opens == 0 && s.seen == 4 then -160
  else if s.opens == 0 && s.seen == 3 then -80
  else 0

theorem short_revisit_never_clears_dismissal (s : HomeSignal) (now ms : Nat)
    (hShort : ms < qualifyingDwellMs) (hDis : signalActivelyDismissed s = true) :
    signalActivelyDismissed (noteDwell s now ms) = true := by
  have hOwn : ¬ (qualifyingDwellMs ≤ min ms dwellCapMs) := by
    simp only [qualifyingDwellMs, dwellCapMs] at hShort ⊢; omega
  have hq : (noteDwell s now ms).qualifyingDwellAtMs = s.qualifyingDwellAtMs := by
    simp [noteDwell, hOwn]
  have hd : (noteDwell s now ms).dismissedAt = s.dismissedAt := rfl
  simp only [signalActivelyDismissed, hq, hd]
  exact hDis

theorem revisit_within_minute_never_clears_dismissal (s : HomeSignal) (now ms : Nat)
    (hWithin : now ≤ s.dismissedAt + minuteMs) (hDis : signalActivelyDismissed s = true) :
    signalActivelyDismissed (noteDwell s now ms) = true := by
  have hd : (noteDwell s now ms).dismissedAt = s.dismissedAt := rfl
  have hq : (noteDwell s now ms).qualifyingDwellAtMs ≤ s.dismissedAt + minuteMs := by
    simp only [signalActivelyDismissed, activelyDismissedAt, Bool.and_eq_true, Bool.not_eq_true',
      decide_eq_true_eq, decide_eq_false_iff_not] at hDis
    simp only [noteDwell]
    split <;> omega
  simp only [signalActivelyDismissed, activelyDismissedAt, Bool.and_eq_true, Bool.not_eq_true',
    decide_eq_true_eq, decide_eq_false_iff_not] at hDis ⊢
  rw [hd]
  exact ⟨hDis.1, by omega⟩

theorem qualifying_revisit_after_minute_clears (s : HomeSignal) (now ms : Nat)
    (hLong : qualifyingDwellMs ≤ ms) (hAfter : s.dismissedAt + minuteMs < now) :
    signalActivelyDismissed (noteDwell s now ms) = false := by
  have hOwn : qualifyingDwellMs ≤ min ms dwellCapMs := by
    simp only [qualifyingDwellMs, dwellCapMs] at hLong ⊢; omega
  have hq : (noteDwell s now ms).qualifyingDwellAtMs = now := by
    simp [noteDwell, hOwn]
  have hd : (noteDwell s now ms).dismissedAt = s.dismissedAt := rfl
  simp only [signalActivelyDismissed, activelyDismissedAt, hq, hd]
  simp [hAfter]

/-- The cross-device bug: an old long visit on one device, a dismissal, and a newer short visit on another.
    Without a qualifying visit after the merged dismissal, the merge stays dismissed whatever `dwellMs`/`openAt`. -/
theorem merge_without_qualifying_dwell_stays_dismissed (a b : HomeSignal)
    (hD : 0 < max a.dismissedAt b.dismissedAt)
    (hA : a.qualifyingDwellAtMs ≤ max a.dismissedAt b.dismissedAt + minuteMs)
    (hB : b.qualifyingDwellAtMs ≤ max a.dismissedAt b.dismissedAt + minuteMs) :
    signalActivelyDismissed (mergeSignals a b) = true := by
  have hq : (mergeSignals a b).qualifyingDwellAtMs ≤ (mergeSignals a b).dismissedAt + minuteMs := by
    simp only [mergeSignals]; omega
  have hd : 0 < (mergeSignals a b).dismissedAt := hD
  simp only [signalActivelyDismissed, activelyDismissedAt, Bool.and_eq_true, Bool.not_eq_true',
    decide_eq_true_eq, decide_eq_false_iff_not]
  exact ⟨hd, by omega⟩

theorem merge_qualifying_dwell_monotone (a b : HomeSignal) :
    a.qualifyingDwellAtMs ≤ (mergeSignals a b).qualifyingDwellAtMs ∧
    b.qualifyingDwellAtMs ≤ (mergeSignals a b).qualifyingDwellAtMs := by
  simp only [mergeSignals]; omega

theorem dismissal_boundary_exact_minute (s : HomeSignal)
    (hD : 0 < s.dismissedAt) (hQ : s.qualifyingDwellAtMs = s.dismissedAt + minuteMs) :
    signalActivelyDismissed s = true := by
  simp [signalActivelyDismissed, activelyDismissedAt, hD, hQ]

theorem dismissal_boundary_past_minute (s : HomeSignal)
    (hQ : s.qualifyingDwellAtMs = s.dismissedAt + minuteMs + 1) :
    signalActivelyDismissed s = false := by
  simp [signalActivelyDismissed, activelyDismissedAt, hQ]

/-- A record from before `qualifyingDwellAt` existed reads it as 0: its dismissal stands whatever its dwell. -/
theorem legacy_record_stays_dismissed (s : HomeSignal)
    (hD : 0 < s.dismissedAt) (hLegacy : s.qualifyingDwellAtMs = 0) :
    signalActivelyDismissed s = true := by
  simp [signalActivelyDismissed, activelyDismissedAt, hD, hLegacy]

theorem undismissed_long_dwell_interested (s : HomeSignal)
    (hNo : s.dismissedAt = 0) (hDwell : 5000 ≤ s.dwellMs) :
    classifySignal s = .interested := by
  have h : signalActivelyDismissed s = false := by simp [signalActivelyDismissed, activelyDismissedAt, hNo]
  simp [classifySignal, h, hDwell]

theorem dismissed_signal_never_interested (s : HomeSignal)
    (h : signalActivelyDismissed s = true) :
    classifySignal s = .dismissed ∧ signalAdjMilli s < 0 := by
  simp [classifySignal, signalAdjMilli, h]

theorem signalAdj_bounded (s : HomeSignal) :
    -500 ≤ signalAdjMilli s ∧ signalAdjMilli s ≤ 500 := by
  unfold signalAdjMilli
  repeat (split <;> first | omega | skip)

-- ============================================================================
-- 2. Library item classification & the unified dismissal rule
-- ============================================================================

inductive WatchStage where
  | none
  | started
  | partway
  | caughtUp
  | finished
  | watched
  deriving DecidableEq, Repr

structure LibraryEntry where
  isFilm            : Bool
  removed           : Bool
  temp              : Bool
  hasLastWatched    : Bool   -- NOTE: Stremio Core's AddToLibrary sets this to now!
  lastWatchedMs     : Nat
  engagedMilli      : Nat    -- veraWatch.engaged * 1000 (0..1000)
  timesWatched      : Nat
  overallTimeMs     : Nat
  timeOffsetMs      : Nat
  durationMs        : Nat
  hasWatchedBits    : Bool
  flaggedWatched    : Bool
  unmarked          : Bool
  rewatched         : Bool
  stage             : WatchStage
  shareMilli        : Nat    -- 0..1000
  seenEpisodes      : Nat
  ageDays           : Nat
  deriving DecidableEq, Repr

inductive SeedClass where
  | activeWatch   -- positive watched seed (engaged > 0, not dismissed)
  | savedIntent   -- positive watchlist seed (0.45 weight), even if Core stamped lastWatched
  | dropped       -- negative signal: partial watch (<10%) of a title with a duration, >= 2 days old
  | dismissed     -- dismissed on Home and not cleared (`isDismissed`)
  | unmarked      -- explicitly marked not watched
  | ignored       -- removed/temp with no watch activity, or watched too little to say anything
  deriving DecidableEq, Repr

/-- Whether an item has any real watch/mark activity (independent of Core's `AddToLibrary` `lastWatched`).
    Mirrors `veraSearch.tasteHasWatchActivity`. -/
def hasWatchActivity (x : LibraryEntry) : Bool :=
  x.engagedMilli > 0 || x.timesWatched > 0 || x.overallTimeMs > 0 ||
  x.timeOffsetMs >= 1000 || x.hasWatchedBits || x.flaggedWatched

/-- Finished, caught up, rewatched or well into it: a dismissal never sticks to such a title. -/
def progressProtected (x : LibraryEntry) : Bool :=
  x.stage == .watched || x.stage == .finished || x.stage == .caughtUp || x.rewatched ||
  (if x.isFilm then decide (500 ≤ x.shareMilli) else decide (2 < x.seenEpisodes) || decide (350 ≤ x.shareMilli))

/-- Genuine watching over a minute after the dismissal (Core's synthetic `AddToLibrary` stamp has no activity). -/
def watchedSince (x : LibraryEntry) (dismissedAt : Nat) : Bool :=
  hasWatchActivity x && x.hasLastWatched && decide (dismissedAt + minuteMs < x.lastWatchedMs)

/-- Mirrors `veraSearch.tasteIsDismissed(item, signal)`: the signal's dismissal, not cleared by a qualifying visit,
    genuine watching since, or protected progress. -/
def isDismissed (x : LibraryEntry) (s : HomeSignal) : Bool :=
  signalActivelyDismissed s && !watchedSince x s.dismissedAt && !progressProtected x

/-- Membership of `veraSearch.activeDismissedIds`: a title with a signal and maybe a library row. -/
def titleDismissed (s : HomeSignal) : Option LibraryEntry → Bool
  | none   => signalActivelyDismissed s
  | some x => isDismissed x s

/-- Mirrors `veraSearch.tasteIsDropped` (`Number(item.state.duration) > 0` included). -/
def isDropped (x : LibraryEntry) : Bool :=
  x.engagedMilli == 0 &&
  !x.flaggedWatched &&
  x.timesWatched == 0 &&
  x.durationMs > 0 &&
  x.overallTimeMs > 0 &&
  x.ageDays >= 2

def classifyLibraryItem (x : LibraryEntry) (s : HomeSignal) : SeedClass :=
  if isDismissed x s then .dismissed
  else if x.unmarked then .unmarked
  else if x.engagedMilli > 0 then .activeWatch
  else if !hasWatchActivity x then
    if !x.removed && !x.temp then .savedIntent else .ignored
  else if isDropped x then .dropped
  else .ignored

/-- Watched history in both `forYou()` (`items`) and `tasteSnapshot()` (`watchedImdbIds`): stamped or engaged, and
    with real watch activity. -/
def inWatchedHistory (x : LibraryEntry) : Bool :=
  (x.hasLastWatched || decide (0 < x.engagedMilli)) && hasWatchActivity x

/-- `forYou()`'s `typeDropped` and `tasteSnapshot()`'s `dropped`. -/
def droppedListed (x : LibraryEntry) (s : HomeSignal) : Bool :=
  inWatchedHistory x && classifyLibraryItem x s == .dropped

/-- `forYou()`'s `usable` fallback when no title of the kind has `e > 0`: watched history classified `.ignored`
    (never dismissed, unmarked or dropped), each at `e = 0.1`. -/
def fallbackUsable (x : LibraryEntry) (s : HomeSignal) : Bool :=
  inWatchedHistory x && classifyLibraryItem x s == .ignored

def positiveSeedWeightMilli (c : SeedClass) (engagedMilli : Nat) : Nat :=
  match c with
  | .activeWatch => engagedMilli
  | .savedIntent => 450
  | .dropped     => 0
  | .dismissed   => 0
  | .unmarked    => 0
  | .ignored     => 0

/-- A watched-history row's positive weight in `usable`: `e` with active watches of its kind, else the fallback. -/
def usableSeedWeightMilli (anyActive : Bool) (x : LibraryEntry) (s : HomeSignal) : Nat :=
  if anyActive then positiveSeedWeightMilli (classifyLibraryItem x s) x.engagedMilli
  else if fallbackUsable x s then 100 else 0

theorem library_dismissed_implies_signal_dismissed (x : LibraryEntry) (s : HomeSignal)
    (h : isDismissed x s = true) : signalActivelyDismissed s = true := by
  simp only [isDismissed, Bool.and_eq_true] at h
  exact h.1.1

theorem title_dismissed_implies_signal_dismissed (s : HomeSignal) (row : Option LibraryEntry)
    (h : titleDismissed s row = true) : signalActivelyDismissed s = true := by
  cases row with
  | none => exact h
  | some x => exact library_dismissed_implies_signal_dismissed x s h

theorem no_signal_not_dismissed (s : HomeSignal) (row : Option LibraryEntry) (h : s.dismissedAt = 0) :
    titleDismissed s row = false := by
  have hs : signalActivelyDismissed s = false := by simp [signalActivelyDismissed, activelyDismissedAt, h]
  cases row with
  | none => exact hs
  | some x => simp [titleDismissed, isDismissed, hs]

theorem core_add_to_library_never_clears_dismissal (x : LibraryEntry) (s : HomeSignal)
    (hSig : signalActivelyDismissed s = true)
    (hNoActivity : hasWatchActivity x = false)
    (hNotProtected : progressProtected x = false) :
    isDismissed x s = true := by
  simp [isDismissed, watchedSince, hSig, hNoActivity, hNotProtected]

theorem watched_after_dismiss_not_dismissed (x : LibraryEntry) (s : HomeSignal)
    (hAct : hasWatchActivity x = true) (hHas : x.hasLastWatched = true)
    (hAfter : s.dismissedAt + minuteMs < x.lastWatchedMs) :
    isDismissed x s = false := by
  simp [isDismissed, watchedSince, hAct, hHas, hAfter]

theorem qualifying_dwell_clears_dismissal (x : LibraryEntry) (s : HomeSignal)
    (hQ : s.dismissedAt + minuteMs < s.qualifyingDwellAtMs) :
    isDismissed x s = false ∧ signalActivelyDismissed s = false := by
  have hs : signalActivelyDismissed s = false := by simp [signalActivelyDismissed, activelyDismissedAt, hQ]
  exact ⟨by simp [isDismissed, hs], hs⟩

theorem finished_or_caughtUp_not_dismissed (x : LibraryEntry) (s : HomeSignal)
    (hDone : x.stage = .finished ∨ x.stage = .caughtUp ∨ x.stage = .watched ∨ x.rewatched = true) :
    isDismissed x s = false := by
  have hp : progressProtected x = true := by
    rcases hDone with h | h | h | h <;> simp [progressProtected, h]
  simp [isDismissed, hp]

theorem saved_with_core_lastWatched_still_watchlist (x : LibraryEntry) (s : HomeSignal)
    (hNotDismissed : isDismissed x s = false)
    (hNotUnmarked : x.unmarked = false)
    (hNotRemoved : x.removed = false)
    (hNotTemp : x.temp = false)
    (hNoActivity : hasWatchActivity x = false)
    (_hCoreStamped : x.hasLastWatched = true) :
    classifyLibraryItem x s = .savedIntent ∧
    positiveSeedWeightMilli (classifyLibraryItem x s) x.engagedMilli = 450 := by
  have hEng : x.engagedMilli = 0 := by
    unfold hasWatchActivity at hNoActivity
    cases h : x.engagedMilli with
    | zero => rfl
    | succ k => simp [h] at hNoActivity
  simp [classifyLibraryItem, positiveSeedWeightMilli, hNotDismissed, hNotUnmarked,
    hEng, hNoActivity, hNotRemoved, hNotTemp]

theorem dismissed_never_positive_seed (x : LibraryEntry) (s : HomeSignal) (h : isDismissed x s = true) :
    classifyLibraryItem x s = .dismissed ∧
    positiveSeedWeightMilli (classifyLibraryItem x s) x.engagedMilli = 0 := by
  simp [classifyLibraryItem, positiveSeedWeightMilli, h]

theorem dropped_never_positive_seed (x : LibraryEntry) (s : HomeSignal)
    (hClass : classifyLibraryItem x s = .dropped) :
    positiveSeedWeightMilli (classifyLibraryItem x s) x.engagedMilli = 0 := by
  simp [positiveSeedWeightMilli, hClass]

/-- The dropped lists hold exactly the watched-history rows that are dropped and neither dismissed nor unmarked. -/
theorem classified_dropped_iff (x : LibraryEntry) (s : HomeSignal) :
    classifyLibraryItem x s = .dropped ↔
      (isDismissed x s = false ∧ x.unmarked = false ∧ isDropped x = true) := by
  constructor
  · intro h
    unfold classifyLibraryItem at h
    split at h
    · exact absurd h (by decide)
    · split at h
      · exact absurd h (by decide)
      · split at h
        · exact absurd h (by decide)
        · split at h
          · split at h <;> exact absurd h (by decide)
          · split at h
            · rename_i h1 h2 _ _ h5
              exact ⟨by simpa using h1, by simpa using h2, h5⟩
            · exact absurd h (by decide)
  · rintro ⟨h1, h2, h3⟩
    have hEng : x.engagedMilli = 0 := by
      simp only [isDropped, Bool.and_eq_true, beq_iff_eq] at h3; exact h3.1.1.1.1.1
    have hOv : 0 < x.overallTimeMs := by
      simp only [isDropped, Bool.and_eq_true, decide_eq_true_eq] at h3; exact h3.1.2
    have hAct : hasWatchActivity x = true := by simp [hasWatchActivity, hOv]
    simp [classifyLibraryItem, h1, h2, hEng, hAct, h3]

theorem temp_without_activity_not_watched_history (x : LibraryEntry) (s : HomeSignal)
    (hNoActivity : hasWatchActivity x = false) :
    inWatchedHistory x = false ∧ droppedListed x s = false := by
  simp [inWatchedHistory, droppedListed, hNoActivity]

theorem fallback_usable_not_dismissed_dropped_unmarked (x : LibraryEntry) (s : HomeSignal)
    (h : fallbackUsable x s = true) :
    isDismissed x s = false ∧ x.unmarked = false ∧ isDropped x = false := by
  simp only [fallbackUsable, inWatchedHistory, Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨⟨_, hAct⟩, hc⟩ := h
  unfold classifyLibraryItem at hc
  split at hc
  · exact absurd hc (by decide)
  · rename_i hD
    split at hc
    · exact absurd hc (by decide)
    · rename_i hU
      refine ⟨by simpa using hD, by simpa using hU, ?_⟩
      split at hc
      · exact absurd hc (by decide)
      · split at hc
        · rename_i hNo; simp [hAct] at hNo
        · split at hc
          · exact absurd hc (by decide)
          · rename_i hDr; simpa using hDr

theorem dropped_zero_usable_weight (anyActive : Bool) (x : LibraryEntry) (s : HomeSignal)
    (h : classifyLibraryItem x s = .dropped) :
    usableSeedWeightMilli anyActive x s = 0 := by
  cases anyActive with
  | true => simp [usableSeedWeightMilli, h, positiveSeedWeightMilli]
  | false => simp [usableSeedWeightMilli, fallbackUsable, h]

theorem dismissed_zero_usable_weight (anyActive : Bool) (x : LibraryEntry) (s : HomeSignal)
    (h : isDismissed x s = true) :
    usableSeedWeightMilli anyActive x s = 0 := by
  have hc : classifyLibraryItem x s = .dismissed := (dismissed_never_positive_seed x s h).1
  cases anyActive with
  | true => simp [usableSeedWeightMilli, hc, positiveSeedWeightMilli]
  | false => simp [usableSeedWeightMilli, fallbackUsable, hc]

-- ============================================================================
-- 3. Candidate Eligibility & Exclusion Invariants
-- ============================================================================

structure Candidate where
  inLibrary   : Bool
  inSkip      : Bool
  isDismissed : Bool   -- `titleDismissed`: in `activeDismissedIds` (skip, have, cached rows, Billboard)
  isAdult     : Bool
  hasDate     : Bool
  releaseDay  : Nat
  deriving DecidableEq, Repr

def candidateEligible (c : Candidate) (today : Nat) : Bool :=
  !c.inLibrary && !c.inSkip && !c.isDismissed && !c.isAdult &&
  (!c.hasDate || decide (c.releaseDay ≤ today))

def freshCandidateEligible (c : Candidate) (sinceDay today : Nat) : Bool :=
  candidateEligible c today && c.hasDate && decide (sinceDay ≤ c.releaseDay)

theorem in_library_never_recommended (c : Candidate) (today : Nat) (h : c.inLibrary = true) :
    candidateEligible c today = false := by
  simp [candidateEligible, h]

theorem hidden_never_recommended (c : Candidate) (today : Nat) (h : c.inSkip = true) :
    candidateEligible c today = false := by
  simp [candidateEligible, h]

theorem dismissed_never_recommended (c : Candidate) (today : Nat) (h : c.isDismissed = true) :
    candidateEligible c today = false := by
  simp [candidateEligible, h]

theorem adult_never_recommended (c : Candidate) (today : Nat) (h : c.isAdult = true) :
    candidateEligible c today = false := by
  simp [candidateEligible, h]

theorem future_release_never_recommended (c : Candidate) (today : Nat)
    (hDate : c.hasDate = true) (hFuture : c.releaseDay > today) :
    candidateEligible c today = false := by
  have hNotLe : ¬ (c.releaseDay ≤ today) := Nat.not_le.mpr hFuture
  simp [candidateEligible, hDate, hNotLe]

theorem undated_base_eligible (c : Candidate) (today : Nat)
    (hNoDate : c.hasDate = false) (hL : c.inLibrary = false) (hS : c.inSkip = false)
    (hD : c.isDismissed = false) (hA : c.isAdult = false) :
    candidateEligible c today = true := by
  simp [candidateEligible, hNoDate, hL, hS, hD, hA]

theorem fresh_needs_date (c : Candidate) (sinceDay today : Nat) (hNoDate : c.hasDate = false) :
    freshCandidateEligible c sinceDay today = false := by
  simp [freshCandidateEligible, hNoDate]

theorem fresh_implies_base_eligible (c : Candidate) (sinceDay today : Nat)
    (h : freshCandidateEligible c sinceDay today = true) :
    candidateEligible c today = true ∧ c.hasDate = true ∧ sinceDay ≤ c.releaseDay ∧ c.releaseDay ≤ today := by
  unfold freshCandidateEligible at h
  simp only [Bool.and_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨hBase, hDate⟩, hSince⟩ := h
  refine ⟨hBase, hDate, hSince, ?_⟩
  unfold candidateEligible at hBase
  simp only [Bool.and_eq_true, Bool.or_eq_true, Bool.not_eq_true', decide_eq_true_eq, hDate] at hBase
  exact hBase.2.resolve_left (by decide)

-- ============================================================================
-- 4. Two-Timescale Taste Weighting, the minShortMass Gate & Exact Mass Conservation
-- ============================================================================

structure TasteInput where
  longW   : Nat
  rawShortW : Nat
  saved   : Bool
  marked  : Bool
  bulk    : Bool
  deriving DecidableEq, Repr

def effectiveShortW (x : TasteInput) : Nat :=
  if x.saved || x.marked || x.bulk then 0 else x.rawShortW

def sumNat : List Nat → Nat
  | []      => 0
  | x :: xs => x + sumNat xs

theorem saved_marked_bulk_zero_short (x : TasteInput)
    (h : x.saved = true ∨ x.marked = true ∨ x.bulk = true) :
    effectiveShortW x = 0 := by
  rcases h with h | h | h <;> simp [effectiveShortW, h]

/--
  Integer-scaled mixed weights: with `L = sum(longW)`, `S = sum(shortW)` and `gamma = gammaNum / gammaDen`, each
  item's mixed weight `(1 - gamma) * longW_i + gamma * (L / S) * shortW_i`, multiplied by `gammaDen * S`.
-/
def scaledMixedWeights (xs : List TasteInput) (gammaNum gammaDen L S : Nat) : List Nat :=
  xs.map fun x => (gammaDen - gammaNum) * S * x.longW + gammaNum * L * effectiveShortW x

/-- Mirrors `tasteTwoTimescaleWeights`' gate: `!(L > 0) || !(S > minShortMass)` returns the long weights. -/
def shortGateOpen (L S minShortMass : Nat) : Bool := decide (0 < L) && decide (minShortMass < S)

/-- The weights `tasteTwoTimescaleWeights` returns: the long ones when the gate is shut, else the mixed ones
    (here scaled by `gammaDen * S`). -/
def twoTimescale (xs : List TasteInput) (gammaNum gammaDen minShortMass : Nat) : List Nat :=
  let L := sumNat (xs.map (·.longW))
  let S := sumNat (xs.map effectiveShortW)
  if shortGateOpen L S minShortMass then scaledMixedWeights xs gammaNum gammaDen L S else xs.map (·.longW)

theorem sumNat_map_add (xs : List α) (f g : α → Nat) :
    sumNat (xs.map fun x => f x + g x) = sumNat (xs.map f) + sumNat (xs.map g) := by
  induction xs with
  | nil => simp [sumNat]
  | cons x xs ih =>
    simp [sumNat, ih]
    omega

theorem sumNat_map_mul_left (xs : List α) (c : Nat) (f : α → Nat) :
    sumNat (xs.map fun x => c * f x) = c * sumNat (xs.map f) := by
  induction xs with
  | nil => simp [sumNat]
  | cons x xs ih =>
    simp [sumNat, ih, Nat.mul_add]

theorem gate_closed_returns_long (xs : List TasteInput) (gammaNum gammaDen minShortMass : Nat)
    (hS : sumNat (xs.map effectiveShortW) ≤ minShortMass) :
    twoTimescale xs gammaNum gammaDen minShortMass = xs.map (·.longW) := by
  have h : shortGateOpen (sumNat (xs.map (·.longW))) (sumNat (xs.map effectiveShortW)) minShortMass = false := by
    simp [shortGateOpen]; omega
  simp only [twoTimescale, h]
  rfl

/-- The `S = 0` case on its own (never a vacuous `S > 0`): every short weight is 0 and the long ones come back. -/
theorem zero_short_returns_long (xs : List TasteInput) (gammaNum gammaDen minShortMass : Nat)
    (hS : sumNat (xs.map effectiveShortW) = 0) :
    twoTimescale xs gammaNum gammaDen minShortMass = xs.map (·.longW) :=
  gate_closed_returns_long xs gammaNum gammaDen minShortMass (by omega)

theorem two_timescale_conserves_mass (xs : List TasteInput) (gammaNum gammaDen : Nat)
    (hLe : gammaNum ≤ gammaDen) (hS : sumNat (xs.map effectiveShortW) > 0) :
    let L := sumNat (xs.map (·.longW))
    let S := sumNat (xs.map effectiveShortW)
    sumNat (scaledMixedWeights xs gammaNum gammaDen L S) = gammaDen * S * L ∧
    (0 < gammaDen → sumNat (scaledMixedWeights xs gammaNum gammaDen L S) / (gammaDen * S) = L) := by
  intro L S
  have hSum : sumNat (scaledMixedWeights xs gammaNum gammaDen L S) = gammaDen * S * L := by
    unfold scaledMixedWeights
    rw [sumNat_map_add, sumNat_map_mul_left, sumNat_map_mul_left]
    change (gammaDen - gammaNum) * S * L + gammaNum * L * S = gammaDen * S * L
    have h1 : gammaNum * L * S = gammaNum * S * L := by
      rw [Nat.mul_assoc, Nat.mul_comm L S, ← Nat.mul_assoc]
    rw [h1, ← Nat.add_mul, ← Nat.add_mul, Nat.sub_add_cancel hLe]
  refine ⟨hSum, fun hDen => ?_⟩
  rw [hSum]
  exact Nat.mul_div_cancel_left L (Nat.mul_pos hDen hS)

/-- Whichever branch the gate takes, the total equals the long-scale mass (after the open branch's scaling). -/
theorem two_timescale_total_is_long (xs : List TasteInput) (gammaNum gammaDen minShortMass : Nat)
    (hLe : gammaNum ≤ gammaDen) (hDen : 0 < gammaDen) :
    let L := sumNat (xs.map (·.longW))
    let S := sumNat (xs.map effectiveShortW)
    (shortGateOpen L S minShortMass = true →
      sumNat (twoTimescale xs gammaNum gammaDen minShortMass) / (gammaDen * S) = L) ∧
    (shortGateOpen L S minShortMass = false →
      sumNat (twoTimescale xs gammaNum gammaDen minShortMass) = L) := by
  intro L S
  constructor
  · intro hOpen
    have hS : S > 0 := by
      simp only [shortGateOpen, Bool.and_eq_true, decide_eq_true_eq] at hOpen; omega
    have h := (two_timescale_conserves_mass xs gammaNum gammaDen hLe hS).2 hDen
    simp only [twoTimescale]
    simp only [L, S] at hOpen
    simp only [hOpen, ite_true]
    exact h
  · intro hShut
    simp only [L, S] at hShut
    simp only [twoTimescale, hShut]
    rfl

-- ============================================================================
-- 5. Cross-Row Demotion, Franchise Spacing & Percentile Calibration
-- ============================================================================

/-- Mirrors `veraSearch.demoteCrossRow` in `vera/search.js`. -/
def demoteCrossRow (items : List α) (claimed : α → Bool) : List α :=
  items.filter (fun x => !claimed x) ++ items.filter claimed

theorem demoteCrossRow_length (items : List α) (claimed : α → Bool) :
    (demoteCrossRow items claimed).length = items.length := by
  induction items with
  | nil => simp [demoteCrossRow]
  | cons x xs ih =>
    unfold demoteCrossRow at ih ⊢
    cases h : claimed x <;> simp [h, List.length_append] at ih ⊢ <;> omega

theorem demoteCrossRow_mem (items : List α) (claimed : α → Bool) (x : α) :
    x ∈ demoteCrossRow items claimed ↔ x ∈ items := by
  unfold demoteCrossRow
  simp only [List.mem_append, List.mem_filter]
  cases claimed x <;> simp

/-- Every unclaimed title comes before every claimed one. -/
theorem demoteCrossRow_partition (items : List α) (claimed : α → Bool) :
    ∃ pre post, demoteCrossRow items claimed = pre ++ post ∧
      (∀ x ∈ pre, claimed x = false) ∧ (∀ x ∈ post, claimed x = true) := by
  refine ⟨items.filter (fun x => !claimed x), items.filter claimed, rfl, ?_, ?_⟩
  · intro x hx
    simpa using (List.mem_filter.mp hx).2
  · intro x hx
    exact (List.mem_filter.mp hx).2

theorem demoteCrossRow_nothing_claimed_id (items : List α) (claimed : α → Bool)
    (h : ∀ x ∈ items, claimed x = false) :
    demoteCrossRow items claimed = items := by
  unfold demoteCrossRow
  have h1 : items.filter (fun x => !claimed x) = items := by
    rw [List.filter_eq_self]; intro a ha; simp [h a ha]
  have h2 : items.filter claimed = [] := by
    rw [List.filter_eq_nil_iff]; intro a ha; simp [h a ha]
  rw [h1, h2, List.append_nil]

theorem demoteCrossRow_empty_claimed_id (items : List α) :
    demoteCrossRow items (fun _ => false) = items :=
  demoteCrossRow_nothing_claimed_id items _ (fun _ _ => rfl)

/-- Mirrors `veraSearch.tasteSpaceStems` in `vera/taste.js`. -/
def findFirstIdx (p : α → Bool) : List α → Option Nat
  | []      => none
  | x :: xs => if p x then some 0 else (findFirstIdx p xs).map (· + 1)

def removeAt : List α → Nat → Option (α × List α)
  | [],      _     => none
  | x :: xs, 0     => some (x, xs)
  | x :: xs, n + 1 => (removeAt xs n).map fun (y, rest) => (y, x :: rest)

theorem removeAt_length (xs : List α) (n : Nat) (y : α) (rest : List α)
    (h : removeAt xs n = some (y, rest)) :
    rest.length + 1 = xs.length := by
  induction xs generalizing n rest with
  | nil => simp [removeAt] at h
  | cons x xs ih =>
    cases n with
    | zero =>
      simp [removeAt] at h
      obtain ⟨_, rfl⟩ := h
      simp
    | succ k =>
      simp [removeAt] at h
      cases hRec : removeAt xs k with
      | none => simp [hRec] at h
      | some p =>
        cases p with
        | mk y' rest' =>
          simp [hRec] at h
          rcases h with ⟨_, _, ⟨rfl, rfl⟩, rfl, rfl⟩
          have := ih k rest' hRec
          simp
          omega

/-- The first index satisfying `p` exists whenever some element does, and removing it yields that element. -/
theorem findFirstIdx_some (p : α → Bool) (xs : List α) (h : ∃ y ∈ xs, p y = true) :
    ∃ idx, findFirstIdx p xs = some idx := by
  induction xs with
  | nil => obtain ⟨_, hy, _⟩ := h; simp at hy
  | cons x xs ih =>
    by_cases hx : p x = true
    · exact ⟨0, by simp [findFirstIdx, hx]⟩
    · obtain ⟨y, hy, hpy⟩ := h
      have hyx : y ∈ xs := by
        rcases List.mem_cons.mp hy with rfl | h'
        · exact absurd hpy hx
        · exact h'
      obtain ⟨idx, hidx⟩ := ih ⟨y, hyx, hpy⟩
      exact ⟨idx + 1, by simp [findFirstIdx, hx, hidx]⟩

theorem findFirstIdx_removeAt_ok (p : α → Bool) (xs : List α) (idx : Nat)
    (h : findFirstIdx p xs = some idx) :
    ∃ y rest, removeAt xs idx = some (y, rest) ∧ p y = true := by
  induction xs generalizing idx with
  | nil => simp [findFirstIdx] at h
  | cons x xs ih =>
    by_cases hx : p x = true
    · simp [findFirstIdx, hx] at h
      subst h
      exact ⟨x, xs, by simp [removeAt], hx⟩
    · simp [findFirstIdx, hx] at h
      obtain ⟨k, hk, rfl⟩ := h
      obtain ⟨y, rest, hRem, hy⟩ := ih k hk
      exact ⟨y, x :: rest, by simp [removeAt, hRem], hy⟩

/-- Remove index `idx` if valid, else head (total step for `spaceStems`). -/
def pickStep (rest : List (α × Option Nat)) (recent : List (Option Nat)) :
    Option ((α × Option Nat) × List (α × Option Nat)) :=
  match rest with
  | [] => none
  | x :: xs =>
    let ok := fun (p : α × Option Nat) => p.2.isNone || !recent.contains p.2
    match findFirstIdx ok rest with
    | some idx =>
      match removeAt rest idx with
      | some pair => some pair
      | none      => some (x, xs)
    | none => some (x, xs)

/-- One greedy step: when some title left doesn't collide with the last picks, the step picks one that doesn't. -/
theorem pickStep_avoids_collision (rest : List (α × Option Nat)) (recent : List (Option Nat))
    (chosen : α × Option Nat) (after : List (α × Option Nat))
    (hExists : ∃ p ∈ rest, (p.2.isNone || !recent.contains p.2) = true)
    (h : pickStep rest recent = some (chosen, after)) :
    (chosen.2.isNone || !recent.contains chosen.2) = true := by
  cases rest with
  | nil => simp [pickStep] at h
  | cons x xs =>
    obtain ⟨idx, hIdx⟩ := findFirstIdx_some _ (x :: xs) hExists
    obtain ⟨y, r, hRem, hy⟩ := findFirstIdx_removeAt_ok _ (x :: xs) idx hIdx
    unfold pickStep at h
    dsimp only at h
    rw [hIdx] at h
    dsimp only at h
    rw [hRem] at h
    simp only [Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, _⟩ := h
    exact hy

theorem pickStep_length (rest : List (α × Option Nat)) (recent : List (Option Nat))
    (chosen : α × Option Nat) (after : List (α × Option Nat))
    (h : pickStep rest recent = some (chosen, after)) :
    after.length + 1 = rest.length := by
  cases rest with
  | nil => simp [pickStep] at h
  | cons x xs =>
    unfold pickStep at h
    dsimp only at h
    split at h
    · rename_i idx _
      split at h
      · rename_i pair hRem
        cases pair with
        | mk c a =>
          simp at h
          obtain ⟨rfl, rfl⟩ := h
          exact removeAt_length (x :: xs) idx c a hRem
      · simp at h
        obtain ⟨_, rfl⟩ := h
        simp
    · simp at h
      obtain ⟨_, rfl⟩ := h
      simp

def spaceStemsFuel (fuel : Nat) (rest : List (α × Option Nat)) (recent : List (Option Nat)) (gap : Nat) :
    List α :=
  match fuel with
  | 0 => []
  | k + 1 =>
    match pickStep rest recent with
    | none => []
    | some (chosen, after) =>
      let nextRecent := (recent ++ [chosen.2]).drop ((recent.length + 1) - gap)
      chosen.1 :: spaceStemsFuel k after nextRecent gap

def spaceStems (items : List (α × Option Nat)) (gap : Nat) : List α :=
  spaceStemsFuel items.length items [] gap

theorem spaceStemsFuel_length (rest : List (α × Option Nat)) (recent : List (Option Nat)) (gap : Nat) :
    (spaceStemsFuel rest.length rest recent gap).length = rest.length := by
  generalize hLen : rest.length = n
  induction n generalizing rest recent with
  | zero =>
    cases rest with
    | nil => simp [spaceStemsFuel]
    | cons _ _ => simp at hLen
  | succ k ih =>
    cases rest with
    | nil => simp at hLen
    | cons x xs =>
      unfold spaceStemsFuel
      cases hPick : pickStep (x :: xs) recent with
      | none =>
        -- Impossible: `pickStep` on a non-empty list always returns `some`.
        unfold pickStep at hPick
        dsimp only at hPick
        split at hPick
        · split at hPick <;> simp at hPick
        · simp at hPick
      | some p =>
        have hAfter : p.2.length = k := by
          have h1 := pickStep_length (x :: xs) recent p.1 p.2 hPick
          simp at hLen h1
          omega
        simp [ih p.2 _ hAfter]

theorem spaceStems_length (items : List (α × Option Nat)) (gap : Nat) :
    (spaceStems items gap).length = items.length :=
  spaceStemsFuel_length items [] gap

/-- `blendAndDiversifyForYou`'s calibration floor `relFloor = max(0, 0.6 * base_k)`: never negative, so strongly
    negative Home signals can't invert who may gain by calibration. -/
theorem relFloor_nonneg (x : Int) : max 0 x ≥ 0 := Int.le_max_left 0 x

/--
  Percentile calibration midpoint rank on a sorted array of length `n >= 2`:
  For any tied block `[i, j]` (`i ≤ j < n`), `avgRank2 = i + j` (representing `2 * avgRank`).
  Strictly higher raw score starts at index `i2 > j1`, hence `i1 + j1 < i2 + j2`.
-/
theorem calibrate_strictly_monotone (i1 j1 i2 j2 : Nat)
    (hBlock1 : i1 ≤ j1) (hDisjoint : j1 < i2) (hBlock2 : i2 ≤ j2) :
    i1 + j1 < i2 + j2 := by
  omega

/-- Two titles in the same tied block get the same midpoint rank. -/
theorem calibrate_tie_equal (i1 j1 i2 j2 : Nat) (h : i1 = i2 ∧ j1 = j2) :
    i1 + j1 = i2 + j2 := by
  obtain ⟨rfl, rfl⟩ := h
  rfl

-- ============================================================================
-- 7. Franchise Cap (REV 166)
-- ============================================================================

/-- How many titles of one franchise a For you row keeps: 1 for a franchise the profile already watches, else 2.
    Mirrors `veraTaste.tasteFranchiseCap` in `vera/reco/taste.js`. -/
def franchiseCap (watched : Nat → Bool) (s : Nat) : Nat := if watched s then 1 else 2

/-- Keeps the titles in order, dropping one whose franchise already has `cap s` titles kept; a title with no stem is
    always kept. `kept` holds the stems kept so far. Mirrors `veraTaste.tasteCapStems` in `vera/reco/taste.js`. -/
def capStemsGo (cap : Nat → Nat) : List Nat → List (α × Option Nat) → List (α × Option Nat)
  | _, [] => []
  | kept, (x, none) :: xs => (x, none) :: capStemsGo cap kept xs
  | kept, (x, some s) :: xs =>
    if kept.count s < cap s then (x, some s) :: capStemsGo cap (s :: kept) xs
    else capStemsGo cap kept xs

def capStems (cap : Nat → Nat) (items : List (α × Option Nat)) : List (α × Option Nat) :=
  capStemsGo cap [] items

theorem capStemsGo_sublist (cap : Nat → Nat) (kept : List Nat) (items : List (α × Option Nat)) :
    (capStemsGo cap kept items).Sublist items := by
  induction items generalizing kept with
  | nil => simp [capStemsGo]
  | cons p xs ih =>
    obtain ⟨x, o⟩ := p
    cases o with
    | none => simp only [capStemsGo]; exact (ih kept).cons_cons _
    | some s =>
      simp only [capStemsGo]
      split
      · exact (ih (s :: kept)).cons_cons _
      · exact (ih kept).cons _

/-- The cap only drops titles: what's left is in the same order. -/
theorem capStems_sublist (cap : Nat → Nat) (items : List (α × Option Nat)) :
    (capStems cap items).Sublist items :=
  capStemsGo_sublist cap [] items

theorem capStemsGo_unstemmed (cap : Nat → Nat) (kept : List Nat) (items : List (α × Option Nat)) :
    (capStemsGo cap kept items).filter (fun p => p.2.isNone) = items.filter (fun p => p.2.isNone) := by
  induction items generalizing kept with
  | nil => simp [capStemsGo]
  | cons p xs ih =>
    obtain ⟨x, o⟩ := p
    cases o with
    | none => simp [capStemsGo, ih]
    | some s =>
      simp only [capStemsGo]
      split <;> simp [ih]

/-- A title with no franchise stem is never dropped. -/
theorem capStems_keeps_unstemmed (cap : Nat → Nat) (items : List (α × Option Nat)) :
    (capStems cap items).filter (fun p => p.2.isNone) = items.filter (fun p => p.2.isNone) :=
  capStemsGo_unstemmed cap [] items

theorem capStemsGo_count_le (cap : Nat → Nat) (s : Nat) (kept : List Nat) (items : List (α × Option Nat))
    (h : kept.count s ≤ cap s) :
    kept.count s + ((capStemsGo cap kept items).map (·.2)).count (some s) ≤ cap s := by
  induction items generalizing kept with
  | nil => simpa [capStemsGo] using h
  | cons p xs ih =>
    obtain ⟨x, o⟩ := p
    cases o with
    | none => simpa [capStemsGo] using ih kept h
    | some t =>
      simp only [capStemsGo]
      split
      · rename_i hRoom
        by_cases hts : t = s
        · subst hts
          have h' : (t :: kept).count t ≤ cap t := by simp; omega
          have := ih (t :: kept) h'
          simp at this ⊢
          omega
        · have h' : (t :: kept).count s ≤ cap s := by simp [hts]; exact h
          have := ih (t :: kept) h'
          simp [hts] at this ⊢
          omega
      · exact ih kept h

/-- No franchise has more than `cap s` titles in the row. -/
theorem capStems_count_le (cap : Nat → Nat) (s : Nat) (items : List (α × Option Nat)) :
    ((capStems cap items).map (·.2)).count (some s) ≤ cap s := by
  have := capStemsGo_count_le cap s [] items (by simp)
  simpa [capStems] using this

/-- A franchise the profile already watches gets one title in a row, any other at most two. -/
theorem franchiseCap_watched_one (watched : Nat → Bool) (s : Nat) (items : List (α × Option Nat))
    (h : watched s = true) :
    ((capStems (franchiseCap watched) items).map (·.2)).count (some s) ≤ 1 := by
  have := capStems_count_le (franchiseCap watched) s items
  simpa [franchiseCap, h] using this

theorem franchiseCap_le_two (watched : Nat → Bool) (s : Nat) (items : List (α × Option Nat)) :
    ((capStems (franchiseCap watched) items).map (·.2)).count (some s) ≤ 2 := by
  have := capStems_count_le (franchiseCap watched) s items
  cases hw : watched s <;> simp [franchiseCap, hw] at this <;> omega

/-- A title is dropped only when its franchise already has `cap s` titles kept before it: with room, it's kept. -/
theorem capStemsGo_keeps_room (cap : Nat → Nat) (kept : List Nat) (x : α) (s : Nat) (xs : List (α × Option Nat))
    (h : kept.count s < cap s) :
    capStemsGo cap kept ((x, some s) :: xs) = (x, some s) :: capStemsGo cap (s :: kept) xs := by
  simp [capStemsGo, h]

/-! ### Franchise keys (REV 166, widened in REV 167)
  A stem is its words (`veraTaste.tasteStem`, split on spaces); `small` is `TASTE_FRANCHISE_SMALL_WORDS`; `row` is the
  row's own stems and `all` the row's and the watched titles' stems. -/

def okStem (small : String → Bool) (s : List String) : Bool :=
  3 ≤ s.length && !small (s.getD 0 "") && !small (s.getD 1 "")

/-- A first-two-word root: the first two words of a row stem of 3+ words that another, different stem of 3+ words
    shares, from the row or (REV 167) from the profile's watched titles. Neither word may be a small one. -/
def isPrefixRoot (small : String → Bool) (row all : List (List String)) (p : List String) : Bool :=
  row.any (fun r => okStem small r && r.take 2 == p &&
    all.any (fun s => okStem small s && s != r && s.take 2 == p))

/-- `tasteFranchiseRoots`: every stem of 2+ words, and the first-two-word roots. -/
def isRoot (small : String → Bool) (row all : List (List String)) (q : List String) : Bool :=
  (2 ≤ q.length && all.contains q) || isPrefixRoot small row all q

/-- `tasteFranchiseKey`: the shortest whole-word prefix of 2+ words that is a root, else the stem itself. -/
def keyGo (root : List String → Bool) (stem : List String) : Nat → Nat → List String
  | 0, _ => stem
  | fuel + 1, n =>
    if stem.length < n then stem else if root (stem.take n) then stem.take n else keyGo root stem fuel (n + 1)

def franchiseKey (root : List String → Bool) (stem : List String) : List String :=
  keyGo root stem stem.length 2

theorem keyGo_prefix (root : List String → Bool) (stem : List String) (fuel n : Nat) :
    keyGo root stem fuel n <+: stem := by
  induction fuel generalizing n with
  | zero => exact List.prefix_refl stem
  | succ k ih =>
    simp only [keyGo]
    split
    · exact List.prefix_refl stem
    · split
      · exact List.take_prefix n stem
      · exact ih (n + 1)

/-- A franchise key is a whole-word prefix of the title's stem (or the stem itself). -/
theorem franchiseKey_prefix (root : List String → Bool) (stem : List String) :
    franchiseKey root stem <+: stem :=
  keyGo_prefix root stem stem.length 2

/-- A stem whose first two words are a root gets them as its key. -/
theorem franchiseKey_two (root : List String → Bool) (stem : List String)
    (hLen : 2 ≤ stem.length) (hRoot : root (stem.take 2) = true) :
    franchiseKey root stem = stem.take 2 := by
  unfold franchiseKey
  obtain ⟨k, hk⟩ : ∃ k, stem.length = k + 1 := ⟨stem.length - 1, by omega⟩
  rw [hk, keyGo]
  have h2 : ¬ stem.length < 2 := by omega
  simp [h2, hRoot]

theorem isPrefixRoot_of (small : String → Bool) (row all : List (List String)) (r s : List String)
    (hr : r ∈ row) (hs : s ∈ all) (hne : s ≠ r) (hokR : okStem small r = true) (hokS : okStem small s = true)
    (hp : s.take 2 = r.take 2) :
    isPrefixRoot small row all (r.take 2) = true := by
  unfold isPrefixRoot
  rw [List.any_eq_true]
  refine ⟨r, hr, ?_⟩
  simp only [hokR, Bool.true_and, beq_self_eq_true]
  rw [List.any_eq_true]
  exact ⟨s, hs, by simp [hokS, hne, hp]⟩

/-- A row title and a different title of 3+ words, from the row or watched (REV 167), that share their first two
    words, neither a small word, have the same franchise key. With *One Piece Film Red* watched, *One Piece Film Gold*
    is in a franchise the profile watches, so `franchiseCap_watched_one` keeps one of it. -/
theorem franchiseKey_shared_first_two (small : String → Bool) (row all : List (List String)) (r s : List String)
    (hr : r ∈ row) (hs : s ∈ all) (hne : s ≠ r) (hokR : okStem small r = true) (hokS : okStem small s = true)
    (hp : s.take 2 = r.take 2) :
    franchiseKey (isRoot small row all) s = franchiseKey (isRoot small row all) r := by
  have hRoot : isRoot small row all (r.take 2) = true := by
    unfold isRoot; simp [isPrefixRoot_of small row all r s hr hs hne hokR hokS hp]
  have hLenR : 2 ≤ r.length := by unfold okStem at hokR; simp at hokR; omega
  have hLenS : 2 ≤ s.length := by unfold okStem at hokS; simp at hokS; omega
  rw [franchiseKey_two _ r hLenR hRoot, franchiseKey_two _ s hLenS (hp ▸ hRoot), hp]

-- ============================================================================
-- 8. Multi-Interest Cluster Scoring & Negative Taste Contrast (RecSys v3)
-- ============================================================================

/-- Peak cluster affinity across a viewer's taste clusters (`veraTaste.tasteClusterFit`). -/
def clusterFitMax (scores : List Nat) : Nat :=
  scores.foldl max 0

private theorem foldl_max_init (acc : Nat) (xs : List Nat) :
    acc ≤ xs.foldl max acc := by
  induction xs generalizing acc with
  | nil => exact Nat.le_refl acc
  | cons y ys ih =>
    simp only [List.foldl]
    exact Nat.le_trans (Nat.le_max_left acc y) (ih (max acc y))

private theorem foldl_max_mono (a b : Nat) (xs : List Nat) (h : a ≤ b) :
    xs.foldl max a ≤ xs.foldl max b := by
  induction xs generalizing a b with
  | nil => exact h
  | cons y ys ih =>
    simp only [List.foldl]
    exact ih (max a y) (max b y) (Nat.max_le.mpr ⟨Nat.le_trans h (Nat.le_max_left b y), Nat.le_max_right b y⟩)

private theorem foldl_max_ge_mem (acc : Nat) (xs : List Nat) (x : Nat) (h : x ∈ xs) :
    x ≤ xs.foldl max acc := by
  induction xs generalizing acc with
  | nil => cases h
  | cons y ys ih =>
    simp only [List.foldl]
    rcases List.mem_cons.mp h with rfl | hmem
    · exact Nat.le_trans (Nat.le_max_right acc x) (foldl_max_init (max acc x) ys)
    · exact ih (max acc y) hmem

private theorem foldl_max_le_bound (acc M : Nat) (xs : List Nat) (hAcc : acc ≤ M) (hAll : ∀ x ∈ xs, x ≤ M) :
    xs.foldl max acc ≤ M := by
  induction xs generalizing acc with
  | nil => exact hAcc
  | cons y ys ih =>
    simp only [List.foldl]
    have hy : y ≤ M := hAll y (List.mem_cons_self ..)
    have hys : ∀ x ∈ ys, x ≤ M := fun x hx => hAll x (List.mem_cons_of_mem y hx)
    exact ih (max acc y) (Nat.max_le.mpr ⟨hAcc, hy⟩) hys

theorem clusterFitMax_nil : clusterFitMax [] = 0 := rfl

theorem clusterFitMax_ge_mem (scores : List Nat) (x : Nat) (h : x ∈ scores) :
    x ≤ clusterFitMax scores :=
  foldl_max_ge_mem 0 scores x h

theorem clusterFitMax_append_ge_left (a b : List Nat) :
    clusterFitMax a ≤ clusterFitMax (a ++ b) := by
  unfold clusterFitMax
  rw [List.foldl_append]
  exact foldl_max_init (a.foldl max 0) b

theorem clusterFitMax_le_bound (scores : List Nat) (M : Nat) (hAll : ∀ x ∈ scores, x ≤ M) :
    clusterFitMax scores ≤ M :=
  foldl_max_le_bound 0 M scores (Nat.zero_le M) hAll

/-- Damped negative taste contrast multiplier in milli-units (`[600, 1000]`).
    Mirrors `veraTaste.tasteNegativeContrast` in `vera/reco/taste.js`. -/
def negFloorMilli : Nat := 600

def negativeContrastMilli (pos neg : Nat) : Nat :=
  if neg == 0 then 1000
  else
    let pen := min (1000 - negFloorMilli) ((400 * neg) / (neg + pos + 200))
    1000 - pen

theorem negativeContrast_zero_neg (pos : Nat) :
    negativeContrastMilli pos 0 = 1000 := by
  simp [negativeContrastMilli]

theorem negativeContrast_bounds (pos neg : Nat) :
    negFloorMilli ≤ negativeContrastMilli pos neg ∧ negativeContrastMilli pos neg ≤ 1000 := by
  unfold negativeContrastMilli negFloorMilli
  split
  · omega
  · have hle : min (1000 - 600) (400 * neg / (neg + pos + 200)) ≤ 400 := Nat.min_le_left _ _
    exact ⟨Nat.le_sub_of_add_le (Nat.add_le_add_left hle 600), Nat.sub_le _ _⟩

private theorem div_mono_ratio (c a1 a2 d : Nat) (h : a1 ≤ a2) (hd : 0 < d) :
    (c * a1) / (a1 + d) ≤ (c * a2) / (a2 + d) := by
  have h1 : 0 < a1 + d := by omega
  have h2 : 0 < a2 + d := by omega
  have hcross : (c * a1) * (a2 + d) ≤ (c * a2) * (a1 + d) := by
    have : c * a1 * d ≤ c * a2 * d := Nat.mul_le_mul_right d (Nat.mul_le_mul_left c h)
    have hcomm : c * a1 * a2 = c * a2 * a1 := by
      rw [Nat.mul_assoc, Nat.mul_comm a1 a2, ← Nat.mul_assoc]
    calc
      c * a1 * (a2 + d) = c * a1 * a2 + c * a1 * d := Nat.mul_add ..
      _ = c * a2 * a1 + c * a1 * d := by rw [hcomm]
      _ ≤ c * a2 * a1 + c * a2 * d := Nat.add_le_add_left this _
      _ = c * a2 * (a1 + d) := (Nat.mul_add ..).symm
  have hq : ((c * a1) / (a1 + d)) * (a2 + d) ≤ c * a2 := by
    have hmul : ((c * a1) / (a1 + d)) * (a1 + d) ≤ c * a1 := Nat.div_mul_le_self _ _
    have hstep : (((c * a1) / (a1 + d)) * (a2 + d)) * (a1 + d) ≤ (c * a2) * (a1 + d) := by
      calc
        (((c * a1) / (a1 + d)) * (a2 + d)) * (a1 + d)
            = (((c * a1) / (a1 + d)) * (a1 + d)) * (a2 + d) := by
              rw [Nat.mul_assoc, Nat.mul_comm (a2 + d) (a1 + d), ← Nat.mul_assoc]
        _ ≤ (c * a1) * (a2 + d) := Nat.mul_le_mul_right _ hmul
        _ ≤ (c * a2) * (a1 + d) := hcross
    exact Nat.le_of_mul_le_mul_right hstep h1
  exact (Nat.le_div_iff_mul_le h2).mpr hq

theorem negativeContrast_antitone_neg (pos neg1 neg2 : Nat) (h : neg1 ≤ neg2) :
    negativeContrastMilli pos neg2 ≤ negativeContrastMilli pos neg1 := by
  unfold negativeContrastMilli
  by_cases h1 : neg1 = 0
  · subst h1; simp only [beq_self_eq_true, ↓reduceIte]
    split
    · omega
    · exact Nat.sub_le _ _
  · have h2 : neg2 ≠ 0 := by omega
    simp only [beq_iff_eq, h1, h2, ↓reduceIte, negFloorMilli]
    have hrat : (400 * neg1) / (neg1 + (pos + 200)) ≤ (400 * neg2) / (neg2 + (pos + 200)) :=
      div_mono_ratio 400 neg1 neg2 (pos + 200) h (by omega)
    have hEq1 : neg1 + pos + 200 = neg1 + (pos + 200) := by omega
    have hEq2 : neg2 + pos + 200 = neg2 + (pos + 200) := by omega
    rw [hEq1, hEq2]
    have hmin : min (1000 - 600) (400 * neg1 / (neg1 + (pos + 200))) ≤
        min (1000 - 600) (400 * neg2 / (neg2 + (pos + 200))) :=
      Nat.le_min.mpr ⟨Nat.min_le_left _ _, Nat.le_trans (Nat.min_le_right _ _) hrat⟩
    exact Nat.sub_le_sub_left hmin 1000

theorem negativeContrast_monotone_pos (pos1 pos2 neg : Nat) (h : pos1 ≤ pos2) :
    negativeContrastMilli pos1 neg ≤ negativeContrastMilli pos2 neg := by
  unfold negativeContrastMilli
  by_cases hn : neg = 0
  · simp [hn]
  · simp [hn, negFloorMilli]
    have hdiv : (400 * neg) / (neg + pos2 + 200) ≤ (400 * neg) / (neg + pos1 + 200) :=
      Nat.div_le_div_left (by omega) (by omega)
    omega

-- ============================================================================
-- 9. Time-Decayed Impression Fatigue & Explicit Feedback (RecSys v3)
-- ============================================================================

def impressionBasePenaltyMilli (seen : Nat) : Nat :=
  if seen >= 5 then 240
  else if seen == 4 then 160
  else if seen == 3 then 80
  else 0

/-- 14-day hyperbolic half-life decay factor in milli-units: `14000 / (14 + ageDays)`. -/
def impressionDecayMilli (ageDays : Nat) : Nat :=
  14000 / (14 + ageDays)

def decayedImpressionAdjMilli (seen opens ageDays : Nat) : Int :=
  if opens > 0 then 0
  else -Int.ofNat ((impressionBasePenaltyMilli seen * impressionDecayMilli ageDays) / 1000)

theorem decayedImpression_zero_if_opened (seen opens ageDays : Nat) (h : opens > 0) :
    decayedImpressionAdjMilli seen opens ageDays = 0 := by
  simp [decayedImpressionAdjMilli, h]

theorem decayedImpression_bounds (seen opens ageDays : Nat) :
    -240 ≤ decayedImpressionAdjMilli seen opens ageDays ∧
    decayedImpressionAdjMilli seen opens ageDays ≤ 0 := by
  unfold decayedImpressionAdjMilli
  split
  · omega
  · have hBase : impressionBasePenaltyMilli seen ≤ 240 := by
      unfold impressionBasePenaltyMilli
      repeat (split <;> first | omega | skip)
    have hDec : impressionDecayMilli ageDays ≤ 1000 := by
      unfold impressionDecayMilli
      exact (Nat.div_le_iff_le_mul_add_pred (by omega)).mpr (by omega)
    have hProd : impressionBasePenaltyMilli seen * impressionDecayMilli ageDays ≤ 240 * 1000 :=
      Nat.mul_le_mul hBase hDec
    have hDiv : (impressionBasePenaltyMilli seen * impressionDecayMilli ageDays) / 1000 ≤ 240 := by
      exact Nat.div_le_of_le_mul (by omega)
    have hInt : ((impressionBasePenaltyMilli seen * impressionDecayMilli ageDays) / 1000 : Int) ≤ (240 : Int) :=
      Int.ofNat_le.mpr hDiv
    change -240 ≤ -((impressionBasePenaltyMilli seen * impressionDecayMilli ageDays) / 1000 : Int) ∧
      -((impressionBasePenaltyMilli seen * impressionDecayMilli ageDays) / 1000 : Int) ≤ 0
    omega

theorem decayedImpression_decays_with_age (seen opens d1 d2 : Nat) (h : d1 ≤ d2) :
    decayedImpressionAdjMilli seen opens d1 ≤ decayedImpressionAdjMilli seen opens d2 := by
  unfold decayedImpressionAdjMilli
  split
  · exact Int.le_refl 0
  · have hDec : impressionDecayMilli d2 ≤ impressionDecayMilli d1 := by
      unfold impressionDecayMilli
      exact Nat.div_le_div_left (by omega) (by omega)
    have hMul : impressionBasePenaltyMilli seen * impressionDecayMilli d2 ≤
        impressionBasePenaltyMilli seen * impressionDecayMilli d1 :=
      Nat.mul_le_mul_left _ hDec
    have hDiv : (impressionBasePenaltyMilli seen * impressionDecayMilli d2) / 1000 ≤
        (impressionBasePenaltyMilli seen * impressionDecayMilli d1) / 1000 :=
      Nat.div_le_div_right hMul
    have hInt : Int.ofNat ((impressionBasePenaltyMilli seen * impressionDecayMilli d2) / 1000) ≤
        Int.ofNat ((impressionBasePenaltyMilli seen * impressionDecayMilli d1) / 1000) :=
      Int.ofNat_le.mpr hDiv
    omega

structure ExplicitSignal where
  likedAt          : Nat
  dislikedAt       : Nat
  clearedDislikeAt : Nat := 0
  clearedLikeAt    : Nat := 0
  deriving DecidableEq, Repr

def explicitDisliked (e : ExplicitSignal) : Bool :=
  decide (0 < e.dislikedAt) && decide (e.clearedDislikeAt < e.dislikedAt) && decide (e.likedAt ≤ e.dislikedAt)

def explicitLiked (e : ExplicitSignal) : Bool :=
  decide (0 < e.likedAt) && decide (e.clearedLikeAt < e.likedAt) && decide (e.dislikedAt < e.likedAt)

def mergeExplicit (a b : ExplicitSignal) : ExplicitSignal :=
  { likedAt := max a.likedAt b.likedAt
    dislikedAt := max a.dislikedAt b.dislikedAt
    clearedDislikeAt := max a.clearedDislikeAt b.clearedDislikeAt
    clearedLikeAt := max a.clearedLikeAt b.clearedLikeAt }

theorem explicit_disjoint (e : ExplicitSignal) :
    ¬ (explicitLiked e = true ∧ explicitDisliked e = true) := by
  simp only [explicitLiked, explicitDisliked, Bool.and_eq_true, decide_eq_true_eq]
  omega

theorem explicit_newer_dislike_overrides_like (e : ExplicitSignal)
    (hOrd : e.likedAt ≤ e.dislikedAt) (hCleared : e.clearedDislikeAt < e.dislikedAt) (hPos : 0 < e.dislikedAt) :
    explicitDisliked e = true ∧ explicitLiked e = false := by
  simp only [explicitDisliked, explicitLiked, Bool.and_eq_true, Bool.and_eq_false_iff,
    decide_eq_true_eq, decide_eq_false_iff_not]
  exact ⟨⟨⟨hPos, hCleared⟩, hOrd⟩, Or.inr (by omega)⟩

theorem explicit_newer_like_overrides_dislike (e : ExplicitSignal)
    (hOrd : e.dislikedAt < e.likedAt) (hCleared : e.clearedLikeAt < e.likedAt) :
    explicitLiked e = true ∧ explicitDisliked e = false := by
  simp only [explicitLiked, explicitDisliked, Bool.and_eq_true, Bool.and_eq_false_iff,
    decide_eq_true_eq, decide_eq_false_iff_not]
  exact ⟨⟨⟨by omega, hCleared⟩, hOrd⟩, Or.inr (by omega)⟩

theorem explicit_clear_overrides_like (e : ExplicitSignal)
    (hClear : e.likedAt ≤ e.clearedLikeAt) :
    explicitLiked e = false := by
  simp only [explicitLiked, Bool.and_eq_false_iff, decide_eq_false_iff_not]
  exact Or.inl (Or.inr (by omega))

-- The previous choice and both clears can come from a device whose clock is ahead.
def nextChoiceAt (e : ExplicitSignal) (now : Nat) : Nat :=
  max now (max (max e.likedAt e.dislikedAt) (max e.clearedLikeAt e.clearedDislikeAt) + 1)

theorem explicit_choose_again (e : ExplicitSignal) (now : Nat) :
    explicitLiked { e with likedAt := nextChoiceAt e now } = true ∧
    explicitDisliked { e with dislikedAt := nextChoiceAt e now } = true := by
  simp only [explicitLiked, explicitDisliked, Bool.and_eq_true, decide_eq_true_eq]
  unfold nextChoiceAt
  omega

-- Undo leaves the old timestamp in place to keep an older opposite vote from resurfacing.
theorem explicit_undo_like (e : ExplicitSignal) (now : Nat) (h : explicitLiked e = true) :
    let u := { e with clearedLikeAt := max now (max e.likedAt e.clearedLikeAt) }
    explicitLiked u = false ∧ explicitDisliked u = false := by
  simp only [explicitLiked, explicitDisliked, Bool.and_eq_true, decide_eq_true_eq,
    Bool.and_eq_false_iff, decide_eq_false_iff_not] at *
  omega

theorem explicit_undo_dislike (e : ExplicitSignal) (now : Nat) (h : explicitDisliked e = true) :
    let u := { e with clearedDislikeAt := max now (max e.dislikedAt e.clearedDislikeAt) }
    explicitLiked u = false ∧ explicitDisliked u = false := by
  simp only [explicitLiked, explicitDisliked, Bool.and_eq_true, decide_eq_true_eq,
    Bool.and_eq_false_iff, decide_eq_false_iff_not] at *
  omega

def noteIgnoredRating (count : Nat) (rated : Bool) : Nat :=
  if rated then count else min 3 (count + 1)

theorem ignored_rating_cap (count : Nat) (rated : Bool) (h : count ≤ 3) :
    noteIgnoredRating count rated ≤ 3 ∧
    (rated = true ∨ count = 3 → noteIgnoredRating count rated = count) := by
  cases rated <;> simp [noteIgnoredRating] <;> omega

theorem explicit_clear_overrides_dislike (e : ExplicitSignal)
    (hClear : e.dislikedAt ≤ e.clearedDislikeAt) :
    explicitDisliked e = false := by
  simp only [explicitDisliked, Bool.and_eq_false_iff, decide_eq_false_iff_not]
  exact Or.inl (Or.inr (by omega))

theorem mergeExplicit_comm (a b : ExplicitSignal) :
    mergeExplicit a b = mergeExplicit b a := by
  simp only [mergeExplicit, Nat.max_comm]

theorem mergeExplicit_assoc (a b c : ExplicitSignal) :
    mergeExplicit (mergeExplicit a b) c = mergeExplicit a (mergeExplicit b c) := by
  simp only [mergeExplicit, Nat.max_assoc]

-- The rating listener: what `titleRating` answers, and when the watch diary hears of it (`setRatingListener`).

/-- The explicit answer on a title; `none` is the "" `titleRating` returns. -/
inductive Vote where
  | like | dislike
  deriving DecidableEq, Repr

def voteOf (e : ExplicitSignal) : Option Vote :=
  if explicitLiked e then some .like else if explicitDisliked e then some .dislike else none

inductive RateKind where
  | rating | ratingIgnored | like | dislike | clearLike | clearDislike
  deriving DecidableEq, Repr

/-- One call to `noteForYouSignal`. `mine`: the viewer asked for is the current one and not a kid. `valid`: a `tt` id
and a film or series. `saves`: the store could be read and written. -/
structure RateCall where
  kind  : RateKind
  now   : Nat
  mine  : Bool := true
  valid : Bool := true
  saves : Bool := true
  deriving DecidableEq, Repr

/-- The merged votes on one title, and how often this device's prompt was let go. -/
structure RateState where
  votes   : ExplicitSignal
  ignored : Nat := 0
  deriving DecidableEq, Repr

structure RateAnswer where
  ok      : Bool
  changed : Bool
  rating  : Option Vote := none
  stamp   : Nat := 0
  deriving DecidableEq, Repr

/-- The stamp a kind writes: a choice goes past every vote and clear, a clear only up to its own two. -/
def stampOf (e : ExplicitSignal) (now : Nat) : RateKind → Nat
  | .clearLike => max now (max e.likedAt e.clearedLikeAt)
  | .clearDislike => max now (max e.dislikedAt e.clearedDislikeAt)
  | _ => nextChoiceAt e now

def castVote (e : ExplicitSignal) (now : Nat) : RateKind → ExplicitSignal
  | .like => { e with likedAt := stampOf e now .like }
  | .dislike => { e with dislikedAt := stampOf e now .dislike }
  | .clearLike => { e with clearedLikeAt := stampOf e now .clearLike }
  | .clearDislike => { e with clearedDislikeAt := stampOf e now .clearDislike }
  | _ => e

/-- The rating handed back, worked out from the one before as the JS does, not read again. -/
def ratingAfter (before : Option Vote) : RateKind → Option Vote
  | .like => some .like
  | .dislike => some .dislike
  | .clearLike => if before = some .like then none else before
  | .clearDislike => if before = some .dislike then none else before
  | _ => before

def titleRating (s : RateState) (c : RateCall) : RateState × RateAnswer :=
  if !c.mine || !c.valid then (s, ⟨false, false, none, 0⟩)
  else match c.kind with
  | .rating => (s, ⟨true, false, voteOf s.votes, 0⟩)
  | .ratingIgnored =>
    if (voteOf s.votes).isSome || decide (3 ≤ s.ignored) then (s, ⟨true, false, voteOf s.votes, 0⟩)
    else if !c.saves then (s, ⟨false, false, none, 0⟩)
    else ({ s with ignored := s.ignored + 1 }, ⟨true, true, none, 0⟩)
  | k =>
    if !c.saves then (s, ⟨false, false, none, 0⟩)
    else ({ s with votes := castVote s.votes c.now k },
          ⟨true, true, ratingAfter (voteOf s.votes) k, stampOf s.votes c.now k⟩)

/-- The four kinds that carry an answer. -/
def RateKind.isVote : RateKind → Bool
  | .rating | .ratingIgnored => false
  | _ => true

/-- What the listener is called with, if at all: the rating returned and the stamp used. -/
def heard (s : RateState) (c : RateCall) : Option (Option Vote × Nat) :=
  let a := (titleRating s c).2
  if a.ok && a.changed && c.kind.isVote then some (a.rating, a.stamp) else none

/-- The listener fires for a like, a dislike or a clear that was saved for the current viewer, and for nothing else. -/
theorem listener_only_on_saved_vote (s : RateState) (c : RateCall) :
    (heard s c).isSome = (c.kind.isVote && c.mine && c.valid && c.saves) := by
  obtain ⟨kind, now, mine, valid, saves⟩ := c
  cases mine <;> cases valid <;> cases kind <;> cases saves <;>
    simp [heard, titleRating, RateKind.isVote]

/-- `ok` and `changed` alone aren't enough: a prompt let go for the first time answers both. -/
theorem ignored_prompt_is_changed_too : ∃ (s : RateState) (c : RateCall),
    (titleRating s c).2.ok = true ∧ (titleRating s c).2.changed = true ∧ heard s c = none :=
  ⟨⟨⟨0, 0, 0, 0⟩, 0⟩, ⟨.ratingIgnored, 5, true, true, true⟩, by decide⟩

/-- No call, no change: every vote that moved was heard. -/
theorem silent_means_unchanged (s : RateState) (c : RateCall) (h : heard s c = none) :
    (titleRating s c).1.votes = s.votes := by
  have hf := listener_only_on_saved_vote s c
  rw [h] at hf
  obtain ⟨kind, now, mine, valid, saves⟩ := c
  cases mine <;> cases valid <;> cases kind <;> cases saves <;>
    simp_all [titleRating, RateKind.isVote] <;> split <;> rfl

theorem voteOf_like (e : ExplicitSignal) : voteOf e = some .like ↔ explicitLiked e = true := by
  unfold voteOf
  cases explicitLiked e <;> cases explicitDisliked e <;> simp

theorem voteOf_dislike (e : ExplicitSignal) : voteOf e = some .dislike ↔ explicitDisliked e = true := by
  have hd := explicit_disjoint e
  unfold voteOf
  cases hl : explicitLiked e <;> cases hx : explicitDisliked e <;> simp_all

/-- The rating returned is the answer standing after the save, for a clear of the other thumb too. -/
theorem returned_rating_stands (e : ExplicitSignal) (now : Nat) (k : RateKind) :
    ratingAfter (voteOf e) k = voteOf (castVote e now k) := by
  have hchoose := explicit_choose_again e now
  cases k with
  | rating => rfl
  | ratingIgnored => rfl
  | like => exact ((voteOf_like _).2 hchoose.1).symm
  | dislike => exact ((voteOf_dislike _).2 hchoose.2).symm
  | clearLike =>
    cases hl : explicitLiked e with
    | true =>
      have hu := explicit_undo_like e now hl
      rw [(voteOf_like e).2 hl]
      simp only [castVote, stampOf, voteOf, hu.1, hu.2, ratingAfter]
      simp
    | false =>
      have hstill : explicitLiked (castVote e now .clearLike) = false := by
        simp only [explicitLiked, Bool.and_eq_false_iff, decide_eq_false_iff_not] at hl ⊢
        simp only [castVote, stampOf]
        omega
      have hsame : explicitDisliked (castVote e now .clearLike) = explicitDisliked e := rfl
      simp only [voteOf, hstill, hsame, hl, ratingAfter]
      cases explicitDisliked e <;> simp
  | clearDislike =>
    have hsame : explicitLiked (castVote e now .clearDislike) = explicitLiked e := rfl
    cases hd : explicitDisliked e with
    | true =>
      have hu := explicit_undo_dislike e now hd
      rw [(voteOf_dislike e).2 hd]
      simp only [castVote, stampOf, voteOf, hu.1, hu.2, ratingAfter]
      simp
    | false =>
      have hstill : explicitDisliked (castVote e now .clearDislike) = false := by
        simp only [explicitDisliked, Bool.and_eq_false_iff, decide_eq_false_iff_not] at hd ⊢
        simp only [castVote, stampOf]
        omega
      simp only [voteOf, hstill, hsame, hd, ratingAfter]
      cases explicitLiked e <;> simp

/-- What the listener is told is what For you and the bar read next. -/
theorem heard_is_the_new_vote (s : RateState) (c : RateCall) (v : Option Vote) (t : Nat) (h : heard s c = some (v, t)) :
    v = voteOf (titleRating s c).1.votes := by
  have hf := listener_only_on_saved_vote s c
  rw [h] at hf
  obtain ⟨kind, now, mine, valid, saves⟩ := c
  cases mine <;> cases valid <;> cases saves <;> cases kind <;> simp [RateKind.isVote] at hf <;>
    (simp only [heard, titleRating, RateKind.isVote] at h ⊢
     simp only [Bool.not_true, Bool.or_self, Bool.false_eq_true, ite_false, Bool.and_self, ite_true,
       Option.some.injEq, Prod.mk.injEq] at h ⊢
     rw [← h.1]
     exact returned_rating_stands _ _ _)

/-- The diary's answer next to the signal: it takes what it hears and nothing else. -/
def mirror (s : RateState × Option Vote) (c : RateCall) : RateState × Option Vote :=
  ((titleRating s.1 c).1, match heard s.1 c with | some (v, _) => v | none => s.2)

/-- Through any run of reads, ignored prompts, refused saves and votes on a device, the diary holds the bar's answer. -/
theorem diary_mirrors_the_signal (calls : List RateCall) (s : RateState × Option Vote) (h : s.2 = voteOf s.1.votes) :
    (calls.foldl mirror s).2 = voteOf (calls.foldl mirror s).1.votes := by
  induction calls generalizing s with
  | nil => exact h
  | cons c cs ih =>
    apply ih
    unfold mirror
    cases hh : heard s.1 c with
    | none => simp only [silent_means_unchanged _ _ hh, h]
    | some p => obtain ⟨v, t⟩ := p; exact heard_is_the_new_vote _ _ _ _ hh

/-- Kids, another viewer, an id that isn't `tt…` and a full disk: nothing saved, nothing heard. -/
theorem refused_call_is_silent (s : RateState) (c : RateCall)
    (h : c.mine = false ∨ c.valid = false ∨ (c.saves = false ∧ c.kind.isVote = true)) :
    heard s c = none ∧ (titleRating s c).1.votes = s.votes := by
  have hn : heard s c = none := by
    have hf := listener_only_on_saved_vote s c
    cases hh : heard s c with
    | none => rfl
    | some p =>
      rw [hh] at hf
      rcases h with h | h | ⟨h, _⟩ <;> simp [h] at hf
  exact ⟨hn, silent_means_unchanged s c hn⟩

/-- A new choice is stamped past the like it answers, a clear may only reach it: with this clock behind the device
that liked, both carry the same time. That is why the diary writes `max(stamp, previous + 1)`. -/
theorem choice_stamp_is_newer (e : ExplicitSignal) (now : Nat) :
    e.likedAt < stampOf e now .dislike ∧ e.dislikedAt < stampOf e now .like := by
  simp only [stampOf, nextChoiceAt]
  omega

example : heard ⟨⟨900, 0, 0, 0⟩, 0⟩ ⟨.clearLike, 500, true, true, true⟩ = some (none, 900) := by decide
-- a clear of the like over a standing dislike is a saved change, and leaves the dislike
example : heard ⟨⟨100, 200, 0, 0⟩, 0⟩ ⟨.clearLike, 500, true, true, true⟩ = some (some .dislike, 500) := by decide

-- ============================================================================
-- 10. Magnitude-Anchored Decision Calibration (RecSys v3)
-- ============================================================================

/-- Anchors percentile stretch `pct` (`0..1000`) by the batch ceiling `maxRaw` (`0..1000`), so a uniformly weak batch
    can never inflate above `maxRaw`. Mirrors `aiCalibrateDecisions` in `vera/ai/scoring.js`. -/
def anchoredCalMilli (rawD pct maxRaw : Nat) : Nat :=
  let anchoredPct := (pct * maxRaw) / 1000
  (600 * rawD + 400 * anchoredPct) / 1000

theorem anchoredCal_le_maxRaw (rawD pct maxRaw : Nat)
    (hRaw : rawD ≤ maxRaw) (hPct : pct ≤ 1000) :
    anchoredCalMilli rawD pct maxRaw ≤ maxRaw := by
  unfold anchoredCalMilli
  have hAP : (pct * maxRaw) / 1000 ≤ maxRaw := by
    have hm : pct * maxRaw ≤ 1000 * maxRaw := Nat.mul_le_mul_right maxRaw hPct
    exact Nat.div_le_of_le_mul (by omega)
  have hNum : 600 * rawD + 400 * ((pct * maxRaw) / 1000) ≤ 1000 * maxRaw := by omega
  exact Nat.div_le_of_le_mul hNum

theorem anchoredCal_monotone_raw (raw1 raw2 pct1 pct2 maxRaw : Nat)
    (hRaw : raw1 ≤ raw2) (hPct : pct1 ≤ pct2) :
    anchoredCalMilli raw1 pct1 maxRaw ≤ anchoredCalMilli raw2 pct2 maxRaw := by
  unfold anchoredCalMilli
  have hAP : (pct1 * maxRaw) / 1000 ≤ (pct2 * maxRaw) / 1000 :=
    Nat.div_le_div_right (Nat.mul_le_mul_right maxRaw hPct)
  exact Nat.div_le_div_right (by omega)

theorem anchoredCal_bounds (rawD pct maxRaw : Nat)
    (hRaw : rawD ≤ 1000) (hPct : pct ≤ 1000) (hMax : maxRaw ≤ 1000) :
    anchoredCalMilli rawD pct maxRaw ≤ 1000 := by
  unfold anchoredCalMilli
  have hAP : (pct * maxRaw) / 1000 ≤ 1000 := by
    have hm : pct * maxRaw ≤ 1000 * 1000 := Nat.mul_le_mul hPct hMax
    exact Nat.div_le_of_le_mul hm
  exact Nat.div_le_of_le_mul (by omega)

-- ============================================================================
-- 11. Exploration Slot Protection (RecSys v3)
-- ============================================================================

/-- Interleaves exploration picks into the tail after `k` precision anchors, guaranteeing top-`k` picks stay fixed. -/
def interleaveTail : List α → List α → List α
  | [], ys => ys
  | xs, [] => xs
  | x :: xs, y :: ys => x :: y :: interleaveTail xs ys

def insertExplore (anchors explore : List α) (k : Nat) : List α :=
  anchors.take k ++ interleaveTail (anchors.drop k) explore

private theorem interleaveTail_length (xs ys : List α) :
    (interleaveTail xs ys).length = xs.length + ys.length := by
  induction xs generalizing ys with
  | nil => simp [interleaveTail]
  | cons x xs ih =>
    cases ys with
    | nil => simp [interleaveTail]
    | cons y ys =>
      simp only [interleaveTail, List.length_cons, ih ys]
      omega

theorem insertExplore_preserves_topK (anchors explore : List α) (k : Nat) (hLen : k ≤ anchors.length) :
    (insertExplore anchors explore k).take k = anchors.take k := by
  unfold insertExplore
  rw [List.take_append_of_le_length]
  · simp [List.take_take]
  · simp [List.length_take, Nat.min_eq_left hLen]

theorem insertExplore_length (anchors explore : List α) (k : Nat) :
    (insertExplore anchors explore k).length = anchors.length + explore.length := by
  unfold insertExplore
  rw [List.length_append, interleaveTail_length, List.length_take, List.length_drop]
  omega

-- ============================================================================
-- 12. Series Rewatch Detection (RecSys v3)
-- ============================================================================

/-- Bounded series rewatch rule (`vera/reco/watch.js`): requires ≥2 distinct episodes seen, at least 2 extra
    completed watches (`timesWatched >= seenEpisodes + 2`), realistic episode duration (≥10 min), and total watch
    time at least `1.75×` one full pass (`4 * overallMs >= 7 * seenEpisodes * epDurationMs`). -/
def seriesRewatch (timesWatched seenEpisodes outEpisodes overallMs epDurationMs : Nat) : Bool :=
  decide (2 ≤ seenEpisodes) &&
  decide (0 < outEpisodes) &&
  decide (seenEpisodes + 2 ≤ timesWatched) &&
  decide (600000 ≤ epDurationMs) &&
  decide (seenEpisodes * epDurationMs * 7 ≤ overallMs * 4)

theorem seriesRewatch_single_pass_false (timesWatched seenEpisodes outEpisodes overallMs epDurationMs : Nat)
    (h : timesWatched ≤ seenEpisodes) :
    seriesRewatch timesWatched seenEpisodes outEpisodes overallMs epDurationMs = false := by
  unfold seriesRewatch
  have hNot : ¬ (seenEpisodes + 2 ≤ timesWatched) := by omega
  simp [hNot]

theorem seriesRewatch_single_episode_false (timesWatched seenEpisodes outEpisodes overallMs epDurationMs : Nat)
    (h : seenEpisodes ≤ 1) :
    seriesRewatch timesWatched seenEpisodes outEpisodes overallMs epDurationMs = false := by
  unfold seriesRewatch
  have hNot : ¬ (2 ≤ seenEpisodes) := by omega
  simp [hNot]

theorem seriesRewatch_low_time_false (timesWatched seenEpisodes outEpisodes overallMs epDurationMs : Nat)
    (hPos : 0 < seenEpisodes * epDurationMs)
    (hLow : overallMs < seenEpisodes * epDurationMs) :
    seriesRewatch timesWatched seenEpisodes outEpisodes overallMs epDurationMs = false := by
  unfold seriesRewatch
  have hNot : ¬ (seenEpisodes * epDurationMs * 7 ≤ overallMs * 4) := by omega
  simp [hNot]

-- ============================================================================
-- 13. For you after a pull (REV 167)
-- ============================================================================

/-- A saved For you list's times: `t` (how long it's kept; backdated for a list kept 10 minutes) and `made`, when it
    was made (REV 167; a list without one was made at `t` or later). -/
structure SavedList where
  t    : Nat
  made : Option Nat
  deriving DecidableEq, Repr

def madeAt (d : SavedList) : Nat := d.made.getD d.t

/-- `forYou.pulledAt`: each viewer's last Home pull-to-refresh. A list is shown only when it was made after the
    viewer's last pull. Mirrors `forYou.afterPull`. -/
def shownAfterPull (pulledAt : Nat → Option Nat) (viewer : Nat) (d : SavedList) : Bool :=
  match pulledAt viewer with
  | none => true
  | some p => p < madeAt d

/-- `finish`'s `made`: now, or just after the viewer's last pull. -/
def stampMade (pulledAt : Nat → Option Nat) (viewer now : Nat) : Nat :=
  match pulledAt viewer with
  | none => now
  | some p => max now (p + 1)

/-- A list made before the pull, on this device or another, never comes back, however late it syncs. -/
theorem pull_hides_older (pulledAt : Nat → Option Nat) (viewer p : Nat) (d : SavedList)
    (hp : pulledAt viewer = some p) (hOld : madeAt d ≤ p) :
    shownAfterPull pulledAt viewer d = false := by
  simp [shownAfterPull, hp]; omega

/-- The list made after the pull is shown, whatever the clock read (the same millisecond as the pull included). -/
theorem rebuilt_shown (pulledAt : Nat → Option Nat) (viewer now t : Nat) :
    shownAfterPull pulledAt viewer ⟨t, some (stampMade pulledAt viewer now)⟩ = true := by
  unfold shownAfterPull stampMade madeAt
  cases pulledAt viewer <;> simp <;> omega

/-- A pull on one profile changes nothing for another. -/
theorem pull_other_viewer (pulledAt : Nat → Option Nat) (a b now : Nat) (d : SavedList) (hab : a ≠ b) :
    shownAfterPull (fun v => if v = a then some now else pulledAt v) b d = shownAfterPull pulledAt b d := by
  simp [shownAfterPull, Ne.symm hab]

/-- An account switch forgets every pull: nothing is hidden for the next account. -/
theorem account_switch_forgets (viewer : Nat) (d : SavedList) :
    shownAfterPull (fun _ => none) viewer d = true := rfl

end VeraRecommendation
