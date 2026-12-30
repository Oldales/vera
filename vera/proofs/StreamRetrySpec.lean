/-!
# iOS Stream Replacement, Reconnect & Transition Safety

Pure specification for `ios/Dxbi/Player/StreamRetry.swift`, `ios/Dxbi/Player/PlayAnswer.swift`,
`ios/Dxbi/Player/Playback.swift`, and `ios/Dxbi/Engine/Stremio+Play.swift` matching Android's
`PlayerActivity.kt`, `PlaybackHealthEngine.kt`, `VeraPlayAnswer.kt`, and `vera/bridge/playback-session.js`.

Proves:
1. Failure classification maps mpv / stream failures onto Android's exact `VERA_TRY_NEXT` and
   `VERA_OFFER_ELSEWHERE` sets; offline failures and video-output init failures (`MPV_ERROR_VO_INIT_FAILED`)
   never emit decoder codes (`PickerSpec` codec isolation).
2. Untried spares in `veraNext` always run before offering an external player; kids profiles,
   torrents, and offline downloads are never offered an external player.
3. Mid-playback transient drops reopen at most once per cooldown while online, preserve backward
   seeks and pending seek targets (`reconnectStartMs`), or wait up to 120 s while offline;
   failures before first frame while online give up immediately so spare replacement runs.
4. Seamless transition covers (retry, quality switch, Play Next) share the monotonic request token
   space, never start across a viewer switch or while offline, clear page spares before an offline
   error close, reject late handoffs once cancelled, and never leave `PlayerHost` stranded on a
   blank screen when superseded by a failing request.
5. Direct player-link checks (`play(link:)`) keep denials distinct from failed checks and never
   play an unchecked link with 18+ off (`AdultSafetySpec`).
6. A link that failed is skipped until its time is over, and never for ever, on every device
   (`vera/picker/route-health.js`, section 7).
7. On Android, a server that fails gives way to the very same file on another one first (section 8).
-/

namespace StreamRetry

/-- Discrete failure causes extracted from mpv's end status and sanitized warn/error logs. -/
inductive FailureKind where
  | httpStatus (status : Nat)
  | fileNotFound
  | invalidContentType
  | containerMalformed
  | containerUnsupported
  | manifestMalformed
  | manifestUnsupported
  | videoDecoderFailed
  | videoFormatUnsupported
  | videoOutputInitFailed
  | audioTrackFailed
  | bandwidthStall
  | networkConnectionFailed
  | networkTimeout
  | startupTimeout
  | unknown
  deriving DecidableEq, Repr

/-- Android `ERROR_CODE_*` names consumed by `dxbi-tv.js` (`vera/bridge/playback-session.js`). -/
inductive RetryCode where
  | ioBadHttpStatus
  | ioFileNotFound
  | ioInvalidHttpContentType
  | ioNetworkConnectionFailed
  | ioNetworkConnectionTimeout
  | ioVeraBandwidth
  | parsingContainerMalformed
  | parsingContainerUnsupported
  | parsingManifestMalformed
  | parsingManifestUnsupported
  | decodingFailed
  | decodingFormatUnsupported
  | audioTrackInitFailed
  deriving DecidableEq, Repr

/-- Matches `isDecoderFailure` in `vera/bridge/playback-session.js` (`/^ERROR_CODE_(?:DECOD|AUDIO_TRACK)/`). -/
def isDecoderCode : RetryCode → Bool
  | .decodingFailed => true
  | .decodingFormatUnsupported => true
  | .audioTrackInitFailed => true
  | _ => false

/-- Matches `VERA_OFFER_ELSEWHERE` in `PlayerActivity.kt` and `vera/bridge/playback-session.js`. -/
def cantHandleCode : RetryCode → Bool
  | .decodingFailed => true
  | .decodingFormatUnsupported => true
  | .audioTrackInitFailed => true
  | .parsingContainerMalformed => true
  | .parsingContainerUnsupported => true
  | .parsingManifestUnsupported => true
  | _ => false

/--
Maps a failure to `veraFailed` (`Option RetryCode`) using Android's `VERA_TRY_NEXT` rules.
Offline failures and display/output init errors (`videoOutputInitFailed`) never emit `veraFailed`,
and bandwidth stalls emit `ERROR_CODE_IO_VERA_BANDWIDTH` only when an untried spare exists.
-/
def classifyRetryCode (kind : FailureKind) (online hasSpare : Bool) : Option RetryCode :=
  if !online then none
  else
    match kind with
    | .httpStatus _ => some .ioBadHttpStatus
    | .fileNotFound => some .ioFileNotFound
    | .invalidContentType => some .ioInvalidHttpContentType
    | .containerMalformed => some .parsingContainerMalformed
    | .containerUnsupported => some .parsingContainerUnsupported
    | .manifestMalformed => some .parsingManifestMalformed
    | .manifestUnsupported => some .parsingManifestUnsupported
    | .videoDecoderFailed => some .decodingFailed
    | .videoFormatUnsupported => some .decodingFormatUnsupported
    | .videoOutputInitFailed => none
    | .audioTrackFailed => some .audioTrackInitFailed
    | .bandwidthStall => if hasSpare then some .ioVeraBandwidth else none
    | .networkConnectionFailed => none
    | .networkTimeout => none
    | .startupTimeout => none
    | .unknown => none

/-- The player couldn't read the file or decode it: no faster connection changes that (`veraBlamesConnection` in
`PlaybackHealthEngine.kt`: ExoPlayer's codes from 3000 up). -/
def isFileFailure : FailureKind → Bool
  | .containerMalformed | .containerUnsupported | .manifestMalformed | .manifestUnsupported => true
  | .videoDecoderFailed | .videoFormatUnsupported | .videoOutputInitFailed | .audioTrackFailed => true
  | _ => false

/-- What a failure counts as when the connection was slower than the file: the connection's fault, unless it's the file's. -/
def withSlowConnection (slow hasSpare : Bool) (k : FailureKind) : FailureKind :=
  if slow && hasSpare && !isFileFailure k then .bandwidthStall else k

/-- Whether a failure is a transient connection/timeout error eligible for inline reconnect or offline wait. -/
def isTransientNetwork : FailureKind → Bool
  | .networkConnectionFailed => true
  | .networkTimeout => true
  | .startupTimeout => true
  | .httpStatus s => s == 429 || s >= 500
  | _ => false

/-- Whether the player offers to hand off to an external player app (matching `PlayerActivity.kt`). -/
def shouldOfferOtherApp
    (code : Option RetryCode)
    (offline torrent hasSpare kids hasExternalApp : Bool) : Bool :=
  if offline || torrent || hasSpare || kids || !hasExternalApp then false
  else match code with
    | some c => cantHandleCode c
    | none => false

/-! ## Section 1: Failure classification & external-player offer invariants -/

/-- Offline failures never produce a `veraFailed` retry code. -/
theorem offline_never_emits_retry_code (k : FailureKind) (hasSpare : Bool) :
    classifyRetryCode k false hasSpare = none := by
  simp [classifyRetryCode]

/-- Display/VO init failure (`MPV_ERROR_VO_INIT_FAILED`) never emits a decoder code or penalizes codecs. -/
theorem vo_init_failed_never_emits_retry_code (online hasSpare : Bool) :
    classifyRetryCode .videoOutputInitFailed online hasSpare = none := by
  cases online <;> simp [classifyRetryCode]

/-- Only video decoder or audio track failures ever map to a decoder code (`PickerSpec` codec isolation). -/
theorem decoder_code_only_for_decoder_or_audio
    (k : FailureKind) (online hasSpare : Bool) (c : RetryCode)
    (h : classifyRetryCode k online hasSpare = some c)
    (hd : isDecoderCode c = true) :
    k = .videoDecoderFailed ∨ k = .videoFormatUnsupported ∨ k = .audioTrackFailed := by
  by_cases hon : online = true
  · subst hon
    cases k <;> simp [classifyRetryCode] at h
    case httpStatus s => subst h; simp [isDecoderCode] at hd
    case fileNotFound => subst h; simp [isDecoderCode] at hd
    case invalidContentType => subst h; simp [isDecoderCode] at hd
    case containerMalformed => subst h; simp [isDecoderCode] at hd
    case containerUnsupported => subst h; simp [isDecoderCode] at hd
    case manifestMalformed => subst h; simp [isDecoderCode] at hd
    case manifestUnsupported => subst h; simp [isDecoderCode] at hd
    case videoDecoderFailed => exact Or.inl rfl
    case videoFormatUnsupported => exact Or.inr (Or.inl rfl)
    case audioTrackFailed => exact Or.inr (Or.inr rfl)
    case bandwidthStall =>
      cases hasSpare <;> simp at h
      subst h; simp [isDecoderCode] at hd
  · have hfalse : online = false := Bool.eq_false_iff.mpr hon
    subst hfalse
    simp [classifyRetryCode] at h

/-- Link errors (HTTP status) never trigger decoder codes. -/
theorem http_never_decoder_code (s : Nat) (online hasSpare : Bool) (c : RetryCode)
    (h : classifyRetryCode (.httpStatus s) online hasSpare = some c) :
    isDecoderCode c = false := by
  cases online <;> simp [classifyRetryCode] at h
  subst h; rfl

