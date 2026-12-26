/-
  Vera Playback Watch Progress Isolation Specification (Lean 4)

  Mirrors the iOS player ownership and watch-progress guards (`ios/Dxbi/Player/WatchProgress.swift`,
  `ios/Dxbi/Engine/Stremio+Play.swift`, `ios/Dxbi/Player/Playback.swift`) across the asynchronous
  WKWebView bridge (`vera/bridge/engine-rpc.js`, `vera/bridge/playback.js`,
  `vera/bridge/playback/retry-close.js`):

  1. Play start (`play` / `play(link:)` / `adultOn`): captures the requesting viewer's profile id and a
     monotonic play-request sequence before any await, sends `viewer` with both `phone.play` and `play`,
     and rejects the request if the viewer changed, a switch started, or `PlayLane.forget()` fired
     (even if the viewer switches back).
  2. Handoff acceptance (`handOver`): rejects a handoff whose payload `viewer` disagrees with the
     current viewer (including after sign-out, when `curViewer = none`) or while a switch is in flight.
  3. Progress & party ticks (`progress`, `partyTick`): every `Playback` holds its own immutable
     `(playbackId, viewerId)` captured at start — never re-reading mutable `self.playback` or
     `self.viewer`. Swift checks owner == current before queuing JS, AND the queued JS carries the
     starting viewer's profile id so an in-flight save arriving after a viewer change on the page is
     dropped rather than written to the new viewer.
  4. Closing playback (`closed` / `pendingClose`): `pendingClose` always carries the closing playback's
     own `"viewer"` (matching Android `PlaybackBus.kt`), so WebView-restart recovery (`resumePlayback`)
     restores progress only for the starting viewer and never for another. Closing a stale playback
     never clears a newer active playback, and closing after a viewer switch suppresses progress,
     Play Next, and error toasts while still cleaning up the page's route.
  5. Viewer switch lifecycle (`flushPlaybackForSwitch` + `PlayLane.forget()`): flushing before a switch
     saves the outgoing viewer's position to the outgoing viewer; `forget()` cancels in-flight play
     requests, resets `nextTarget`, and closes any open playback without polluting the incoming viewer.
  6. External player (`watchedElsewhere` / `playExternally`): only marks a title watched for the viewer
     who started playback, never across a viewer switch or for offline downloads.

  Check with:
    lean vera/proofs/PlaybackProgressSpec.lean
-/

namespace Vera.PlaybackProgress

/-- Normalize optional viewer/profile id: `some ""` is absent (`none`). -/
def normId : Option String → Option String
  | none => none
  | some s => if s.isEmpty then none else some s

theorem normId_idem (v : Option String) : normId (normId v) = normId v := by
  cases v with
  | none => rfl
  | some s =>
    by_cases h : s.isEmpty
    · simp [normId, h]
    · simp [normId, h]

theorem normId_empty : normId (some "") = none := rfl

/-- Immutable playback ownership captured once when `Playback` is created. -/
structure Owner where
  playbackId : String
  viewer : Option String
  offline : Bool
  deriving DecidableEq, Repr

/-- Owner resolved from the handoff payload's `"viewer"` first, else the viewer active at start. -/
def ownerOf (payloadViewer startingViewer : Option String) (playbackId : String) (offline : Bool) : Owner :=
  { playbackId := playbackId
    viewer := normId payloadViewer <|> normId startingViewer
    offline := offline }

theorem ownerOf_prefers_payload (pv sv : String) (pid : String) (off : Bool) (hpv : pv.isEmpty = false) :
    (ownerOf (some pv) (some sv) pid off).viewer = some pv := by
  simp [ownerOf, normId, hpv, Option.orElse]

theorem ownerOf_falls_back_to_start (sv : String) (pid : String) (off : Bool) (hsv : sv.isEmpty = false) :
    (ownerOf none (some sv) pid off).viewer = some sv ∧
    (ownerOf (some "") (some sv) pid off).viewer = some sv := by
  simp [ownerOf, normId, hsv, Option.orElse]

