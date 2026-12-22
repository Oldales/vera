/- Update install session recovery state machine (Android 12+ PackageInstaller + legacy ACTION_VIEW).
   Matches Updates.kt's UpdateInstallMachine.

   Key invariants:
   - onResume while a PackageInstaller session still exists never resets a live install or starts a second one.
   - onResume when a PackageInstaller session is gone (abandoned/finished without broadcast) recovers to Available.
   - A confirmation intent received while backgrounded is deferred until onResume, launched at most once, and cleared.
   - Failure to launch the confirmation intent abandons the session and moves to Failed.
   - Late broadcasts or callbacks for an old/unknown session id are always ignored.
   - User-initiated cancel always exits Installing, abandons the active session, and ignores any late broadcasts for it. -/
namespace UpdateInstall

inductive FailReason where
  | confirmLaunchFailed
  | installerFailed
  deriving DecidableEq

inductive PhaseEffect where
  | none
  | toAvailable
  | toFailed (reason : FailReason)
  deriving DecidableEq

inductive State where
  | idle
  | externalView
  | sessionActive (sessionId : Nat) (pendingConfirm : Bool) (resumedWhileAlive : Bool)
  deriving DecidableEq

inductive Event where
  | beginExternal
  | beginSession (sessionId : Nat)
  | broadcastPendingUserAction (sessionId : Nat) (inForeground : Bool) (launchSucceeded : Bool)
  | broadcastSuccess (sessionId : Nat)
  | broadcastAborted (sessionId : Nat)
  | broadcastFailed (sessionId : Nat)
  | callbackFinished (sessionId : Nat) (success : Bool)
  | onResume (sessionExists : Bool) (deferredLaunchSucceeded : Bool)
  | userCancel
  deriving DecidableEq

structure StepResult where
  state : State
  phase : PhaseEffect
  abandonSession : Option Nat
  launchDeferredConfirm : Bool
  deriving DecidableEq

def noChange (s : State) : StepResult :=
  ⟨s, .none, none, false⟩

def canStartNewDownload (s : State) (sessionExists : Bool) : Bool :=
  match s with
  | .sessionActive _ _ _ => !sessionExists
  | _ => true

def step (s : State) (e : Event) : StepResult :=
  match s, e with
  | _, .beginExternal =>
      ⟨.externalView, .none, none, false⟩
  | _, .beginSession sid =>
      ⟨.sessionActive sid false false, .none, none, false⟩
  | .sessionActive activeId _ resumed, .broadcastPendingUserAction sid inFg launchOk =>
      if sid != activeId then noChange s
      else if inFg then
        if launchOk then ⟨.sessionActive activeId false resumed, .none, none, false⟩
        else ⟨.idle, .toFailed .confirmLaunchFailed, some activeId, false⟩
      else
        -- App was backgrounded: defer confirmation launch until onResume.
        ⟨.sessionActive activeId true resumed, .none, none, false⟩
  | .sessionActive activeId _ _, .broadcastSuccess sid =>
      if sid != activeId then noChange s
      else ⟨.idle, .none, none, false⟩
  | .sessionActive activeId _ _, .broadcastAborted sid =>
      if sid != activeId then noChange s
      else ⟨.idle, .toAvailable, none, false⟩
  | .sessionActive activeId _ _, .broadcastFailed sid =>
      if sid != activeId then noChange s
      else ⟨.idle, .toFailed .installerFailed, none, false⟩
  | .sessionActive activeId _ _, .callbackFinished sid success =>
      if sid != activeId then noChange s
      else if success then ⟨.idle, .none, none, false⟩
      else ⟨.idle, .toAvailable, none, false⟩
  | .externalView, .onResume _ _ =>
      ⟨.idle, .toAvailable, none, false⟩
  | .sessionActive activeId pendingConfirm _, .onResume sessionExists deferredLaunchOk =>
      if !sessionExists then
        ⟨.idle, .toAvailable, none, false⟩
      else if pendingConfirm then
        if deferredLaunchOk then
          ⟨.sessionActive activeId false true, .none, none, true⟩
        else
          ⟨.idle, .toFailed .confirmLaunchFailed, some activeId, true⟩
      else
        ⟨.sessionActive activeId false true, .none, none, false⟩
  | .externalView, .userCancel =>
      ⟨.idle, .toAvailable, none, false⟩
  | .sessionActive activeId _ _, .userCancel =>
      ⟨.idle, .toAvailable, some activeId, false⟩
  | _, _ =>
      noChange s

