/-
  Track B Formal Specification & Invariant Proofs (`vera/proofs/TrackBSpec.lean`)

  Formalizes the core state-machine and safety invariants introduced in Track B:
  1. F-2: Player watch-completion state machine (`TimeChanged` 0.7 threshold,
     `Seek` video-id matching + clearing `ended`, `Ended` idempotency + `send_watched`,
     `Unload` 0.9 credits threshold & `markedSeasonAsWatched` with `metaItemReady`,
     `dxbi-tv.js` `!ended` close guard, `markAsWatched false` resetting `flaggedWatched = 0`).
  2. F-3: Profile switch & `addonsLoading` isolation (zero Adult -> Kids leak on
     different-`uid` switch, addon preservation on same-`uid` PIN unlock, and
     guaranteed `addonsLoading = false` + `NewState` emission on `AddonsAPIResult`
     `Ok`/`Err` and `Logout`).
  3. F-4: iOS LAN-server safety for `Stream::convert` (torrents/archives/FTP/NZB/YouTube
     NEVER receive `None` when `streamingServerReady = false`; ONLY direct `http(s)://`
     `proxyHeaders` streams skip `/proxy/d=...` when `streamingServerReady = false`).
  4. F-5: Half-open `LoadRange` (`start <= index < end`) exact cardinality and
     `viewerProgress` 0..100 scale bounds.
  5. F-7: StreamingServer non-disruptive `Reload` + `UpdateSettings` probe/error invariants.
  6. P2-2: Empty-addons-after-settled retry state machine (bounded attempts, owner isolation,
     termination).
  7. P2-3: F-4 serializer `proxy_headers` single-source-of-truth parity with Core's
     `passServerUrlToConvert` (independent of `base_url` presence).
  8. P2-4: Storage startup recovery (`installation_id`, `schema_version`, `profile`, and
     universal `bucket.uid = profile.uid` isolation across all uid-scoped buckets).
-/

namespace TrackBSpec

/-! ## 1. F-2: Player Completion & Unmark Invariants -/

structure PlayerLibState where
  selectedVideoId : Nat
  videoId : Option Nat
  metaItemReady : Bool
  timeOffset : Nat
  duration : Nat
  timeWatched : Nat
  timesWatched : Nat
  flaggedWatched : Bool
  episodeWatched : Bool
  ended : Bool
  markedVideoAsWatched : Bool
  markedSeasonAsWatched : Option Nat
  watchedSentCount : Nat
  deriving DecidableEq, Repr

/-- Matches `player.rs` `Seek` guard: only apply seek state when the library item still
    points at the selected stream (or has no `video_id` yet). -/
def videoMatches (s : PlayerLibState) : Bool :=
  match s.videoId with
  | some vid => vid == s.selectedVideoId
  | none => true

/-- Integer exact equivalent of `num > denom * 0.7` (`10 * num > 7 * denom`). -/
def crossesWatched (timeWatched duration : Nat) : Bool :=
  duration > 0 && 10 * timeWatched > 7 * duration

/-- Integer exact equivalent of `offset > denom * 0.9` (`10 * offset > 9 * denom`). -/
def crossesCredits (timeOffset duration : Nat) : Bool :=
  duration > 0 && 10 * timeOffset > 9 * duration

def markAsWatched (s : PlayerLibState) (isWatched : Bool) : PlayerLibState :=
  if isWatched then
    { s with timesWatched := s.timesWatched + 1, timeOffset := 0 }
  else
    { s with timesWatched := 0, flaggedWatched := false }

def onTimeChanged (s : PlayerLibState) (time duration deltaWatched : Nat) : PlayerLibState :=
  if s.ended && (duration == 0 || crossesCredits time duration) then
    s
  else
    let switched := s.videoId != some s.selectedVideoId
    let baseOffset := s.timeOffset
    let baseDur := s.duration
    let nextOffset := if time > baseOffset then time else baseOffset
    let nextDur := if time > baseOffset then duration else baseDur
    let nextWatched := if switched then 0 else s.timeWatched + deltaWatched
    let baseFlagged := if switched then false else s.flaggedWatched
    let nextEnded := if switched then false else s.ended
    let shouldMark := !baseFlagged && crossesWatched nextWatched nextDur
    if shouldMark then
      { s with
        videoId := some s.selectedVideoId,
        timeOffset := nextOffset,
        duration := nextDur,
        timeWatched := nextWatched,
        flaggedWatched := true,
        timesWatched := s.timesWatched + 1,
        episodeWatched := true,
        ended := nextEnded,
        watchedSentCount := s.watchedSentCount + 1 }
    else
      { s with
        videoId := some s.selectedVideoId,
        timeOffset := nextOffset,
        duration := nextDur,
        timeWatched := nextWatched,
        flaggedWatched := baseFlagged,
        ended := nextEnded }

/-- `ActionPlayer::Seek` updates position/duration and clears `ended` only when the
    library item still belongs to `selectedVideoId`. After a series episode ends and
    advances `videoId` to `nextVideo`, a trailing seek on the finished episode is ignored. -/
def onSeek (s : PlayerLibState) (time duration : Nat) : PlayerLibState :=
  if videoMatches s then
    { s with
      timeOffset := time,
      duration := duration,
      ended := false }
  else
    s

def applyCompletionMark (s : PlayerLibState) : PlayerLibState :=
  if !s.markedVideoAsWatched && !s.flaggedWatched && s.duration > 0 then
    { s with
      flaggedWatched := true,
      timesWatched := s.timesWatched + 1,
      episodeWatched := true,
      watchedSentCount := s.watchedSentCount + 1 }
  else
    s

@[simp] theorem applyCompletionMark_selectedVideoId (s : PlayerLibState) :
    (applyCompletionMark s).selectedVideoId = s.selectedVideoId := by
  unfold applyCompletionMark; split <;> rfl

@[simp] theorem applyCompletionMark_videoId (s : PlayerLibState) :
    (applyCompletionMark s).videoId = s.videoId := by
  unfold applyCompletionMark; split <;> rfl

@[simp] theorem applyCompletionMark_duration (s : PlayerLibState) :
    (applyCompletionMark s).duration = s.duration := by
  unfold applyCompletionMark; split <;> rfl

/-- Mirrors `item_state_update` in `src/models/player.rs`: season reconciliation only runs
    when `metaItemReady = true`; otherwise it falls through to the completion arm. -/
def itemStateUpdate (s : PlayerLibState) (nextVideo : Option Nat) (endedTrigger : Bool) : PlayerLibState :=
  match s.markedSeasonAsWatched, s.metaItemReady with
  | some _, true => s
  | _, _ =>
      let reached := s.markedVideoAsWatched || endedTrigger || crossesCredits s.timeOffset s.duration
      if reached then
        let marked := applyCompletionMark s
        match nextVideo with
        | some nv =>
            { marked with
              videoId := some nv,
              timeOffset := 1,
              timeWatched := 0,
              flaggedWatched := false }
        | none =>
            { marked with
              timeOffset := 0 }
      else
        s