theorem ownerOf_viewer_normalized (pv sv : Option String) (pid : String) (off : Bool) :
    normId (ownerOf pv sv pid off).viewer = (ownerOf pv sv pid off).viewer := by
  unfold ownerOf
  cases h : normId pv with
  | some p =>
    have hp : normId (some p) = some p := by
      have := normId_idem pv
      rw [h] at this
      exact this
    simpa [Option.orElse] using hp
  | none =>
    simpa [Option.orElse] using normId_idem sv

-- ---------------------------------------------------------------------------
-- 1. Play start & adult check
-- ---------------------------------------------------------------------------

/-- Guard for `play(_ option:)` and `play(link:)`: Swift checks `(reqSeq, reqViewer, !switching)` and
    passes `viewer: reqViewer` to `dx("phone.play", ...)` and `ask("play", ...)`, where `engine-rpc.js`
    re-checks `viewer === window.__dxbi?.veraViewer?.()`. -/
def mayStartPlay (reqViewer curViewer pageViewer : Option String)
    (reqSeq curSeq : Nat) (switching : Bool) : Bool :=
  !switching &&
  reqSeq == curSeq &&
  normId reqViewer == normId curViewer &&
  normId reqViewer == normId pageViewer

/-- Guard for `adultOn(for:)` fallback: bound to the requesting viewer, never a newly switched viewer. -/
def adultAllowed (reqViewer curViewer rulesViewer : Option String)
    (kids : Bool) (kidsAge : Nat) (adultContent : Bool) : Bool :=
  match normId reqViewer with
  | none => false
  | some v =>
    !kids && kidsAge == 0 && adultContent &&
    normId curViewer == some v &&
    normId rulesViewer == some v

/-- Models legacy iOS `ask("play", ["link": link])` omitting `"viewer"`: `engine-rpc.js` skips its
    `if (viewer != null && viewer !== veraViewer())` check whenever `sentViewer = none`. -/
def legacyEnginePlay (sentViewer pageViewer : Option String) : Bool :=
  match sentViewer with
  | none => true
  | some v => normId (some v) == normId pageViewer