/-- Bandwidth stalls never emit `ERROR_CODE_IO_VERA_BANDWIDTH` without an untried spare. -/
theorem bandwidth_without_spare_no_retry_code (online : Bool) :
    classifyRetryCode .bandwidthStall online false = none := by
  cases online <;> simp [classifyRetryCode]

/-- A broken file is told as one on a slow connection too, so it is skipped for a broken file's time (section 7). -/
theorem broken_file_is_never_the_connections (k : FailureKind) (slow online hasSpare : Bool) (h : isFileFailure k = true) :
    classifyRetryCode (withSlowConnection slow hasSpare k) online hasSpare = classifyRetryCode k online hasSpare := by
  simp [withSlowConnection, h]

/-- Any other failure on a slow connection still makes room for a smaller copy. -/
theorem slow_connection_is_still_told (k : FailureKind) (h : isFileFailure k = false) :
    classifyRetryCode (withSlowConnection true true k) true true = some .ioVeraBandwidth := by
  simp [withSlowConnection, h, classifyRetryCode]

/-- Untried spares always get first chance before stopping to offer an external player. -/
theorem spares_always_beat_other_app
    (code : Option RetryCode) (offline torrent kids hasExternalApp : Bool) :
    shouldOfferOtherApp code offline torrent true kids hasExternalApp = false := by
  simp [shouldOfferOtherApp]

/-- Kids profiles are never offered an external player. -/
theorem kids_never_offered_other_app
    (code : Option RetryCode) (offline torrent hasSpare hasExternalApp : Bool) :
    shouldOfferOtherApp code offline torrent hasSpare true hasExternalApp = false := by
  simp [shouldOfferOtherApp]

/-- Torrents and offline downloads are never offered an external player on decode error. -/
theorem torrent_or_offline_never_offered_other_app
    (code : Option RetryCode) (offline torrent hasSpare kids hasExternalApp : Bool)
    (h : offline = true ∨ torrent = true) :
    shouldOfferOtherApp code offline torrent hasSpare kids hasExternalApp = false := by
  rcases h with rfl | rfl <;> simp [shouldOfferOtherApp]

/-! ## Section 2: Mid-playback reconnect, seek preservation & offline wait -/

def offlineWaitLimitMs : Nat := 120000

inductive RecoveryAction where
  | reopenNow
  | waitOffline (remainingMs : Nat)
  | giveUp
  deriving DecidableEq, Repr

/--
Recovery decision on a failure while playing an online HTTP stream (mirrors `PlaybackHealthEngine.onFailed`).
- Failures before first frame while online give up immediately so spare replacement runs without stalling.
- Mid-playback transient drops while online reopen once (bounded by cooldown).
- Offline failures wait up to `offlineWaitLimitMs` (120 s) instead of burning spares; an active offline wait
  (`waitingForNetwork`) is preserved even when an in-flight load reports an HLS segment/manifest error.
-/
def decideRecovery
    (streaming rendered online reopened waitingForNetwork isTransient : Bool)
    (offlineElapsedMs : Nat) : RecoveryAction :=
  if !streaming then .giveUp
  else if !online then
    if offlineElapsedMs < offlineWaitLimitMs && (waitingForNetwork || isTransient) then
      .waitOffline (offlineWaitLimitMs - offlineElapsedMs)
    else .giveUp
  else if !isTransient || reopened then .giveUp
  else if rendered then .reopenNow
  else .giveUp

/-- Whether the current `MPV.load` has actually rendered a frame (stale `vo-configured` or old `position > 0`
    before `MPV_EVENT_FILE_LOADED` and active decoding must NEVER disarm the startup or reopen watchdog). -/
def hasRenderedCurrentLoad
    (pendingLoads : Nat) (fileLoaded voConfigured coreIdle buffering hasFreshTimePos : Bool) : Bool :=
  if pendingLoads > 0 || !fileLoaded then false
  else if hasFreshTimePos && !coreIdle then true
  else voConfigured && !coreIdle && !buffering

/--
Drain-cycle model matching libmpv v0.42.0's `mpv_wait_event` priority order (`player/client.c`):
queued events (`END_FILE`) -> `PROPERTY_CHANGE` (`time-pos`) -> buffered `LOG_MESSAGE` -> `NONE`.
Because `PROPERTY_CHANGE` is delivered before `LOG_MESSAGE` in the same drain, and `END_FILE` is
delivered before both, `MpvLogTracker` commits clean progress and dispatches `END_FILE` ONLY at
`MPV_EVENT_NONE` (end of drain cycle):
- A drain advances `lastCleanProgressCycle` ONLY when `sawAdvance && !sawLog && !sawEnd`.
- Therefore a warning delivered after `time-pos` in the same drain is NEVER prematurely cleared,
  a subsequent warning-free progress drain clears all prior drains' warnings, and a terminal
  warning delivered after `END_FILE` in the same drain is ALWAYS captured (`logCycle > lastCleanProgressCycle`).
-/
def nextCleanProgressCycle (lastClean currentCycle : Nat) (sawAdvance sawLog sawEnd : Bool) : Nat :=
  if sawAdvance && !sawLog && !sawEnd then currentCycle else lastClean

def isTerminalEofLog (logCycle lastCleanProgressCycle : Nat) (withinWindow : Bool) : Bool :=
  withinWindow && logCycle > lastCleanProgressCycle

/-- A warning delivered after `time-pos` in the same drain is never cleared by that drain's progress. -/
theorem same_drain_progress_never_clears_warning (lastClean currentCycle : Nat) (sawAdvance sawEnd : Bool)
    (h : lastClean < currentCycle) :
    isTerminalEofLog currentCycle (nextCleanProgressCycle lastClean currentCycle sawAdvance true sawEnd) true = true := by
  cases sawAdvance <;> cases sawEnd <;> simp [nextCleanProgressCycle, isTerminalEofLog, h]

/-- A terminal warning delivered after `END_FILE` in the same drain is always captured. -/
theorem same_drain_end_captures_trailing_log (lastClean currentCycle : Nat) (sawAdvance sawLog : Bool)
    (h : lastClean < currentCycle) :
    isTerminalEofLog currentCycle (nextCleanProgressCycle lastClean currentCycle sawAdvance sawLog true) true = true := by
  cases sawAdvance <;> cases sawLog <;> simp [nextCleanProgressCycle, isTerminalEofLog, h]

/-- A warning from cycle `k` followed by a clean progress drain `k + 1` is recovered and never terminal at EOF. -/
theorem subsequent_clean_drain_clears_recovered_warning (lastClean k : Nat) (withinWindow : Bool) :
    isTerminalEofLog k (nextCleanProgressCycle lastClean (k + 1) true false false) withinWindow = false := by
  have hgt : ¬ (k > k + 1) := by omega
  cases withinWindow <;> simp [nextCleanProgressCycle, isTerminalEofLog, hgt]

/-- A warning followed by clean playback advancement (`logCycle ≤ progressCycle`) is never terminal EOF evidence. -/
theorem recovered_warning_not_terminal_eof (logCycle progressCycle : Nat) (withinWindow : Bool)
    (h : logCycle ≤ progressCycle) :
    isTerminalEofLog logCycle progressCycle withinWindow = false := by
  have hgt : ¬ (logCycle > progressCycle) := Nat.not_lt.mpr h
  cases withinWindow <;> simp [isTerminalEofLog, hgt]

/-- Retaining the last recognized error outside the 32-line ring buffer guarantees unrelated warnings cannot evict
    terminal EOF evidence (`hasRetainedRecognizedError`). -/
def hasTerminalEvidence (ringHasRecognized retainedRecognizedValid : Bool) : Bool :=
  ringHasRecognized || retainedRecognizedValid

theorem unrelated_warnings_cannot_evict_terminal_error :
    hasTerminalEvidence false true = true := rfl

/-- Because libmpv `mpv_event_log_message` carries no playlist entry ID, current-drain logs are unambiguous
    ONLY when at most one `END_FILE` occurred AND no successor `START_FILE` followed an `END_FILE` in that
    drain (`endCountInDrain ≤ 1 && !sawStartAfterEnd`). Whenever two files share a drain
    (`EOF(A) → START(B) → LOG → NONE` or `EOF(A) → START(B) → ERROR(B) → LOG → NONE`), current-drain logs are
    not attributed across the boundary. -/
def canAttributeCurrentDrainLogs (endCountInDrain : Nat) (sawStartAfterEnd : Bool) : Bool :=
  endCountInDrain ≤ 1 && !sawStartAfterEnd

theorem multi_end_drain_never_contaminates_either_file (n : Nat) (sawStartAfterEnd : Bool) :
    canAttributeCurrentDrainLogs (n + 2) sawStartAfterEnd = false := by
  cases sawStartAfterEnd <;> simp [canAttributeCurrentDrainLogs]

theorem successor_start_blocks_ambiguous_current_drain_logs (endCount : Nat) :
    canAttributeCurrentDrainLogs endCount true = false := by
  simp [canAttributeCurrentDrainLogs]

theorem single_end_drain_attributes_trailing_logs :
    canAttributeCurrentDrainLogs 1 false = true := rfl

/-- Whether `MPV_END_FILE_REASON_EOF` on a stream is a premature connection/truncation drop rather than
    genuine episode completion. Uses `renderedCurrentLoad` (not prior-load `hasEverRendered`) and
    `hasTerminalErrorLog` (recent unrecovered terminal error evidence, not stale/recovered warnings). -/