-- 1. Accepted & still running: onResume while session exists and no deferred confirm keeps session live.
theorem acceptedStillRunningNotReset (sid : Nat) (r : Bool) (ok : Bool) :
    let res := step (.sessionActive sid false r) (.onResume true ok)
    res.state = .sessionActive sid false true ∧
    res.phase = .none ∧
    res.abandonSession = none ∧
    res.launchDeferredConfirm = false := by
  simp [step]

-- 2. Live session blocks starting a second concurrent download/install.
theorem liveSessionBlocksSecondDownload (sid : Nat) (p r : Bool) :
    canStartNewDownload (.sessionActive sid p r) true = false := by
  rfl

-- 3. Abandoned / dead session on onResume automatically recovers to Available.
theorem deadSessionRecoversOnResume (sid : Nat) (p r ok : Bool) :
    let res := step (.sessionActive sid p r) (.onResume false ok)
    res.state = .idle ∧ res.phase = .toAvailable ∧ res.launchDeferredConfirm = false := by
  simp [step]

-- 4. Legacy Android < 12 ACTION_VIEW still recovers on onResume.
theorem externalViewRecoversOnResume (existsFlag ok : Bool) :
    step .externalView (.onResume existsFlag ok) = ⟨.idle, .toAvailable, none, false⟩ := by
  rfl

-- 5. Confirmation launch failure immediately abandons the session and moves to Failed.
theorem confirmLaunchFailureFailsAndAbandons (sid : Nat) (p r : Bool) :
    step (.sessionActive sid p r) (.broadcastPendingUserAction sid true false) =
      ⟨.idle, .toFailed .confirmLaunchFailed, some sid, false⟩ := by
  simp [step]

-- 6. Deferred confirmation launches at most once: after onResume launches it, a second onResume does not relaunch.
theorem deferredConfirmLaunchesOnce (sid : Nat) (r : Bool) :
    let s1 := (step (.sessionActive sid false r) (.broadcastPendingUserAction sid false true)).state
    let r2 := step s1 (.onResume true true)
    let r3 := step r2.state (.onResume true true)
    r2.launchDeferredConfirm = true ∧
    r2.phase = .none ∧
    r3.launchDeferredConfirm = false ∧
    r3.phase = .none ∧
    r3.state = .sessionActive sid false true := by
  simp [step]

-- 7. Deferred confirmation that fails to launch on resume abandons session and transitions to Failed.
theorem deferredConfirmLaunchFailureAbandons (sid : Nat) (r : Bool) :
    let res := step (.sessionActive sid true r) (.onResume true false)
    res.state = .idle ∧
    res.phase = .toFailed .confirmLaunchFailed ∧
    res.abandonSession = some sid := by
  simp [step]

-- 8. Late broadcasts from an old session id are always ignored when another session is active.
theorem lateBroadcastIgnoredForDifferentSession (activeId oldId : Nat) (h : oldId ≠ activeId) (p r : Bool) :
    step (.sessionActive activeId p r) (.broadcastAborted oldId) = noChange (.sessionActive activeId p r) ∧
    step (.sessionActive activeId p r) (.broadcastFailed oldId) = noChange (.sessionActive activeId p r) ∧
    step (.sessionActive activeId p r) (.broadcastSuccess oldId) = noChange (.sessionActive activeId p r) ∧
    step (.sessionActive activeId p r) (.callbackFinished oldId false) = noChange (.sessionActive activeId p r) ∧
    step (.sessionActive activeId p r) (.broadcastPendingUserAction oldId true true) = noChange (.sessionActive activeId p r) := by
  have hne : (oldId != activeId) = true := bne_iff_ne.mpr h
  simp [step, hne]