/-- Counterexample (today's bug): Viewer A taps Play without sending `"viewer"`, switches to Viewer B
    while the request is in flight, and `engine-rpc.js` launches A's stream under B. -/
theorem legacy_play_leaks_across_switch :
    legacyEnginePlay none (some "v2") = true ∧
    mayStartPlay (some "v1") (some "v2") (some "v2") 1 1 false = false ∧
    mayStartPlay (some "v1") (some "v1") (some "v2") 1 1 false = false := by decide

theorem play_requires_matching_viewer_and_seq
    (req cur page : Option String) (rSeq cSeq : Nat) (sw : Bool)
    (h : mayStartPlay req cur page rSeq cSeq sw = true) :
    sw = false ∧ rSeq = cSeq ∧ normId req = normId cur ∧ normId req = normId page := by
  simp only [mayStartPlay, Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at h
  exact ⟨h.1.1.1, h.1.1.2, h.1.2, h.2⟩

theorem play_rejected_after_viewer_switch
    (req cur page : Option String) (rSeq cSeq : Nat) (sw : Bool)
    (h : normId req ≠ normId cur) :
    mayStartPlay req cur page rSeq cSeq sw = false := by
  have hne : (normId req == normId cur) = false := beq_false_of_ne h
  simp [mayStartPlay, hne]

theorem play_rejected_when_page_switched_in_flight
    (req cur page : Option String) (rSeq cSeq : Nat) (sw : Bool)
    (h : normId req ≠ normId page) :
    mayStartPlay req cur page rSeq cSeq sw = false := by
  have hne : (normId req == normId page) = false := beq_false_of_ne h
  simp [mayStartPlay, hne]

theorem play_rejected_after_forget_even_if_switched_back
    (v : Option String) (seq : Nat) :
    mayStartPlay v v v seq (seq + 1) false = false := by
  have hne : (seq == seq + 1) = false := beq_false_of_ne (by omega)
  simp [mayStartPlay, hne]

theorem adult_check_rejects_viewer_mismatch
    (req cur rules : Option String) (kids : Bool) (age : Nat) (ac : Bool)
    (h : normId cur ≠ normId req ∨ normId rules ≠ normId req) :
    adultAllowed req cur rules kids age ac = false := by
  unfold adultAllowed
  cases hr : normId req with
  | none => rfl
  | some v =>
    rcases h with hc | hru
    · rw [hr] at hc
      have hne : (normId cur == some v) = false := beq_false_of_ne hc
      simp [hne]
    · rw [hr] at hru
      have hne : (normId rules == some v) = false := beq_false_of_ne hru
      simp [hne]

-- ---------------------------------------------------------------------------
-- 2. Handoff acceptance (`handOver`)
-- ---------------------------------------------------------------------------

def acceptHandoff (payloadViewer curViewer : Option String) (switching : Bool) : Bool :=
  !switching && normId payloadViewer == normId curViewer

theorem handoff_rejects_other_viewer (pv cv : Option String) (sw : Bool) (h : normId pv ≠ normId cv) :
    acceptHandoff pv cv sw = false := by
  have hne : (normId pv == normId cv) = false := beq_false_of_ne h
  simp [acceptHandoff, hne]

theorem handoff_rejects_after_signout (pv : String) (hpv : pv.isEmpty = false) :
    acceptHandoff (some pv) none false = false := by
  simp [acceptHandoff, normId, hpv]

theorem handoff_rejects_while_switching (pv cv : Option String) :
    acceptHandoff pv cv true = false := by
  simp [acceptHandoff]

-- ---------------------------------------------------------------------------
-- 3. Progress reporting & in-flight WKWebView JS delivery
-- ---------------------------------------------------------------------------

structure ProgressSave where
  playbackId : String
  viewer : Option String
  timeMs : Nat
  durationMs : Nat
  paused : Bool
  seek : Bool
  deriving DecidableEq, Repr

/-- Swift-side gate before queuing `onProgress` / `onPartyTick` to WKWebView. -/
def mayEmitProgress (owner : Owner) (activePlaybackId : Option String)
    (curViewer : Option String) (switching : Bool) : Bool :=
  !owner.offline &&
  !switching &&
  !owner.playbackId.isEmpty &&
  activePlaybackId == some owner.playbackId &&
  normId owner.viewer == normId curViewer

/-- Emits a progress save stamped with `owner`'s immutable `playbackId` and `viewer`. -/
def emitProgress (owner : Owner) (activePlaybackId : Option String)
    (curViewer : Option String) (switching : Bool)
    (timeMs durationMs : Nat) (paused seek : Bool) : Option ProgressSave :=
  if mayEmitProgress owner activePlaybackId curViewer switching then
    some { playbackId := owner.playbackId, viewer := normId owner.viewer,
           timeMs := timeMs, durationMs := durationMs, paused := paused, seek := seek }
  else none

/-- In-flight JS guard evaluated inside WKWebView when the queued script runs:
    `window.__dxbi && typeof window.__dxbi.veraViewer === "function" && window.__dxbi.veraViewer() === "<viewer>"`
    (or absent/empty viewer when `saveViewer = none`). -/
def jsViewerMatches (saveViewer pageViewer : Option String) : Bool :=
  normId saveViewer == normId pageViewer

structure ActiveBridgeSession where
  playbackId : String
  viewer : Option String
  pending : Bool
  hashMatches : Bool
  deriving DecidableEq, Repr

/-- Full page-side delivery of a queued `ProgressSave` against the per-viewer progress map `store`. -/
def deliverProgress (store : Option String → Option Nat)
    (session : Option ActiveBridgeSession) (pageViewer : Option String)
    (save : ProgressSave) : Option String → Option Nat :=
  let accepted :=
    jsViewerMatches save.viewer pageViewer &&
    match session with
    | none => false
    | some s =>
      !s.pending &&
      !save.playbackId.isEmpty &&
      s.playbackId == save.playbackId &&
      s.hashMatches &&
      normId s.viewer == normId pageViewer
  if accepted then
    fun v => if v == normId pageViewer then some save.timeMs else store v
  else store

/-- Core safety invariant: a progress save emitted for `owner` NEVER modifies any viewer other than
    `normId owner.viewer`, even if the page switched viewers while the save was in flight. -/
theorem progress_never_modifies_other_viewer
    (owner : Owner) (activePid : Option String) (curViewer pageViewer : Option String)
    (switching : Bool) (timeMs durMs : Nat) (paused seek : Bool)
    (store : Option String → Option Nat) (session : Option ActiveBridgeSession)
    (save : ProgressSave) (u : Option String)
    (hemit : emitProgress owner activePid curViewer switching timeMs durMs paused seek = some save)
    (hne : u ≠ normId owner.viewer) :
    deliverProgress store session pageViewer save u = store u := by
  unfold emitProgress at hemit
  split at hemit
  · obtain rfl := Option.some.inj hemit
    unfold deliverProgress
    dsimp only
    by_cases hacc : (jsViewerMatches (normId owner.viewer) pageViewer &&
        match session with
        | none => false
        | some s =>
          !s.pending && !owner.playbackId.isEmpty && s.playbackId == owner.playbackId &&
          s.hashMatches && normId s.viewer == normId pageViewer) = true
    · simp only [hacc, ite_true]
      simp only [Bool.and_eq_true, jsViewerMatches, beq_iff_eq, normId_idem] at hacc
      have hu : (u == normId pageViewer) = false := beq_false_of_ne (by rw [← hacc.1]; exact hne)
      simp [hu]
    · simp [hacc]
  · simp at hemit

/-- Even directly at delivery time, if the page switched to another viewer while a save was on its way,
    `deliverProgress` drops the save completely (even if `session` was stale or mismatched). -/
theorem inflight_save_dropped_when_page_viewer_changed
    (store : Option String → Option Nat) (session : Option ActiveBridgeSession)
    (save : ProgressSave) (pageViewer : Option String)
    (hdiff : normId save.viewer ≠ normId pageViewer) :
    deliverProgress store session pageViewer save = store := by
  have hjs : jsViewerMatches save.viewer pageViewer = false := beq_false_of_ne hdiff
  simp [deliverProgress, hjs]

/-- Liveness: when the viewer did not change and the active session matches, the save writes `timeMs`
    to the starting viewer and leaves every other viewer untouched. -/
theorem same_viewer_progress_writes_to_starter
    (owner : Owner) (timeMs durMs : Nat) (paused seek : Bool)
    (store : Option String → Option Nat)
    (hoff : owner.offline = false) (hpid : owner.playbackId.isEmpty = false) :
    let session := some { playbackId := owner.playbackId, viewer := owner.viewer,
                          pending := false, hashMatches := true }
    match emitProgress owner (some owner.playbackId) owner.viewer false timeMs durMs paused seek with
    | none => False
    | some save =>
      deliverProgress store session owner.viewer save (normId owner.viewer) = some timeMs ∧
      ∀ u, u ≠ normId owner.viewer →
        deliverProgress store session owner.viewer save u = store u := by
  dsimp only
  have hmay : mayEmitProgress owner (some owner.playbackId) owner.viewer false = true := by
    simp [mayEmitProgress, hoff, hpid]
  simp only [emitProgress, hmay, ite_true]
  refine ⟨?_, fun u hu => ?_⟩
  · simp [deliverProgress, jsViewerMatches, normId_idem, hpid]
  · simp [deliverProgress, jsViewerMatches, normId_idem, hpid, hu]

/-- A late callback from an earlier `Playback` after a newer one replaced `self.playback` is rejected. -/
theorem stale_playback_rejected_after_replacement
    (owner : Owner) (newPid : String) (curViewer : Option String) (sw : Bool)
    (timeMs durMs : Nat) (paused seek : Bool) (hdiff : newPid ≠ owner.playbackId) :
    emitProgress owner (some newPid) curViewer sw timeMs durMs paused seek = none := by
  have hne : (some newPid == some owner.playbackId) = false := by
    simp [beq_false_of_ne hdiff]
  simp [emitProgress, mayEmitProgress, hne]

/-- Counterexample (today's bug): reading mutable `self.playback?.playbackId` (instead of the calling
    playback's own `owner.playbackId`) lets a late callback from Viewer A's replaced playback stamp
    Viewer B's `playbackId` and overwrite Viewer B's watch progress. -/
theorem legacy_mutable_playback_leaks_progress :
    let ownerA : Owner := { playbackId := "pA", viewer := some "v1", offline := false }
    let sessionB : ActiveBridgeSession := { playbackId := "pB", viewer := some "v2", pending := false, hashMatches := true }
    let store0 : Option String → Option Nat := fun _ => none
    -- Legacy code reads mutable active playbackId ("pB") and sends no viewer guard:
    let legacySave : ProgressSave := { playbackId := "pB", viewer := some "v2", timeMs := 900000, durationMs := 3600000, paused := true, seek := true }
    deliverProgress store0 (some sessionB) (some "v2") legacySave (some "v2") = some 900000 ∧
    emitProgress ownerA (some "pB") (some "v2") false 900000 3600000 true true = none := by decide

-- ---------------------------------------------------------------------------
-- 4. Closing playback (`closed` / `pendingClose`) & WebView restart recovery
-- ---------------------------------------------------------------------------

structure ClosePayload where
  playbackId : String
  viewer : Option String
  timeMs : Nat
  durationMs : Nat
  ended : Bool
  next : Bool
  atZero : Bool
  deriving DecidableEq, Repr

structure CloseEffect where
  clearNativePlayback : Bool
  clearJsActive : Bool
  sameViewer : Bool
  pendingClose : Option ClosePayload
  showErrorToast : Bool
  deriving DecidableEq, Repr

/-- True when a different playback is currently open (`activePlaybackId = some pid` with `pid ≠ ownerPid`). -/
def hasOtherActive (ownerPid : String) : Option String → Bool
  | none => false
  | some pid => pid != ownerPid

/-- `activePlaybackId` is `none` when no `Playback` is currently open (e.g. a `.download` or
    `.otherApp` handoff closing straight from `handOver`), `some owner.playbackId` when the
    currently open `Playback` is closing, or `some other` when a newer playback has already
    replaced `owner` (in which case we never touch the newer playback's native or JS state). -/
def closeEffect (owner : Owner) (activePlaybackId : Option String)
    (curViewer : Option String) (switching : Bool)
    (timeMs durationMs : Nat) (ended next atZero hasError : Bool) : CloseEffect :=
  let isCurrent := !owner.playbackId.isEmpty && activePlaybackId == some owner.playbackId
  let otherActive := hasOtherActive owner.playbackId activePlaybackId
  let sameViewer := !switching && normId owner.viewer == normId curViewer
  let closePayload : Option ClosePayload :=
    if owner.offline || owner.playbackId.isEmpty || otherActive then none
    else if sameViewer then
      some { playbackId := owner.playbackId, viewer := normId owner.viewer,
             timeMs := timeMs, durationMs := durationMs,
             ended := ended, next := next, atZero := atZero }
    else
      some { playbackId := owner.playbackId, viewer := normId owner.viewer,
             timeMs := 0, durationMs := 0,
             ended := false, next := false, atZero := false }
  { clearNativePlayback := isCurrent
    clearJsActive := !otherActive && !owner.offline && !owner.playbackId.isEmpty
    sameViewer := sameViewer
    pendingClose := closePayload
    showErrorToast := hasError && sameViewer && !otherActive }

/-- Models `dxbi-tv.js` `resumePlayback()` -> `closeHandoff()` restoring `pendingClose` after a
    WebView restart: saves `c.timeMs` only when `c.viewer` matches `pageViewer`. -/
def resumePendingClose (store : Option String → Option Nat)
    (c : ClosePayload) (pageViewer : Option String) : Option String → Option Nat :=
  if normId c.viewer == normId pageViewer && c.timeMs > 0 then
    fun v => if v == normId pageViewer then some c.timeMs else store v
  else store

/-- `pendingClose` ALWAYS carries `owner`'s immutable viewer, never the mutable current viewer. -/
theorem close_always_carries_owner_viewer
    (owner : Owner) (activePid curViewer : Option String) (sw : Bool)
    (timeMs durMs : Nat) (ended next atZero hasError : Bool) (c : ClosePayload)
    (hc : (closeEffect owner activePid curViewer sw timeMs durMs ended next atZero hasError).pendingClose = some c) :
    c.viewer = normId owner.viewer := by
  unfold closeEffect at hc
  dsimp only at hc
  by_cases hskip : (owner.offline || owner.playbackId.isEmpty || hasOtherActive owner.playbackId activePid) = true
  · simp [hskip] at hc
  · simp only [hskip] at hc
    by_cases hsame : (!sw && normId owner.viewer == normId curViewer) = true
    · simp only [hsame] at hc
      obtain rfl := Option.some.inj hc
      rfl
    · simp only [hsame] at hc
      obtain rfl := Option.some.inj hc
      rfl

/-- Closing after a viewer switch suppresses progress, Play Next, rewind-to-zero, and error toasts. -/
theorem close_after_switch_suppresses_progress_and_side_effects
    (owner : Owner) (activePid curViewer : Option String) (sw : Bool)
    (timeMs durMs : Nat) (ended next atZero hasError : Bool)
    (hdiff : sw = true ∨ normId owner.viewer ≠ normId curViewer) :
    let eff := closeEffect owner activePid curViewer sw timeMs durMs ended next atZero hasError
    eff.showErrorToast = false ∧
    match eff.pendingClose with
    | none => True
    | some c => c.viewer = normId owner.viewer ∧ c.timeMs = 0 ∧ c.ended = false ∧ c.next = false ∧ c.atZero = false := by
  have hsame : (!sw && normId owner.viewer == normId curViewer) = false := by
    rcases hdiff with rfl | hne
    · simp
    · simp [beq_false_of_ne hne]
  unfold closeEffect
  dsimp only
  rw [hsame]
  refine ⟨by simp, ?_⟩
  by_cases hskip : (owner.offline || owner.playbackId.isEmpty || hasOtherActive owner.playbackId activePid) = true
  · simp [hskip]
  · simp [hskip]

/-- Closing an older playback after a newer one replaced it never tears down or overwrites the newer playback. -/
theorem stale_close_spares_new_playback
    (owner : Owner) (newPid : String) (curViewer : Option String) (sw : Bool)
    (timeMs durMs : Nat) (ended next atZero hasError : Bool)
    (hdiff : newPid ≠ owner.playbackId) :
    let eff := closeEffect owner (some newPid) curViewer sw timeMs durMs ended next atZero hasError
    eff.clearNativePlayback = false ∧ eff.clearJsActive = false ∧ eff.pendingClose = none ∧ eff.showErrorToast = false := by
  have hbeq : (some newPid == some owner.playbackId) = false := by simp [beq_false_of_ne hdiff]
  have hoth : hasOtherActive owner.playbackId (some newPid) = true := by simp [hasOtherActive, bne_iff_ne, hdiff]
  simp [closeEffect, hbeq, hoth]

/-- Handoff close with no active `Playback` (`.download`, `.otherApp`, or rejected stale handoff)
    still clears `window.__dxbiIos.active` and emits `pendingClose` carrying `owner.viewer`. -/
theorem handoff_close_without_active_clears_js_active
    (owner : Owner) (curViewer : Option String) (sw : Bool)
    (hoff : owner.offline = false) (hpid : owner.playbackId.isEmpty = false) :
    let eff := closeEffect owner none curViewer sw 0 0 false false false false
    eff.clearNativePlayback = false ∧ eff.clearJsActive = true ∧
    (eff.pendingClose.map ClosePayload.viewer) = some (normId owner.viewer) := by
  simp only [closeEffect, hasOtherActive, hoff, hpid, Bool.false_or, Bool.not_false, Bool.and_self]
  by_cases hs : (!sw && normId owner.viewer == normId curViewer) = true
  · simp [hs]
  · simp [hs]

/-- WebView restart recovery restores progress for the starting viewer and never for another viewer. -/
theorem pending_close_recovers_only_for_starter
    (owner : Owner) (timeMs durMs : Nat) (ended next atZero hasError : Bool)
    (store : Option String → Option Nat)
    (hoff : owner.offline = false) (hpid : owner.playbackId.isEmpty = false) (ht : timeMs > 0) :
    match (closeEffect owner (some owner.playbackId) owner.viewer false timeMs durMs ended next atZero hasError).pendingClose with
    | none => False
    | some c =>
      resumePendingClose store c owner.viewer (normId owner.viewer) = some timeMs ∧
      ∀ other, normId other ≠ normId owner.viewer →
        resumePendingClose store c other = store := by
  have hskip : (owner.offline || owner.playbackId.isEmpty || hasOtherActive owner.playbackId (some owner.playbackId)) = false := by
    simp [hasOtherActive, hoff, hpid]
  simp only [closeEffect, hskip, Bool.false_eq_true, ↓reduceIte, Bool.not_false, beq_self_eq_true, Bool.and_self]
  refine ⟨?_, ?_⟩
  · simp [resumePendingClose, normId_idem, ht]
  · intro other hne
    unfold resumePendingClose
    have hbeq : (normId owner.viewer == normId other) = false := beq_false_of_ne (Ne.symm hne)
    simp [normId_idem, hbeq]

/-- Counterexample (today's bug): `Stremio+Play.swift` `closed()` omits `"viewer"` from `pendingClose`
    (`viewer := none`), so after a WebView restart `resumePlayback()` drops Viewer A's own progress! -/
theorem legacy_missing_viewer_in_close_drops_progress_on_restart :
    let legacyClose : ClosePayload := { playbackId := "p1", viewer := none, timeMs := 900000, durationMs := 3600000, ended := false, next := false, atZero := false }
    let fixedClose : ClosePayload := { legacyClose with viewer := some "v1" }
    let store0 : Option String → Option Nat := fun _ => none
    resumePendingClose store0 legacyClose (some "v1") (some "v1") = none ∧
    resumePendingClose store0 fixedClose (some "v1") (some "v1") = some 900000 ∧
    resumePendingClose store0 fixedClose (some "v2") (some "v2") = none := by decide

-- ---------------------------------------------------------------------------
-- 5. Viewer switch lifecycle (`flushPlaybackForSwitch` + `PlayLane.forget()`)
-- ---------------------------------------------------------------------------

structure PlayLaneState where
  requestSeq : Nat
  hasPendingTarget : Bool
  active : Option Owner
  deriving DecidableEq, Repr

/-- `PlayLane.forget()` on viewer switch or sign-out: invalidates in-flight play requests, resets
    `nextTarget`, and detaches the active playback so it closes without polluting the next viewer. -/
def forgetLane (lane : PlayLaneState) : PlayLaneState :=
  { requestSeq := lane.requestSeq + 1
    hasPendingTarget := false
    active := none }

/-- Flushing active playback right before the page switches viewers saves the outgoing viewer's
    position to the outgoing viewer, then switching + `forgetLane` leaves the incoming viewer untouched
    and invalidates any in-flight play request or late save from the outgoing viewer. -/
theorem flush_then_switch_preserves_outgoing_and_protects_incoming
    (ownerA : Owner) (viewerB : String) (timeMs durMs : Nat)
    (store0 : Option String → Option Nat) (lane : PlayLaneState)
    (hoff : ownerA.offline = false) (hpid : ownerA.playbackId.isEmpty = false)
    (hvb : viewerB.isEmpty = false) (hdiff : normId ownerA.viewer ≠ some viewerB) :
    let sessionA := some { playbackId := ownerA.playbackId, viewer := ownerA.viewer,
                           pending := false, hashMatches := true }
    match emitProgress ownerA (some ownerA.playbackId) ownerA.viewer false timeMs durMs true true with
    | none => False
    | some flushSave =>
      let store1 := deliverProgress store0 sessionA ownerA.viewer flushSave
      let lane1 := forgetLane lane
      -- Any late save from A arriving after the page switched to B is dropped:
      let store2 := deliverProgress store1 sessionA (some viewerB) flushSave
      store1 (normId ownerA.viewer) = some timeMs ∧
      store2 (normId ownerA.viewer) = some timeMs ∧
      store2 (some viewerB) = store0 (some viewerB) ∧
      lane1.active = none ∧
      lane1.hasPendingTarget = false ∧
      mayStartPlay ownerA.viewer ownerA.viewer ownerA.viewer lane.requestSeq lane1.requestSeq false = false := by
  have h1 := same_viewer_progress_writes_to_starter ownerA timeMs durMs true true store0 hoff hpid
  have hmay : mayEmitProgress ownerA (some ownerA.playbackId) ownerA.viewer false = true := by
    simp [mayEmitProgress, hoff, hpid]
  simp only [emitProgress, hmay, ite_true] at h1 ⊢
  let flushSave : ProgressSave := { playbackId := ownerA.playbackId, viewer := normId ownerA.viewer,
                                    timeMs := timeMs, durationMs := durMs, paused := true, seek := true }
  have hnormB : normId (some viewerB) = some viewerB := by simp [normId, hvb]
  have hdiff' : normId flushSave.viewer ≠ normId (some viewerB) := by
    simp only [flushSave, normId_idem, hnormB]
    exact hdiff
  have hdrop : deliverProgress (deliverProgress store0
      (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
      ownerA.viewer flushSave)
      (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
      (some viewerB) flushSave =
      deliverProgress store0
        (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
        ownerA.viewer flushSave :=
    inflight_save_dropped_when_page_viewer_changed _ _ flushSave (some viewerB) hdiff'
  refine ⟨h1.1, by rw [hdrop]; exact h1.1, by rw [hdrop]; exact h1.2 (some viewerB) (Ne.symm hdiff), rfl, rfl, ?_⟩
  exact play_rejected_after_forget_even_if_switched_back ownerA.viewer lane.requestSeq

-- ---------------------------------------------------------------------------
-- 6. External player (`watchedElsewhere` / `playExternally`)
-- ---------------------------------------------------------------------------

def mayMarkWatchedElsewhere (owner : Owner) (curViewer pageViewer : Option String)
    (switching : Bool) : Bool :=
  !owner.offline &&
  !switching &&
  normId owner.viewer == normId curViewer &&
  normId owner.viewer == normId pageViewer

theorem external_watched_only_for_owner
    (owner : Owner) (curViewer pageViewer : Option String) (sw : Bool)
    (h : mayMarkWatchedElsewhere owner curViewer pageViewer sw = true) :
    owner.offline = false ∧ sw = false ∧
    normId owner.viewer = normId curViewer ∧ normId owner.viewer = normId pageViewer := by
  simp only [mayMarkWatchedElsewhere, Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at h
  exact ⟨h.1.1.1, h.1.1.2, h.1.2, h.2⟩

end Vera.PlaybackProgress