def isPrematureEof
    (streaming offlineDownload online renderedCurrentLoad hasTerminalErrorLog : Bool)
    (positionMs durationMs : Nat) : Bool :=
  if !streaming || offlineDownload then false
  else if !online || !renderedCurrentLoad || hasTerminalErrorLog then true
  else if durationMs >= 60000 && positionMs + 30000 < durationMs && positionMs * 10 < durationMs * 9 then true
  else false

/-- Effective seek target on reopen: live pending seek wins, then snapshot saved on offline wait (survives 5 s expiry),
    then settled position once started, else initial `startMs`. -/
def reconnectStartMs
    (started : Bool) (positionMs : Nat) (pendingSeekMs savedOfflineSeekMs : Option Nat) (initialStartMs : Nat) : Nat :=
  match pendingSeekMs with
  | some target => target
  | none =>
    match savedOfflineSeekMs with
    | some saved => saved
    | none => if started then positionMs else initialStartMs

/-- Saved seek target kept across a reopen attempt until the reopened load renders or settles the seek. -/
def savedSeekAfterReopenStart (pendingSeekMs savedOfflineSeekMs : Option Nat) : Option Nat :=
  match pendingSeekMs with
  | some target => some target
  | none => savedOfflineSeekMs

/-- A second drop before the reopen renders keeps the saved seek target intact. -/
theorem second_drop_before_render_keeps_saved_seek (saved : Nat) :
    savedSeekAfterReopenStart none (some saved) = some saved := rfl

/-- A pending seek target always wins on reconnect. -/
theorem reconnect_preserves_pending_seek (started : Bool) (pos target init : Nat) (saved : Option Nat) :
    reconnectStartMs started pos (some target) saved init = target := rfl

/-- A seek snapshotted when entering offline wait survives after the live 5 s pendingSeek expires. -/
theorem reconnect_preserves_saved_offline_seek (started : Bool) (pos saved init : Nat) :
    reconnectStartMs started pos none (some saved) init = saved := rfl

/-- Once playback started, reconnect keeps the current position even after seeking backward before `initialStartMs`. -/
theorem reconnect_preserves_backward_seek (pos init : Nat) :
    reconnectStartMs true pos none none init = pos := rfl

/-- Before playback starts, reconnect keeps the initial resume offset. -/
theorem reconnect_before_start_keeps_initial (pos init : Nat) :
    reconnectStartMs false pos none none init = init := rfl

/-- Stale `vo-configured` or stale position before the new load's `FILE_LOADED` never counts as rendered. -/
theorem stale_vo_never_disarms_watchdog
    (pendingLoads : Nat) (voConfigured coreIdle buffering hasFreshTimePos : Bool) :
    hasRenderedCurrentLoad pendingLoads false voConfigured coreIdle buffering hasFreshTimePos = false := by
  cases pendingLoads <;> simp [hasRenderedCurrentLoad]

/-- While a newer `loadfile` has not yet emitted `START_FILE` (`pendingLoads > 0`), nothing marks it rendered. -/
theorem pending_load_never_disarms_watchdog
    (n : Nat) (fileLoaded voConfigured coreIdle buffering hasFreshTimePos : Bool) :
    hasRenderedCurrentLoad (n + 1) fileLoaded voConfigured coreIdle buffering hasFreshTimePos = false := by
  simp [hasRenderedCurrentLoad]

/-- Even after `FILE_LOADED`, `vo-configured` while `core-idle` stays true (buffering/stalled) never marks rendered. -/
theorem stalled_vo_never_disarms_watchdog
    (voConfigured buffering hasFreshTimePos : Bool) :
    hasRenderedCurrentLoad 0 true voConfigured true buffering hasFreshTimePos = false := by
  cases voConfigured <;> cases buffering <;> cases hasFreshTimePos <;> simp [hasRenderedCurrentLoad]

/-- A no-frame EOF on a reopened load is ALWAYS premature even near the end of the episode. -/
theorem no_frame_reopen_eof_is_premature (online hasTerminalErrorLog : Bool) (pos dur : Nat) :
    isPrematureEof true false online false hasTerminalErrorLog pos dur = true := by
  cases online <;> cases hasTerminalErrorLog <;> simp [isPrematureEof]

/-- An online EOF while offline, unrendered on the current load, or accompanied by terminal error logs is premature. -/
theorem offline_or_unrendered_eof_is_premature
    (online renderedCurrentLoad hasTerminalErrorLog : Bool) (pos dur : Nat)
    (h : online = false ∨ renderedCurrentLoad = false ∨ hasTerminalErrorLog = true) :
    isPrematureEof true false online renderedCurrentLoad hasTerminalErrorLog pos dur = true := by
  rcases h with rfl | rfl | rfl <;> simp [isPrematureEof]

/-- Local offline downloads treat EOF as genuine completion. -/
theorem offline_download_eof_is_genuine
    (streaming online renderedCurrentLoad hasTerminalErrorLog : Bool) (pos dur : Nat) :
    isPrematureEof streaming true online renderedCurrentLoad hasTerminalErrorLog pos dur = false := by
  cases streaming <;> simp [isPrematureEof]

/-- Online failures before the first frame give up immediately so `dxbi-tv.js` tries the next stream. -/
theorem startup_online_failure_gives_up
    (streaming reopened waitingForNetwork isTransient : Bool) (elapsed : Nat) :
    decideRecovery streaming false true reopened waitingForNetwork isTransient elapsed = .giveUp := by
  cases streaming <;> cases isTransient <;> cases reopened <;> simp [decideRecovery]

/-- Once a reopen has already been consumed in the current cooldown window, another ONLINE failure gives up (no loop). -/
theorem second_online_failure_in_cooldown_gives_up
    (streaming rendered waitingForNetwork isTransient : Bool) (elapsed : Nat) :
    decideRecovery streaming rendered true true waitingForNetwork isTransient elapsed = .giveUp := by
  cases streaming <;> cases isTransient <;> simp [decideRecovery]

/-- Active offline wait stays in the 120 s wait even when an in-flight load fails with a non-transient HLS segment error. -/
theorem active_offline_wait_preserved_on_in_flight_error
    (rendered reopened isTransient : Bool) (elapsed : Nat) (h : elapsed < offlineWaitLimitMs) :
    decideRecovery true rendered false reopened true isTransient elapsed = .waitOffline (offlineWaitLimitMs - elapsed) := by
  cases reopened <;> cases isTransient <;> simp [decideRecovery, h]

/-- Offline transient failures within 120 s wait for the connection EVEN if an inline reopen already ran earlier. -/
theorem offline_within_limit_waits_even_after_reopen
    (rendered reopened waitingForNetwork : Bool) (elapsed : Nat) (h : elapsed < offlineWaitLimitMs) :
    decideRecovery true rendered false reopened waitingForNetwork true elapsed = .waitOffline (offlineWaitLimitMs - elapsed) := by
  cases reopened <;> cases waitingForNetwork <;> simp [decideRecovery, h]

/-- Offline waits stop once the 120 s budget is exhausted. -/
theorem offline_past_limit_gives_up
    (rendered reopened waitingForNetwork isTransient : Bool) (elapsed : Nat) (h : ¬ elapsed < offlineWaitLimitMs) :
    decideRecovery true rendered false reopened waitingForNetwork isTransient elapsed = .giveUp := by
  cases reopened <;> cases waitingForNetwork <;> cases isTransient <;> simp [decideRecovery, h]

/-- Non-transient ONLINE errors never loop in inline reopen. -/
theorem non_transient_online_always_gives_up
    (streaming rendered reopened waitingForNetwork : Bool) (elapsed : Nat) :
    decideRecovery streaming rendered true reopened waitingForNetwork false elapsed = .giveUp := by
  cases streaming <;> simp [decideRecovery]

/-! ## Section 3: Close transition planning, offline spare cleanup & host visibility -/

inductive TransitionKind where
  | retry
  | qualitySwitch
  | nextEpisode
  deriving DecidableEq, Repr

structure CloseTransitionPlan where
  kind : Option TransitionKind
  emitVeraFailed : Option RetryCode
  emitSwitch : Bool
  allocateToken : Bool
  deriving DecidableEq, Repr

/--
Decides whether closing playback starts a seamless in-player transition cover and what retry/switch
fields go into `pendingClose`.
- Cross-viewer or mid-switch closes NEVER emit `veraFailed`, `veraSwitch`, or a transition token.
- Offline closes NEVER emit `veraFailed` or start a retry transition.
-/
def planCloseTransition
    (sameViewer switching offline online guestInParty hasError ended next hasSwitch : Bool)
    (classifiedFailure : Option RetryCode) : CloseTransitionPlan :=
  if !sameViewer || switching || offline then
    { kind := none, emitVeraFailed := none, emitSwitch := false, allocateToken := false }
  else
    let goNext := next && !guestInParty && !hasError
    let doSwitch := hasSwitch && !hasError && !ended
    let doRetry := hasError && online
    if goNext then
      { kind := some .nextEpisode, emitVeraFailed := none, emitSwitch := false, allocateToken := true }
    else if doSwitch then
      { kind := some .qualitySwitch, emitVeraFailed := none, emitSwitch := true, allocateToken := true }
    else if doRetry then
      { kind := some .retry, emitVeraFailed := classifiedFailure, emitSwitch := false, allocateToken := true }
    else
      { kind := none, emitVeraFailed := none, emitSwitch := false, allocateToken := false }