def onEnded (s : PlayerLibState) (nextVideo : Option Nat) : PlayerLibState :=
  if s.ended then s
  else
    let updated := itemStateUpdate s nextVideo true
    { updated with
      markedVideoAsWatched := false,
      markedSeasonAsWatched := none,
      ended := true }

def onUnload (s : PlayerLibState) (nextVideo : Option Nat) : PlayerLibState :=
  if s.ended && !s.markedVideoAsWatched && s.markedSeasonAsWatched.isNone then s
  else itemStateUpdate s nextVideo false

/-- Mirrors the `Ended` / `!ended` trailing-credits `Seek` / `Unload` slice of
    `dxbi-tv.js:2544-2558` (excluding `markFinished` / `MarkVideoAsWatched` at
    `dxbi-tv.js:2616`, tracked under deferred P2-4): dispatches `Ended` when `ended = true`,
    and only sends the trailing 95% credits `Seek` when
    `finished && !ended && duration > 0 && time <= 0.9 * duration`. -/
def dxbiTvClose (s : PlayerLibState) (nextVideo : Option Nat)
    (time duration : Nat) (ended finished : Bool) : PlayerLibState :=
  let s1 := if ended then onEnded s nextVideo else s
  let s2 :=
    if finished && !ended && duration > 0 && 10 * time <= 9 * duration then
      onSeek s1 ((95 * duration + 99) / 100) duration
    else
      s1
  onUnload s2 nextVideo

theorem unmark_clears_flagged_for_rewatch (s : PlayerLibState) :
    (markAsWatched s false).timesWatched = 0 ∧ (markAsWatched s false).flaggedWatched = false := by
  simp [markAsWatched]

theorem movie_completion_never_double_counts (s : PlayerLibState)
    (hSeason : s.markedSeasonAsWatched = none)
    (hFlag : s.flaggedWatched = true) :
    (itemStateUpdate s none true).timesWatched = s.timesWatched := by
  simp [itemStateUpdate, applyCompletionMark, hSeason, hFlag]

theorem movie_credits_marks_watched_and_sends_when_unflagged (s : PlayerLibState)
    (hSeason : s.markedSeasonAsWatched = none)
    (hDur : s.duration > 0)
    (hFlag : s.flaggedWatched = false)
    (hNotManual : s.markedVideoAsWatched = false)
    (hCredits : crossesCredits s.timeOffset s.duration = true) :
    let s' := itemStateUpdate s none false
    s'.timeOffset = 0 ∧
    s'.flaggedWatched = true ∧
    s'.timesWatched = s.timesWatched + 1 ∧
    s'.episodeWatched = true ∧
    s'.watchedSentCount = s.watchedSentCount + 1 := by
  simp [itemStateUpdate, applyCompletionMark, hSeason, hDur, hFlag, hNotManual, hCredits]

theorem ended_then_unload_is_idempotent (s : PlayerLibState) (nv : Option Nat)
    (hFresh : s.ended = false) :
    onUnload (onEnded s nv) nv = onEnded s nv := by
  cases hs : s.markedSeasonAsWatched with
  | none =>
      cases nv <;> simp [onEnded, onUnload, itemStateUpdate, hFresh, hs]
  | some _ =>
      cases hm : s.metaItemReady <;>
      cases nv <;>
      simp [onEnded, onUnload, itemStateUpdate, hFresh, hs, hm]

/-- P1-1 + P2-2 movie invariant: even if a client sends a trailing credits `Seek` (>90%)
    after `Ended` on a movie, `Unload` resets `timeOffset` to 0 and never double-counts. -/
theorem ended_seek_credits_unload_resets_movie_offset (s : PlayerLibState)
    (seekTime seekDur : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hDur : s.duration > 0)
    (hNotManual : s.markedVideoAsWatched = false)
    (hCredits : crossesCredits seekTime seekDur = true) :
    let sEnd := onEnded s none
    let sFinal := onUnload (onSeek sEnd seekTime seekDur) none
    sFinal.timeOffset = 0 ∧
    sFinal.timesWatched = sEnd.timesWatched ∧
    sFinal.watchedSentCount = sEnd.watchedSentCount := by
  cases hf : s.flaggedWatched <;> cases hvm : videoMatches s <;>
  simp [onEnded, onSeek, onUnload, itemStateUpdate, applyCompletionMark, videoMatches,
        hFresh, hSeason, hDur, hNotManual, hf] at hvm ⊢ <;>
  simp [hvm, hCredits]

/-- P1-1 + P2-2 series invariant: after `Ended` advances `videoId` to `some nv` (`nv ≠ selectedVideoId`),
    a trailing `Seek` on the finished episode is ignored by `onSeek` so `Unload` keeps `videoId = some nv`,
    `timeOffset = 1`, and never double-counts `timesWatched` or `watchedSentCount`. -/
theorem ended_seek_unload_never_double_counts_series (s : PlayerLibState)
    (nv seekTime seekDur : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hNextDiff : nv ≠ s.selectedVideoId) :
    let sEnd := onEnded s (some nv)
    let sFinal := onUnload (onSeek sEnd seekTime seekDur) (some nv)
    sFinal = sEnd ∧
    sFinal.videoId = some nv ∧
    sFinal.timeOffset = 1 ∧
    sFinal.timesWatched = sEnd.timesWatched ∧
    sFinal.watchedSentCount = sEnd.watchedSentCount := by
  have hNe : (nv == s.selectedVideoId) = false := beq_false_of_ne hNextDiff
  simp [onEnded, onSeek, onUnload, itemStateUpdate, videoMatches, hFresh, hSeason, hNe]

/-- Phone/TV `dxbi-tv.js:2544-2558` `!ended` guard (models the `Ended`/`Seek`/`Unload`
    slice; excludes `markFinished` / `MarkVideoAsWatched`): closing with `ended = true` never
    dispatches the trailing 95% credits `Seek` and matches `onEnded s nextVideo` identically
    for movies and series. -/
theorem dxbi_tv_close_ended_matches_on_ended (s : PlayerLibState)
    (nv : Option Nat) (time duration : Nat) (finished : Bool)
    (hFresh : s.ended = false) :
    dxbiTvClose s nv time duration true finished = onEnded s nv := by
  simpa [dxbiTvClose] using ended_then_unload_is_idempotent s nv hFresh

/-- When `metaItemReady = false`, a season mark falls through to the completion arm,
    matching `player.rs:1507`. -/
