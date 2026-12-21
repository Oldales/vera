/-
  Vera Continue Watching Eligibility Specification (Lean 4)

  Formalizes when a series with newly aired episodes (`NEW` notification) is
  eligible to appear in Continue Watching, preventing Stremio Core's
  `AddToLibrary` (`last_watched = now`) and dropped-show notifications from
  polluting Continue Watching while keeping:
    1. All actively watched items (mid-episode, mid-movie, or next-up binge).
    2. Caught-up weekly shows when a new episode drops in the current season.
    3. Shows whose previous season was completely watched when a new season starts.
-/

namespace VeraContinueWatching

structure Ep where
  season  : Nat
  episode : Nat
  aired   : Bool
  watched : Bool
  isNew   : Bool
  deriving DecidableEq, Repr

structure CwItem where
  isSeries         : Bool
  activelyWatching : Bool
  hasNewNotif      : Bool
  everWatched      : Bool
  episodesKnown    : Bool
  episodes         : List Ep
  deriving DecidableEq, Repr

inductive CwDecision where
  | keepActive
  | keepNonSeries
  | keepNoNotif
  | keepPendingMeta
  | keepCaughtUpSeason
  | keepNewSeasonPrevWatched
  | dropNeverWatched
  | dropNoUnwatchedNew
  | dropBehindInSeason
  | dropPrevSeasonIncomplete
  | dropPremiereUnwatched
  deriving DecidableEq, Repr

def isKeep : CwDecision → Bool
  | .keepActive               => true
  | .keepNonSeries            => true
  | .keepNoNotif              => true
  | .keepPendingMeta          => true
  | .keepCaughtUpSeason       => true
  | .keepNewSeasonPrevWatched => true
  | .dropNeverWatched         => false
  | .dropNoUnwatchedNew       => false
  | .dropBehindInSeason       => false
  | .dropPrevSeasonIncomplete => false
  | .dropPremiereUnwatched    => false

/-- Regular (non-special, `season > 0`) episodes that have already aired. -/
def regularAired (eps : List Ep) : List Ep :=
  eps.filter fun e => decide (e.season > 0) && e.aired

/-- Strict lexicographic ordering by `(season, episode)`. -/
def epEarlier (a b : Ep) : Bool :=
  decide (a.season < b.season) || (decide (a.season = b.season) && decide (a.episode < b.episode))

/-- Earliest `(season, episode)` among aired regular episodes that are unwatched and newly aired. -/
def minEp : List Ep → Option Ep
  | []      => none
  | e :: es =>
    match minEp es with
    | none   => some e
    | some m => if epEarlier e m then some e else some m

def firstNewUnwatched (eps : List Ep) : Option Ep :=
  minEp ((regularAired eps).filter fun e => !e.watched && e.isNew)

/-- Earlier aired regular episodes in the same season as `target`. -/
def earlierInSeason (eps : List Ep) (target : Ep) : List Ep :=
  (regularAired eps).filter fun e => decide (e.season = target.season) && decide (e.episode < target.episode)

/-- Highest aired regular season strictly below `s`. -/
def maxNatOpt : List Nat → Option Nat
  | []      => none
  | n :: ns =>
    match maxNatOpt ns with
    | none   => some n
    | some m => some (Nat.max n m)

def maxPrevSeason (eps : List Ep) (s : Nat) : Option Nat :=
  maxNatOpt (((regularAired eps).filter fun e => decide (e.season < s)).map (·.season))

/-- All aired regular episodes belonging to season `s`. -/
def inSeason (eps : List Ep) (s : Nat) : List Ep :=
  (regularAired eps).filter fun e => decide (e.season = s)

/--
  Core Continue Watching eligibility decision.
  Implemented 1:1 in `vera/watch.js` (`veraWatch.continueDecision`).
-/
def cwDecision (item : CwItem) : CwDecision :=
  if item.activelyWatching then
    .keepActive
  else if !item.isSeries then
    .keepNonSeries
  else if !item.hasNewNotif then
    .keepNoNotif
  else if !item.everWatched then
    .dropNeverWatched
  else if !item.episodesKnown then
    .keepPendingMeta
  else
    match firstNewUnwatched item.episodes with
    | none => .dropNoUnwatchedNew
    | some target =>
      let earlier := earlierInSeason item.episodes target
      if !earlier.isEmpty then
        if earlier.all (·.watched) then .keepCaughtUpSeason
        else .dropBehindInSeason
      else
        match maxPrevSeason item.episodes target.season with
        | none => .dropPremiereUnwatched
        | some prevS =>
          let prevEps := inSeason item.episodes prevS
          if !prevEps.isEmpty && prevEps.all (·.watched) then .keepNewSeasonPrevWatched
          else .dropPrevSeasonIncomplete