/-- Whether `closed(...)` clears `quickPlay.spares` before `playerClosed()` so an offline close cannot trigger legacy `tok == 0` fallback. -/
def shouldClearPageSparesOnClose (sameViewer switching offlineDownload online hasError : Bool) : Bool :=
  sameViewer && !switching && !offlineDownload && !online && hasError

/-- `PlayerHost` must be dismissed whenever neither live playback nor an active transition cover exists (prevents stranded black screen). -/
def shouldHideHost (hasPlayback hasTransition : Bool) : Bool :=
  !hasPlayback && !hasTransition

/-- A viewer switch or mid-switch close never triggers stream retry, quality switch, or Play Next. -/
theorem cross_viewer_never_transitions
    (sameViewer switching offline online guestInParty hasError ended next hasSwitch : Bool)
    (cf : Option RetryCode)
    (h : sameViewer = false ∨ switching = true) :
    planCloseTransition sameViewer switching offline online guestInParty hasError ended next hasSwitch cf =
      { kind := none, emitVeraFailed := none, emitSwitch := false, allocateToken := false } := by
  rcases h with rfl | rfl <;> simp [planCloseTransition]

/-- An error while offline never allocates a retry transition or emits `veraFailed`, and clears page spares when same-viewer. -/
theorem offline_error_never_starts_retry
    (sameViewer switching guestInParty ended hasSwitch : Bool)
    (cf : Option RetryCode) :
    (planCloseTransition sameViewer switching false false guestInParty true ended false hasSwitch cf).allocateToken = false ∧
    (planCloseTransition sameViewer switching false false guestInParty true ended false hasSwitch cf).emitVeraFailed = none := by
  cases sameViewer <;> cases switching <;> simp [planCloseTransition]

/-- Same-viewer online-stream error while offline clears page spares before `playerClosed()`. -/
theorem offline_error_same_viewer_clears_spares :
    shouldClearPageSparesOnClose true false false false true = true := rfl

/-- Cross-viewer or online error closes never clear the incoming viewer's spares. -/
theorem cross_viewer_never_clears_spares (switching offlineDownload online hasError : Bool) :
    shouldClearPageSparesOnClose false switching offlineDownload online hasError = false := rfl

/-- Superseding a transition without live playback hides the host once the transition clears. -/
theorem superseded_empty_stage_hides_host :
    shouldHideHost false false = true := rfl

/-- A Watch Party guest never starts a Play Next transition. -/
theorem party_guest_never_starts_next
    (sameViewer switching offline online ended : Bool)
    (cf : Option RetryCode) :
    (planCloseTransition sameViewer switching offline online true false ended true false cf).kind ≠ some .nextEpisode := by
  cases sameViewer <;> cases switching <;> cases offline <;> simp [planCloseTransition]

/-- Token acceptance state for `PlayLane` transitions. -/
structure TransitionState where
  pendingSeq : Option Nat
  pendingViewer : Option Nat
  deriving DecidableEq, Repr

def armTransition (seq : Nat) (viewer : Option Nat) : TransitionState :=
  { pendingSeq := some seq, pendingViewer := viewer }

def clearTransition : TransitionState :=
  { pendingSeq := none, pendingViewer := none }

def acceptTransitionHandoff
    (st : TransitionState) (payloadToken : Nat) (payloadViewer currentViewer : Option Nat) (switching : Bool) : Bool :=
  if switching then false
  else if payloadViewer != currentViewer then false
  else if payloadToken == 0 then true
  else st.pendingSeq == some payloadToken && st.pendingViewer == payloadViewer

/-- Cancelling a transition guarantees any late replacement handoff carrying its token is rejected. -/
theorem cancelled_transition_rejects_late_handoff
    (tok : Nat) (htok : tok > 0) (pv cv : Option Nat) (switching : Bool) :
    acceptTransitionHandoff clearTransition tok pv cv switching = false := by
  have hne : (tok == 0) = false := beq_false_of_ne (Nat.ne_of_gt htok)
  cases switching
  · by_cases hvm : (pv != cv) = true
    · simp [acceptTransitionHandoff, hvm]
    · simp [acceptTransitionHandoff, clearTransition, hvm, hne]
  · simp [acceptTransitionHandoff]

/-- An armed transition accepts the matching replacement handoff for the same viewer when not switching. -/
theorem armed_transition_accepts_match (tok : Nat) (htok : tok > 0) (v : Option Nat) :
    acceptTransitionHandoff (armTransition tok v) tok v v false = true := by
  have hne : (tok == 0) = false := beq_false_of_ne (Nat.ne_of_gt htok)
  simp [acceptTransitionHandoff, armTransition, hne]

/-- An armed transition never accepts a replacement handoff for a different viewer. -/
theorem armed_transition_rejects_other_viewer
    (tok : Nat) (v1 v2 : Option Nat) (hneq : v1 ≠ v2) :
    acceptTransitionHandoff (armTransition tok v1) tok v1 v2 false = false := by
  have hne : (v1 != v2) = true := bne_iff_ne.mpr hneq
  simp [acceptTransitionHandoff, hne]

/-- `PlayLane.beginRequest`: a new request drops the cover, unless it is the cover's own (the episode picked in the
    player found its stream): then the cover goes on under the request's number. -/
def beginRequest (cover : Option Nat) (seq : Nat) (carrying : Option Nat) : Nat × Option Nat :=
  (seq + 1, if cover.isSome && cover == carrying then some (seq + 1) else none)

/-- The cover's own request keeps it, and the number the page hands the stream over with is the cover's. -/
theorem own_request_keeps_cover (tok seq : Nat) :
    let r := beginRequest (some tok) seq (some tok)
    r.2 = some r.1 := by
  simp [beginRequest]

/-- Any other request drops the cover. -/
theorem other_request_drops_cover (cover : Option Nat) (seq : Nat) : (beginRequest cover seq none).2 = none := by
  cases cover <;> simp [beginRequest]

/-- With the cover kept, the player's screen isn't closed between two episodes. -/
theorem own_request_keeps_screen (tok seq : Nat) :
    shouldHideHost false (beginRequest (some tok) seq (some tok)).2.isSome = false := by
  simp [beginRequest, shouldHideHost]

/-- `cancelTransition` raises the request number too: the request behind the cover can't start any more. -/
def cancelCover (seq token : Nat) : Nat := if seq = token then seq + 1 else seq

theorem cancelled_cover_stops_its_request (seq : Nat) : cancelCover seq seq ≠ seq := by
  simp [cancelCover]

/-! ## Section 4: Direct player-link check (`play(link:)` via `phone.veraLinkHidden`) -/

inductive LinkCheckRaw where
  | allowed           -- `false` from `phone.veraLinkHidden`
  | deniedSettings    -- `"settings"` (adult / profile settings refusal)
  | deniedTransient   -- `"transient"` (adult lookup failed / temporary)
  | badRoute          -- `true` (corrupt / mismatched / previously failed route)
  | missing           -- `nil` / bridge error / timeout
  deriving DecidableEq, Repr

inductive LinkCheckAnswer where
  | allow (link : String)
  | deny
  | unavailable
  | missing
  deriving DecidableEq, Repr

def readLinkCheck (link : String) (validPlayerLink : Bool) (raw : LinkCheckRaw) : LinkCheckAnswer :=
  if !validPlayerLink then .unavailable
  else match raw with
    | .allowed => .allow link
    | .deniedSettings => .deny
    | .deniedTransient => .unavailable
    | .badRoute => .unavailable
    | .missing => .missing

def resolveDirectLink (adultOn : Bool) (link : String) (validPlayerLink : Bool) (raw : LinkCheckRaw) : Option String :=
  match readLinkCheck link validPlayerLink raw with
  | .allow l => some l
  | .deny => none
  | .unavailable => none
  | .missing => if adultOn && validPlayerLink then some link else none

/-- With 18+ off, a direct link only plays when the check explicitly answered `allowed` (`false`). -/
theorem direct_link_off_requires_explicit_allow
    (link l : String) (valid : Bool) (raw : LinkCheckRaw)
    (h : resolveDirectLink false link valid raw = some l) :
    raw = .allowed ∧ valid = true ∧ l = link := by
  cases valid
  · simp [resolveDirectLink, readLinkCheck] at h
  · cases raw <;> simp [resolveDirectLink, readLinkCheck] at h
    exact ⟨rfl, rfl, h.symm⟩

/-- A settings denial and a lookup failure (`transient`) stay distinct answers, and neither plays. -/
theorem direct_link_denial_distinct_from_unavailable (link : String) :
    readLinkCheck link true .deniedSettings ≠ readLinkCheck link true .deniedTransient ∧
    ∀ adultOn, resolveDirectLink adultOn link true .deniedSettings = none ∧
               resolveDirectLink adultOn link true .deniedTransient = none := by
  refine ⟨by simp [readLinkCheck], ?_⟩
  intro adultOn
  cases adultOn <;> simp [resolveDirectLink, readLinkCheck]