-- 9. User cancel exits Installing, abandons the session, and ignores any subsequent late broadcast for that session.
theorem userCancelExitsAndIgnoresLateBroadcast (sid : Nat) (p r : Bool) :
    let cancelled := step (.sessionActive sid p r) .userCancel
    cancelled = ⟨.idle, .toAvailable, some sid, false⟩ ∧
    step cancelled.state (.broadcastAborted sid) = noChange .idle ∧
    step cancelled.state (.broadcastFailed sid) = noChange .idle ∧
    step cancelled.state (.callbackFinished sid false) = noChange .idle := by
  simp [step, noChange]

-- 10. After onResume sees a live session, a subsequent real failure or abort still matches and exits Installing.
theorem liveSessionStillHandlesLaterBroadcast (sid : Nat) :
    let afterResume := (step (.sessionActive sid false false) (.onResume true true)).state
    step afterResume (.broadcastAborted sid) = ⟨.idle, .toAvailable, none, false⟩ ∧
    step afterResume (.broadcastFailed sid) = ⟨.idle, .toFailed .installerFailed, none, false⟩ := by
  simp [step]

/-! ## Post-update handoff across process death

    When Android replaces Vera's APK, the running process is killed before `STATUS_SUCCESS`
    and `ACTION_MY_PACKAGE_REPLACED` are delivered in a fresh process (where in-memory
    `State` is `idle`). Persisting the committed session id and target version lets the
    new process relaunch Vera (with a fallback notification if BAL blocks background launch)
    at most once, and show a one-shot "Updated to Vera …" confirmation on first launch. -/

structure PersistedUpdate where
  pendingSessionId : Option Nat
  hasPendingTarget : Bool
  relaunchDone : Bool
  deriving DecidableEq

inductive PostUpdateEvent where
  | commit (sessionId : Option Nat)
  | receiveSuccess (sessionId : Nat)
  | receiveFailureOrAbort (sessionId : Nat)
  | receivePackageReplaced
  | appLaunched (versionMatches : Bool) (sessionStillAlive : Bool)
  deriving DecidableEq

structure PostUpdateResult where
  state : PersistedUpdate
  triggerRelaunchAndNotify : Bool
  cancelNotifyAndShowUpdated : Bool
  deriving DecidableEq

def postUpdateStep (p : PersistedUpdate) (e : PostUpdateEvent) : PostUpdateResult :=
  match e with
  | .commit sid =>
      ⟨⟨sid, true, false⟩, false, false⟩
  | .receiveSuccess sid =>
      if p.pendingSessionId == some sid && !p.relaunchDone then
        ⟨{ p with pendingSessionId := none, relaunchDone := true }, true, false⟩
      else
        ⟨p, false, false⟩
  | .receiveFailureOrAbort sid =>
      if p.pendingSessionId == some sid then
        ⟨⟨none, false, false⟩, false, false⟩
      else
        ⟨p, false, false⟩
  | .receivePackageReplaced =>
      if p.hasPendingTarget && !p.relaunchDone then
        ⟨{ p with pendingSessionId := none, relaunchDone := true }, true, false⟩
      else
        ⟨p, false, false⟩
  | .appLaunched versionMatches sessionStillAlive =>
      if p.hasPendingTarget && versionMatches then
        ⟨⟨none, false, false⟩, false, true⟩
      else if p.hasPendingTarget && !sessionStillAlive then
        ⟨⟨none, false, false⟩, false, false⟩
      else
        ⟨p, false, false⟩

-- 11. STATUS_SUCCESS in a fresh process matches the persisted session id and triggers relaunch + notification.
theorem successInNewProcessTriggersRelaunch (sid : Nat) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit (some sid))).state
    let r := postUpdateStep committed (.receiveSuccess sid)
    r.triggerRelaunchAndNotify = true ∧
    r.state.relaunchDone = true ∧
    r.state.hasPendingTarget = true := by
  simp [postUpdateStep]