def cwKeep (item : CwItem) : Bool :=
  isKeep (cwDecision item)

-- ============================================================================
-- Core Invariants
-- ============================================================================

theorem active_always_kept (item : CwItem) (h : item.activelyWatching = true) :
    cwKeep item = true := by
  simp [cwKeep, cwDecision, isKeep, h]

theorem non_series_always_kept (item : CwItem) (h : item.isSeries = false) :
    cwKeep item = true := by
  cases hAct : item.activelyWatching <;> simp [cwKeep, cwDecision, isKeep, hAct, h]

theorem no_notif_always_kept (item : CwItem) (h : item.hasNewNotif = false) :
    cwKeep item = true := by
  cases hAct : item.activelyWatching <;> cases hSer : item.isSeries <;>
    simp [cwKeep, cwDecision, isKeep, hAct, hSer, h]

theorem never_watched_notif_dropped (item : CwItem)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = false) :
    cwDecision item = .dropNeverWatched ∧ cwKeep item = false := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver]

theorem pending_meta_watched_kept (item : CwItem)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = false) :
    cwDecision item = .keepPendingMeta ∧ cwKeep item = true := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown]

theorem all_new_watched_dropped (item : CwItem)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hNone : firstNewUnwatched item.episodes = none) :
    cwDecision item = .dropNoUnwatchedNew ∧ cwKeep item = false := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hNone]

theorem caught_up_season_kept (item : CwItem) (t : Ep)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hTarget : firstNewUnwatched item.episodes = some t)
    (hNonEmpty : (earlierInSeason item.episodes t).isEmpty = false)
    (hAllWatched : (earlierInSeason item.episodes t).all (·.watched) = true) :
    cwDecision item = .keepCaughtUpSeason ∧ cwKeep item = true := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hTarget, hNonEmpty, hAllWatched]

theorem behind_in_season_dropped (item : CwItem) (t : Ep)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hTarget : firstNewUnwatched item.episodes = some t)
    (hNonEmpty : (earlierInSeason item.episodes t).isEmpty = false)
    (hNotAll : (earlierInSeason item.episodes t).all (·.watched) = false) :
    cwDecision item = .dropBehindInSeason ∧ cwKeep item = false := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hTarget, hNonEmpty, hNotAll]

theorem new_season_prev_watched_kept (item : CwItem) (t : Ep) (prevS : Nat)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hTarget : firstNewUnwatched item.episodes = some t)
    (hFirstInSeason : (earlierInSeason item.episodes t).isEmpty = true)
    (hPrev : maxPrevSeason item.episodes t.season = some prevS)
    (hPrevNonEmpty : (inSeason item.episodes prevS).isEmpty = false)
    (hPrevWatched : (inSeason item.episodes prevS).all (·.watched) = true) :
    cwDecision item = .keepNewSeasonPrevWatched ∧ cwKeep item = true := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hTarget,
    hFirstInSeason, hPrev, hPrevNonEmpty, hPrevWatched]

theorem new_season_prev_incomplete_dropped (item : CwItem) (t : Ep) (prevS : Nat)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hTarget : firstNewUnwatched item.episodes = some t)
    (hFirstInSeason : (earlierInSeason item.episodes t).isEmpty = true)
    (hPrev : maxPrevSeason item.episodes t.season = some prevS)
    (hPrevIncomplete : (inSeason item.episodes prevS).all (·.watched) = false) :
    cwDecision item = .dropPrevSeasonIncomplete ∧ cwKeep item = false := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hTarget,
    hFirstInSeason, hPrev, hPrevIncomplete]