/-- Unconditional launch-boundary validation of a selected `#/player/...` link via `window.__dxbi.veraLinkVerdict`.
    Prevents launching an adult or unverifiable link regardless of any earlier 18+ toggle sequence during probing. -/
inductive LinkVerdictRaw where
  | allow
  | deny
  | unavailable
  | missing
  deriving DecidableEq, Repr

def readLinkVerdict (link : String) (validPlayerLink : Bool) (raw : LinkVerdictRaw) : LinkCheckAnswer :=
  if !validPlayerLink then .unavailable
  else match raw with
    | .allow => .allow link
    | .deny => .deny
    | .unavailable => .unavailable
    | .missing => .missing

def resolveLaunchLink (adultOn : Bool) (link : String) (validPlayerLink : Bool) (raw : LinkVerdictRaw) : Option String :=
  match readLinkVerdict link validPlayerLink raw with
  | .allow l => some l
  | .deny => none
  | .unavailable => none
  | .missing => if adultOn && validPlayerLink then some link else none

/-- At the launch boundary with 18+ off, ONLY an explicit `"allow"` verdict can launch playback. -/
theorem launch_boundary_off_requires_explicit_allow
    (link l : String) (valid : Bool) (raw : LinkVerdictRaw)
    (h : resolveLaunchLink false link valid raw = some l) :
    raw = .allow ∧ valid = true ∧ l = link := by
  cases valid
  · simp [resolveLaunchLink, readLinkVerdict] at h
  · cases raw <;> simp [resolveLaunchLink, readLinkVerdict] at h
    exact ⟨rfl, rfl, h.symm⟩

/-- At the launch boundary, `"deny"` and `"unavailable"` stay distinct and NEVER launch regardless of 18+. -/
theorem launch_boundary_denial_distinct_from_unavailable (link : String) :
    readLinkVerdict link true .deny ≠ readLinkVerdict link true .unavailable ∧
    ∀ adultOn, resolveLaunchLink adultOn link true .deny = none ∧
               resolveLaunchLink adultOn link true .unavailable = none := by
  refine ⟨by simp [readLinkVerdict], ?_⟩
  intro adultOn
  cases adultOn <;> simp [resolveLaunchLink, readLinkVerdict]

/-! ## Section 5: Calling off a pending Play (`PlayLane.cancelPendingRequest` / `Stremio.cancelPendingPlay`) -/

/-- Minimal `PlayLane` state relevant to calling off an in-flight Play request (e.g. leaving a title page). -/
structure PendingPlayState where
  requestSeq : Nat
  pendingSeq : Option Nat
  pendingViewer : Option Nat
  transitionToken : Option Nat
  hasActivePlayback : Bool
  deriving DecidableEq, Repr

/--
Calls off a pending Play request started with token `seq`:
- Requires `seq > 0`, `pendingSeq == some seq`, and `transitionToken != some seq` (never touches a transition cover).
- Never modifies `transitionToken` or `hasActivePlayback` (never touches a video that already plays).
- Raises `requestSeq` (`requestSeq + 1`) and clears `pendingSeq` and `pendingViewer` so neither `mayStartPlay`
  nor a late `acceptHandoff` can start playback.
-/
def cancelPendingRequest (st : PendingPlayState) (seq : Nat) : PendingPlayState × Bool :=
  if seq == 0 then (st, false)
  else if st.transitionToken == some seq then (st, false)
  else if st.pendingSeq == some seq then
    ({ st with requestSeq := st.requestSeq + 1, pendingSeq := none, pendingViewer := none }, true)
  else (st, false)

/-- Cancelling a matching non-transition pending request raises `requestSeq` and clears `pendingSeq`. -/
theorem cancel_pending_raises_seq_and_clears_pending
    (st : PendingPlayState) (seq : Nat)
    (hpos : seq > 0)
    (hpending : st.pendingSeq = some seq)
    (hnotTrans : st.transitionToken ≠ some seq) :
    let res := cancelPendingRequest st seq
    res.2 = true ∧
    res.1.requestSeq = st.requestSeq + 1 ∧
    res.1.pendingSeq = none ∧
    res.1.pendingViewer = none ∧
    res.1.transitionToken = st.transitionToken ∧
    res.1.hasActivePlayback = st.hasActivePlayback := by
  have hzero : (seq == 0) = false := beq_false_of_ne (Nat.ne_of_gt hpos)
  have htr : (st.transitionToken == some seq) = false := beq_false_of_ne hnotTrans
  simp [cancelPendingRequest, hzero, htr, hpending]

/-- After cancelling a pending request, any late handoff carrying its token is rejected. -/
theorem cancel_pending_rejects_late_handoff
    (st : PendingPlayState) (seq : Nat)
    (hpos : seq > 0)
    (hpending : st.pendingSeq = some seq)
    (hnotTrans : st.transitionToken ≠ some seq)
    (pv cv : Option Nat) (switching : Bool) :
    let st' := (cancelPendingRequest st seq).1
    acceptTransitionHandoff { pendingSeq := st'.pendingSeq, pendingViewer := st'.pendingViewer } seq pv cv switching = false := by
  have h := cancel_pending_raises_seq_and_clears_pending st seq hpos hpending hnotTrans
  have hps : (cancelPendingRequest st seq).1.pendingSeq = none := h.2.2.1
  have hpv : (cancelPendingRequest st seq).1.pendingViewer = none := h.2.2.2.1
  simp only [hps, hpv]
  exact cancelled_transition_rejects_late_handoff seq hpos pv cv switching

/-- Calling off a pending Play NEVER touches active playback or a transition cover. -/
theorem cancel_pending_never_touches_playback_or_transition (st : PendingPlayState) (seq : Nat) :
    (cancelPendingRequest st seq).1.hasActivePlayback = st.hasActivePlayback ∧
    (cancelPendingRequest st seq).1.transitionToken = st.transitionToken := by
  unfold cancelPendingRequest
  by_cases h0 : (seq == 0) = true
  · simp [h0]
  · by_cases h1 : (st.transitionToken == some seq) = true
    · simp [h0, h1]
    · by_cases h2 : (st.pendingSeq == some seq) = true
      · simp [h0, h1, h2]
      · simp [h0, h1, h2]

/-- An older or mismatched request number is a complete no-op. -/
theorem cancel_pending_older_number_is_noop
    (st : PendingPlayState) (cur seq : Nat)
    (hpending : st.pendingSeq = some cur)
    (hneq : seq ≠ cur) :
    cancelPendingRequest st seq = (st, false) := by
  have hpm : (some cur == some seq) = false := beq_false_of_ne (by intro h; injection h with heq; exact hneq heq.symm)
  unfold cancelPendingRequest
  by_cases h0 : (seq == 0) = true
  · simp [h0]
  · by_cases h1 : (st.transitionToken == some seq) = true
    · simp [h0, h1]
    · simp [h0, h1, hpending, hpm]

/-- Once a video already launched (`pendingSeq = none`), calling off its request number is a no-op. -/
theorem cancel_pending_already_launched_is_noop
    (st : PendingPlayState) (seq : Nat) (hnone : st.pendingSeq = none) :
    cancelPendingRequest st seq = (st, false) := by
  unfold cancelPendingRequest
  by_cases h0 : (seq == 0) = true
  · simp [h0]
  · by_cases h1 : (st.transitionToken == some seq) = true
    · simp [h0, h1]
    · simp [h0, h1, hnone]

/-- Passing an active transition cover's own token is a no-op (never dismisses or clears a transition cover). -/
theorem cancel_pending_transition_token_is_noop
    (st : PendingPlayState) (seq : Nat) (htr : st.transitionToken = some seq) :
    cancelPendingRequest st seq = (st, false) := by
  unfold cancelPendingRequest
  by_cases h0 : (seq == 0) = true
  · simp [h0]
  · simp [h0, htr]

/-! ## Section 6: `play` RPC refusal handling (`PlayAnswer.launch`) & explicit `veraManual` / `startMs` carry-over -/

inductive PlayLaunchRaw where
  | started
  | stopped
  | denied
  | unavailable
  deriving DecidableEq, Repr

inductive PlayLaunchOutcome where
  | started
  | notStarted
  | refused (unavailable : Bool)
  deriving DecidableEq, Repr

def parsePlayLaunch (raw : PlayLaunchRaw) : PlayLaunchOutcome :=
  match raw with
  | .started => .started
  | .stopped => .notStarted
  | .denied => .refused false
  | .unavailable => .refused true

def shouldShowLaunchRefusal (outcome : PlayLaunchOutcome) (isCurrentRequest : Bool) : Bool :=
  match outcome with
  | .refused _ => isCurrentRequest
  | _ => false

/-- A refused `play` RPC (`deny` or `unavailable`) never starts playback and shows its message iff still current. -/
theorem play_rpc_refusal_never_starts_and_gates_toast (raw : PlayLaunchRaw) (isCurrent : Bool)
    (h : raw = .denied ∨ raw = .unavailable) :
    parsePlayLaunch raw ≠ .started ∧
    shouldShowLaunchRefusal (parsePlayLaunch raw) isCurrent = isCurrent := by
  rcases h with rfl | rfl <;> simp [parsePlayLaunch, shouldShowLaunchRefusal]