theorem season_mark_without_meta_falls_through (s : PlayerLibState) (season : Nat)
    (hSeason : s.markedSeasonAsWatched = some season)
    (hNoMeta : s.metaItemReady = false)
    (hDur : s.duration > 0)
    (hFlag : s.flaggedWatched = false)
    (hNotManual : s.markedVideoAsWatched = false) :
    let s' := itemStateUpdate s none true
    s'.timeOffset = 0 ∧ s'.timesWatched = s.timesWatched + 1 := by
  simp [itemStateUpdate, applyCompletionMark, hSeason, hNoMeta, hDur, hFlag, hNotManual]

/-- R3-1 series invariant: after `Ended` advances `videoId` to `some nv`, a trailing post-EOF
    `TimeChanged` (`duration = 0` or `time > 0.9 * duration`) is ignored, so `Unload` preserves
    `videoId = some nv`, `timeOffset = 1`, and never double-counts `timesWatched` or `watchedSentCount`. -/
theorem ended_late_time_changed_unload_never_double_counts_series (s : PlayerLibState)
    (nv time duration delta : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hLate : (duration == 0 || crossesCredits time duration) = true) :
    let sEnd := onEnded s (some nv)
    let sTick := onTimeChanged sEnd time duration delta
    let sFinal := onUnload sTick (some nv)
    sTick = sEnd ∧
    sFinal = sEnd ∧
    sFinal.videoId = some nv ∧
    sFinal.timeOffset = 1 ∧
    sFinal.timesWatched = sEnd.timesWatched ∧
    sFinal.watchedSentCount = sEnd.watchedSentCount := by
  simp [onEnded, onTimeChanged, onUnload, itemStateUpdate, hFresh, hSeason, hLate]

/-- R3-1 movie invariant: after `Ended` resets a movie's `timeOffset` to `0`, a trailing
    post-EOF `TimeChanged` (`duration = 0` or `time > 0.9 * duration`) is ignored, so
    `Unload` keeps `timeOffset = 0` and never double-counts. -/
theorem ended_late_time_changed_unload_preserves_movie_offset (s : PlayerLibState)
    (time duration delta : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hLate : (duration == 0 || crossesCredits time duration) = true) :
    let sEnd := onEnded s none
    let sTick := onTimeChanged sEnd time duration delta
    let sFinal := onUnload sTick none
    sTick = sEnd ∧
    sFinal = sEnd ∧
    sFinal.timeOffset = 0 ∧
    sFinal.timesWatched = sEnd.timesWatched ∧
    sFinal.watchedSentCount = sEnd.watchedSentCount := by
  simp [onEnded, onTimeChanged, onUnload, itemStateUpdate, hFresh, hSeason, hLate]

/-- Replaying a series episode after `Ended` (`videoId = some nv`): active playback before
    the credits threshold (`duration > 0`, `¬ crossesCredits time duration`) switches
    `videoId` back to `some selectedVideoId`, clears `ended := false`, and unloading before
    crossing credits again does not double-count. -/
theorem time_changed_after_ended_resumes_series_rewatch (s : PlayerLibState)
    (nv time duration delta : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hNextDiff : nv ≠ s.selectedVideoId)
    (hDur : duration > 0)
    (hBeforeCredits : crossesCredits time duration = false)
    (hOrigDur : s.duration ≥ 2) :
    let sEnd := onEnded s (some nv)
    let sResume := onTimeChanged sEnd time duration delta
    let sUnload := onUnload sResume (some nv)
    sResume.videoId = some s.selectedVideoId ∧
    sResume.ended = false ∧
    sUnload.timesWatched = sEnd.timesWatched ∧
    sUnload.watchedSentCount = sEnd.watchedSentCount := by
  have hNe : (some nv != some s.selectedVideoId) = true := by
    simp [hNextDiff]
  have hDurNe : (duration == 0) = false := by
    cases duration with
    | zero => omega
    | succ _ => rfl
  have hOneNotCredits : crossesCredits 1 s.duration = false := by
    unfold crossesCredits
    have : ¬ (10 * 1 > 9 * s.duration) := by omega
    simp [this]
  by_cases hGt : time > 1
  · simp [onEnded, onTimeChanged, onUnload, itemStateUpdate, crossesWatched,
          hFresh, hSeason, hNe, hDurNe, hBeforeCredits, hGt]
  · simp [onEnded, onTimeChanged, onUnload, itemStateUpdate, crossesWatched,
          hFresh, hSeason, hNe, hDurNe, hBeforeCredits, hGt, hOneNotCredits]

/-- `TimeChanged` crossing the 0.7 watched threshold sets `flaggedWatched`, so
    a later `Ended` + `Unload` does not double-count `timesWatched` or re-send `send_watched`. -/
theorem time_changed_then_ended_never_double_counts (s : PlayerLibState)
    (time duration delta : Nat)
    (hFresh : s.ended = false)
    (hSeason : s.markedSeasonAsWatched = none)
    (hSameVid : s.videoId = some s.selectedVideoId)
    (hFlag : s.flaggedWatched = false)
    (hCross : crossesWatched (s.timeWatched + delta) (if time > s.timeOffset then duration else s.duration) = true) :
    let sPlay := onTimeChanged s time duration delta
    let sEnd := onEnded sPlay none
    sPlay.timesWatched = s.timesWatched + 1 ∧
    sPlay.watchedSentCount = s.watchedSentCount + 1 ∧
    sEnd.timesWatched = sPlay.timesWatched ∧
    sEnd.watchedSentCount = sPlay.watchedSentCount := by
  simp [onTimeChanged, onEnded, itemStateUpdate, applyCompletionMark,
        hFresh, hSeason, hSameVid, hFlag, hCross]

/-! ## 2. F-3: Profile Switch, Generation-Gated Pulls & `addonsLoading` Isolation -/

structure ProfileState where
  uid : Option Nat
  addons : List Nat
  addonsLocked : Bool
  addonsLoading : Bool
  addonsGeneration : Nat
  deriving DecidableEq, Repr

/-- Models `Internal::ProfileSwitched`: when state changes, bumps `addonsGeneration` and
    dispatches a pull tagged with the new generation while setting `addonsLoading := true`. -/
def profileSwitch (p : ProfileState) (newUid : Nat) : ProfileState × Bool :=
  let sameUid := p.uid == some newUid
  let nextProfile : ProfileState := {
    uid := some newUid,
    addons := if sameUid then p.addons else [],
    addonsLocked := false,
    addonsLoading := true,
    addonsGeneration := p.addonsGeneration
  }
  if nextProfile != p then
    ({ nextProfile with addonsGeneration := p.addonsGeneration + 1 }, true)
  else
    (p, false)

/-- Models `Internal::AddonsAPIResult { auth_key, generation, result }`.
    Returns `(nextState, hasChanged, emittedAddonsPulledEvent)`.
    Stale generations are silently discarded (`hasChanged = false`, no `AddonsPulledFromAPI`
    event emitted) so bridge waiters do not wake early and `addonsLoading` stays intact. -/