theorem premiere_unwatched_dropped (item : CwItem) (t : Ep)
    (hSer : item.isSeries = true)
    (hAct : item.activelyWatching = false)
    (hNotif : item.hasNewNotif = true)
    (hEver : item.everWatched = true)
    (hKnown : item.episodesKnown = true)
    (hTarget : firstNewUnwatched item.episodes = some t)
    (hFirstInSeason : (earlierInSeason item.episodes t).isEmpty = true)
    (hNoPrev : maxPrevSeason item.episodes t.season = none) :
    cwDecision item = .dropPremiereUnwatched ∧ cwKeep item = false := by
  simp [cwKeep, cwDecision, isKeep, hSer, hAct, hNotif, hEver, hKnown, hTarget,
    hFirstInSeason, hNoPrev]

/-- Specials (`season = 0`) never enter `regularAired`, so prepending a special leaves `cwDecision` invariant. -/
theorem special_prepend_invariant (item : CwItem) (sp : Ep) (hSp : sp.season = 0) :
    regularAired (sp :: item.episodes) = regularAired item.episodes ∧
    cwDecision { item with episodes := sp :: item.episodes } = cwDecision item := by
  have hReg : regularAired (sp :: item.episodes) = regularAired item.episodes := by
    simp [regularAired, hSp]
  refine ⟨hReg, ?_⟩
  simp [cwDecision, firstNewUnwatched, earlierInSeason, maxPrevSeason, inSeason, hReg]

/-- Unaired episodes (`aired = false`) never enter `regularAired`, so prepending one leaves `cwDecision` invariant. -/
theorem unaired_prepend_invariant (item : CwItem) (u : Ep) (hU : u.aired = false) :
    regularAired (u :: item.episodes) = regularAired item.episodes ∧
    cwDecision { item with episodes := u :: item.episodes } = cwDecision item := by
  have hReg : regularAired (u :: item.episodes) = regularAired item.episodes := by
    simp [regularAired, hU]
  refine ⟨hReg, ?_⟩
  simp [cwDecision, firstNewUnwatched, earlierInSeason, maxPrevSeason, inSeason, hReg]

-- ============================================================================
-- Concrete Regression Scenarios (Checked by Kernel Reduction)
-- ============================================================================

/-- Firefly Wedding added to Library, never watched, S1 E9 airs -> DROPPED. -/
example : cwKeep {
    isSeries := true, activelyWatching := false, hasNewNotif := true,
    everWatched := false, episodesKnown := true,
    episodes := [
      { season := 1, episode := 8, aired := true, watched := false, isNew := false },
      { season := 1, episode := 9, aired := true, watched := false, isNew := true }
    ]
  } = false := by decide

/-- Watched S1 E1..E2, dropped while E3..E8 aired, now E9 airs -> DROPPED. -/
example : cwDecision {
    isSeries := true, activelyWatching := false, hasNewNotif := true,
    everWatched := true, episodesKnown := true,
    episodes := [
      { season := 1, episode := 1, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 2, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 3, aired := true, watched := false, isNew := false },
      { season := 1, episode := 9, aired := true, watched := false, isNew := true }
    ]
  } = .dropBehindInSeason := by decide

/-- Caught up through S1 E8, S1 E9 and E10 drop -> KEPT. -/
example : cwDecision {
    isSeries := true, activelyWatching := false, hasNewNotif := true,
    everWatched := true, episodesKnown := true,
    episodes := [
      { season := 1, episode := 1, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 8, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 9, aired := true, watched := false, isNew := true },
      { season := 1, episode := 10, aired := true, watched := false, isNew := true }
    ]
  } = .keepCaughtUpSeason := by decide

/-- Watched all of S1, S2 E1 drops -> KEPT. -/
example : cwDecision {
    isSeries := true, activelyWatching := false, hasNewNotif := true,
    everWatched := true, episodesKnown := true,
    episodes := [
      { season := 0, episode := 1, aired := true, watched := false, isNew := false },
      { season := 1, episode := 1, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 2, aired := true, watched := true,  isNew := false },
      { season := 2, episode := 1, aired := true, watched := false, isNew := true }
    ]
  } = .keepNewSeasonPrevWatched := by decide

/-- Watched only half of S1, S2 E1 drops -> DROPPED. -/
example : cwDecision {
    isSeries := true, activelyWatching := false, hasNewNotif := true,
    everWatched := true, episodesKnown := true,
    episodes := [
      { season := 1, episode := 1, aired := true, watched := true,  isNew := false },
      { season := 1, episode := 2, aired := true, watched := false, isNew := false },
      { season := 2, episode := 1, aired := true, watched := false, isNew := true }
    ]
  } = .dropPrevSeasonIncomplete := by decide

end VeraContinueWatching