/-- Explicit `veraManual = false`, `startMs = 0`, and `veraFromZero = false/true` survive carry-over onto `pendingClose` without collapsing to `none`. -/
structure PendingCloseCarry where
  veraManual : Option Bool
  startMs : Option Nat
  veraFromZero : Option Bool
  deriving DecidableEq, Repr

def carryManualAndStart (payloadManual : Option Bool) (payloadStartMs : Option Nat) (payloadFromZero : Option Bool) : PendingCloseCarry :=
  { veraManual := payloadManual, startMs := payloadStartMs, veraFromZero := payloadFromZero }

theorem explicit_false_and_zero_preserved :
    carryManualAndStart (some false) (some 0) (some false) =
      { veraManual := some false, startMs := some 0, veraFromZero := some false } ∧
    carryManualAndStart (some true) (some 0) (some true) =
      { veraManual := some true, startMs := some 0, veraFromZero := some true } := ⟨rfl, rfl⟩

/-! ## Section 7: Links that failed, kept with a title (`vera/picker/route-health.js`)

  A link that failed is kept with its title, with the time and what went wrong, and skipped until its time is over. Times are
  milliseconds. Dropped connections aren't here: they are skipped for 5 minutes, in memory only. The list in memory follows
  `failHeld` too, so a link is skipped while either list says so. -/

inductive FailKind where
  | gone      -- the server said 403, 404 or 410
  | broken    -- a broken file, or one the decoder failed on
  | unknown   -- it doesn't say: saved by an older version, or a route that couldn't be prepared
  deriving DecidableEq, Repr

def dayMs : Nat := 86400000

def failLimit : FailKind → Nat
  | .broken => 30 * dayMs
  | _ => dayMs

structure FailedLink where
  route : Nat
  time : Option Nat          -- none: saved by an older version
  kind : FailKind
  deriving DecidableEq, Repr

/-- `|now - t| < limit`. A clock that was set back may leave a time a little ahead: that holds too, but only when it's less
    than its limit ahead. No time at all holds nothing. -/
def failHeld (now : Nat) (f : FailedLink) : Bool :=
  match f.time with
  | none => false
  | some t => decide (now < t + failLimit f.kind) && decide (t < now + failLimit f.kind)

/-- What is saved with a title. -/
structure TitleRecord where
  playing : Option Nat      -- the stream that played last
  t : Option Nat            -- when it was saved; every play sets it
  fails : List FailedLink   -- oldest first
  deriving Repr

/-- A failure saved without a time counts from the title's own. -/
def withTime (t : Option Nat) (f : FailedLink) : FailedLink := { f with time := f.time.or t }

/-- `savedFails`: those that still hold, each with a time of its own. -/
def savedFails (now : Nat) (r : TitleRecord) : List FailedLink :=
  (r.fails.map (withTime r.t)).filter (failHeld now)

def isFailed (now : Nat) (r : TitleRecord) (route : Nat) : Bool :=
  (savedFails now r).any (fun f => f.route == route)

/-- `FAILED_KEEP` -/
def failedKeep : Nat := 5
def deadline (f : FailedLink) : Nat := f.time.getD 0 + failLimit f.kind

/-- Keep the last deadlines. A tie prefers the more recent entry. -/
def keepLongest (l : List FailedLink) : List FailedLink :=
  (l.mergeSort (fun a b => decide (deadline a ≤ deadline b))).drop (l.length - failedKeep)

theorem mem_keepLongest {f : FailedLink} {l : List FailedLink} (h : f ∈ keepLongest l) : f ∈ l :=
  List.mem_mergeSort.mp (List.mem_of_mem_drop h)

theorem keepLongest_length (l : List FailedLink) : (keepLongest l).length ≤ failedKeep := by
  simp [keepLongest]; omega

/-- Five fresh refusals leave room for a broken file that has longer to run. -/
theorem broken_outlasts_five_refusals :
    (⟨0, some 1, .broken⟩ : FailedLink) ∈
      keepLongest (⟨0, some 1, .broken⟩ :: [1, 2, 3, 4, 5].map (fun r => ⟨r, some (dayMs + 1), .gone⟩)) := by
  native_decide

def without (route : Nat) (l : List FailedLink) : List FailedLink := l.filter (fun f => f.route != route)

/-- Use the later deadline, represented by the timestamp and the new kind. -/
def renewTime (now oldTime : Nat) (oldKind newKind : FailKind) : Nat :=
  max now (oldTime + failLimit oldKind - failLimit newKind)

def renewed (now route : Nat) (kind : FailKind) (old : Option FailedLink) : FailedLink :=
  match old with
  | none => ⟨route, some now, kind⟩
  | some f =>
    let k := if f.kind == .broken then .broken else kind
    ⟨route, some (renewTime now (f.time.getD 0) f.kind k), k⟩

/-- A future timestamp only contributes if it is still within its original window. -/
def recordFail (now : Nat) (r : TitleRecord) (route : Nat) (kind : FailKind) : TitleRecord :=
  let held := savedFails now r
  { r with fails := keepLongest (without route held ++ [renewed now route kind (held.find? (fun f => f.route == route))]) }

/-- A successful play keeps the other links' times. -/
def recordPlay (now : Nat) (r : TitleRecord) (route : Nat) : TitleRecord :=
  { playing := some route, t := some now, fails := keepLongest (without route (savedFails now r)) }

theorem fail_limit_pos (k : FailKind) : 0 < failLimit k := by cases k <;> decide
theorem fail_limit_day (k : FailKind) : dayMs ≤ failLimit k := by cases k <;> decide

/-- Every failure ends at its limit. -/
theorem failure_ends (now t route : Nat) (k : FailKind) (h : t + failLimit k ≤ now) :
    failHeld now ⟨route, some t, k⟩ = false := by
  simp only [failHeld, Bool.and_eq_false_iff, decide_eq_false_iff_not]; omega

/-- One without any time doesn't hold. -/
theorem failure_without_time_ends (now route : Nat) (k : FailKind) : failHeld now ⟨route, none, k⟩ = false := rfl

/-- Whatever its time says, also one ahead of the clock: from any moment it holds, it's over within twice its limit. -/
theorem failure_ends_whatever_its_time (now later : Nat) (f : FailedLink) (h : failHeld now f = true)
    (hl : now + 2 * failLimit f.kind ≤ later) : failHeld later f = false := by
  unfold failHeld at *
  cases ha : f.time with
  | none => rfl
  | some t =>
    simp only [ha, Bool.and_eq_true, decide_eq_true_eq] at h
    simp only [Bool.and_eq_false_iff, decide_eq_false_iff_not]; omega

theorem isFailed_iff (now : Nat) (r : TitleRecord) (x : Nat) :
    isFailed now r x = true ↔ ∃ f ∈ r.fails, f.route = x ∧ failHeld now (withTime r.t f) = true := by
  simp only [isFailed, savedFails, List.any_eq_true, List.mem_filter, List.mem_map, beq_iff_eq]
  constructor
  · rintro ⟨_, ⟨⟨f, hf, rfl⟩, hh⟩, hx⟩; exact ⟨f, hf, hx, hh⟩
  · rintro ⟨f, hf, hx, hh⟩; exact ⟨_, ⟨⟨f, hf, rfl⟩, hh⟩, hx⟩

theorem held_has_time {now : Nat} {f : FailedLink} (h : failHeld now f = true) : ∃ t, f.time = some t := by
  unfold failHeld at h
  cases ha : f.time with
  | none => simp [ha] at h
  | some t => exact ⟨t, rfl⟩

/-- Once written back, a link has its own time, and the title's no longer counts for it. -/
theorem withTime_saved {now : Nat} {r : TitleRecord} {f : FailedLink} (h : f ∈ savedFails now r) (t : Option Nat) :
    withTime t f = f := by
  simp only [savedFails, List.mem_filter] at h
  obtain ⟨u, hu⟩ := held_has_time h.2
  cases f; simp_all [withTime]

/-- A play of another stream never makes a failure hold longer, though it sets the title's time. -/
theorem play_never_extends (now later : Nat) (r : TitleRecord) (b x : Nat)
    (h : isFailed later (recordPlay now r b) x = true) : isFailed later r x = true := by
  rw [isFailed_iff] at h
  obtain ⟨f, hf, hx, hh⟩ := h
  have hs : f ∈ savedFails now r := (List.mem_filter.mp (mem_keepLongest hf)).1
  rw [withTime_saved hs] at hh
  simp only [savedFails, List.mem_filter, List.mem_map] at hs
  obtain ⟨⟨g, hg, rfl⟩, _⟩ := hs
  exact (isFailed_iff ..).mpr ⟨g, hg, hx, hh⟩

/-- Nor does another link's failure. -/
theorem other_failure_never_extends (now later : Nat) (r : TitleRecord) (a x : Nat) (k : FailKind) (hne : a ≠ x)
    (h : isFailed later (recordFail now r a k) x = true) : isFailed later r x = true := by
  rw [isFailed_iff] at h
  obtain ⟨f, hf, hx, hh⟩ := h
  rcases List.mem_append.mp (mem_keepLongest hf) with hm | hm
  · have hs : f ∈ savedFails now r := (List.mem_filter.mp hm).1
    have hh' : failHeld later (withTime r.t f) = true := hh
    rw [withTime_saved hs] at hh'
    simp only [savedFails, List.mem_filter, List.mem_map] at hs
    obtain ⟨⟨g, hg, rfl⟩, _⟩ := hs
    exact (isFailed_iff ..).mpr ⟨g, hg, hx, hh'⟩
  · rw [List.mem_singleton] at hm
    subst hm
    have hr : ∀ o, (renewed now a k o).route = a := by intro o; cases o <;> rfl
    exact (hne ((hr _).symm.trans hx)).elim

