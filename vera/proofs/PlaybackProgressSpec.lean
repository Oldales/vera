/-
  Vera Playback Watch Progress Isolation Specification (Lean 4)

  Mirrors the iOS player ownership and watch-progress guards (`ios/Dxbi/Player/WatchProgress.swift`,
  `ios/Dxbi/Engine/Stremio+Play.swift`, `ios/Dxbi/Player/Playback.swift`) across the asynchronous
  WKWebView bridge (`vera/bridge/engine-rpc.js`, `vera/bridge/playback.js`,
  `vera/bridge/playback/retry-close.js`):

  1. Play start (`play` / `play(link:)` / `adultOn`): captures the requesting viewer's profile id and a
     monotonic play-request sequence (`nextToken`) before any await, always sends an explicit `viewer`
     string (even `""` for anonymous requests, never omitting it) and `nextToken` with `play`, clears the
     pending destination on failed launch, and rejects the request if the viewer changed, a switch
     started, or `PlayLane.forget()` fired (even if the viewer switches back).
  2. Handoff acceptance (`handOver`) & destination binding: matches `payload.nextToken` against
     `PlayLane.requestSeq` / `pendingRequest` so an out-of-order earlier request cannot steal a newer
     request's `.download`/`.otherApp` destination or replace the player, and autonomous handoffs
     (`nextToken = 0`, e.g. Play Next) never consume a pending request's destination. Rejects handoffs
     from another viewer, after sign-out, or while a switch is in flight.
  3. Rejected handoff cleanup (`jsRejectHandoff`): separated from active-playback teardown so rejecting
     handoff B while native playback A is still open cancels B on the hidden page (releasing B's route)
     without tearing down A, clobbering `window.__dxbiIos.active` for A, or losing an existing
     `pendingClose`.
  4. Progress & party ticks (`progress`, `partyTick`): every `Playback` holds its own immutable
     `(playbackId, viewerId)` captured at start. Models `veraViewer` and Core's `coreProfile`
     independently: proves that checking Vera alone still leaks if Core switches ahead of Vera
     (documenting the integrator requirement in `playback.js`), while enforcing both guarantees no
     cross-profile write.
  5. Closing playback (`closed` / `pendingClose`): `pendingClose` always carries `owner.viewer`, so
     WebView-restart recovery restores progress only for the starting viewer. Closing a stale playback
     spares a newer active playback; closing after a viewer switch suppresses progress, Play Next,
     rewind-to-zero, and error toasts.
  6. Viewer switch lifecycle (`flushPlaybackForSwitch` + `PlayLane.forget()`): proves flushing MUST run
     before `veraSwitchDepth` increments (`switching = true` drops the flush), and that flushing before
     the switch followed by `forget()` preserves the outgoing viewer's progress and protects the incoming
     viewer.
  7. External player (`playExternally` / `watchedElsewhere`): requires the playback to still be the
     active owned playback (`activePlaybackId = some owner.playbackId`) and matching viewer.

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

/-- Explicit wire value passed to `engine-rpc.js` (`viewer != null` is always true on the wire). -/
def wireViewer (v : Option String) : String :=
  match normId v with
  | none => ""
  | some s => s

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
    always passes explicit `viewer: wireViewer reqViewer` (even `""`) and `nextToken: reqSeq` to
    `engine-rpc.js`, where `if (viewer != null && viewer !== veraViewer())` is never bypassed. -/
def mayStartPlay (reqViewer curViewer pageViewer : Option String)
    (reqSeq curSeq : Nat) (switching : Bool) : Bool :=
  !switching &&
  reqSeq == curSeq &&
  normId reqViewer == normId curViewer &&
  wireViewer reqViewer == wireViewer pageViewer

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
  | some v => wireViewer (some v) == wireViewer pageViewer

/-- Counterexample (today's bug): omitting `"viewer"` lets both named-viewer switches AND anonymous
    requests bypass `engine-rpc.js`'s check; passing explicit `wireViewer` blocks both. -/
theorem legacy_play_leaks_across_switch :
    legacyEnginePlay none (some "v2") = true ∧
    mayStartPlay (some "v1") (some "v2") (some "v2") 1 1 false = false ∧
    mayStartPlay (some "v1") (some "v1") (some "v2") 1 1 false = false ∧
    mayStartPlay none none (some "v2") 1 1 false = false := by decide

theorem play_requires_matching_viewer_and_seq
    (req cur page : Option String) (rSeq cSeq : Nat) (sw : Bool)
    (h : mayStartPlay req cur page rSeq cSeq sw = true) :
    sw = false ∧ rSeq = cSeq ∧ normId req = normId cur ∧ wireViewer req = wireViewer page := by
  simp only [mayStartPlay, Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at h
  exact ⟨h.1.1.1, h.1.1.2, h.1.2, h.2⟩

theorem play_rejected_after_viewer_switch
    (req cur page : Option String) (rSeq cSeq : Nat) (sw : Bool)
    (h : normId req ≠ normId cur) :
    mayStartPlay req cur page rSeq cSeq sw = false := by
  have hne : (normId req == normId cur) = false := beq_false_of_ne h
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
-- 2. Handoff acceptance (`handOver`) & token-matched destination
-- ---------------------------------------------------------------------------

inductive PlayTarget
  | player
  | otherApp
  | download
  deriving DecidableEq, Repr

structure PendingRequest where
  seq : Nat
  viewer : Option String
  target : PlayTarget
  deriving DecidableEq, Repr

/-- Handoff acceptance: rejects viewer mismatch, sign-out, mid-switch, and any non-zero `payloadToken`
    without an outstanding matching `pendingSeq` (rejecting superseded, timed-out, cleared, already
    consumed, or forgotten play requests). Autonomous handoffs (`payloadToken = 0`, e.g. Play Next or
    Quality switch) are accepted for the matching viewer. -/
def acceptHandoff (payloadViewer curViewer : Option String) (switching : Bool)
    (payloadToken : Nat) (pendingSeq : Option Nat) : Bool :=
  !switching &&
  normId payloadViewer == normId curViewer &&
  (payloadToken == 0 || pendingSeq == some payloadToken)

/-- True only when a non-zero `payloadToken` matches the armed `PendingRequest`'s sequence and viewer. -/
def matchesPendingRequest (payloadToken : Nat) (payloadViewer : Option String)
    (pending : PendingRequest) : Bool :=
  payloadToken > 0 &&
  payloadToken == pending.seq &&
  normId payloadViewer == normId pending.viewer

/-- Consumes `pending`'s destination if matched; otherwise defaults to `.player` and preserves `pending`. -/
def takeTarget (pending : Option PendingRequest) (payloadViewer : Option String)
    (payloadToken : Nat) : PlayTarget × Option PendingRequest :=
  match pending with
  | none => (.player, none)
  | some p =>
    if matchesPendingRequest payloadToken payloadViewer p then
      (p.target, none)
    else
      (.player, some p)

theorem handoff_rejects_other_viewer (pv cv : Option String) (sw : Bool) (tok : Nat) (pSeq : Option Nat)
    (h : normId pv ≠ normId cv) :
    acceptHandoff pv cv sw tok pSeq = false := by
  have hne : (normId pv == normId cv) = false := beq_false_of_ne h
  simp [acceptHandoff, hne]

theorem handoff_rejects_after_signout (pv : String) (tok : Nat) (pSeq : Option Nat) (hpv : pv.isEmpty = false) :
    acceptHandoff (some pv) none false tok pSeq = false := by
  simp [acceptHandoff, normId, hpv]

theorem handoff_rejects_while_switching (pv cv : Option String) (tok : Nat) (pSeq : Option Nat) :
    acceptHandoff pv cv true tok pSeq = false := by
  simp [acceptHandoff]

/-- Same-viewer out-of-order requests: request A (`tok = 1`) arriving after request B (`seq = 2`,
    destination `.download`) is rejected AND cannot consume B's destination. -/
theorem out_of_order_request_rejected_and_preserves_pending_target
    (v : Option String) (tokA seqB : Nat) (targetB : PlayTarget)
    (hpos : tokA > 0) (hlt : tokA ≠ seqB) :
    let pendingB : PendingRequest := { seq := seqB, viewer := v, target := targetB }
    acceptHandoff v v false tokA (some seqB) = false ∧
    takeTarget (some pendingB) v tokA = (.player, some pendingB) := by
  have h0 : (tokA == 0) = false := beq_false_of_ne (by omega)
  have hne : (tokA == seqB) = false := beq_false_of_ne hlt
  have hne2 : (some seqB == some tokA) = false := by simp [beq_false_of_ne (Ne.symm hlt)]
  simp [acceptHandoff, takeTarget, matchesPendingRequest, h0, hne, hne2]

/-- A timed-out, failed, forgotten, or already-consumed request (`pendingSeq = none`) is rejected
    for any non-zero `payloadToken` and can never fall back to `.player`. -/
theorem timed_out_or_cleared_request_rejected
    (v : Option String) (tok : Nat) (hpos : tok > 0) :
    acceptHandoff v v false tok none = false := by
  have h0 : (tok == 0) = false := beq_false_of_ne (by omega)
  simp [acceptHandoff, h0]

/-- Autonomous handoffs (`tok = 0`, e.g. Play Next) never consume an unrelated pending request's target. -/
theorem autonomous_handoff_never_steals_pending_target
    (pending : PendingRequest) (v : Option String) :
    takeTarget (some pending) v 0 = (.player, some pending) := by
  simp [takeTarget, matchesPendingRequest]

/-- Switching `v1 -> v2 -> v1` after `PlayLane.forget()` (`pendingSeq = none`) still rejects `v1`'s
    earlier in-flight handoff (`tok = seq`). -/
theorem handoff_rejects_after_forget_even_if_switched_back
    (v : Option String) (seq : Nat) (hpos : seq > 0) :
    acceptHandoff v v false seq none = false :=
  timed_out_or_cleared_request_rejected v seq hpos

-- ---------------------------------------------------------------------------
-- 3. Rejected handoff cleanup (`jsRejectHandoff`)
-- ---------------------------------------------------------------------------

structure RejectHandoffEffect where
  clearNativePlayback : Bool
  clearJsActive : Bool
  parkPageRoute : Bool
  usesHistoryBack : Bool
  cancelPagePlaybackId : Option String
  preserveExistingPendingClose : Bool
  deriving DecidableEq, Repr

/-- Models `WatchProgress.jsRejectHandoff`: rejecting handoff `rejected` in `handOver(_:)` never tears
    down an active native playback, clears `window.__dxbiIos.active` ONLY if it holds `rejected`'s own
    id, checks whether the bridge's live `session.getActive()` (NOT stale `tv.partyVideo`) currently
    owns `rejected.playbackId` (`pageSessionPlaybackId = some rejected.playbackId`; a preparing request C
    has `pageSessionPlaybackId = none`), and ONLY then replaces the page route with `#/dxbi` before
    calling `playerClosed()` so `closeHandoff` never calls `history.back()` onto an earlier `#/player/...`
    history entry and never cancels a newer preparing request on the same route. -/
def rejectHandoffEffect (rejected : Owner) (jsActivePlaybackId pageSessionPlaybackId : Option String)
    (onRejectedHash : Bool) : RejectHandoffEffect :=
  let valid := !rejected.offline && !rejected.playbackId.isEmpty
  let ownsSession := valid && pageSessionPlaybackId == some rejected.playbackId
  { clearNativePlayback := false
    clearJsActive := valid && jsActivePlaybackId == some rejected.playbackId
    parkPageRoute := ownsSession && onRejectedHash
    usesHistoryBack := false
    cancelPagePlaybackId := if ownsSession then some rejected.playbackId else none
    preserveExistingPendingClose := true }

theorem rejected_handoff_cancels_page_only_and_never_pops_prior_player_route
    (rejected : Owner) (activePid : String)
    (hoff : rejected.offline = false) (hpid : rejected.playbackId.isEmpty = false)
    (hdiff : activePid ≠ rejected.playbackId) :
    let eff := rejectHandoffEffect rejected (some activePid) (some rejected.playbackId) true
    eff.clearNativePlayback = false ∧
    eff.clearJsActive = false ∧
    eff.parkPageRoute = true ∧
    eff.usesHistoryBack = false ∧
    eff.cancelPagePlaybackId = some rejected.playbackId ∧
    eff.preserveExistingPendingClose = true := by
  have hne : (some activePid == some rejected.playbackId) = false := by
    simp [beq_false_of_ne hdiff]
  simp [rejectHandoffEffect, hoff, hpid, hne]

/-- If a newer request C is still preparing on the same route (`pageSessionPlaybackId = none`) or
    already promoted (`some newerPid`), rejecting an older handoff B neither parks `#/dxbi` nor cancels C. -/
theorem rejected_handoff_spares_preparing_or_newer_session
    (rejected : Owner) (jsActive : Option String) (pageSession : Option String)
    (hnot : pageSession ≠ some rejected.playbackId) :
    let eff := rejectHandoffEffect rejected jsActive pageSession true
    eff.parkPageRoute = false ∧ eff.cancelPagePlaybackId = none := by
  have hne : (pageSession == some rejected.playbackId) = false := beq_false_of_ne hnot
  simp [rejectHandoffEffect, hne]

-- ---------------------------------------------------------------------------
-- 4. Progress reporting & in-flight delivery (Vera viewer + Core profile)
-- ---------------------------------------------------------------------------

structure ProgressSave where
  playbackId : String
  viewer : Option String
  coreProfile : String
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

/-- Emits a progress save stamped with `owner`'s immutable `playbackId`, `viewer`, and starting Core profile. -/
def emitProgress (owner : Owner) (ownerCoreProfile : String) (activePlaybackId : Option String)
    (curViewer : Option String) (switching : Bool)
    (timeMs durationMs : Nat) (paused seek : Bool) : Option ProgressSave :=
  if mayEmitProgress owner activePlaybackId curViewer switching then
    some { playbackId := owner.playbackId, viewer := normId owner.viewer,
           coreProfile := ownerCoreProfile,
           timeMs := timeMs, durationMs := durationMs, paused := paused, seek := seek }
  else none

/-- In-flight JS guard evaluated inside WKWebView when the queued script runs. -/
def jsViewerMatches (saveViewer pageVeraViewer : Option String) : Bool :=
  wireViewer saveViewer == wireViewer pageVeraViewer

structure ActiveBridgeSession where
  playbackId : String
  viewer : Option String
  pending : Bool
  hashMatches : Bool
  deriving DecidableEq, Repr

/-- Page-side delivery against a per-Core-profile progress store `store : String → Option Nat`.
    `veraViewer` and `coreProfile` can move independently (e.g. Core switches to `p2` before Vera's
    `veraViewer()` finishes switching from `v1` to `v2`). `coreChecked` models whether the bridge
    also verifies Core's active profile before dispatching to `core.dispatch`. -/
def deliverProgress (store : String → Option Nat)
    (session : Option ActiveBridgeSession)
    (pageVeraViewer : Option String) (pageCoreProfile : String)
    (coreChecked : Bool) (save : ProgressSave) : String → Option Nat :=
  let accepted :=
    jsViewerMatches save.viewer pageVeraViewer &&
    (!coreChecked || save.coreProfile == pageCoreProfile) &&
    match session with
    | none => false
    | some s =>
      !s.pending &&
      !save.playbackId.isEmpty &&
      s.playbackId == save.playbackId &&
      s.hashMatches &&
      wireViewer s.viewer == wireViewer pageVeraViewer
  if accepted then
    fun p => if p == pageCoreProfile then some save.timeMs else store p
  else store

/-- Explicit counterexample (why the integrator must also check Core profile in `playback.js`):
    if Core switched to `"p2"` while Vera still reports `"v1"`, a Vera-only guard (`coreChecked = false`)
    writes `v1`'s seek into `"p2"`, whereas enforcing Core profile (`coreChecked = true`) drops it. -/
theorem vera_only_guard_leaks_when_core_switched_ahead :
    let sessionV1 : ActiveBridgeSession := { playbackId := "p1", viewer := some "v1", pending := false, hashMatches := true }
    let saveV1 : ProgressSave := { playbackId := "p1", viewer := some "v1", coreProfile := "p1", timeMs := 900000, durationMs := 3600000, paused := true, seek := true }
    let store0 : String → Option Nat := fun _ => none
    deliverProgress store0 (some sessionV1) (some "v1") "p2" false saveV1 "p2" = some 900000 ∧
    deliverProgress store0 (some sessionV1) (some "v1") "p2" true saveV1 "p2" = none := by decide

/-- Core safety invariant: with both the Vera viewer guard and Core-profile check enabled, a progress
    save emitted for `(owner, ownerCoreProfile)` NEVER modifies any Core profile other than
    `ownerCoreProfile`, regardless of how `pageVeraViewer` or `pageCoreProfile` move in flight. -/
theorem progress_never_modifies_other_core_profile
    (owner : Owner) (ownerCore : String) (activePid : Option String)
    (curViewer pageVeraViewer : Option String) (pageCore : String)
    (switching : Bool) (timeMs durMs : Nat) (paused seek : Bool)
    (store : String → Option Nat) (session : Option ActiveBridgeSession)
    (save : ProgressSave) (p : String)
    (hemit : emitProgress owner ownerCore activePid curViewer switching timeMs durMs paused seek = some save)
    (hne : p ≠ ownerCore) :
    deliverProgress store session pageVeraViewer pageCore true save p = store p := by
  unfold emitProgress at hemit
  split at hemit
  · obtain rfl := Option.some.inj hemit
    unfold deliverProgress
    dsimp only
    by_cases hacc : (jsViewerMatches (normId owner.viewer) pageVeraViewer &&
        (!true || ownerCore == pageCore) &&
        match session with
        | none => false
        | some s =>
          !s.pending && !owner.playbackId.isEmpty && s.playbackId == owner.playbackId &&
          s.hashMatches && wireViewer s.viewer == wireViewer pageVeraViewer) = true
    · simp only [hacc, ite_true]
      simp only [Bool.and_eq_true, Bool.not_true, Bool.false_or, beq_iff_eq] at hacc
      have hp : (p == pageCore) = false := beq_false_of_ne (by rw [← hacc.1.2]; exact hne)
      simp [hp]
    · simp only [hacc]
      rfl
  · simp at hemit

/-- Whenever Vera's page viewer changes while a save is in flight, `WatchProgress.jsViewerGuard` alone
    drops the save completely (even before Core-profile verification runs). -/
theorem inflight_save_dropped_when_page_viewer_changed
    (store : String → Option Nat) (session : Option ActiveBridgeSession)
    (save : ProgressSave) (pageVeraViewer : Option String) (pageCore : String) (coreChecked : Bool)
    (hdiff : wireViewer save.viewer ≠ wireViewer pageVeraViewer) :
    deliverProgress store session pageVeraViewer pageCore coreChecked save = store := by
  have hjs : jsViewerMatches save.viewer pageVeraViewer = false := beq_false_of_ne hdiff
  simp [deliverProgress, hjs]

/-- Liveness: when neither Vera viewer nor Core profile changed, the save writes `timeMs` to
    `ownerCore` and leaves every other Core profile untouched. -/
theorem same_viewer_progress_writes_to_starter
    (owner : Owner) (ownerCore : String) (timeMs durMs : Nat) (paused seek : Bool)
    (store : String → Option Nat) (coreChecked : Bool)
    (hoff : owner.offline = false) (hpid : owner.playbackId.isEmpty = false) :
    let session := some { playbackId := owner.playbackId, viewer := owner.viewer,
                          pending := false, hashMatches := true }
    match emitProgress owner ownerCore (some owner.playbackId) owner.viewer false timeMs durMs paused seek with
    | none => False
    | some save =>
      deliverProgress store session owner.viewer ownerCore coreChecked save ownerCore = some timeMs ∧
      ∀ p, p ≠ ownerCore →
        deliverProgress store session owner.viewer ownerCore coreChecked save p = store p := by
  dsimp only
  have hmay : mayEmitProgress owner (some owner.playbackId) owner.viewer false = true := by
    simp [mayEmitProgress, hoff, hpid]
  have hw : wireViewer (normId owner.viewer) = wireViewer owner.viewer := by
    simp [wireViewer, normId_idem]
  simp only [emitProgress, hmay, ite_true]
  refine ⟨?_, fun p hp => ?_⟩
  · simp [deliverProgress, jsViewerMatches, hw, hpid]
  · simp [deliverProgress, jsViewerMatches, hw, hpid, hp]

/-- A late callback from an earlier `Playback` after a newer one replaced `self.playback` is rejected. -/
theorem stale_playback_rejected_after_replacement
    (owner : Owner) (ownerCore newPid : String) (curViewer : Option String) (sw : Bool)
    (timeMs durMs : Nat) (paused seek : Bool) (hdiff : newPid ≠ owner.playbackId) :
    emitProgress owner ownerCore (some newPid) curViewer sw timeMs durMs paused seek = none := by
  have hne : (some newPid == some owner.playbackId) = false := by
    simp [beq_false_of_ne hdiff]
  simp [emitProgress, mayEmitProgress, hne]

-- ---------------------------------------------------------------------------
-- 5. Closing playback (`closed` / `pendingClose`) & WebView restart recovery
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

/-- `activePlaybackId` is `none` when no `Playback` is open (`.download` / `.otherApp` closing straight
    from `handOver`), `some owner.playbackId` when the open `Playback` is closing, or `some other` when
    a newer playback has already replaced `owner` (in which case we spare the newer playback). -/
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
  if wireViewer c.viewer == wireViewer pageViewer && c.timeMs > 0 then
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

/-- WebView restart recovery restores progress for the starting viewer and never for another viewer. -/
theorem pending_close_recovers_only_for_starter
    (owner : Owner) (timeMs durMs : Nat) (ended next atZero hasError : Bool)
    (store : Option String → Option Nat)
    (hoff : owner.offline = false) (hpid : owner.playbackId.isEmpty = false) (ht : timeMs > 0) :
    match (closeEffect owner (some owner.playbackId) owner.viewer false timeMs durMs ended next atZero hasError).pendingClose with
    | none => False
    | some c =>
      resumePendingClose store c owner.viewer (normId owner.viewer) = some timeMs ∧
      ∀ other, wireViewer other ≠ wireViewer owner.viewer →
        resumePendingClose store c other = store := by
  have hskip : (owner.offline || owner.playbackId.isEmpty || hasOtherActive owner.playbackId (some owner.playbackId)) = false := by
    simp [hasOtherActive, hoff, hpid]
  have hw : wireViewer (normId owner.viewer) = wireViewer owner.viewer := by
    simp [wireViewer, normId_idem]
  simp only [closeEffect, hskip, Bool.false_eq_true, ↓reduceIte, Bool.not_false, beq_self_eq_true, Bool.and_self]
  refine ⟨?_, ?_⟩
  · simp [resumePendingClose, hw, ht]
  · intro other hne
    unfold resumePendingClose
    have hbeq : (wireViewer (normId owner.viewer) == wireViewer other) = false := by
      rw [hw]
      exact beq_false_of_ne (Ne.symm hne)
    simp [hbeq]

/-- Counterexample (today's bug): omitting `"viewer"` from `pendingClose` drops Viewer A's progress on restart. -/
theorem legacy_missing_viewer_in_close_drops_progress_on_restart :
    let legacyClose : ClosePayload := { playbackId := "p1", viewer := none, timeMs := 900000, durationMs := 3600000, ended := false, next := false, atZero := false }
    let fixedClose : ClosePayload := { legacyClose with viewer := some "v1" }
    let store0 : Option String → Option Nat := fun _ => none
    resumePendingClose store0 legacyClose (some "v1") (some "v1") = none ∧
    resumePendingClose store0 fixedClose (some "v1") (some "v1") = some 900000 ∧
    resumePendingClose store0 fixedClose (some "v2") (some "v2") = none := by decide

-- ---------------------------------------------------------------------------
-- 6. Viewer switch lifecycle (`flushPlaybackForSwitch` + `PlayLane.forget()`)
-- ---------------------------------------------------------------------------

structure PlayLaneState where
  requestSeq : Nat
  pendingRequest : Option PendingRequest
  active : Option Owner
  deriving DecidableEq, Repr

/-- `PlayLane.forget()` on viewer switch or sign-out: invalidates in-flight play requests, clears
    `pendingRequest`, and tears down active playback. -/
def forgetLane (lane : PlayLaneState) : PlayLaneState :=
  { requestSeq := lane.requestSeq + 1
    pendingRequest := none
    active := none }

/-- Flushing AFTER `veraSwitchDepth += 1` (`switching = true`) is dropped; callers (`Stremio+Profiles`
    and `Stremio.signOut`) must flush and wait before setting `veraSwitchDepth += 1`. -/
theorem flush_after_switch_depth_is_dropped
    (owner : Owner) (ownerCore : String) (timeMs durMs : Nat) :
    emitProgress owner ownerCore (some owner.playbackId) owner.viewer true timeMs durMs true true = none := by
  simp [emitProgress, mayEmitProgress]

/-- Flushing BEFORE `veraSwitchDepth += 1` saves the outgoing viewer's position to `ownerCore`;
    then switching + `forgetLane` leaves the incoming profile untouched and invalidates any in-flight
    play request or late save. -/
theorem flush_then_switch_preserves_outgoing_and_protects_incoming
    (ownerA : Owner) (coreA viewerB coreB : String) (timeMs durMs : Nat)
    (store0 : String → Option Nat) (lane : PlayLaneState)
    (hoff : ownerA.offline = false) (hpid : ownerA.playbackId.isEmpty = false)
    (hvb : viewerB.isEmpty = false)
    (hdiffV : wireViewer ownerA.viewer ≠ viewerB)
    (hdiffC : coreA ≠ coreB) :
    let sessionA := some { playbackId := ownerA.playbackId, viewer := ownerA.viewer,
                           pending := false, hashMatches := true }
    match emitProgress ownerA coreA (some ownerA.playbackId) ownerA.viewer false timeMs durMs true true with
    | none => False
    | some flushSave =>
      let store1 := deliverProgress store0 sessionA ownerA.viewer coreA true flushSave
      let lane1 := forgetLane lane
      let store2 := deliverProgress store1 sessionA (some viewerB) coreB true flushSave
      store1 coreA = some timeMs ∧
      store2 coreA = some timeMs ∧
      store2 coreB = store0 coreB ∧
      lane1.active = none ∧
      lane1.pendingRequest = none ∧
      mayStartPlay ownerA.viewer ownerA.viewer ownerA.viewer lane.requestSeq lane1.requestSeq false = false := by
  have h1 := same_viewer_progress_writes_to_starter ownerA coreA timeMs durMs true true store0 true hoff hpid
  have hmay : mayEmitProgress ownerA (some ownerA.playbackId) ownerA.viewer false = true := by
    simp [mayEmitProgress, hoff, hpid]
  simp only [emitProgress, hmay, ite_true] at h1 ⊢
  let flushSave : ProgressSave := { playbackId := ownerA.playbackId, viewer := normId ownerA.viewer,
                                    coreProfile := coreA,
                                    timeMs := timeMs, durationMs := durMs, paused := true, seek := true }
  have hwireB : wireViewer (some viewerB) = viewerB := by simp [wireViewer, normId, hvb]
  have hdiff' : wireViewer flushSave.viewer ≠ wireViewer (some viewerB) := by
    rw [hwireB]
    simpa [flushSave, wireViewer, normId_idem] using hdiffV
  have hdrop : deliverProgress (deliverProgress store0
      (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
      ownerA.viewer coreA true flushSave)
      (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
      (some viewerB) coreB true flushSave =
      deliverProgress store0
        (some { playbackId := ownerA.playbackId, viewer := ownerA.viewer, pending := false, hashMatches := true })
        ownerA.viewer coreA true flushSave :=
    inflight_save_dropped_when_page_viewer_changed _ _ flushSave (some viewerB) coreB true hdiff'
  refine ⟨h1.1, by rw [hdrop]; exact h1.1, by rw [hdrop]; exact h1.2 coreB (Ne.symm hdiffC), rfl, rfl, ?_⟩
  exact play_rejected_after_forget_even_if_switched_back ownerA.viewer lane.requestSeq

-- ---------------------------------------------------------------------------
-- 7. External player (`playExternally` / `watchedElsewhere`)
-- ---------------------------------------------------------------------------

/-- Launching an external player from the in-player button requires `owner` to still be the active
    playback (`activePlaybackId = some owner.playbackId`), online, not switching, and viewer-matched. -/
def mayLaunchExternalPlayer (owner : Owner) (activePlaybackId : Option String)
    (curViewer : Option String) (switching : Bool) : Bool :=
  !owner.offline &&
  !switching &&
  !owner.playbackId.isEmpty &&
  activePlaybackId == some owner.playbackId &&
  normId owner.viewer == normId curViewer

def mayMarkWatchedElsewhere (owner : Owner) (curViewer pageViewer : Option String)
    (switching : Bool) : Bool :=
  !owner.offline &&
  !switching &&
  normId owner.viewer == normId curViewer &&
  wireViewer owner.viewer == wireViewer pageViewer

theorem external_launch_requires_active_owner
    (owner : Owner) (activePid curViewer : Option String) (sw : Bool)
    (h : mayLaunchExternalPlayer owner activePid curViewer sw = true) :
    owner.offline = false ∧ sw = false ∧ activePid = some owner.playbackId ∧
    normId owner.viewer = normId curViewer := by
  simp only [mayLaunchExternalPlayer, Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at h
  exact ⟨h.1.1.1.1, h.1.1.1.2, h.1.2, h.2⟩

theorem external_watched_only_for_owner
    (owner : Owner) (curViewer pageViewer : Option String) (sw : Bool)
    (h : mayMarkWatchedElsewhere owner curViewer pageViewer sw = true) :
    owner.offline = false ∧ sw = false ∧
    normId owner.viewer = normId curViewer ∧ wireViewer owner.viewer = wireViewer pageViewer := by
  simp only [mayMarkWatchedElsewhere, Bool.and_eq_true, Bool.not_eq_true', beq_iff_eq] at h
  exact ⟨h.1.1.1, h.1.1.2, h.1.2, h.2⟩

/-- Error logging on close (`jsErrorLog`) is gated both in Swift (`showErrorToast`) and on the page
    (`jsViewerMatches`) so an in-flight viewer switch never attributes an error log to the incoming viewer. -/
def mayLogCloseError (owner : Owner) (activePid curViewer pageViewer : Option String)
    (sw hasError : Bool) : Bool :=
  (closeEffect owner activePid curViewer sw 0 0 false false false hasError).showErrorToast &&
  jsViewerMatches owner.viewer pageViewer

theorem close_error_log_never_attributed_to_other_viewer
    (owner : Owner) (activePid curViewer pageViewer : Option String) (sw hasError : Bool)
    (hdiff : wireViewer owner.viewer ≠ wireViewer pageViewer) :
    mayLogCloseError owner activePid curViewer pageViewer sw hasError = false := by
  have hjs : jsViewerMatches owner.viewer pageViewer = false := beq_false_of_ne hdiff
  simp [mayLogCloseError, hjs]

end Vera.PlaybackProgress