def addonsApiResult (p : ProfileState) (pullGen : Nat) (res : Option (List Nat)) :
    ProfileState × Bool × Bool :=
  if pullGen != p.addonsGeneration then
    (p, false, false)
  else
    let wasLoading := p.addonsLoading
    match res with
    | some newAddons =>
        let addonsChanged := p.addons != newAddons
        let next := { p with addons := newAddons, addonsLocked := false, addonsLoading := false }
        (next, addonsChanged || wasLoading || p.addonsLocked, true)
    | none =>
        let next := { p with addonsLocked := true, addonsLoading := false }
        (next, wasLoading || !p.addonsLocked, true)

/-- Models `supersede_addons_pull` used by every non-pull generation bump
    (`PushAddonsToAPI`, `UserAPIResult` auth/uid overwrites, and unlocked mutations):
    clears `addonsLoading`, bumps `addonsGeneration`, and reports `wasLoading` so callers
    can guarantee `NewState` fires. -/
def supersedeAddonsPull (p : ProfileState) : ProfileState × Bool :=
  let wasLoading := p.addonsLoading
  ({ p with addonsLoading := false, addonsGeneration := p.addonsGeneration + 1 }, wasLoading)

/-- Models `InstallAddon` / `UpgradeAddon` / `UninstallAddon` guard: refused while
    `addonsLocked || addonsLoading` so a partial list cannot be pushed or marked settled
    before a `ProfileSwitched` pull resolves. -/