/-- What else happens to a title while a link waits: other streams play, other links fail. -/
inductive Meanwhile where
  | play (now route : Nat)
  | fail (now route : Nat) (kind : FailKind)

def Meanwhile.apply (r : TitleRecord) : Meanwhile → TitleRecord
  | .play now b => recordPlay now r b
  | .fail now a k => recordFail now r a k

def Meanwhile.notFailing (x : Nat) : Meanwhile → Prop
  | .play _ _ => True
  | .fail _ a _ => a ≠ x

theorem meanwhile_never_extends (later x : Nat) : ∀ (es : List Meanwhile) (r : TitleRecord),
    (∀ e ∈ es, e.notFailing x) → isFailed later (es.foldl Meanwhile.apply r) x = true → isFailed later r x = true := by
  intro es
  induction es with
  | nil => intro r _ h; exact h
  | cons e es ih =>
    intro r he h
    have h1 := ih (e.apply r) (fun e' m => he e' (List.mem_cons_of_mem _ m)) h
    have h2 := he e List.mem_cons_self
    cases e with
    | play n b => exact play_never_extends n later r b x h1
    | fail n a k => exact other_failure_never_extends n later r a x k h2 h1

/-- Every failure ends at its limit, whatever is written meanwhile and however often: only failing again starts it over. Also
    one saved by an older version, whose time is the title's as it was then. -/
theorem every_failure_ends (later x : Nat) (es : List Meanwhile) (r : TitleRecord) (hes : ∀ e ∈ es, e.notFailing x)
    (hr : ∀ f ∈ r.fails, f.route = x → ∀ t, f.time.or r.t = some t → t + failLimit f.kind ≤ later) :
    isFailed later (es.foldl Meanwhile.apply r) x = false := by
  cases hc : isFailed later (es.foldl Meanwhile.apply r) x with
  | false => rfl
  | true =>
    obtain ⟨f, hf, hx, hh⟩ := (isFailed_iff ..).mp (meanwhile_never_extends later x es r hes hc)
    obtain ⟨t, ht⟩ := held_has_time hh
    have hle := hr f hf hx t ht
    simp only [withTime] at ht
    simp only [withTime, failHeld, ht, Bool.and_eq_true, decide_eq_true_eq] at hh
    omega

/-- For the same link, a repeat keeps at least the earlier deadline even if the clock moved back. -/
theorem renewed_never_shortens (now oldTime : Nat) (oldKind newKind : FailKind) :
    oldTime + failLimit oldKind ≤ renewTime now oldTime oldKind newKind + failLimit newKind := by
  simp only [renewTime]; omega

/-- The fresh wait starts at this failure, even when the previous deadline was earlier. -/
theorem renewed_waits (now oldTime : Nat) (oldKind newKind : FailKind) :
    now + failLimit newKind ≤ renewTime now oldTime oldKind newKind + failLimit newKind := by
  simp only [renewTime]; omega

/-- Renewal does not turn a held time into a timestamp too far ahead to be read. -/
theorem renewed_future_bounded (now oldTime : Nat) (oldKind newKind : FailKind)
    (held : oldTime < now + failLimit oldKind) (limit : failLimit oldKind ≤ failLimit newKind) :
    renewTime now oldTime oldKind newKind < now + failLimit newKind := by
  have := fail_limit_pos newKind
  simp only [renewTime]; omega

/-- Play and Play Next choose automatically from the healthy copies. The manual list can still show failed copies. -/
def healthyPool (now : Nat) (r : TitleRecord) (listed : List Nat) : List Nat :=
  listed.filter (fun x => !isFailed now r x)

theorem never_early (now : Nat) (r : TitleRecord) (listed : List Nat) (x : Nat)
    (hx : isFailed now r x = true) : x ∉ healthyPool now r listed := by
  simp [healthyPool, hx]

theorem none_healthy (now : Nat) (r : TitleRecord) (listed : List Nat)
    (h : ∀ x ∈ listed, isFailed now r x = true) : healthyPool now r listed = [] := by
  apply List.filter_eq_nil_iff.mpr
  intro x hx
  simp [h x hx]

/-- `selectPlaybackStreams`: Best match among those, or the stream that played last. When starting over, that one only if it
    ties with Best match (`headTie`). `fits`: within the viewer's limits. -/
def startWith (best : List Nat → Option Nat) (ties : Nat → Nat → Bool) (fits : Nat → Bool)
    (now : Nat) (r : TitleRecord) (listed : List Nat) (resuming : Bool) : Option Nat :=
  let top := best (healthyPool now r listed)
  match r.playing with
  | some b =>
    if listed.contains b && !isFailed now r b && fits b && (resuming || top.all (ties b)) then some b else top
  | none => top

/-- Resuming stays on the copy that was playing, also once the better one's time is over. -/
theorem resuming_stays (best : List Nat → Option Nat) (ties : Nat → Nat → Bool) (fits : Nat → Bool)
    (now played : Nat) (r : TitleRecord) (listed : List Nat) (b : Nat) (hb : b ∈ listed) (hf : fits b = true) :
    startWith best ties fits now (recordPlay played r b) listed true = some b := by
  have hn : isFailed now (recordPlay played r b) b = false := by
    cases hc : isFailed now (recordPlay played r b) b with
    | false => rfl
    | true =>
      obtain ⟨f, hm, hx, _⟩ := (isFailed_iff ..).mp hc
      have := (List.mem_filter.mp (mem_keepLongest hm)).2
      simp [hx] at this
  show (if _ then _ else _) = _
  simp [hn, hb, hf]

/-- Starting over goes back to the better copy once its time is over. -/
theorem starting_over_goes_back (best : List Nat → Option Nat) (ties : Nat → Nat → Bool) (fits : Nat → Bool)
    (now : Nat) (r : TitleRecord) (listed : List Nat) (a b : Nat) (hp : r.playing = some b)
    (ha : a ∈ listed) (hover : isFailed now r a = false)
    (htop : ∀ l, a ∈ l → best l = some a) (hworse : ties b a = false) :
    startWith best ties fits now r listed false = some a := by
  have hin : a ∈ healthyPool now r listed := List.mem_filter.mpr ⟨ha, by simp [hover]⟩
  simp [startWith, hp, htop _ hin, hworse]

/-! ## Section 8: The same file on another server (`veraPick.mirrors` in `vera/picker/core.js`, `mirrorRetryLinks` in
  `vera/bridge/playback-session.js`, `veraRetryStream` in `vera/bridge/playback/retry-close.js`)

  A mirror is a copy of the very same file on another host. The hash alone doesn't say so: a season pack has one hash for
  all its episodes, not every addon gives the file's number, and some hashes are only 40 hex digits found in an address. So
  the name has to be there and be the same too, and the sizes may not contradict each other. -/

/-- What a listed stream says about its file. [hash]: 40 hex digits, upper or lower case alike; none for anything else.
    [name]: the file's own name, upper or lower case alike. [size]: in bytes, when the addon states it. -/
structure Copy where
  hash : Option Nat
  fileIdx : Option Nat
  name : Option Nat
  size : Option Nat
  host : Nat

/-- Two stated sizes differ by 1% at most; one that isn't stated says nothing (`mirrorSizesAgree`). -/
def sizesAgree : Option Nat → Option Nat → Bool
  | some a, some b => decide (100 * (max a b - min a b) ≤ max a b)
  | _, _ => true

/-- `mirrorKey` (hash, number, name) and the sizes. -/
def sameFile (a b : Copy) : Bool :=
  a.hash.isSome && a.hash == b.hash && a.fileIdx == b.fileIdx && a.name.isSome && a.name == b.name && sizesAgree a.size b.size

/-- What else a mirror has to be, now. -/
structure MirrorNow where
  isHttp : Bool
  usable : Bool
  onTitle : Bool
  adultAllow : Bool
  kidsAllow : Bool
  hidden : Bool
  routeFailed : Bool

def mirrorEligible (picked m : Copy) (now : MirrorNow) : Bool :=
  sameFile picked m && picked.host != m.host && now.isHttp && now.usable && now.onTitle &&
  now.adultAllow && now.kidsAllow && !now.hidden && !now.routeFailed

theorem mirror_is_the_same_file (p m : Copy) (now : MirrorNow) (h : mirrorEligible p m now = true) :
    p.hash = m.hash ∧ p.hash.isSome ∧ p.fileIdx = m.fileIdx ∧ p.name = m.name ∧ p.name.isSome ∧ p.host ≠ m.host := by
  simp only [mirrorEligible, sameFile, Bool.and_eq_true, beq_iff_eq, bne_iff_ne] at h
  obtain ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, _⟩, h7⟩, _⟩, _⟩, _⟩, _⟩, _⟩, _⟩, _⟩ := h
  exact ⟨h2, h1, h3, h5, h4, h7⟩

