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

end UpdateInstall