def mutateAddons (p : ProfileState) (nextAddons : List Nat) : ProfileState × Bool :=
  if p.addonsLocked || p.addonsLoading then
    (p, false)
  else
    let (p', _) := supersedeAddonsPull { p with addons := nextAddons }
    (p', true)

def profileLogout (p : ProfileState) (officialAddons : List Nat) : ProfileState :=
  let nextProfile : ProfileState := {
    uid := none,
    addons := officialAddons,
    addonsLocked := false,
    addonsLoading := false,
    addonsGeneration := p.addonsGeneration
  }
  if nextProfile != p then
    { nextProfile with addonsGeneration := p.addonsGeneration + 1 }
  else
    p

def engineSettled (wantUid actualUid : Option Nat) (addonsLoading : Bool) : Bool :=
  (match wantUid with | none => true | some w => actualUid == some w) && !addonsLoading

theorem diff_uid_never_leaks_addons (p : ProfileState) (newUid : Nat)
    (hDiff : p.uid ≠ some newUid) :
    let (p', _) := profileSwitch p newUid
    p'.addons = [] ∧ p'.addonsLoading = true ∧ engineSettled (some newUid) p'.uid p'.addonsLoading = false := by
  have hBeq : (p.uid == some newUid) = false := beq_false_of_ne hDiff
  have hNe : ({ uid := some newUid, addons := [], addonsLocked := false, addonsLoading := true, addonsGeneration := p.addonsGeneration } != p) = true := by
    cases p with
    | mk uid addons locked loading gen =>
        simp only [bne_iff_ne, ne_eq]
        intro hEq
        cases hEq
        exact hDiff rfl
  simp [profileSwitch, engineSettled, hBeq, hNe]

theorem same_uid_preserves_addons (p : ProfileState) (u : Nat)
    (hSame : p.uid = some u) :
    (profileSwitch p u).1.addons = p.addons := by
  unfold profileSwitch
  simp only [hSame, beq_self_eq_true, ite_true]
  split <;> rfl

theorem stale_addons_result_is_silent_and_preserves_loading (p : ProfileState)
    (pullGen : Nat) (res : Option (List Nat))
    (hStale : pullGen ≠ p.addonsGeneration) :
    let (p', changed, emitted) := addonsApiResult p pullGen res
    p' = p ∧ changed = false ∧ emitted = false := by
  have hNe : (pullGen != p.addonsGeneration) = true := bne_iff_ne.mpr hStale
  simp [addonsApiResult, hNe]

theorem addons_result_clears_loading_and_emits_new_state (p : ProfileState)
    (res : Option (List Nat))
    (hLoading : p.addonsLoading = true) :
    let (p', changed, emitted) := addonsApiResult p p.addonsGeneration res
    p'.addonsLoading = false ∧ changed = true ∧ emitted = true := by
  cases res with
  | none => simp [addonsApiResult, hLoading]
  | some xs => simp [addonsApiResult, hLoading]

theorem mutate_addons_refused_while_loading (p : ProfileState) (nextAddons : List Nat)
    (hLoading : p.addonsLoading = true) :
    let (p', applied) := mutateAddons p nextAddons
    p' = p ∧ applied = false := by
  simp [mutateAddons, hLoading]

theorem supersede_addons_pull_clears_loading_and_invalidates_prior_pull (p : ProfileState)
    (res : Option (List Nat))
    (hLoading : p.addonsLoading = true) :
    let (p', wasLoading) := supersedeAddonsPull p
    let (pAfterStale, staleChanged, staleEmitted) := addonsApiResult p' p.addonsGeneration res
    p'.addonsLoading = false ∧
    wasLoading = true ∧
    pAfterStale = p' ∧
    staleChanged = false ∧
    staleEmitted = false := by
  have hNe : (p.addonsGeneration != p.addonsGeneration + 1) = true := by
    simp [bne_iff_ne]
  simp [supersedeAddonsPull, addonsApiResult, hLoading, hNe]

theorem logout_clears_loading (p : ProfileState) (official : List Nat) :
    (profileLogout p official).addonsLoading = false := by
  unfold profileLogout
  dsimp only
  split
  · rfl
  · rename_i hNotNe
    have hEq :
        ({ uid := none, addons := official, addonsLocked := false,
           addonsLoading := false, addonsGeneration := p.addonsGeneration } : ProfileState) = p := by
      simpa [bne_iff_ne] using hNotNe
    rw [← hEq]

/-! ## 3. F-4: iOS LAN-Server Safety for `Stream::convert` -/

inductive StreamKind where
  | directHttp (hasProxyHeaders : Bool)
  | torrent
  | archive
  | ftp
  | nzb
  | youtube
  | magnet
  deriving DecidableEq, Repr

/-- Whether `Stream::convert` receives `Some(configured_url)` vs `None`, driven by
    `Player.streaming_server_ready` (which resets on `ProfileChanged` URL change). -/
def passServerUrlToConvert (kind : StreamKind) (streamingServerReady : Bool) : Bool :=
  match kind with
  | StreamKind.directHttp true => streamingServerReady
  | _ => true

theorem non_direct_streams_always_keep_server_url_on_ios (kind : StreamKind)
    (hNotDirectProxy : kind ≠ StreamKind.directHttp true) :
    passServerUrlToConvert kind false = true := by
  cases kind with
  | directHttp b =>
      cases b with
      | false => rfl
      | true => exact absurd rfl hNotDirectProxy
  | torrent => rfl
  | archive => rfl
  | ftp => rfl
  | nzb => rfl
  | youtube => rfl
  | magnet => rfl

theorem direct_http_proxy_skips_proxy_when_server_absent :
    passServerUrlToConvert (StreamKind.directHttp true) false = false := by
  rfl

theorem direct_http_proxy_uses_proxy_when_server_present :
    passServerUrlToConvert (StreamKind.directHttp true) true = true := by
  rfl

/-! ## 4. F-5: Half-Open `LoadRange` & `viewerProgress` Scale -/

def inHalfOpenRange (start stop idx : Nat) : Bool :=
  start <= idx && idx < stop

def webRangeEnd (len lastRowIndex preloadRows : Nat) : Nat :=
  min len (lastRowIndex + preloadRows + 1)

theorem half_open_excludes_end (start stop : Nat) :
    inHalfOpenRange start stop stop = false := by
  simp [inHalfOpenRange]

theorem half_open_includes_last_visible_row (len lastRow preload : Nat)
    (hLast : lastRow < len) :
    let stop := webRangeEnd len lastRow preload
    inHalfOpenRange 0 stop lastRow = true := by
  dsimp [webRangeEnd, inHalfOpenRange]
  simp only [Nat.zero_le, decide_true, Bool.true_and, decide_eq_true_eq]
  exact Nat.lt_min.mpr ⟨hLast, by omega⟩

/-- Integer percentage `min 100 ((t * 100) / d)` matches `Math.min(100, (r.t / d) * 100)`. -/
def progressPercent (t d : Nat) : Nat :=
  if d > 0 then min 100 ((t * 100) / d) else 0

theorem progress_percent_bounded (t d : Nat) :
    progressPercent t d ≤ 100 := by
  unfold progressPercent
  split
  · exact Nat.min_le_left 100 _
  · omega

theorem progress_percent_half (d : Nat) (h : d > 0) :
    progressPercent d (2 * d) = 50 := by
  unfold progressPercent
  have h2 : 2 * d > 0 := by omega
  simp only [h2, ite_true]
  have hdiv : d * 100 / (2 * d) = 50 := by
    have : d * 100 = 50 * (2 * d) := by omega
    rw [this, Nat.mul_div_cancel _ h2]
  rw [hdiv]
  decide

/-! ## 5. F-7: StreamingServer Probe & UpdateSettings Invariants -/

inductive ServerLoadable where
  | loading
  | ready (val : Nat)
  | err
  deriving DecidableEq, Repr

structure ServerState where
  settings : ServerLoadable
  prevSettings : Option Nat
  probing : Bool
  updateGen : Nat
  probeGen : Nat
  hasBaseUrl : Bool
  deriving DecidableEq, Repr

def serverReload (s : ServerState) : ServerState :=
  let nonDisruptive := match s.settings with | .ready _ => true | _ => false
  let saveInFlight := s.prevSettings.isSome
  { settings := if nonDisruptive then s.settings else .loading,
    prevSettings := if nonDisruptive then s.prevSettings else none,
    probing := if saveInFlight then s.probing else true,
    updateGen := if nonDisruptive then s.updateGen else s.updateGen + 1,
    probeGen := s.probeGen + 1,
    hasBaseUrl := if nonDisruptive then s.hasBaseUrl else false }

def serverUpdateSettings (s : ServerState) (nextVal : Nat) : ServerState :=
  match s.settings with
  | .ready cur =>
      { settings := .ready nextVal,
        prevSettings := match s.prevSettings with | some p => some p | none => some cur,
        probing := false,
        updateGen := s.updateGen + 1,
        probeGen := s.probeGen,
        hasBaseUrl := s.hasBaseUrl }
  | _ => s

def serverSettingsResult (s : ServerState) (probeGen : Nat) (res : Option Nat) : ServerState :=
  let isLoading := s.settings == .loading
  let isErr := res.isNone
  if s.probeGen == probeGen && (isLoading || s.probing || isErr) then
    match res with
    | some v =>
        { s with settings := .ready v, probing := false, hasBaseUrl := true }
    | none =>
        { settings := .err,
          prevSettings := none,
          probing := false,
          updateGen := s.updateGen + 1,
          probeGen := s.probeGen,
          hasBaseUrl := false }
  else
    s

def serverUpdateSettingsResult (s : ServerState) (updateGen : Nat) (ok : Bool) : ServerState :=
  if s.updateGen != updateGen then s
  else if ok then { s with prevSettings := none }
  else
    match s.prevSettings with
    | some prev => { s with settings := .ready prev, prevSettings := none }
    | none => s

/-- Stale `Ok` probe while `UpdateSettings` is in flight never clobbers the saved value. -/
theorem stale_ok_probe_does_not_clobber_inflight_save (oldVal newVal : Nat) :
    let s0 : ServerState := { settings := .ready oldVal, prevSettings := none, probing := false, updateGen := 0, probeGen := 0, hasBaseUrl := true }
    let sReload := serverReload s0
    let s1 := serverUpdateSettings sReload newVal
    let s2 := serverSettingsResult s1 sReload.probeGen (some oldVal)
    s2.settings = .ready newVal := by
  rfl

/-- Current `Err` probe during an in-flight save surfaces `err` and prevents the
    subsequent failed `UpdateSettingsResult` from resurrecting `ready`. -/
theorem err_probe_during_save_marks_server_offline_permanently (oldVal newVal : Nat) :
    let s0 : ServerState := { settings := .ready oldVal, prevSettings := none, probing := false, updateGen := 0, probeGen := 0, hasBaseUrl := true }
    let sReload := serverReload s0
    let s1 := serverUpdateSettings sReload newVal
    let s2 := serverSettingsResult s1 sReload.probeGen none
    let s3 := serverUpdateSettingsResult s2 s1.updateGen false
    s2.settings = .err ∧ s3.settings = .err ∧ s3.hasBaseUrl = false := by
  simp [serverReload, serverUpdateSettings, serverSettingsResult, serverUpdateSettingsResult]

/-- R3-2 invariant: an older timed-out `Err` probe cannot overwrite a newer `Ok` probe. -/
theorem older_err_probe_does_not_clobber_newer_ok_probe (val : Nat) :
    let s0 : ServerState := { settings := .err, prevSettings := none, probing := false, updateGen := 0, probeGen := 0, hasBaseUrl := false }
    let s1 := serverReload s0
    let s2 := serverReload s1
    let s3 := serverSettingsResult s2 s2.probeGen (some val)
    let s4 := serverSettingsResult s3 s1.probeGen none
    s3.settings = .ready val ∧ s4 = s3 ∧ s4.settings = .ready val ∧ s4.hasBaseUrl = true := by
  simp [serverReload, serverSettingsResult]

/-- R3-2 + F-7 invariant: an older timed-out `Err` probe after a newer `Ok` probe also
    cannot abort a subsequent in-flight `UpdateSettings`. -/
theorem older_err_probe_does_not_abort_inflight_save (val newVal : Nat) :
    let s0 : ServerState := { settings := .err, prevSettings := none, probing := false, updateGen := 0, probeGen := 0, hasBaseUrl := false }
    let s1 := serverReload s0
    let s2 := serverReload s1
    let s3 := serverSettingsResult s2 s2.probeGen (some val)
    let sSave := serverUpdateSettings s3 newVal
    let sAfterErr := serverSettingsResult sSave s1.probeGen none
    let sDone := serverUpdateSettingsResult sAfterErr sSave.updateGen true
    sAfterErr = sSave ∧ sDone.settings = .ready newVal ∧ sDone.prevSettings = none ∧ sDone.hasBaseUrl = true := by
  simp [serverReload, serverUpdateSettings, serverSettingsResult, serverUpdateSettingsResult]

/-- Failed `UpdateSettings` on a live server restores `oldVal` without clearing `hasBaseUrl`. -/
theorem failed_save_restores_prev_settings_without_losing_base_url (oldVal newVal : Nat) :
    let s0 : ServerState := { settings := .ready oldVal, prevSettings := none, probing := false, updateGen := 0, probeGen := 0, hasBaseUrl := true }
    let s1 := serverUpdateSettings s0 newVal
    let s2 := serverUpdateSettingsResult s1 s1.updateGen false
    s2.settings = .ready oldVal ∧ s2.hasBaseUrl = true := by
  simp [serverUpdateSettings, serverUpdateSettingsResult]

/-- Player monotonic probe-generation guard (`player.rs` `StreamingServerSettingsResult`):
    once a newer probe `g2` settles readiness, an older probe `g1 < g2` cannot clobber it. -/
structure PlayerServerState where
  ready : Bool
  lastProbeGen : Option Nat
  deriving DecidableEq, Repr

def playerServerResult (s : PlayerServerState) (gen : Nat) (ok : Bool) : PlayerServerState :=
  match s.lastProbeGen with
  | some last => if gen >= last then { ready := ok, lastProbeGen := some gen } else s
  | none => { ready := ok, lastProbeGen := some gen }

theorem player_older_err_probe_does_not_clobber_newer_ok_probe (g1 g2 : Nat) (hLt : g1 < g2) :
    let s0 : PlayerServerState := { ready := false, lastProbeGen := none }
    let s1 := playerServerResult s0 g2 true
    let s2 := playerServerResult s1 g1 false
    s1.ready = true ∧ s2 = s1 ∧ s2.ready = true := by
  have hNotGe : ¬ (g1 ≥ g2) := by omega
  simp [playerServerResult, hNotGe]

/-! ## 6. P2-2: Empty-Addons-After-Settled Retry State Machine -/

structure AddonRetryState where
  owner : Option Nat
  attempts : Nat
  pendingTimer : Bool
  inFlight : Bool
  maxRetries : Nat
  deriving DecidableEq, Repr

def addonRetryReset (st : AddonRetryState) : AddonRetryState :=
  { st with owner := none, attempts := 0, pendingTimer := false, inFlight := false }

/-- Observes a ctx/addons snapshot (`engine-rpc.js`). Arms a bounded backoff timer only when
    signed in, settled (`!addonsLoading` and matching selected profile), `profile.addons` is
    empty, and no retry is already scheduled or in flight. Stops immediately when addons arrive,
    auth is cleared, or the retry cap is reached. -/
def addonRetryObserve (st : AddonRetryState)
    (hasAuth settled addonsEmpty : Bool) (currentOwner : Nat) : AddonRetryState :=
  if !hasAuth || !addonsEmpty then
    addonRetryReset st
  else if !settled then
    if st.owner == some currentOwner then
      { st with pendingTimer := false }
    else
      addonRetryReset st
  else if st.owner == some currentOwner then
    if st.pendingTimer || st.inFlight || st.attempts >= st.maxRetries then
      st
    else
      { st with pendingTimer := true }
  else if st.maxRetries > 0 then
    { st with owner := some currentOwner, attempts := 0, pendingTimer := true, inFlight := false }
  else
    addonRetryReset st

/-- Backoff timer callback (`engine-rpc.js`). Re-reads live ctx and dispatches `PullAddonsFromAPI`
    only when the timer is still pending, no pull is in flight, the owner has not changed,
    auth/settled/empty still hold, and `attempts < maxRetries`. Sets `inFlight := true` on dispatch.
    Returns `(nextState, didDispatch)`. -/
def addonRetryFire (st : AddonRetryState)
    (hasAuth settled addonsEmpty : Bool) (currentOwner : Nat) : AddonRetryState × Bool :=
  if st.pendingTimer && !st.inFlight && st.owner == some currentOwner && hasAuth && settled && addonsEmpty && st.attempts < st.maxRetries then
    ({ st with attempts := st.attempts + 1, pendingTimer := false, inFlight := true }, true)
  else if !hasAuth || !addonsEmpty || st.owner != some currentOwner then
    (addonRetryReset st, false)
  else
    ({ st with pendingTimer := false }, false)

/-- Clears `inFlight` when Core emits `AddonsPulledFromAPI` / `UserAddonsLocked` / `Error`,
    or when the 65 s in-flight watchdog expires (`engine-rpc.js`). -/
def addonRetryComplete (st : AddonRetryState) : AddonRetryState :=
  { st with inFlight := false }

theorem addon_retry_never_dispatches_for_different_owner (st : AddonRetryState)
    (origOwner currentOwner : Nat) (hasAuth settled addonsEmpty : Bool)
    (hOwner : st.owner = some origOwner)
    (hDiff : origOwner ≠ currentOwner) :
    let (st', dispatched) := addonRetryFire st hasAuth settled addonsEmpty currentOwner
    dispatched = false ∧ st'.owner = none ∧ st'.pendingTimer = false ∧ st'.inFlight = false := by
  have hBeq : (some origOwner == some currentOwner) = false := by
    simp [hDiff]
  have hBne : (some origOwner != some currentOwner) = true := by
    simp [hDiff]
  simp [addonRetryFire, addonRetryReset, hOwner, hBeq, hBne]

theorem addon_retry_never_dispatches_when_addons_present (st : AddonRetryState)
    (hasAuth settled : Bool) (currentOwner : Nat) :
    let (st', dispatched) := addonRetryFire st hasAuth settled false currentOwner
    dispatched = false ∧ st'.owner = none ∧ st'.pendingTimer = false ∧ st'.inFlight = false := by
  simp [addonRetryFire, addonRetryReset]

theorem addon_retry_never_dispatches_unauthenticated (st : AddonRetryState)
    (settled addonsEmpty : Bool) (currentOwner : Nat) :
    let (st', dispatched) := addonRetryFire st false settled addonsEmpty currentOwner
    dispatched = false ∧ st'.owner = none ∧ st'.pendingTimer = false ∧ st'.inFlight = false := by
  simp [addonRetryFire, addonRetryReset]

theorem addon_retry_never_dispatches_when_unsettled (st : AddonRetryState)
    (hasAuth addonsEmpty : Bool) (currentOwner : Nat) :
    (addonRetryFire st hasAuth false addonsEmpty currentOwner).2 = false := by
  unfold addonRetryFire
  simp only [Bool.and_false, Bool.false_and, Bool.false_eq_true, ↓reduceIte]
  split <;> rfl

theorem addon_retry_never_dispatches_while_inflight (st : AddonRetryState)
    (hasAuth settled addonsEmpty : Bool) (currentOwner : Nat)
    (hInFlight : st.inFlight = true) :
    (addonRetryFire st hasAuth settled addonsEmpty currentOwner).2 = false := by
  unfold addonRetryFire
  simp only [hInFlight, Bool.not_true, Bool.and_false, Bool.false_and, Bool.false_eq_true, ↓reduceIte]
  split <;> rfl

theorem addon_retry_respects_cap_and_terminates (st : AddonRetryState)
    (hasAuth settled addonsEmpty : Bool) (currentOwner : Nat)
    (hBound : st.attempts ≤ st.maxRetries) :
    let (st', dispatched) := addonRetryFire st hasAuth settled addonsEmpty currentOwner
    st'.attempts ≤ st.maxRetries ∧
    (dispatched = true → st.maxRetries - st'.attempts < st.maxRetries - st.attempts) ∧
    (st.attempts = st.maxRetries → dispatched = false) := by
  unfold addonRetryFire
  cases hCond :
      (st.pendingTimer && !st.inFlight && (st.owner == some currentOwner) && hasAuth && settled && addonsEmpty && (st.attempts < st.maxRetries))
  · simp only [Bool.false_eq_true, ↓reduceIte]
    cases hReset : (!hasAuth || !addonsEmpty || st.owner != some currentOwner)
    · simp [hBound]
    · simp [addonRetryReset]
  · simp only [↓reduceIte]
    have hLt : st.attempts < st.maxRetries := by
      simp only [Bool.and_eq_true, decide_eq_true_eq] at hCond
      exact hCond.2
    refine ⟨by omega, ?_, ?_⟩
    · intro _; omega
    · intro hEq; omega

theorem addon_retry_complete_rearms_below_cap_and_stops_at_cap (st : AddonRetryState)
    (owner : Nat)
    (hOwner : st.owner = some owner)
    (hIdle : st.pendingTimer = false) :
    let cleared := addonRetryComplete st
    let next := addonRetryObserve cleared true true true owner
    (st.attempts < st.maxRetries → next.pendingTimer = true ∧ next.inFlight = false) ∧
    (st.attempts ≥ st.maxRetries → next.pendingTimer = false ∧ next.inFlight = false) := by
  refine ⟨?_, ?_⟩
  · intro hLt
    have hNotGe : ¬ (st.attempts ≥ st.maxRetries) := by omega
    simp [addonRetryComplete, addonRetryObserve, hOwner, hIdle, hNotGe]
  · intro hGe
    simp [addonRetryComplete, addonRetryObserve, hOwner, hIdle, hGe]

/-! ## 7. P2-3: F-4 Serializer `proxy_headers` Parity -/

/-- Legacy buggy `serialize_player` rule (`is_direct_http_proxy && streaming_server.base_url.is_none()`):
    diverged from Core's `passServerUrlToConvert` whenever `base_url` was `Some` (`baseUrlPresent = true`)
    while the server probe had not succeeded (`streamingServerReady = false`). -/
def legacySerializeKeepsProxyHeaders (kind : StreamKind) (baseUrlPresent : Bool) : Bool :=
  match kind with
  | StreamKind.directHttp true => !baseUrlPresent
  | _ => false

/-- Fixed `serialize_player_stream` rule (`stream_skips_server_proxy` on `player.streaming_server_ready`):
    uses Core's exact predicate, independent of `streaming_server.base_url`. -/
def serializeKeepsProxyHeaders (kind : StreamKind) (streamingServerReady : Bool) : Bool :=
  !passServerUrlToConvert kind streamingServerReady

/-- Proves the concrete P2-3 failure: when `baseUrlPresent = true` and `streamingServerReady = false`,
    Core skipped the proxy (`passServerUrlToConvert = false`), yet the legacy rule dropped `proxy_headers`,
    whereas the fixed rule keeps them. -/
theorem legacy_serializer_diverges_from_core_when_unready_with_base_url :
    passServerUrlToConvert (StreamKind.directHttp true) false = false ∧
    legacySerializeKeepsProxyHeaders (StreamKind.directHttp true) true = false ∧
    serializeKeepsProxyHeaders (StreamKind.directHttp true) false = true := by
  exact ⟨rfl, rfl, rfl⟩

/-- Fixed serializer keeps `proxy_headers` iff Core skipped server proxying (`convert(None)`). -/
theorem fixed_serializer_always_complements_core (kind : StreamKind) (ready : Bool) :
    serializeKeepsProxyHeaders kind ready = !passServerUrlToConvert kind ready := by
  rfl

theorem direct_http_proxy_ready_strips_headers :
    passServerUrlToConvert (StreamKind.directHttp true) true = true ∧
    serializeKeepsProxyHeaders (StreamKind.directHttp true) true = false := by
  exact ⟨rfl, rfl⟩

theorem non_direct_streams_strip_serialized_proxy_headers (kind : StreamKind)
    (ready : Bool) (hNotDirectProxy : kind ≠ StreamKind.directHttp true) :
    serializeKeepsProxyHeaders kind ready = false := by
  cases kind with
  | directHttp b =>
      cases b with
      | false => rfl
      | true => exact absurd rfl hNotDirectProxy
  | torrent => rfl
  | archive => rfl
  | ftp => rfl
  | nzb => rfl
  | youtube => rfl
  | magnet => rfl

/-! ## 8. P2-4: Storage Recovery & Bucket UID Isolation -/

inductive StorageRead (α : Type) where
  | ok (val : Option α)
  | corrupt
  deriving DecidableEq, Repr

inductive SchemaMigrationResult where
  | ok (version : Nat)
  | downgrade (found expected : Nat)
  deriving DecidableEq, Repr

def recoverInstallationId (read : StorageRead Nat) (fresh : Nat) : Nat × Bool :=
  match read with
  | .ok (some id) => (id, false)
  | .ok none => (fresh, false)
  | .corrupt => (fresh, true)

structure StoredBucket where
  uid : Option Nat
  items : Nat
  deriving DecidableEq, Repr

def recoverBucket (read : StorageRead StoredBucket) (targetUid : Option Nat) : StoredBucket × Bool :=
  match read with
  | .ok (some b) =>
      if b.uid == targetUid then (b, false)
      else ({ uid := targetUid, items := 0 }, false)
  | .ok none => ({ uid := targetUid, items := 0 }, false)
  | .corrupt => ({ uid := targetUid, items := 0 }, true)

def mergeLibraryBucket (base : StoredBucket) (incoming : StoredBucket) : StoredBucket :=
  if base.uid == incoming.uid then
    { base with items := base.items + incoming.items }
  else
    base

structure RawStorage where
  profileUid : StorageRead Nat
  libraryRecent : StorageRead StoredBucket
  libraryOther : StorageRead StoredBucket
  streams : StorageRead StoredBucket
  contentSettings : StorageRead StoredBucket
  streamPresets : StorageRead StoredBucket
  serverUrls : StorageRead StoredBucket
  notifications : StorageRead StoredBucket
  searchHistory : StorageRead StoredBucket
  dismissedEvents : StorageRead StoredBucket
  deriving DecidableEq, Repr

/-- Models `Env::migrate_storage_schema` (`src/runtime/env.rs`):
    - `.corrupt` or `.ok none` starts at v0 and runs `v1..v31`, which clears `profile`,
      `library_recent`, `library`, `streams`, `search_history`, `dismissed_events`,
      `streaming_server_urls`, `stream_presets`, and `content_settings` (leaving only
      `notifications` untouched until `initStorageBuckets` filters its `uid`).
    - `.ok (some v)` with `v > currentSchema` returns `.downgrade v currentSchema`. -/
def applySchemaMigration (schemaRead : StorageRead Nat) (currentSchema : Nat)
    (raw : RawStorage) : SchemaMigrationResult × RawStorage × Bool :=
  let resetFromV0 : RawStorage := {
    profileUid := .ok none,
    libraryRecent := .ok none,
    libraryOther := .ok none,
    streams := .ok none,
    contentSettings := .ok none,
    streamPresets := .ok none,
    serverUrls := .ok none,
    notifications := raw.notifications,
    searchHistory := .ok none,
    dismissedEvents := .ok none
  }
  match schemaRead with
  | .corrupt => (.ok currentSchema, resetFromV0, true)
  | .ok none => (.ok currentSchema, resetFromV0, false)
  | .ok (some v) =>
      if v > currentSchema then (.downgrade v currentSchema, raw, false)
      else (.ok currentSchema, raw, false)

structure InitBuckets where
  profileUid : Option Nat
  profileRecovered : Bool
  library : StoredBucket
  streams : StoredBucket
  contentSettings : StoredBucket
  streamPresets : StoredBucket
  serverUrls : StoredBucket
  notifications : StoredBucket
  searchHistory : StoredBucket
  dismissedEvents : StoredBucket
  deriving DecidableEq, Repr

def initStorageBuckets (raw : RawStorage) : InitBuckets :=
  let (profileUid, profileRecovered) := match raw.profileUid with
    | .ok uid => (uid, false)
    | .corrupt => (none, true)
  let (recent, _) := recoverBucket raw.libraryRecent profileUid
  let (other, _) := recoverBucket raw.libraryOther profileUid
  let library := mergeLibraryBucket (mergeLibraryBucket { uid := profileUid, items := 0 } recent) other
  { profileUid,
    profileRecovered,
    library,
    streams := (recoverBucket raw.streams profileUid).1,
    contentSettings := (recoverBucket raw.contentSettings profileUid).1,
    streamPresets := (recoverBucket raw.streamPresets profileUid).1,
    serverUrls := (recoverBucket raw.serverUrls profileUid).1,
    notifications := (recoverBucket raw.notifications profileUid).1,
    searchHistory := (recoverBucket raw.searchHistory profileUid).1,
    dismissedEvents := (recoverBucket raw.dismissedEvents profileUid).1 }

@[simp] theorem recoverBucket_uid (read : StorageRead StoredBucket) (targetUid : Option Nat) :
    (recoverBucket read targetUid).1.uid = targetUid := by
  cases read with
  | corrupt => rfl
  | ok opt =>
      cases opt with
      | none => rfl
      | some b =>
          unfold recoverBucket
          by_cases h : b.uid == targetUid
          · simp only [h, ite_true]
            exact eq_of_beq h
          · simp [h]

@[simp] theorem mergeLibraryBucket_uid (base incoming : StoredBucket) :
    (mergeLibraryBucket base incoming).uid = base.uid := by
  unfold mergeLibraryBucket
  split <;> rfl

theorem corrupt_installation_id_recovers_fresh (fresh : Nat) :
    recoverInstallationId .corrupt fresh = (fresh, true) := by
  rfl

theorem corrupt_schema_migration_clears_profile_and_preserves_uid_invariant
    (currentSchema : Nat) (raw : RawStorage) :
    let (res, migrated, recovered) := applySchemaMigration .corrupt currentSchema raw
    let out := initStorageBuckets migrated
    res = .ok currentSchema ∧
    recovered = true ∧
    out.profileUid = none ∧
    out.library.uid = none ∧
    out.notifications.uid = none ∧
    out.streams.uid = none := by
  simp [applySchemaMigration, initStorageBuckets]

theorem valid_future_schema_returns_downgrade (v currentSchema : Nat) (raw : RawStorage) (hGt : v > currentSchema) :
    (applySchemaMigration (.ok (some v)) currentSchema raw).1 = .downgrade v currentSchema := by
  simp [applySchemaMigration, hGt]

/-- After storage init, every uid-scoped bucket has `uid = profileUid`, regardless of corrupt keys
    or leftover buckets from a previously signed-in user. -/
theorem init_storage_every_bucket_matches_profile_uid (raw : RawStorage) :
    let out := initStorageBuckets raw
    out.library.uid = out.profileUid ∧
    out.streams.uid = out.profileUid ∧
    out.contentSettings.uid = out.profileUid ∧
    out.streamPresets.uid = out.profileUid ∧
    out.serverUrls.uid = out.profileUid ∧
    out.notifications.uid = out.profileUid ∧
    out.searchHistory.uid = out.profileUid ∧
    out.dismissedEvents.uid = out.profileUid := by
  simp [initStorageBuckets]

/-- If `profile` is corrupt, init resets `profileUid = none`, marks `profileRecovered = true`, and
    drops any signed-in user's library items (`library.items = 0`). -/
theorem corrupt_profile_drops_other_users_library (raw : RawStorage)
    (u1 u2 : Nat) (n1 n2 : Nat)
    (hProf : raw.profileUid = .corrupt)
    (hRec : raw.libraryRecent = .ok (some { uid := some u1, items := n1 }))
    (hOth : raw.libraryOther = .ok (some { uid := some u2, items := n2 })) :
    let out := initStorageBuckets raw
    out.profileUid = none ∧
    out.profileRecovered = true ∧
    out.library = { uid := none, items := 0 } := by
  simp [initStorageBuckets, recoverBucket, mergeLibraryBucket, hProf, hRec, hOth]

end TrackBSpec