theorem mirror_is_allowed_now (p m : Copy) (now : MirrorNow) (h : mirrorEligible p m now = true) :
    now.adultAllow = true ∧ now.kidsAllow = true ∧ now.hidden = false ∧ now.routeFailed = false ∧ now.onTitle = true := by
  simp only [mirrorEligible, Bool.and_eq_true, Bool.not_eq_true'] at h
  exact ⟨h.1.1.1.2, h.1.1.2, h.1.2, h.2, h.1.1.1.1.2⟩

/-- Two episodes of a pack whose addons don't number their files are never taken for one another. -/
theorem other_file_of_a_pack_is_no_mirror (p m : Copy) (now : MirrorNow) (h : p.name ≠ m.name) :
    mirrorEligible p m now = false := by
  cases hc : mirrorEligible p m now with
  | false => rfl
  | true => exact absurd (mirror_is_the_same_file p m now hc).2.2.2.1 h

/-- No hash, or something that can't be one, makes nothing a mirror, also when both sides say the same. -/
theorem no_hash_no_mirror (p m : Copy) (now : MirrorNow) (h : p.hash = none) : mirrorEligible p m now = false := by
  simp [mirrorEligible, sameFile, h]

/-- "Wrong video" (`file=<name>`) hides a file on every server or on none. -/
def hiddenByFile (rule : Nat) (c : Copy) : Bool := c.name == some rule

theorem hidden_file_is_hidden_everywhere (rule : Nat) (a b : Copy) (h : sameFile a b = true) :
    hiddenByFile rule a = hiddenByFile rule b := by
  simp only [sameFile, Bool.and_eq_true, beq_iff_eq] at h
  simp [hiddenByFile, h.1.2]

/-! ### After which failures -/

/-- `isMirrorRetryCode`: what another server may do better. -/
def isMirrorCode : RetryCode → Bool
  | .ioBadHttpStatus | .ioFileNotFound | .ioInvalidHttpContentType => true
  | .ioNetworkConnectionFailed | .ioNetworkConnectionTimeout => true
  | _ => false

/-- What Android's player tells the page (`veraPlayerFailed`). A server that can't be reached is told only while the device
    itself is online ([online]), a mirror is left, and it wasn't Vera that stopped the request ([blocked], `VeraMediaGuard`). -/
def androidRetryCode (k : FailureKind) (online hasSpare hasMirror blocked : Bool) : Option RetryCode :=
  match k with
  | .networkConnectionFailed => if online && hasMirror && !blocked then some .ioNetworkConnectionFailed else none
  | .networkTimeout => if online && hasMirror && !blocked then some .ioNetworkConnectionTimeout else none
  | k => classifyRetryCode k online hasSpare

/-- [enabled]: the Android apps with native screens; not iPhone, Windows or the web TV app. -/
def triesMirrors (enabled : Bool) (k : FailureKind) (online hasSpare hasMirror blocked : Bool) : Bool :=
  enabled && hasMirror && (androidRetryCode k online hasSpare hasMirror blocked).any isMirrorCode

theorem without_a_mirror_as_before (k : FailureKind) (online hasSpare blocked : Bool) :
    androidRetryCode k online hasSpare false blocked = classifyRetryCode k online hasSpare := by
  cases k <;> simp [androidRetryCode, classifyRetryCode]

theorem mirrors_only_after_a_server_failure (enabled : Bool) (k : FailureKind) (online hasSpare hasMirror blocked : Bool)
    (h : triesMirrors enabled k online hasSpare hasMirror blocked = true) :
    enabled = true ∧ online = true ∧ hasMirror = true ∧
    ((∃ s, k = .httpStatus s) ∨ k = .fileNotFound ∨ k = .invalidContentType ∨
      ((k = .networkConnectionFailed ∨ k = .networkTimeout) ∧ blocked = false)) := by
  cases enabled <;> cases online <;> cases hasMirror <;> cases blocked <;> cases hasSpare <;> cases k <;>
    simp_all [triesMirrors, androidRetryCode, classifyRetryCode, isMirrorCode]

/-- A file that is broken or can't be decoded is just so on every server, and a slow line stays slow. -/
theorem broken_or_slow_skips_mirrors (enabled online hasSpare hasMirror blocked : Bool) (k : FailureKind)
    (h : isFileFailure k = true ∨ k = .bandwidthStall) : triesMirrors enabled k online hasSpare hasMirror blocked = false := by
  cases online <;> cases hasSpare <;> cases k <;>
    simp_all [triesMirrors, androidRetryCode, classifyRetryCode, isMirrorCode, isFileFailure]

/-- The server itself said no: it answered so, or it [refused] the connection. A server that only goes quiet looks like a slow
    line, and counts as one. -/
def serverSaidNo (refused : Bool) : FailureKind → Bool
  | .httpStatus _ => true
  | .fileNotFound => true
  | .invalidContentType => true
  | .networkConnectionFailed => refused
  | _ => false

/-- What the player reports. A server that goes away halfway leaves the player without video first, which looks like a slow
    line (`withSlowConnection`): with the same file elsewhere, the server's own answer counts instead. -/
def reported (slow hasSpare hasMirror refused : Bool) (k : FailureKind) : FailureKind :=
  if hasMirror && serverSaidNo refused k then k else withSlowConnection slow hasSpare k

theorem reported_without_a_mirror_as_before (slow hasSpare refused : Bool) (k : FailureKind) :
    reported slow hasSpare false refused k = withSlowConnection slow hasSpare k := by
  simp [reported]

/-- However the video ran dry, a server that said no leads to the same file on another one. -/
theorem lost_halfway_tries_mirrors (slow hasSpare refused : Bool) (k : FailureKind) (h : serverSaidNo refused k = true) :
    triesMirrors true (reported slow hasSpare true refused k) true hasSpare true false = true := by
  cases refused <;> cases k <;> simp_all [reported, serverSaidNo, triesMirrors, androidRetryCode, classifyRetryCode, isMirrorCode]

/-- A line that is slow, with a server that never said no, still makes room for a smaller copy. -/
theorem slow_line_still_skips_mirrors (k : FailureKind) (hasMirror refused : Bool) (hs : serverSaidNo refused k = false)
    (h : isFileFailure k = false) : reported true true hasMirror refused k = .bandwidthStall := by
  simp [reported, withSlowConnection, hs, h]

/-- With no internet on the device itself, nothing is tried. -/
theorem offline_tries_no_mirror (enabled : Bool) (k : FailureKind) (hasSpare hasMirror blocked : Bool) :
    triesMirrors enabled k false hasSpare hasMirror blocked = false := by
  cases k <;> simp [triesMirrors, androidRetryCode, classifyRetryCode]

/-- A failure that goes to a mirror never asks about another app instead. -/
theorem mirror_failure_never_offers_other_app (code : RetryCode) (offline torrent hasSpare kids hasExternalApp : Bool)
    (h : isMirrorCode code = true) : shouldOfferOtherApp (some code) offline torrent hasSpare kids hasExternalApp = false := by
  cases code <;> simp_all [isMirrorCode, shouldOfferOtherApp, cantHandleCode]

/-! ### How long it can take -/

/-- `VERA_MIRROR_WAIT_MS` and `VERA_MIRROR_ROUNDS`. -/
def mirrorWaitMs : Nat := 4000
def mirrorRounds : Nat := 3

/-- One failure of a Play: [rounds] were spent before, and the mirrors took [took] ms to answer ([none]: they never did).
    What that failure waits for mirrors, and the rounds spent after it. -/
def mirrorRound (rounds : Nat) (took : Option Nat) : Nat × Nat :=
  if rounds < mirrorRounds then (min (took.getD mirrorWaitMs) mirrorWaitMs, rounds + 1) else (0, rounds)

def mirrorChain : Nat → List (Option Nat) → Nat
  | _, [] => 0
  | rounds, t :: ts => (mirrorRound rounds t).1 + mirrorChain (mirrorRound rounds t).2 ts

/-- However many copies fail in a row and however slow their servers are, one Play waits 12 s at most for mirrors. -/
theorem mirrors_are_bounded (ts : List (Option Nat)) : ∀ rounds,
    mirrorChain rounds ts ≤ (mirrorRounds - rounds) * mirrorWaitMs := by
  induction ts with
  | nil => intro rounds; simp [mirrorChain]
  | cons t ts ih =>
    intro rounds
    by_cases h : rounds < mirrorRounds
    · have := ih (rounds + 1)
      simp only [mirrorChain, mirrorRound, h, ite_true]
      simp only [mirrorRounds, mirrorWaitMs] at *
      omega
    · have := ih rounds
      simp only [mirrorChain, mirrorRound, h, ite_false]
      omega

/-! ### What is remembered -/

/-- Recording a failure on route `r1` leaves a distinct mirror route `r2` healthy, even for the same file. -/
theorem failed_host_leaves_mirror_healthy (now : Nat) (r : TitleRecord) (r1 r2 : Nat) (k : FailKind)
    (hne : r1 ≠ r2) (hok : isFailed now r r2 = false) :
    isFailed now (recordFail now r r1 k) r2 = false := by
  cases hc : isFailed now (recordFail now r r1 k) r2 with
  | false => rfl
  | true =>
    have hprev := other_failure_never_extends now now r r1 r2 k hne hc
    simp [hok] at hprev

end StreamRetry