-- 12. Receiving both STATUS_SUCCESS and ACTION_MY_PACKAGE_REPLACED relaunches at most once (either order).
theorem successAndPackageReplacedRelaunchOnce (sid : Nat) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit (some sid))).state
    let r1 := postUpdateStep committed (.receiveSuccess sid)
    let r2 := postUpdateStep r1.state .receivePackageReplaced
    let r3 := postUpdateStep committed .receivePackageReplaced
    let r4 := postUpdateStep r3.state (.receiveSuccess sid)
    r1.triggerRelaunchAndNotify = true ∧ r2.triggerRelaunchAndNotify = false ∧
    r3.triggerRelaunchAndNotify = true ∧ r4.triggerRelaunchAndNotify = false := by
  simp [postUpdateStep]

-- 13. Launching the updated app clears persisted state, cancels the fallback notification, and shows the notice once.
theorem launchOnNewVersionShowsNoticeOnceAndClears (sid : Nat) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit (some sid))).state
    let afterRelaunch := (postUpdateStep committed (.receiveSuccess sid)).state
    let firstLaunch := postUpdateStep afterRelaunch (.appLaunched true false)
    let secondLaunch := postUpdateStep firstLaunch.state (.appLaunched true false)
    firstLaunch.cancelNotifyAndShowUpdated = true ∧
    firstLaunch.state = ⟨none, false, false⟩ ∧
    secondLaunch.cancelNotifyAndShowUpdated = false := by
  simp [postUpdateStep]

-- 14. A stale or unrelated STATUS_SUCCESS never triggers a spurious relaunch.
theorem staleSuccessNeverRelaunches (sid other : Nat) (h : sid ≠ other) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit (some sid))).state
    (postUpdateStep committed (.receiveSuccess other)).triggerRelaunchAndNotify = false ∧
    (postUpdateStep ⟨none, false, false⟩ (.receiveSuccess other)).triggerRelaunchAndNotify = false := by
  have hne : (some sid == some other) = false := by
    simp [h]
  simp [postUpdateStep, hne]

-- 15. External-installer path (commit none): MY_PACKAGE_REPLACED triggers once, STATUS_SUCCESS never matches, launch confirms once.
theorem externalInstallerPathHandoff (anySid : Nat) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit none)).state
    let ignoredSuccess := postUpdateStep committed (.receiveSuccess anySid)
    let replaced := postUpdateStep committed .receivePackageReplaced
    let launched := postUpdateStep replaced.state (.appLaunched true false)
    ignoredSuccess.triggerRelaunchAndNotify = false ∧
    replaced.triggerRelaunchAndNotify = true ∧
    launched.cancelNotifyAndShowUpdated = true ∧
    launched.state = ⟨none, false, false⟩ := by
  simp [postUpdateStep]

-- 16. Stale pending update cleanup: failure/abort in a fresh process or launch on old version with dead session clears state.
theorem stalePendingClearedOnFailureOrDeadSessionLaunch (sid : Nat) :
    let committed := (postUpdateStep ⟨none, false, false⟩ (.commit (some sid))).state
    let afterAbort := postUpdateStep committed (.receiveFailureOrAbort sid)
    let afterOldDeadLaunch := postUpdateStep committed (.appLaunched false false)
    let afterOldLiveLaunch := postUpdateStep committed (.appLaunched false true)
    afterAbort.state = ⟨none, false, false⟩ ∧
    (postUpdateStep afterAbort.state .receivePackageReplaced).triggerRelaunchAndNotify = false ∧
    afterOldDeadLaunch.state = ⟨none, false, false⟩ ∧
    (postUpdateStep afterOldDeadLaunch.state .receivePackageReplaced).triggerRelaunchAndNotify = false ∧
    afterOldLiveLaunch.state = committed ∧
    afterOldLiveLaunch.cancelNotifyAndShowUpdated = false := by
  simp [postUpdateStep]

end UpdateInstall
